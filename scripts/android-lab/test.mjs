// Offline only. No actual HTTP, Expo evaluation, native generation or sign-in.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import blocked from './blocked.cjs';
import guard from './android-guard.cjs';
import policy from './policy.cjs';
import { sources, stage, verify } from './prepare.mjs';

const root = fileURLToPath(new URL('../../',import.meta.url));
const read = f => fs.readFileSync(path.join(root,f),'utf8');
const files = sources();
const lab = f => files.get(f).toString();
const { origin } = policy;
// Nonfunctional schema sentinel. Never sent to a server.
const sentinel = 'sb_publishable_FICTIONAL_FORMAT_TEST_ONLY';
const fixture = { EXPO_NO_DOTENV:'1', EXPO_OFFLINE:'1', EXPO_NO_TELEMETRY:'1',
  EXPO_PUBLIC_RF_LAB_URL:origin, EXPO_PUBLIC_RF_LAB_KEY:sentinel };
const badUrls = [undefined, null, '', 'http://127.0.0.1:54321','https://localhost:54321',
  'https://project.supabase.co','https://portal.referralfit.com','https://127.0.0.1:443',
  'https://user@127.0.0.1:54321', origin+'/', origin+'@example.test', origin+'?x', origin+'#x',
  origin+' ', origin+'\n', origin+'/rest/v1', 'https://127.0.0.1.example.test:54321'];
for (const url of badUrls) assert.throws(()=>policy.settings(url,sentinel));
for (const key of [undefined, '', 'secret', 'sb_secret_FICTIONAL_FORMAT_TEST_ONLY', sentinel+' ', 'eyJ.invalid.test',
  'sb_publishable_szOYQ5hb_REJECT_RELEASE_PREFIX']) assert.throws(()=>policy.settings(origin,key));
for (const conflict of [{EAS_BUILD:'true'},{EAS_BUILD_PROFILE:'preview'}, {EXPO_NO_DOTENV:'0'},
  {EXPO_PUBLIC_SUPABASE_URL:origin},{EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY:sentinel},{EXPO_OFFLINE:undefined}])
  assert.throws(()=>policy.checkEnvironment({...fixture,...conflict}));
assert.equal(policy.checkEnvironment(fixture).url,origin);
console.log('Endpoint, key format and environment rejection passed');

function execute(code, env, imports, extras={}) {
  const context = { process:{ env }, require: name => {
    assert.ok(Object.hasOwn(imports,name),'unexpected import: '+name);
    return imports[name];
  }, module:{exports:{}}, exports:{}, Headers, Request, Response, AbortController, setTimeout, clearTimeout, URL, ...extras };
  vm.runInNewContext(code,context,{timeout:1500});
  return context;
}
const guardImports = {'./policy.cjs':policy,'react-native':{Platform:{OS:'android'}}};
const calls=[];
const probes=[];
const marker={status:204, url:policy.probe,headers:new Headers({'x-rf-lab':'synthetic-only-v1'})};
const fake = async (input,init)=>{
  if (input===policy.probe) {
    probes.push(init);
    return marker;
  }
  calls.push({input,init});
  return {status:200,url:typeof input==='string'?input:input.url};
};
const boot = (env,dev=false,os='android')=>execute(lab('boot.js'),env,
  {...guardImports,'react-native':{Platform:{OS:os}}},{__DEV__:dev,fetch:fake});
