import { existsSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
export const PROJECT = 'yxlapjuovrsvjswkwnrk';
export const TARGETS = Object.freeze([
  { slug: 'format-transcript', id: '13920a03-ba9d-4047-9f5e-ed5a5cc36a9d', version: 28, verify_jwt: true },
  { slug: 'apply-promo', id: 'e0a4ffa4-4dee-4ec7-a720-b6272df87f01', version: 83, verify_jwt: false },
  { slug: 'test-import', id: '4579d9f2-a730-4dc6-9f48-1981540a5f44', version: 67, verify_jwt: true },
].map(Object.freeze));
const RETAINED = ['account-closure','assemblyai-token','attest-session-engine','check-usage-limit','create-user','get-ai-suggestions','objective-register-source','observability-smoke','stripe-billing-portal','stripe-checkout','stripe-webhook'].sort();
const APPROVED = [...RETAINED,...TARGETS.map(x=>x.slug)].sort();
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const need=(condition,reason)=>{if(!condition)throw new Error(reason);};
const hash=x=>x==null||(typeof x==='string'&&/^[a-f0-9]{64}$/.test(x));
export function roster(rows) {
  need(Array.isArray(rows),'invalid_roster');
  const result=rows.map(r=>{
    need(r&&typeof r.slug==='string'&&/^[a-z0-9-]+$/.test(r.slug)
      &&typeof r.id==='string'&&/^[a-f0-9-]{36}$/.test(r.id)&&Number.isSafeInteger(r.version)&&r.version>0
      &&typeof r.status==='string'&&/^[A-Z_]+$/.test(r.status)&&Number.isSafeInteger(r.updated_at)&&r.updated_at>0
      &&typeof r.verify_jwt==='boolean'&&hash(r.source_sha256)&&hash(r.ezbr_sha256),'invalid_metadata');
    return {slug:r.slug,id:r.id,version:r.version,status:r.status,updated_at:r.updated_at,verify_jwt:r.verify_jwt,source_sha256:r.source_sha256??null,ezbr_sha256:r.ezbr_sha256??null};
  }).sort((a,b)=>a.slug.localeCompare(b.slug));
  need(new Set(result.map(x=>x.slug)).size===result.length&&new Set(result.map(x=>x.id)).size===result.length,'duplicate_metadata');
  return result;
}
export async function retire({list,remove,checkMain,persist}) {
  const result={schemaVersion:1,operation:'retire-obsolete-edge',qualified:false,attempted:[],verifiedRemoved:[],before:null,after:null,reason:'unstarted'};
  const save=()=>persist(result);
  let expected;
  try {
    await checkMain();
    result.before=roster(await list()); result.after=result.before;
    need(eq(result.before.map(x=>x.slug).sort(),APPROVED),'unexpected_roster');
    need(result.before.every(x=>x.status==='ACTIVE'),'unexpected_status');
    for(const target of TARGETS){
      const item=result.before.find(x=>x.slug===target.slug);
      need(item&&item.id===target.id&&item.version===target.version&&item.verify_jwt===target.verify_jwt,'target_mismatch');
    }
    expected=result.before; result.reason='preflight_verified'; save();
    for(const target of TARGETS){
      await checkMain();
      const current=roster(await list()); result.after=current;
      need(eq(current,expected),'roster_changed_before_delete');
      result.attempted.push(target.slug); result.reason='delete_started'; save();
      await remove(target.slug);
      const after=roster(await list()); result.after=after;
      expected=expected.filter(x=>x.slug!==target.slug);
      need(eq(after,expected),'post_delete_roster_mismatch');
      result.verifiedRemoved.push(target.slug); result.reason='delete_verified'; save();
    }
    need(eq(result.after.map(x=>x.slug).sort(),RETAINED),'remaining_roster_mismatch');
    result.qualified=true; result.reason='complete';
  } catch(e) {
    const reasons=new Set(['main_mismatch','invalid_roster','invalid_metadata','duplicate_metadata','unexpected_roster','unexpected_status','target_mismatch','roster_changed_before_delete','post_delete_roster_mismatch','remaining_roster_mismatch','management_read_failed','management_delete_failed']);
    result.reason=reasons.has(e?.message)?e.message:'operation_failed';
    if(result.attempted.length){try{result.after=roster(await list());}catch{result.after=null;}}
  }
  save();return result;
}
function managementPort(token,project,fetchImpl=fetch){
  need(project===PROJECT&&typeof token==='string'&&token.length>0,'invalid_authority');
  const base='https://api.supabase.com/v1/projects/'+PROJECT+'/functions';
  async function request(method,url){
    let response;
    try{response=await fetchImpl(url,{method,headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(20000)});}catch{throw new Error(method==='GET'?'management_read_failed':'management_delete_failed');}
    if(!response.ok)throw new Error(method==='GET'?'management_read_failed':'management_delete_failed');
    if(method==='DELETE')return;
    try{return await response.json();}catch{throw new Error('management_read_failed');}
  }
  return {list:()=>request('GET',base),remove:slug=>{need(TARGETS.some(t=>t.slug===slug),'invalid_target');return request('DELETE',base+'/'+slug);}};
}
async function main(){
  const env=process.env, output=process.argv[2], sha=env.EXPECTED_HEAD_SHA;
  need(output&&env.GITHUB_REPOSITORY==='relativityE/speaksharp'&&env.GITHUB_REF==='refs/heads/main'
    &&env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_RUN_ATTEMPT==='1'
    &&env.DEPLOY_PRODUCTION==='true'&&env.OPERATION==='retire-obsolete-edge'
    &&/^[a-f0-9]{40}$/.test(sha??'')&&env.GITHUB_SHA===sha
    &&env.CONFIRM==='RELEASE retire-obsolete-edge AT '+sha,'invalid_authority');
  need(TARGETS.every(t=>!existsSync('backend/supabase/functions/'+t.slug)),'retired_source_reappeared');
  const port=managementPort(env.SUPABASE_ACCESS_TOKEN,env.SUPABASE_PROJECT_ID);
  const checkMain=async()=>{try{
    const r=await fetch('https://api.github.com/repos/relativityE/speaksharp/git/ref/heads/main',{headers:{Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(10000)});
    need(r.ok&&(await r.json()).object?.sha===sha,'main_mismatch');
  }catch{throw new Error('main_mismatch');}};
  const persist=result=>writeFileSync(output,JSON.stringify(result,null,2)+'\n',{mode:0o600});
  const receipt=await retire({...port,checkMain,persist});
  console.log(JSON.stringify({qualified:receipt.qualified,reason:receipt.reason,verifiedRemoved:receipt.verifiedRemoved}));
  if(!receipt.qualified)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error('Retirement authority or operation unavailable');process.exitCode=1;});
