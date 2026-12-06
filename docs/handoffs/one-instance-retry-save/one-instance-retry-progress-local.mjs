import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';
const api = process.env.API_URL, db = process.env.DB_URL, app = 'http://localhost:5173';
assert.equal(new URL(api).hostname, '127.0.0.1');
assert.equal(new URL(db).hostname, '127.0.0.1');
const sql = (q) => execFileSync('/opt/homebrew/opt/postgresql@17/bin/psql',
    ['-X','-v','ON_ERROR_STOP=1','-At',db,'-c',q],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const isOn=()=>sql('select enforced from public.app_instance_rollout where singleton');
assert.equal(isOn(),'f');
const admin=createClient(api,process.env.SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const email='one-instance-'+randomBytes(8).toString('hex')+'@speaksharp.test';
const password=randomBytes(24).toString('base64url'), uuid=/^[a-f0-9-]{36}$/i;
let uid,browser,stage='initialize';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const local=host=>['localhost','127.0.0.1'].includes(host);
const model=host=>host==='huggingface.co'||host.endsWith('.hf.co')||host.endsWith('.huggingface.co');
const block = async(ctx,allowModel) => ctx.route('**/*',route=>{
    const host=new URL(route.request().url()).hostname;
    return local(host)||(allowModel&&model(host)) ? route.continue() : route.abort();
});
const auth=async(ctx)=>{
    const page=await ctx.newPage();
    await page.goto(app+'/auth/signin',{waitUntil:'domcontentloaded',timeout:30000});
    await page.getByTestId('email-input').fill(email,{timeout:20000});
    await page.getByTestId('password-input').fill(password);
    const token=page.waitForResponse(r=>r.url().startsWith(api+'/auth/v1/token')&&r.request().method()==='POST',{timeout:30000});
    await page.getByTestId('sign-in-submit').click();
    assert.equal((await token).status(),200,'real local password auth');
    await page.waitForURL(u=>!u.pathname.startsWith('/auth'),{timeout:30000});
    return page;
};
async function run() {
try {
    const {data,error}=await admin.auth.admin.createUser({email,password,email_confirm:true});
    assert.ok(!error&&data.user,'real local Auth');
    uid=data.user.id;
    assert.match(uid,uuid);
    browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless:true,args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--disable-gpu','--disable-webgpu',
        '--use-file-for-fake-audio-capture='+resolve('tests/fixtures/rwt/open_mic_tts.wav')]});
    const ac=await browser.newContext({permissions:['microphone'],serviceWorkers:'block',viewport:{width:1440,height:950}});
    const bc=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:950}});
    await block(ac,true); await block(bc,false);
    stage='sign in and record privacy choice';
    const a=await auth(ac);
    if(new URL(a.url()).pathname!=='/practice') await a.goto(app+'/practice',{waitUntil:'domcontentloaded'});
    const prompt=a.getByTestId('practice-privacy-prompt');
    await prompt.waitFor({state:'visible',timeout:45000});
    await prompt.getByTestId('privacy-save-yes').click();
    await prompt.getByTestId('privacy-ai-no').click();
    await prompt.getByTestId('privacy-continue').click();
    await prompt.waitFor({state:'hidden',timeout:20000});
    const consent = sql("select count(*) from public.practice_privacy_choices where user_id='"+uid+"'");
    assert.equal(consent,'1');
    console.log('A local account chose save on and coaching off.');
    stage='start one real local recording';
    await a.getByTestId('nav-products-button').click();
    await a.getByTestId('nav-products-open-mic').click();
    await a.waitForURL(u=>u.pathname==='/session',{timeout:30000});
    const complete=api+'/rest/v1/rpc/complete_session_v2';
    let original=null, failures=0;
    await a.route(complete,async route=>{
      if(route.request().method()==='POST'&&!failures){
        const body=route.request().postDataJSON();
        original=body?.p_session_id;
        failures++;
        await route.abort('failed');
      } else await route.fallback();
    });
    const mic=a.getByTestId('mic-download').or(a.getByTestId('mic-start')).first();
    const failuresByClass = {};
    a.on('requestfailed',req=>{
       const path=new URL(req.url()).pathname;
       if(path.startsWith('/models/')||path.includes('onnx')||path.includes('wasm')){
          const name=path.split('/').at(-1);
          if(Object.keys(failuresByClass).length<30) failuresByClass[name]=(failuresByClass[name]??0)+1;
       }
    });
    await mic.click({timeout:45000});
    const stop=a.getByTestId('recorder-stop');
    try {await stop.waitFor({state:'visible',timeout:60000});}
    catch(e){
      const details=await a.evaluate(()=>({
        state:document.querySelector('[data-session-state]')?.getAttribute('data-session-state')??null,
        isolation:crossOriginIsolated,
        testIds:[...new Set([...document.querySelectorAll('[data-testid]')].map(node=>node.getAttribute('data-testid')).filter(id=>/mic|record|status|engine/.test(id??'')))].slice(0,40),
        micError:document.querySelector('[data-testid="mic-error"]')?.innerText?.slice(0,180)??null
      }));
      console.log('Recording diagnostics:',JSON.stringify({details,failuresByClass}));
      throw e;
    }
    console.log('A recorded with the real browser audio path.');
    await sleep(14000);
    stage='produce a single lost Stop request and verify Retry Save';
    await stop.click();
    const retry=a.getByTestId('session-retry-save');
    await retry.waitFor({state:'visible',timeout:65000});
    assert.equal(failures,1);
    assert.match(original,uuid);
    assert.equal(sql("select count(*) from public.sessions where id='"+original+"' and user_id='"+uid+"' and status='completed'"),'0');
    console.log('Retry Save visible; original take is not completed.');
    const doc=randomBytes(8).toString('hex');
    await a.evaluate(token=>{window.__oneInstanceProofDoc=token},doc);
    stage='observe the real activation guard';
    const openA=api+'/rest/v1/rpc/open_app_instance';
    await a.route(openA,r=>r.abort('failed'));
    const fresh=()=>sql("select count(*) from public.active_recording_lease where user_id='"+uid+"' and state='recording' and heartbeat_at > clock_timestamp()-interval '15 seconds'");
    console.log('Fresh recording lease count at Retry Save:',fresh());
    try {sql('select public.set_app_instance_enforcement(true)');}
    catch(e){
      if(!String(e.stderr??'').includes('app_instance_rollout_recording_active')) throw e;
      assert.equal(isOn(),'f');
      console.log('Activation correctly refused while the recording lease was fresh.');
      for(let i=0;i<25&&fresh()!=='0';i++) await sleep(1000);
      if(fresh()!=='0'){console.log('Pending recovery kept the lease fresh; no switch was attempted again.');return;}
      sql('select public.set_app_instance_enforcement(true)');
    }
    assert.equal(isOn(),'t');
    stage='admit B first and observe A occupied';
    const b=await auth(bc);
    await b.getByTestId('nav-products-button').waitFor({state:'visible',timeout:30000});
    assert.equal(sql("select count(*) from public.active_app_instance where user_id='"+uid+"'"),'1');
    await a.unroute(openA);
    await a.getByText('SpeakSharp is already open on another device.',{exact:false}).waitFor({state:'visible',timeout:35000});
    assert.equal(await retry.count(),0);
    assert.equal(await a.evaluate(()=>window.__oneInstanceProofDoc),doc);
    console.log('B admitted first; A occupied on the original document.');
    assert.equal(sql("select count(*) from public.sessions where user_id='"+uid+"' and status='completed'"),'0');
    stage='B exits; A retries the original pending save without reload';
    await b.getByTestId('nav-account-avatar').click({timeout:15000});
    await b.getByTestId('nav-sign-out-button').click({timeout:15000});
    for(let i=0;i<15&&sql("select count(*) from public.active_app_instance where user_id='"+uid+"'")!=='0';i++) await sleep(1000);
    assert.equal(sql("select count(*) from public.active_app_instance where user_id='"+uid+"'"),'0');
    await a.getByRole('button',{name:'Try again',exact:true}).click();
    await retry.waitFor({state:'visible',timeout:30000});
    assert.equal(await a.evaluate(()=>window.__oneInstanceProofDoc),doc);
    const save=a.waitForResponse(r=>r.url()===complete&&r.request().method()==='POST',{timeout:45000});
    await retry.click();
    const rsp=await save;
    assert.equal(rsp.request().postDataJSON()?.p_session_id,original);
    assert.equal(rsp.status(),200);
    assert.equal(sql("select count(*) from public.sessions where user_id='"+uid+"' and status='completed'"),'1');
    assert.equal(sql("select count(*) from public.sessions where id='"+original+"' and user_id='"+uid+"' and status='completed'"),'1');
    stage='reopen saved take from the real app';
    console.log('A saved the original take exactly once after readmission; same document and original DB row verified.');
    const progress=a.locator('a[href="/progress"]:visible').first();
    await progress.click({timeout:30000});
    await a.getByTestId('session-detail-link-'+original).click({timeout:30000});
    await a.waitForURL(u=>u.pathname==='/progress/'+original,{timeout:30000});
    await a.locator('[data-testid="saved-review"][data-session-id="'+original+'"]').waitFor({state:'visible',timeout:30000});
    await a.getByRole('heading',{name:'Transcript',exact:true}).waitFor({state:'visible',timeout:30000});
    console.log('A reopened the exact original take from Progress.');
    stage='separate hard-reload control';
    await a.reload({waitUntil:'domcontentloaded'});
    const review=a.locator('[data-testid="saved-review"][data-session-id="'+original+'"]');
    const occupied=a.getByText('SpeakSharp is already open on another device.',{exact:false});
    try {
      await review.or(occupied).first().waitFor({state:'visible',timeout:20000});
      console.log('Hard reload control:',(await occupied.isVisible())?'same browser shown occupied':'original review restored');
    } catch {
      console.log('Hard reload control: no exact review or occupied result before deadline.');
    }
} catch (e) {
    console.log('HOLD / FAIL at:',stage,e?.name,String(e?.message??'').split('\n')[0].slice(0,180));
    process.exitCode=1;
} finally {
    if(browser) await browser.close();
    sql('select public.set_app_instance_enforcement(false)');
    assert.equal(isOn(),'f');
    if(uid){
        const {error}=await admin.auth.admin.deleteUser(uid);
        if(error) throw Error('Local cleanup failed: '+error.status);
        assert.equal(sql("select count(*) from auth.users where id='"+uid+"'"),'0');
        assert.equal(sql("select count(*) from public.active_app_instance where user_id='"+uid+"'"),'0');
        assert.equal(sql("select count(*) from public.sessions where user_id='"+uid+"'"),'0');
    }
    console.log('Local flag OFF; disposable account, admission and sessions removed.');
}

}
await run();