assert.throws(()=>boot({}));
assert.throws(()=>boot(fixture,true));
assert.throws(()=>boot(fixture,false,'ios'));
assert.throws(()=>boot(fixture,false,'web'));
assert.throws(()=>boot({...fixture,EXPO_PUBLIC_RF_LAB_URL:'https://remote.test'}));
const app = boot(fixture);
for (const url of [
  ...badUrls.map(x=>String(x)+'/auth/v1/user'),origin+'/auth/v1/user#fragment',
  'https://example.test/rest/v1/cases','https://api.fieldy.ai/mcp','https://mcp.plaud.ai/mcp',
  'https://npiregistry.cms.hhs.gov/api/','https://exp.host/--/api/v2/push/send',
  'https://u.expo.dev/example',origin+'/rest/v1/../auth/v1/user',origin+'/rest/v1/rpc%2Ffoo',
  origin+'/rest/v1/cases\\test',origin+'/rest/v1//cases',origin+'/rest/v1/rpc/foo/../foo',
  origin+'/auth/v1/signup',origin+'/auth/v1/recover',origin+'/auth/v1/authorize',
  origin+'/storage/v1/object/case-documents/a',origin+'/realtime/v1/websocket',
  ...['ai-assist','kipu','draft-follow-up','intake','practice-calendar','day-review','email-dispatch',
    'push-dispatch','pandadoc-webhook','square-webhook','family-assessment-upload','revenuecat-webhook']
    .map(f=>origin+'/functions/v1/'+f)]) {
  await assert.rejects(app.fetch(url));
}
await assert.rejects(app.fetch(origin+'/auth/v1/token?grant_type=password&redirect_to=other',{method:'POST'}));
await assert.rejects(app.fetch(origin+'/rest/v1/cases',{method:'TRACE'}));
assert.equal(calls.length,0);
assert.equal(probes.length,0);
for(const bad of [{}, {...marker,status:200}, {...marker,headers:new Headers()},
  {...marker,redirected:true}, {...marker,url:'https://example.test'}]) {
  const seen=[];
  const attempt=policy.transport(async (url,opts)=>{seen.push([url,opts]);return bad;});
  await assert.rejects(attempt(origin+'/auth/v1/token?grant_type=password',{
    method:'POST',body:'fictional', headers:{apikey:'fictional'},
  }));
  assert.equal(seen.length,1);
  assert.equal(seen[0][0],policy.probe);
  assert.equal(seen[0][1].credentials,'omit');
  assert.equal(seen[0][1].body,undefined);
  assert.deepEqual(Object.keys(seen[0][1].headers),['Cache-Control']);
}
for (const [url,method] of [['/auth/v1/token?grant_type=password','POST'],['/auth/v1/token?grant_type=refresh_token','POST'],
  ['/auth/v1/logout?scope=local','POST'],['/auth/v1/user','GET'],['/rest/v1/cases?select=id','GET'],
  ['/rest/v1/rpc/request_account_erasure','POST'],['/rest/v1/rpc/account_erasure_status','POST']]) {
  await app.fetch(origin+url,{method});
  assert.equal(calls.at(-1).init.redirect,'error');
}
assert.equal(probes.length,7);
for(const reply of [{status:302},{status:200,redirected:true},{status:200,url:'https://remote.test'}])
  await assert.rejects(policy.transport(async url=>url===policy.probe?marker:reply)(origin+'/auth/v1/user'));
console.log('Fake transport and embedded Android startup checks passed');

