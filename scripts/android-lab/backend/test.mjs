import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.PGHOST;
assert.ok(/^\/tmp\/rf-isolated-[a-z0-9_]+$/.test(dir));
assert.equal(fs.realpathSync(dir), process.cwd());
assert.equal(process.env.PGDATABASE,'rf_lab_fixture');
assert.equal(process.env.PGPORT,'54515');
assert.equal(fs.statSync(dir).mode & 0o077,0);
function sealed() {
  return execFileSync('psql',['-XqAtw','-v','ON_ERROR_STOP=1','-c','SELECT rf_lab.assert_closed()'],
    {timeout:3000,encoding:'utf8',stdio:'pipe'}).trim()==='t';
}
assert.equal(sealed(),true);

// HTTP integration uses only a private Unix socket. The real Node handler
// must refuse plaintext even if the request supplies the expected Host.
import http from 'node:http';
import {once} from 'node:events';
import {Readable} from 'node:stream';
import policy from '../policy.cjs';
import {dispatch, handler} from './gateway.mjs';
import {edgeChecks,functionNames} from './edge-test.mjs';

await edgeChecks();
const probe='/_rf_lab/v1/ready', authority='127.0.0.1:54321';
const endpoint='/rest/v1/rpc/current_org_id';
const fakeSocket={encrypted:true,localAddress:'127.0.0.1',localPort:54321,remoteAddress:'127.0.0.1'};
const socketPath=path.join(dir,'fixture.sock');
const server=http.createServer(handler());
try {
  server.listen(socketPath);
  await once(server,'listening');
  assert.equal(server.address(),socketPath);
  const res=await new Promise((resolve,reject)=>{
    http.get({socketPath,path:probe,headers:{host:authority},agent:false},resolve).on('error',reject);
  });
  res.resume();
  assert.equal(res.statusCode,403);
  assert.equal(res.headers['x-rf-lab'],undefined);
} finally {
  await new Promise(resolve=>server.close(resolve));
}
assert.ok(!fs.existsSync(socketPath));

// Positive TLS and egress facts are simulated ONLY in these in-memory
// requests. The database check actually queries the isolated cluster.
const snapshot=()=>({
  environment:'rf-local-lab',generation:'fictional',checkedAt:Date.now(),
  syntheticOnly:true,databaseChecked:sealed(),networkDenied:true,dispatchDisabled:true,
  noCron:true,noWebhooks:true,noExternalWorkers:true,authIsolated:true,restIsolated:true,tlsVerified:true,
});
let calls=0;
const mock={
  inspect:snapshot, acceptsKey:k=>k==='not-a-key',
  execute:async ({action,generation})=>{
    ++calls;
    if (action!=='currentOrg') return {status:401,generation,redirected:false,body:'untrusted error'};
    return {status:200,generation,redirected:false,body:null};
  },
};
function request(url, {method='GET',body='',host=authority,socket=fakeSocket,headers=[],complete=true}={}) {
  const req=Readable.from([Buffer.from(body)]);
  req.socket=socket;
  req.url=url;
  req.method=method;
  req.rawHeaders=['Host',host,'Content-Length',String(Buffer.byteLength(body)),...headers];
  req.complete=complete;
  return req;
}
const post={method:'POST',body:'{}',headers:['Content-Type','application/json','apikey','not-a-key',
  'Authorization','Bearer nonfunctional-fixture']};
async function refused(req,adapter=mock) {
  const before=calls;
  const result=await dispatch(req,adapter);
  assert.ok([403,503].includes(result.status),req.url+' returned '+result.status);
  assert.equal(result.headers['x-rf-lab'],undefined);
  assert.equal(result.body,'');
  assert.equal(calls,before);
}
assert.equal((await dispatch(request(probe))).status,503);
await refused(request(endpoint,post),{});
await refused(request(probe),{inspect:snapshot});
await refused(request(probe),{...mock,inspect:()=>{throw Error('offline');}});
for(const item of ['syntheticOnly','databaseChecked','networkDenied','dispatchDisabled','noCron',
  'noWebhooks','noExternalWorkers','authIsolated','restIsolated','tlsVerified']) {
  const fail={...mock,inspect:()=>({...snapshot(),[item]:false})};
  await refused(request(probe),fail);
  await refused(request(endpoint,post),fail);
}
for(const change of [{generation:''},{environment:'unknown'},{checkedAt:0},{checkedAt:Date.now()+60000}])
  await refused(request(probe),{...mock,inspect:()=>({...snapshot(),...change})});
for(const change of [{localAddress:'0.0.0.0'},{remoteAddress:'192.0.2.5'},{encrypted:false},{localPort:55421}])
  await refused(request(probe,{socket:{...fakeSocket,...change}}));
for(const headers of [['Host',authority],['X-Forwarded-Host',authority],['Authorization','invalid'],
  ['apikey','invalid'],['cookie','no'],['Transfer-Encoding','chunked'],['upgrade','websocket']])
  await refused(request(probe,{headers}));
