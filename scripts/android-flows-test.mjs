// Real client functions. No device, storage, network or user sessions.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const require = createRequire(import.meta.url);
function load(name, deps) {
  const fileName = 'src/lib/'+name+'.ts';
  const result = ts.transpileModule(readFileSync(fileName,'utf8'), {
    fileName, reportDiagnostics:true,
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  });
  assert.equal(result.diagnostics.length,0);
  const out = {};
  new Function('exports','require',result.outputText)(out, id=>{
    assert.ok(Object.hasOwn(deps,id),id);
    return deps[id];
  });
  return out;
}
{
  const drafts=[], errors=[];
  let noMail=false;
  const email=load('deletion-email',{'react-native':{
    Alert:{alert:(...args)=>errors.push(args)},
    Linking:{openURL:async url=>{if(noMail) throw Error('no app'); drafts.push(url);}},
  }});
  await email.draftDeletionRequest();
  const draft=new URL(drafts[0]);
  assert.equal(draft.protocol,'mailto:');
  assert.equal(draft.pathname,'matt@freedominterventions.com');
  assert.deepEqual([...draft.searchParams.keys()],['subject','body']);
  assert.match(draft.searchParams.get('body'),/delete my ReferralFit account and associated data/);
  noMail=true;
  await email.draftDeletionRequest();
  assert.equal(errors.length,1);
  assert.match(errors[0][1],/No request was sent.*matt@freedominterventions.com/);
  noMail=false;
  let response;
  const calls = [];
  const api = load('account', {'./supabase':{supabase:{rpc:async(name,args)=>{
    calls.push([name,args]);
    return response;
  }}}});
  for (const status of ['pending','reviewing','action_required','blocked']) {
    response = {data:{status,requested_at:'2026-12-01T00:00:00Z'}};
    const scope = {userId:'subject',orgId:status==='action_required'?null:'org',soleOwner:status==='pending'};
    const receipt = await api.requestAccountDeletion(scope);
    assert.deepEqual(calls.at(-1),['request_account_erasure',{
      p_expected_user:'subject',p_expected_org:scope.orgId,p_sole_owner:scope.soleOwner,
    }]);
    assert.match(receipt,/Deletion is not complete/);
    assert.equal(await api.accountDeletionStatus('subject'),receipt);
    assert.deepEqual(calls.at(-1),['account_erasure_status',{p_expected_user:'subject'}]);
  }
  for (const data of [null,{}, {status:'completed',requested_at:'2026-12-01'}, {status:'pending',requested_at:'invalid'}]) {
    response={data};
    await assert.rejects(api.requestAccountDeletion({userId:'subject',orgId:null,soleOwner:false}));
  }
  for(const code of ['PGRST202','42883']){
    response={error:{code}};
    await assert.rejects(api.requestAccountDeletion({userId:'subject',orgId:null,soleOwner:false}),/unavailable.*Email a deletion request/);
  }
  response={error:{message:'offline'}};
  await assert.rejects(api.accountDeletionStatus('subject'));
  response={data:null};
  assert.match(await api.accountDeletionStatus('subject'),/No open request/);
  // Exercise the real shared screen handlers with mock native alerts.
  const source=readFileSync('src/lib/WorkspaceScreen.tsx','utf8');
  const handlers=source.slice(source.indexOf('  function confirmDeleteAccount()'),source.indexOf('  function saveName()'));
  const js=ts.transpileModule(handlers,{fileName:'card.tsx',compilerOptions:{
    target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,
  }}).outputText;
  for (const mode of ['sole','owner','member','loading','failed','missing']) {
    const alerts=[],cleanup=[];
    const ctx={
      workspace:mode==='missing'?null:{orgId:'practice'},loadError:mode==='failed',loading:mode==='loading',
      soloOwner:mode==='sole',isOwner:mode==='sole'||mode==='owner',userId:'subject',busy:false,
      Alert:{alert:(...args)=>alerts.push(args)},run:fn=>fn(),...api,
      removeAnthropicKey:async id=>cleanup.push('key:'+id),forgetRecorders:async id=>cleanup.push('recorders:'+id),
      styles:{},View:'view',Text:'text',TouchableOpacity:'button',openDeletionHelp:()=>{},...email,
      React:{createElement:(type,props,...children)=>({type,props,children})},
    };
    const card=new Function(...Object.keys(ctx),js+';return deletionCard()')(...Object.values(ctx));
    const buttons=card.children.filter(child=>child.type==='button');
    const request=buttons.find(btn=>btn.props.accessibilityLabel==='Delete account');
    const status=buttons.find(btn=>btn.children[0].children[0]==='Check deletion status');
    const before=calls.length;
    await buttons.find(btn=>btn.children[0].children[0]==='Email a deletion request').props.onPress();
    assert.equal(drafts.at(-1),drafts[0]);
    assert.equal(calls.length,before);
    assert.deepEqual(cleanup,[]);
    request.props.onPress();
    assert.equal(alerts[0][2][0].style,'cancel');
    alerts[0][2][1].onPress();
    assert.equal(alerts[1][2][0].style,'cancel');
    assert.equal(calls.length,before);
    response={error:{message:'offline'}};
    await assert.rejects(alerts[1][2][1].onPress());
    assert.deepEqual(cleanup,[]);
    response={data:{status:'pending',requested_at:'2026-12-01T00:00:00Z'}};
    await alerts[1][2][1].onPress();
    assert.deepEqual(calls.at(-1)[1],{p_expected_user:'subject',
      p_expected_org:['loading','failed','missing'].includes(mode)?null:'practice',p_sole_owner:mode==='sole'});
    assert.deepEqual(cleanup,['key:subject','recorders:subject']);
    await status.props.onPress();
    assert.match(alerts.at(-1)[1],/not complete/);
  }
  console.log('Shared request/status contract and six settings states passed (mock UI)');
}
{
  // No permission, Firebase, authentication or database activity at either entry point.
  const push=load('push',{
    'react-native':{Platform:{OS:'android'}}, 'expo-notifications':{},
    '@react-native-async-storage/async-storage':{}, './auth-session':{}, './errors':{},
    './supabase':{supabase:{auth:{}}}, './notifications':{},
  });
  for(const register of [push.enablePush,push.registerThisDevice]){
    const result=await register('fictional');
    assert.equal(result.ok,false);
    assert.match(result.reason,/unavailable in this Android version/);
  }
  console.log('Android remote registration gated before OS permission or token calls');
}
const rules=load('conversation-import',{'./share-intake':load('share-intake',{}),fflate:require('fflate')});
for(const os of ['android','ios','web']) {
  let options, size=13;
  const cacheDirectory='file:///data/cache/';
  const deleted=[];
  const picker={getDocumentAsync:async opts=>{
    options=opts;
    return {assets:Array.from({length:5},(_,i)=>({uri:cacheDirectory+'DocumentPicker/'+i+'.txt',name:'file.txt'}))};
  }};
  const deps={'react-native':{Platform:{OS:os}},expo:{requireOptionalNativeModule:()=>true},
    'expo-document-picker':picker,'./conversation-import':rules,'./cases':{},
    'expo-file-system/legacy':{cacheDirectory,getInfoAsync:async()=>({exists:true,size,isDirectory:false}),
      readAsStringAsync:async()=>'Example notes',deleteAsync:async uri=>deleted.push(uri)}};
  const files=load('conversation-file',deps);
  assert.equal(files.filePickingSupported,true);
  if(os==='web'){assert.equal(await files.pickConversationFile(),null);continue;}
  const picked=await files.pickConversationFile();
  assert.equal(picked.length,5);
  assert.ok(options.multiple&&options.copyToCacheDirectory);
  if(os==='ios'){assert.equal(options.type,'*/*');continue;}
  assert.ok(options.type.includes('text/*') && !options.type.some(type=>type.startsWith('audio')));
  for(const file of picked){
    assert.equal(await files.readTranscriptFile(file,files.kindOf(file)),'Example notes');
    await files.discardFile(file);
  }
  size=4*1024*1024;
  await assert.rejects(files.readTranscriptFile(picked[0],'text'));
  for(const uri of ['content://provider/private','file:///sdcard/download.txt',cacheDirectory+'DocumentPicker/../other']) {
    await files.discardCopy(uri);
    await assert.rejects(files.readTranscriptFile({...picked[0],uri},'text'));
  }
  assert.deepEqual(deleted,picked.map(file=>file.uri));
  deps.expo.requireOptionalNativeModule=()=>false;
  assert.equal(load('conversation-file',deps).filePickingSupported,false);
}
console.log('Picker tests passed for Android, iOS options and browser without DOM');
let opened;
const actions=load('phone-actions',{'react-native':{Platform:{OS:'android'}, Linking:{
  canOpenURL:async()=>false,openURL:async url=>{opened=url;throw Error('no handler');}
}}});
assert.equal(await actions.openCallOrText('call','555-0100','Fixture'),'failed');
assert.equal(opened,'tel:5550100');
console.log('Android intent launch and missing-handler result passed');