let client;
const compiled=ts.transpileModule(lab('src/lib/supabase.ts'),{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText;
const init = env=>execute(compiled, env, {
  '@supabase/supabase-js':{createClient:(url,key,options)=>{ client={url,key,options}; }},
  '../../policy.cjs':policy,'../../boot.js':app.module.exports,'expo-secure-store':{},'react-native':{Platform:{OS:'android'}},
},{fetch:fake});
assert.throws(()=>init({EXPO_PUBLIC_SUPABASE_URL:origin,EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY:sentinel}));
assert.equal(client,undefined);
init(fixture);
assert.equal(client.url,origin);
assert.equal(client.key,sentinel);
assert.equal(client.options.auth.storageKey,'rf-local-lab-session');
assert.equal(client.options.auth.detectSessionInUrl,false);
const send=client.options.global.fetch;
await assert.rejects(send('https://remote.test/auth/v1/user'));
await assert.rejects(send(origin+'/functions/v1/kipu',{method:'POST'}));
await send(origin+'/rest/v1/rpc/account_erasure_status',{method:'POST'});
assert.equal(calls.length,8);
assert.equal(probes.length,8);
assert.ok(lab('src/lib/LoginScreen.tsx').includes('supabase.auth.signInWithPassword'));
assert.ok(lab('src/lib/LoginScreen.tsx').includes('fictional @example.test'));
assert.doesNotMatch(lab('src/lib/fieldy.ts'),/clientId: '[^']+'/);
assert.equal(lab('src/lib/account.ts'),read('src/lib/account.ts'));
assert.equal(lab('src/lib/auth-session.ts'),read('src/lib/auth-session.ts'));
const loginSource=lab('src/lib/LoginScreen.tsx');
const handler=loginSource.slice(loginSource.indexOf('async function signIn()'),loginSource.indexOf('async function signUp()'));
const attempts=[];
for(const email of ['person@example.org','person@example.test.invalid','fictional@example.test']) {
  let entered=false;
  const signIn=vm.runInNewContext('('+handler.trim()+')',{
    email,busy:false,password:'dummy',setBusy:()=>{},setError:()=>{},normalizeEmail:s=>s,
    onSignedIn:()=>{entered=true;},friendlyAuthError:()=> 'Denied',
    supabase:{auth:{signInWithPassword:async input=>{
      attempts.push(input.email);
      return {error:{message:'Denied'}};
    }}},
  });
  await signIn();
  assert.equal(entered,false);
}
assert.deepEqual(attempts,['fictional@example.test']);
console.log('Actual staged Supabase initializer passed with injected SDK and fetch spies');

for(const f of [blocked.Linking.openURL, blocked.WebBrowser.openAuthSessionAsync,
  blocked.Notifications.getExpoPushTokenAsync,blocked.Notifications.scheduleNotificationAsync]) await assert.rejects(f());
assert.equal((await blocked.Share.share()).action,blocked.Share.dismissedAction);
assert.equal(await blocked.Clipboard.setStringAsync('fictional'),false);
assert.equal((await blocked.ImagePicker.launchImageLibraryAsync()).canceled,true);
assert.equal(await blocked.Linking.getInitialURL(),null);
const config = env=>execute(lab('app.config.js'),env,guardImports).module.exports();
assert.throws(()=>config({}));
assert.throws(()=>config({...fixture,EAS_BUILD_PROFILE:'production'}));
const isolated=config(fixture);
assert.equal(isolated.android.package,'invalid.referralfit.lab');
assert.equal(isolated.android.allowBackup,false);
assert.deepEqual([...isolated.platforms],['android']);
assert.equal(isolated.updates.enabled,false);
assert.ok(!isolated.updates.url && !isolated.extra && !isolated.owner);
assert.ok(isolated.plugins.includes('./android-guard.cjs'));
const exclusions=JSON.parse(lab('package.json')).expo.autolinking.android.exclude;
for(const name of ['expo-updates','expo-dev-client','expo-notifications','expo-web-browser','expo-sms','expo-mail-composer'])
  assert.ok(exclusions.includes(name));
const template=execFileSync('tar',['-xzOf',path.join(root,'node_modules/expo/template.tgz'),
  'package/android/app/src/main/java/com/helloworld/MainApplication.kt'],{encoding:'utf8',timeout:5000});
assert.throws(()=>guard.install(template));
const result=guard.install(template.replace('package com.helloworld','package '+policy.applicationId));
assert.throws(()=>guard.install(result));
assert.ok(result.indexOf('setOkHttpClientFactory')<result.indexOf('loadReactNative(this)'));
for(const item of ['.followRedirects(false)','.followSslRedirects(false)','Proxy.NO_PROXY',
  'FLAG_TEST_ONLY','!BuildConfig.DEBUG',origin+'/']) assert.ok(result.includes(item));
assert.equal(guard.manifest({manifest:{application:[{$:{}}]}}).manifest.application[0].$['android:testOnly'],'true');
console.log('Disabled native adapters, test-only configuration and uncompiled Kotlin template checks passed');

const release = JSON.parse(read('app.json')).expo;
assert.ok(release.updates.url.startsWith('https://u.expo.dev/'));
assert.equal(JSON.parse(read('package.json')).main,'index.ts');
assert.equal(JSON.parse(read('eas.json')).build.preview.channel,'preview');
assert.ok(lab('index.ts').startsWith("import './boot';"));
assert.ok(!files.has('eas.json')&&!files.has('app.json'));
for(const [file,data] of files) {
  if (!/\.tsx?$/.test(file)) continue;
  const text=data.toString();
  assert.doesNotMatch(text,/matt@freedominterventions\.com|\.supabase\.co|referralfit\.com|com\.mattbrown\.referralfit|EXPO_PUBLIC_SUPABASE|\.channel\(|sb_publishable_|source=\{\{ uri:/,file);
  assert.doesNotMatch(text,/from '(expo-web-browser|expo-clipboard|expo-image-picker|expo-notifications)'/,file);
  assert.doesNotMatch(read(file),/rf-local-lab|RF_LAB_|android-lab|invalid\.referralfit\.lab/,file);
}
const dir=stage(files);
const saved=process.env;
try {
  process.env={...fixture};
  verify(dir);
  fs.writeFileSync(path.join(dir,'.env'),'synthetic');
  assert.throws(()=>verify(dir),/Unexpected/);
  fs.unlinkSync(path.join(dir,'.env'));
  fs.appendFileSync(path.join(dir,'index.ts'),'// modified');
  assert.throws(()=>verify(dir),/Unexpected/);
} finally {
  process.env=saved;
  fs.rmSync(dir,{recursive:true,force:true});
}
console.log('Release separation, staged tree integrity and cleanup passed');