await refused(request(probe,{host:'localhost:54321'}));
await refused(request(probe,{complete:false}));
for (const name of functionNames) {
  await refused(request('/functions/v1/'+name,post));
  await refused(request('/'+name,post));
}
for(const name of ['push_dispatch_tick','email_dispatch_tick','email_outbox_claim','push_outbox_claim',
  'claim_visit_mail','visit_mail_sent','apply_revenuecat_grant_event','notify_daily_summaries',
  'register_push_token','request_account_erasure','delete_own_account','program_email_bounced'])
  await refused(request('/rest/v1/rpc/'+name,post));
for(const url of [probe+'?redirect=1','https://fixture.invalid'+probe,'/rest/v1/global_partners',
  '/rest/v1/cases','/rest/v1/integration_webhook_events',endpoint+'?extra=1','/auth/v1/signup',
  '/auth/v1/recover','/storage/v1/object/doc','/realtime/v1/websocket','/auth/v1/authorize'])
  await refused(request(url,post));
for(const body of ['{','[]','{"p_user":"other"}','{"redirect_to":"https://disabled.invalid"}',' '.repeat(4097)])
  await refused(request(endpoint,{...post,body}));
await refused(request(endpoint,{...post,headers:[...post.headers,'content-profile','other']}));
await refused(request(endpoint,{...post,headers:[...post.headers,'apikey','duplicate']}));
await refused(request(endpoint,post),{...mock,acceptsKey:()=>false});
const token='/auth/v1/token?grant_type=password';
const login={method:'POST',body:'{"email":"demo@example.test","password":"fictional"}',
  headers:['Content-Type','application/json','apikey','not-a-key','Authorization','Bearer not-a-key']};
await refused(request(token,{...post,body:login.body}));
await refused(request(token,{...login,body:'{"email":"unknown@example.org","password":"fictional"}'}));
const denied=await dispatch(request(token,login),mock);
assert.equal(denied.status,401);
assert.equal(denied.body,'');
assert.equal(calls,1);

// Exercise the actual staged client transport against the server core.
// No network, credentials or working session. The only positive result is
// JSON null from the fake org lookup, not a successful sign-in.
let probes=0;
const fetchStub=async (url,init)=>{
  const target=new URL(url);
  const isProbe=target.pathname===probe;
  if (isProbe) {
    probes++;
    assert.equal(init.credentials,'omit');
    assert.equal(init.body,undefined);
    assert.equal(new Headers(init.headers).has('authorization'),false);
  }
  const result=await dispatch(request(target.pathname+target.search,{
    headers:Array.from(new Headers(init.headers).entries()).flat(),method:init.method,body:init.body,
  }),mock);
  return {url,status:result.status,headers:new Headers(result.headers),body:result.body,redirected:false};
};
const output=await policy.transport(fetchStub)(policy.origin+endpoint,{
  ...post,headers:{'content-type':'application/json',apikey:'not-a-key',authorization:'Bearer nonfunctional-fixture'},
});
assert.equal(output.body,'null');
assert.equal(output.status,200);
assert.equal(probes,1);
assert.equal(calls,2);
for(const reply of [{status:302},{redirected:true},{generation:'stale'},{status:200,body:'x'.repeat(66000)}]) {
  await refused(request(endpoint,post),{...mock,execute:async()=>({
    generation:'fictional',status:200,redirected:false,body:{},...reply,
  })});
}
let generation=0;
await refused(request(endpoint,post),{...mock,inspect:()=>({...snapshot(),generation:String(++generation)}),
  execute:async({generation})=>({status:200,generation,redirected:false,body:{}})});
await refused(request(endpoint,post),{...mock,execute:()=>{throw Error('injected failure');}});
await refused(request(probe),{...mock,inspect:()=>new Promise(()=>{})});
// Change the committed fictional sentinel from a second PostgreSQL session
// between first check and reply. No provider is called or user row changed.
function drift(on) {
  const name=on?'Changed fixture':'Fictional isolated listing';
  const sql="UPDATE public.global_partners SET name='"+name+"' WHERE current_database()='rf_lab_fixture' "+
    "AND current_setting('rf_lab.purpose',true)='empty-fixture-only' AND inet_server_addr() IS NULL "+
    "AND id='aaaaaaaa-0000-4000-8000-000000000001' RETURNING name";
  assert.equal(execFileSync('psql',['-XqAtw','-v','ON_ERROR_STOP=1','-c',sql],
    {timeout:3000,encoding:'utf8'}).trim(),name);
}
try {
  await refused(request(endpoint,post),{...mock,execute:async({generation})=>{
    drift(true);
    return {status:200,generation,redirected:false,body:{discard:true}};
  }});
  assert.throws(sealed,/Lab database drift/);
  await refused(request(probe));
  await refused(request(endpoint,post));
} finally {
  drift(false);
}
assert.ok(sealed());
console.log('Private socket closed. In-memory gateway, client probe, server drift, timeout and denial tests passed for',
  functionNames.length,'function routes');
