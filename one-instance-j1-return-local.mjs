import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';
const api = process.env.API_URL, db = process.env.DB_URL, app = 'http://localhost:5173';
assert.equal(new URL(api).hostname, '127.0.0.1');
assert.equal(new URL(db).hostname, '127.0.0.1');
const sql = (q) => execFileSync(process.env.PSQL_BIN || 'psql',
    ['-X','-v','ON_ERROR_STOP=1','-At',db,'-c',q],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const isOn=()=>sql('select enforced from public.app_instance_rollout where singleton');
assert.equal(isOn(),'f');
assert.equal(sql('select count(*) from auth.users'),'0','requires an empty disposable Auth database');
const admin=createClient(api,process.env.SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const email='one-instance-'+randomBytes(8).toString('hex')+'@speaksharp.test';
const password=randomBytes(24).toString('base64url'), uuid=/^[a-f0-9-]{36}$/i;
let uid,browser,stage='initialize';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let pageForDiagnostic, eventsForDiagnostic=[];
const local=host=>['localhost','127.0.0.1'].includes(host);
const model=host=>host==='huggingface.co'||host.endsWith('.hf.co')||host.endsWith('.huggingface.co');
const block = async(ctx,allowModel) => ctx.route('**/*',route=>{
    const host=new URL(route.request().url()).hostname;
    return local(host)||(allowModel&&model(host)) ? route.continue() : route.abort();
});
const auth=async(ctx,expectOccupied=false)=>{
    const page=await ctx.newPage();
    await page.goto(app+'/auth/signin',{waitUntil:'domcontentloaded',timeout:30000});
    await page.getByTestId('email-input').fill(email,{timeout:20000});
    await page.getByTestId('password-input').fill('Rwt-'+password+'-9a!');
    const token=page.waitForResponse(r=>r.url().startsWith(api+'/auth/v1/token')&&r.request().method()==='POST',{timeout:30000});
    await page.getByTestId('sign-in-submit').click();
    assert.equal((await token).status(),200,'real local password auth');
    if (!expectOccupied) await page.waitForURL(u=>!u.pathname.startsWith('/auth'),{timeout:30000});
    return page;
};
async function run() {
try {
    sql('select public.set_app_instance_enforcement(true)');
    assert.equal(isOn(),'t');
    browser=await chromium.launch({...(process.env.CHROME_BIN ? {executablePath:process.env.CHROME_BIN} : {}),
      headless:true,args:['--no-proxy-server','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']});
    const ac=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:950}});
    const a=await ac.newPage();
    const holdOpen=process.env.LOCAL_J1_HOLD_OPEN_RESPONSE==='1';
    let armFirstNewOpen=false, firstNewOpenCommitted=false, heldOpenAnswer=null;
    if(holdOpen) await a.route('**/rest/v1/rpc/open_app_instance',async route=>{
      if (!armFirstNewOpen) return route.continue();
      armFirstNewOpen=false;
      const response=await route.fetch();
      heldOpenAnswer=response.ok() ? await response.json() : response.status();
      firstNewOpenCommitted=heldOpenAnswer===true;
      // Model an admitted row whose response never reached the document before navigation.
      await sleep(8000);
      await route.fulfill({response}).catch(()=>undefined);
    });
    let lastOpen=null;
    const rpcStates=[], pending=[]; pageForDiagnostic=a; eventsForDiagnostic=rpcStates;
    ac.on('response',r=>{
      const url=new URL(r.url());
      const kind=url.pathname.split('/').at(-1);
      if(!['open_app_instance','close_app_instance','logout','signup','token'].includes(kind)||r.request().method()!=='POST')return;
      pending.push((async()=>{
        let value=null;
        if(kind!=='logout')try{const v=await r.json(); if(typeof v==='boolean')value=v;}catch{}
        rpcStates.push({kind,status:r.status(),value,scope:kind==='logout'?url.searchParams.get('scope'):undefined});
        if(kind==='open_app_instance'&&typeof value==='boolean')lastOpen=value;
      })());
    });
    const poll=async (predicate,ms=12000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await predicate())return;await sleep(150);}throw Error('condition did not become true');};
    const form=async (path,submit)=>{
      await a.goto(app+path,{waitUntil:'domcontentloaded'});
      await a.getByTestId('auth-form').waitFor({timeout:20000});
      await a.getByTestId('email-input').fill(email);
      await a.getByTestId('password-input').fill('Rwt-'+password+'-9a!');
      await a.getByTestId(submit).click();
    };
    const localAuthExists=()=>a.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('sb-')&&k.endsWith('-auth-token')&&Boolean(JSON.parse(localStorage.getItem(k)||'null')?.user?.id)));
    stage='real form signup with enforcement ON';
    await form('/auth/signup','sign-up-submit');
    stage='signup persisted auth';
    await poll(localAuthExists,25000);
    uid=sql("select id from auth.users where email='"+email+"'");
    assert.match(uid,uuid);
    stage='signup admitted by the app';
    await poll(()=>lastOpen===true,20000);
    const slot=()=>sql("select instance_id from public.active_app_instance where user_id='"+uid+"'");
    const first=slot();assert.match(first,uuid);
    const originalLogin=sql("select auth_session_id from public.active_app_instance where user_id='"+uid+"'");
    assert.match(originalLogin,uuid);
    const before=Number(sql("select count(*) from auth.refresh_tokens where user_id='"+uid+"' and not revoked"));
    stage='set run-owned canary metadata in local Auth';
    const existing=await admin.auth.admin.getUserById(uid);
    assert.equal(existing.error,null);
    assert.equal(existing.data.user.email,email);
    const binding={repository:'local/speaksharp',workflow:'local/speaksharp/.github/workflows/rc-gates.yml@refs/heads/main',
      runId:'99999999999',runAttempt:'1',role:'rwt-journey'};
    const bound=await admin.auth.admin.updateUserById(uid,{app_metadata:{ct_run:binding}});
    assert.equal(bound.error,null);
    const boundBack=await admin.auth.admin.getUserById(uid);
    assert.deepEqual(boundBack.data.user.app_metadata.ct_run,binding);
    const marked=await admin.auth.admin.updateUserById(uid,{app_metadata:{
      canary:true, rwt_evidence_run:'99999999999-1', rwt_claude_grant:'00000000-0000-4000-8000-000000000001', rwt_claude_journey:'J1.b',
    }});
    assert.equal(marked.error,null);
    console.log('J1_RETURN_SIGNUP_READY',JSON.stringify({initialSlot:true,credentials:before}));
    stage='same browser signs out then back in';
    const startSignOut=Date.now();
    await a.getByTestId('nav-account-avatar').click();
    await a.getByTestId('nav-sign-out-button').click();
    await poll(async()=>!(await localAuthExists()));
    armFirstNewOpen=holdOpen;
    await form('/auth/signin','sign-in-submit');
    await poll(localAuthExists,25000);
    // Export only the non-secret claim predicate and the exact new auth-session key to this local harness.
    const signedIn=await a.evaluate(()=>{
       const k=Object.keys(localStorage).find(k=>k.startsWith('sb-')&&k.endsWith('-auth-token'));
       const row=JSON.parse(localStorage.getItem(k)||'null');
       const part=row.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
       const claim=JSON.parse(atob(part));
       return { loginId:claim.session_id, canary:claim.app_metadata.canary === true,
         ctRun:claim.app_metadata.ct_run?.role === 'rwt-journey' };
    });
    assert.match(signedIn.loginId,uuid);
    assert.equal(signedIn.canary,true);
    assert.equal(signedIn.ctRun,true);
    const freshAuthRow=sql("select count(*) from auth.sessions where id='"+signedIn.loginId+"' and user_id='"+uid+"'")==='1';
    const distinctNewLogin=signedIn.loginId!==originalLogin;
    console.log('LOCAL_REENTRY_PRE_PRACTICE',JSON.stringify({freshAuthRow,distinctNewLogin,canary:signedIn.canary,ctRun:signedIn.ctRun}));
    if(holdOpen) {
      stage='wait for the first new-session open to commit without delivering its response';
      try { await poll(()=>firstNewOpenCommitted,5000); } catch(error) {
        console.log('LOCAL_PENDING_OPEN_NOT_COMMITTED',JSON.stringify({
          heldOpenAnswer, oldSlotStillPresent:slot()===first, freshAuthRow,
          oldAuthStillValid:sql("select count(*) from auth.refresh_tokens where session_id='"+originalLogin+"' and not revoked")!=='0',
        }));
        throw error;
      }
    }
    const claimAlreadyBelongsToNewLogin=sql("select count(*) from public.active_app_instance where user_id='"+uid+"' and auth_session_id='"+signedIn.loginId+"'")==='1';
    stage='same browser goes directly to Practice as J1 does';
    await a.goto(app+'/practice',{waitUntil:'domcontentloaded'});
    const practice=a.getByTestId('practice-root'), occupied=a.getByText('SpeakSharp is already open on another device.',{exact:false});
    await practice.or(occupied).first().waitFor({timeout:15000});
    await Promise.allSettled(pending.slice());
    const count=Number(sql("select count(*) from auth.refresh_tokens where user_id='"+uid+"' and not revoked"));
    const oldRevoked=sql("select count(*) from auth.refresh_tokens where session_id='"+originalLogin+"' and not revoked")==='0';
    const stillOldClaim=sql("select count(*) from public.active_app_instance where instance_id='"+first+"'")==='1';
    const elapsedMs=Date.now()-startSignOut;
    const observed={oldRevoked,stillOldClaim,elapsedMs,practice:await practice.isVisible(),occupied:await occupied.isVisible(),newSlot:slot()!==first&&Boolean(slot()),authCredentialsAfterRelogin:count,rpcStates};
    console.log('J1_SAME_BROWSER_RETURN',JSON.stringify(observed));
    if(holdOpen && process.env.LOCAL_J1_EXPECT_PENDING_CLOSE_FIX!=='1') {
      assert.equal(freshAuthRow,true);
      assert.equal(distinctNewLogin,true);
      assert.equal(firstNewOpenCommitted,true);
      assert.equal(claimAlreadyBelongsToNewLogin,true);
      assert.equal(observed.practice,false);
      assert.equal(observed.occupied,true);
      assert.equal(observed.oldRevoked,true);
      assert.equal(observed.stillOldClaim,false);
      console.log('LOCAL_PENDING_ADMISSION_REPRODUCED',JSON.stringify({freshAuthRow,
          firstNewOpenCommitted,claimAlreadyBelongsToNewLogin,occupied:observed.occupied}));
      return;
    }
    assert.equal(observed.practice,true);
    assert.equal(observed.occupied,false);
    assert.equal(observed.newSlot,true);
    // Fast full navigation can discard fetch response handles. Verify the exact old
    // auth login and instance independently in DB, well before its admission could lapse.
    assert.equal(before,1);
    assert.equal(count,1);
    assert.equal(oldRevoked,true);
    assert.equal(stillOldClaim,false);
    assert.ok(elapsedMs < 45_000);
    console.log('J1_RETURN_TO_PRACTICE_PASSED');
    if(process.env.LOCAL_J1_DISTINCT_B_CONTROL==='1') {
      stage='an independent profile cannot borrow A’s live slot';
      const keep=slot(); assert.match(keep,uuid);
      const bc=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:950}});
      const b=await auth(bc,true);
      await b.goto(app+'/practice',{waitUntil:'domcontentloaded'});
      await b.getByText('SpeakSharp is already open on another device.',{exact:false}).waitFor({timeout:15000});
      assert.equal(await b.getByTestId('practice-root').isVisible(),false);
      assert.equal(slot(),keep);
      await bc.close();
      assert.equal(slot(),keep);
      assert.equal(await practice.isVisible(),true);
      console.log('LOCAL_DISTINCT_BROWSER_STILL_REFUSED');
    }
} catch(e) {
    console.log('J1_RETURN_HOLD_OR_FAIL',stage,e.name);
    if(pageForDiagnostic){
      const ui=await pageForDiagnostic.evaluate(()=>({path:location.pathname,testIds:[...document.querySelectorAll('[data-testid]')].map(n=>n.getAttribute('data-testid')).filter(x=>/auth|error|practice|admission|avatar|sign|loading/i.test(x??'')).slice(0,25),authKeys:Object.keys(localStorage).filter(x=>x.startsWith('sb-')&&x.endsWith('-auth-token')).length})).catch(()=>null);
      console.log('J1_RETURN_SAFE_DIAGNOSTIC',JSON.stringify({ui,rpc:eventsForDiagnostic}));
    }
    process.exitCode=1;
} finally {
    if(browser) await browser.close();
    sql('select public.set_app_instance_enforcement(false)');
    assert.equal(isOn(),'f');
    if(uid){const {error}=await admin.auth.admin.deleteUser(uid);assert.ok(!error);assert.equal(sql("select count(*) from auth.users where id='"+uid+"'"),'0');}
    console.log('Local account removed and OFF verified.');
}}
await run();
