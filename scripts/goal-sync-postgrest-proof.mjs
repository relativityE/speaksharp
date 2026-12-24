// Real PostgREST proof in the existing disposable DB contract matrix; never a production endpoint.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const BASE = new URL(process.env.FEEDBACK_PGRST_URL ?? 'http://127.0.0.1:3999');
assert.equal(BASE.href, 'http://127.0.0.1:3999/');
assert.equal(process.env.GOAL_SYNC_DISPOSABLE_ONLY, '1');
assert.ok(['localhost','127.0.0.1'].includes(process.env.PGHOST));
assert.equal(process.env.PGPORT, '5432');
assert.equal(process.env.PGDATABASE, 'matrix_test');
assert.equal(process.env.PGUSER, 'postgres');
const SECRET=process.env.PGRST_JWT_SECRET;
assert.equal(SECRET,'disposable-ci-only-secret-at-least-32-chars-long');
const require=createRequire(new URL('../frontend/package.json',import.meta.url));
const {PostgrestClient}=require('@supabase/postgrest-js');
const root=fileURLToPath(new URL('../',import.meta.url));
const migration='backend/supabase/migrations/20261224025117_goal_sync_weekly_column_grant_29.sql';
const sql=(...args)=>execFileSync('psql',['-X','--no-password','-v','ON_ERROR_STOP=1','-qAt',...args],{cwd:root,encoding:'utf8'}).trim();
assert.equal(sql('-c',"SELECT current_database()||':'||current_user||':'||(to_regclass('public.user_issue_reports') IS NOT NULL)::text"),'matrix_test:postgres:true');
// Prepare the exact synthetic schema before PostgREST starts its fresh cache.
if (process.argv[2]==='--bootstrap') {
    assert.equal(process.argv.length,3);
    assert.equal(sql('-c',"SELECT to_regclass('public.user_goals') IS NULL"),'t');
    const fixture=execFileSync('python3',['-B','scripts/goal-sync-postgrest-bootstrap.py'],{cwd:root,encoding:'utf8'});
    execFileSync('psql',['-X','--no-password','-v','ON_ERROR_STOP=1','-qAt'],{cwd:root,input:fixture,stdio:['pipe','ignore','inherit']});
    sql('-f','scripts/goal-sync-db-preflight.sql');
    console.log('bootstrap: exact goal schema and ACL ready before PostgREST restart');
    process.exit(0);
}
assert.equal(process.argv.length,2);
assert.equal(sql('-c',"SELECT to_regclass('public.user_goals') IS NOT NULL"),'t');
const A='00000000-0000-4000-8000-000000000001', B='00000000-0000-4000-8000-000000000002', C='00000000-0000-4000-8000-000000000003', EXPIRED='00000000-0000-4000-8000-000000000004';
const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
const token=sub=>{const body=enc({alg:'HS256',typ:'JWT'})+'.'+enc({role:'authenticated',sub,exp:Math.floor(Date.now()/1000)+300});return body+'.'+createHmac('sha256',SECRET).update(body).digest('base64url')};
// The hosted failure returned no SQLSTATE immediately after the schema-cache reload. Avoid a stale cached connection
// and keep bounded, explicit transport diagnostics: only actual PostgREST 42501 refusals count.
const loopbackFetch=async (url,init={})=>{
    assert.equal(new URL(url).origin,BASE.origin);
    const headers=new Headers(init.headers);
    headers.set('Connection','close');
    const response=await fetch(url,{...init,headers,redirect:'error',signal:AbortSignal.timeout(10_000)});
    if (!response.ok) {
        const body=await response.clone().text();
        let code=null;
        try { code=JSON.parse(body)?.code??null; } catch { /* Non-JSON refusal is never an ACL proof. */ }
        console.log(`goal-sync HTTP ${init.method??'GET'} status=${response.status} sqlstate=${typeof code==='string'&&/^[A-Z0-9]{5,10}$/.test(code)?code:'absent'}`);
    }
    return response;
};
const client=sub=>new PostgrestClient(BASE.origin,{fetch:loopbackFetch,headers:sub?{Authorization:`Bearer ${token(sub)}`}:{}});
const get=(c,id)=>c.from('user_goals').select('*').eq('user_id',id).single();
const upsert=(c,id,weekly)=>c.from('user_goals').upsert({user_id:id,weekly_goal:weekly},{onConflict:'user_id'}).select().single();
async function good(p){const r=await p;assert.equal(r.error,null,JSON.stringify(r.error));return r.data}
async function denied(p){const r=await p;assert.equal(r.error?.code,'42501',`permission refusal must be exact (HTTP ${r.status}, error ${JSON.stringify(r.error)})`);assert.ok(r.status===401||r.status===403);assert.equal(r.data,null)}
async function invisible(p){const r=await p;assert.equal(r.error?.code,'PGRST116','owned row must be filtered; no returned data');assert.equal(r.data,null)}
// The baseline denial must be the expected ACL code, not a missing schema/table/cache or transport failure.
const initial=sql('-c','SELECT row_to_json(g) FROM public.user_goals g ORDER BY user_id');
let before;
for(let i=0;i<30;i++) {before=await get(client(A),A);if(before.error?.code==='42501')break;await new Promise(r=>setTimeout(r,500));}
assert.equal(before?.error?.code,'42501','baseline eligible owner read did not show the diagnosed ACL failure');
await denied(upsert(client(A),A,6));
assert.equal(sql('-c','SELECT row_to_json(g) FROM public.user_goals g ORDER BY user_id'),initial,'baseline denied request changed rows');
sql('-f','scripts/goal-sync-db-preflight.sql');
sql('-f',migration);
sql('-f','scripts/goal-sync-db-postflight.sql');
assert.equal(sql('-c','SELECT row_to_json(g) FROM public.user_goals g ORDER BY user_id'), initial,'grant rewrote historical rows');
let after;
for(let i=0;i<30;i++) {after=await get(client(A),A);if(!after.error)break;await new Promise(r=>setTimeout(r,500));}
assert.equal(after?.error,null,JSON.stringify(after?.error));assert.equal(after.data.clarity_goal,94);
assert.equal((await good(upsert(client(C),C,3))).weekly_goal,3);
assert.equal((await good(get(client(C),C))).weekly_goal,3);
assert.equal((await good(upsert(client(C),C,4))).weekly_goal,4);
assert.equal((await good(get(client(C),C))).weekly_goal,4);
assert.equal((await good(upsert(client(A),A,6))).weekly_goal,6);
assert.equal((await good(get(client(A),A))).clarity_goal,94);
await invisible(get(client(B),A)); await denied(upsert(client(B),A,9));
await invisible(get(client(EXPIRED),EXPIRED)); await denied(upsert(client(EXPIRED),EXPIRED,9));
await denied(get(client(null),A)); await denied(upsert(client(null),A,9));
await denied(client(A).from('user_goals').upsert({user_id:A,weekly_goal:7,clarity_goal:100},{onConflict:'user_id'}).select().single());
assert.equal((await good(get(client(A),A))).weekly_goal,6); assert.equal((await good(get(client(A),A))).clarity_goal,94);
assert.equal((await good(get(client(B),B))).weekly_goal,8);
const saved=sql('-c','SELECT row_to_json(g) FROM public.user_goals g ORDER BY user_id');
sql('-f','backend/supabase/rollbacks/20261224025117_goal_sync_weekly_column_grant_29.rollback.sql');
sql('-f','scripts/goal-sync-db-preflight.sql');
assert.equal(sql('-c','SELECT row_to_json(g) FROM public.user_goals g ORDER BY user_id'), saved,'inverse rewrote saved goals');
await denied(get(client(A),A)); await denied(upsert(client(A),A,7));
console.log('PASS real PostgREST: baseline ACL refusal; insert, conflict update, readback, owner/expired/anonymous refusal, no clarity write, exact distribution, unchanged historical rows, inverse.');
