// In-process gateway core. No listener, network client, environment endpoint
// or built-in identity provider. A deployment without verified adapters is shut.
import policy from '../policy.cjs';

const authority = new URL(policy.origin).host;
const ready = new URL(policy.probe).pathname;
const routes = new Map([
  ['GET '+ready, 'ready'],
  ['POST /auth/v1/token?grant_type=password', 'password'],
  ['POST /auth/v1/token?grant_type=refresh_token', 'refresh'],
  ['GET /auth/v1/user', 'user'],
  ['POST /auth/v1/logout?scope=local', 'logoutLocal'],
  ['POST /rest/v1/rpc/current_org_id', 'currentOrg'],
  ['POST /rest/v1/rpc/current_org_role', 'currentRole'],
  ['POST /rest/v1/rpc/fetch_org_entitlements', 'entitlements'],
  ['POST /rest/v1/rpc/account_erasure_status', 'deletionStatus'],
]);
const allowedHeaders = new Set(['host','accept','accept-encoding','accept-language','cache-control',
  'connection','user-agent','content-length','content-type','apikey','authorization','x-client-info',
  'x-supabase-api-version','x-referralfit-samples','content-profile','accept-profile','pragma']);
const required = ['syntheticOnly','databaseChecked','networkDenied','dispatchDisabled','noCron',
  'noWebhooks','noExternalWorkers','authIsolated','restIsolated','tlsVerified'];

function response(status, body=null, marker=false) {
  const headers = { 'cache-control':'no-store', 'content-type':'application/json' };
  if (marker) headers['x-rf-lab']='synthetic-only-v1';
  return { status, headers, body: body===null ? '' : JSON.stringify(body) };
}
const deny = () => response(403);
const unavailable = () => response(503);

function classify(req) {
  const socket=req.socket;
  if (socket?.encrypted!==true || socket.localAddress!=='127.0.0.1' ||
      socket.localPort!==54321 || socket.remoteAddress!=='127.0.0.1') return;
  const action=routes.get(req.method+' '+req.url);
  if (!action || !Array.isArray(req.rawHeaders) || req.rawHeaders.length%2) return;
  const headers=Object.create(null);
  for(let i=0;i<req.rawHeaders.length;i+=2) {
    const key=req.rawHeaders[i].toLowerCase(), value=req.rawHeaders[i+1];
    if (!allowedHeaders.has(key) || key in headers || typeof value!=='string' ||
        /[\x00-\x1f\x7f]/.test(value)) return;
    headers[key]=value;
  }
  if (headers.host!==authority || (headers.connection && !/^(?:keep-alive|close)$/i.test(headers.connection))) return;
  for (const key of ['content-profile','accept-profile']) if (key in headers && headers[key]!=='public') return;
  const size=headers['content-length']??'0';
  if (!/^(0|[1-9][0-9]{0,3})$/.test(size) || Number(size)>4096 ||
      (req.method==='GET' && size!=='0')) return;
  if (action==='ready') {
    if ('apikey' in headers || 'authorization' in headers) return;
  } else {
    if (!headers.apikey || !/^Bearer [A-Za-z0-9._-]+$/.test(headers.authorization??'')) return;
    // Sessionless Auth calls may use only the public lab key as bearer.
    if (['password','refresh'].includes(action) && headers.authorization!=='Bearer '+headers.apikey) return;
    if (size!=='0' && !/^application\/json(?:;\s*charset=utf-8)?$/i.test(headers['content-type']??'')) return;
  }
  return {action, size:Number(size), key:headers.apikey, authorization:headers.authorization};
}

