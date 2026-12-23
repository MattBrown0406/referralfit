// Execute the actual API and rendered controls with fictional IDs and no device or services.
import ts from 'typescript';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
function load(file, deps) {
  const js = ts.transpileModule(readFileSync('src/lib/' + file, 'utf8'), { fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
  const out = {};
  new Function('exports','require',js)(out,id=>{ assert.ok(Object.hasOwn(deps,id),id); return deps[id]; });
  return out;
}
let response;
const calls = [];
const api=load('content-safety.ts',{'./supabase':{supabase:{rpc: async(name,args)=>{
  calls.push([name,args]);
  return typeof response==='function' ? response(args) : response;
}}}});
const rows=Array.from({length:501},(_,i)=>({id:String(i)}));
response=args=>({data:args.p_ids.map(id=>({id,blocked:id==='500',blockable:true}))});
const page=await api.checkedContent(rows,null);
assert.deepEqual(calls.map(([,a])=>a.p_ids.length),[500,1]);
assert.equal(page.filter(row=>row.blocked).length,1);
for(response of [{error:{}},{data:[]},{data:[{id:'0',blocked:'false',blockable:true}]}])
  await assert.rejects(api.checkedContent([rows[0]],'test-case'));
const post={kind:'post',id:'record',caseId:'project',body:'Must never leave'};
const report={action:'report',concern:'user'};
for(response of [{error:{}},{data:{}},{data:{action:'report',ticket:''}},{data:{action:'block'}}])
  await assert.rejects(api.sendSafetyAction('me',post,report));
const ticket='12345678-1234-1234-1234-123456789abc';
response={data:{action:'report',ticket}};
assert.equal(await api.sendSafetyAction('me',post,report),ticket);
assert.deepEqual(calls.at(-1),['content_safety_action',{p_expected_user:'me',p_kind:'post',p_id:'record',p_case:'project',p_action:'report',p_concern:'user',p_feature:null}]);
let state=[],pos=0;
function element(type,props,...children) {
  return typeof type==='function'?type({...props,children}):{type,props,children:children.flat()};
}
const react={__esModule:true,default:{createElement:element,Fragment:'fragment'},createContext:()=>({Provider:'provider'}),useContext:()=>'me',
  useRef:value=>{const i=pos++;return state[i]??={current:value};},
  useState:value=>{const i=pos++;return [state[i]??value,n=>{state[i]=n;}];}};
const {SafetyMenu,SharingRules}=load('ContentSafety.tsx',{react,'react-native':{StyleSheet:{create:x=>x},View:'view',Text:'text',TouchableOpacity:'button',ScrollView:'scroll',SafeAreaView:'safe'},'./content-safety':api,'./privacy':{}});
function render(fn,props) { pos=0; return fn(props); }
function find(el,label) {
  if(el?.type==='button' && el.children[0].children[0]===label) return el.props.onPress;
  for(const child of el?.children||[]){const f=find(child,label);if(f)return f;}
}
const gate=user=>render(SharingRules,{user,children:'workspace'});
assert.equal(gate('me').type,'safe');
find(gate('me'),'I agree to the sharing rules')();
assert.equal(gate('me').type,'provider');
assert.equal(gate('other').type,'safe');
const tick=()=>new Promise(done=>setImmediate(done));
for(const target of [post,{kind:'listing',id:'program'},{kind:'ai'}]){
  state=[]; let blocked=false;
  const menu=()=>render(SafetyMenu,{target,onBlock:target.kind==='ai'?undefined:b=>{blocked=b;}});
  find(menu(),target.kind==='ai'?'Report AI output':'Report or block')();
  if(target.kind==='ai') find(menu(),'Assessment')();
  response={data:{action:'report',ticket}};
  const submit=find(menu(),target.kind==='ai'?'Report harmful or unsafe material':'Report user');
  const n=calls.length;
  submit(); submit(); await tick();
  assert.equal(calls.length,n+1);
  assert.ok(JSON.stringify(menu()).includes(ticket));
  if(target.kind==='ai') {
    assert.equal(calls.at(-1)[1].p_feature,'assessment');
    assert.equal(find(menu(),'Report user'),undefined);
  } else {
    const label=target.kind==='post'?'Block user':'Block listing';
    response={error:{}};
    find(menu(),label)();await tick();assert.equal(blocked,false);
    response={data:{action:'block'}};
    find(menu(),label)();await tick();assert.equal(blocked,true);
  }
}
console.log('Passed sharing gate, account switch, 501 flags, invalid reads, minimal reports, receipts, duplicate taps, failed and successful blocks, AI controls.');