function parse(action, raw) {
  const data=raw ? JSON.parse(raw) : {};
  if (!data || Array.isArray(data) || typeof data!=='object') return;
  const fields=Object.keys(data).sort().join(',');
  if (action==='password') {
    if (fields!=='email,password' && fields!=='email,gotrue_meta_security,password') return;
    if (typeof data.email!=='string' || !/^[a-z0-9._+-]+@example[.]test$/i.test(data.email) ||
        typeof data.password!=='string' || !data.password) return;
    if ('gotrue_meta_security' in data && JSON.stringify(data.gotrue_meta_security)!=='{}') return;
    return {email:data.email,password:data.password};
  }
  if (action==='refresh') {
    if (fields!=='refresh_token' || typeof data.refresh_token!=='string' || !data.refresh_token) return;
    return {refresh_token:data.refresh_token};
  }
  if (action==='deletionStatus') {
    if (fields!=='p_expected_user' || typeof data.p_expected_user!=='string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.p_expected_user)) return;
    return {p_expected_user:data.p_expected_user};
  }
  return fields==='' ? {} : undefined;
}

// The adapter is trusted server-side code, never selected from a request.
// It MUST verify the local key, enforce real Auth/RLS and bind the operation
// to this generation atomically. Do not route a caller-supplied URL or path.
function current(snapshot) {
  return snapshot?.environment==='rf-local-lab' && typeof snapshot.generation==='string' &&
    snapshot.generation.length>0 && Number.isSafeInteger(snapshot.checkedAt) &&
    snapshot.checkedAt<=Date.now() && Date.now()-snapshot.checkedAt<3000 &&
    required.every(name=>snapshot[name]===true);
}

async function handle(req, adapter, signal) {
  const route=classify(req);
  if (!route) return deny();
  const chunks=[];
  let length=0;
  for await (const chunk of req) {
    length+=chunk.length;
    if (!Buffer.isBuffer(chunk) || length>route.size || signal.aborted) return deny();
    chunks.push(chunk);
  }
  if (length!==route.size || req.complete!==true) return deny();
  let payload;
  try {
    payload=parse(route.action,new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  } catch { return deny(); }
  if (!payload) return deny();
  if (signal.aborted || !adapter || typeof adapter.execute!=='function' ||
      typeof adapter.inspect!=='function' || typeof adapter.acceptsKey!=='function') return unavailable();
  const state=await adapter.inspect(signal);
  if (signal.aborted || !current(state)) return unavailable();
  if (route.action==='ready') return response(204,null,true);
  const generation=state.generation;
  if (await adapter.acceptsKey(route.key,generation,signal)!==true) return deny();
  if (signal.aborted || !current(state) || generation!==state.generation) return unavailable();
  const result=await adapter.execute({action:route.action,authorization:route.authorization,
    payload,generation},signal);
  if (signal.aborted || !result || result.generation!==generation || result.redirected!==false ||
      ![200,204,400,401,403,422].includes(result.status)) return unavailable();
  const after=await adapter.inspect(signal);
  if (signal.aborted || !current(after) || after.generation!==generation) return unavailable();
  // No upstream headers, cookies or location. Never reflect provider errors.
  if (result.status>=400 || result.status===204) return response(result.status);
  if (result.body===undefined) return unavailable();
  const answer=response(200,result.body);
  if (result.body===null) answer.body='null';
  return Buffer.byteLength(answer.body)<=65536 ? answer : unavailable();
}

export async function dispatch(req, adapter, connection) {
  const abort=new AbortController();
  let timer;
  const cancel=()=>abort.abort();
  req.once?.('aborted',cancel);
  connection?.once('close',cancel);
  try {
    if (req.aborted || connection?.destroyed) return deny();
    return await Promise.race([
      handle(req,adapter,abort.signal),
      new Promise(resolve=>{timer=setTimeout(()=>{abort.abort();resolve(unavailable());},2500);}),
    ]);
  } catch { return unavailable(); }
  finally {
    clearTimeout(timer);
    req.off?.('aborted',cancel);
    connection?.off('close',cancel);
    abort.abort();
  }
}

// Bind only in a separately authorized HTTPS harness. No default server.
export function handler(adapter) {
  return async (request,reply)=>{
    const answer=await dispatch(request,adapter,reply);
    if (reply.destroyed) return;
    reply.writeHead(answer.status,{...answer.headers,connection:'close'});
    reply.end(answer.body);
  };
}
