// Load the repository handlers in memory. No Deno listener, environment,
// Supabase implementation, HTTP client, SDK downloads or provider credentials.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const base=fileURLToPath(new URL('../../../supabase/functions/',import.meta.url));
export const functionNames = fs.readdirSync(base).filter(f=>fs.existsSync(path.join(base,f,'index.ts')));
const blocked=[];
const trap = action => () => {
  blocked.push(action);
  throw Error('Unexpected external operation');
};
function register(name) {
  let callback;
  const load = file => {
    assert.ok(file.startsWith(base) && file.endsWith('.ts'));
    const source=fs.readFileSync(file,'utf8');
    const compiled=ts.transpileModule(source,{compilerOptions:{
      module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
    }});
    const out={};
    vm.runInNewContext(compiled.outputText,{
      exports:out,URL,Response,TextEncoder,TextDecoder,Headers,
      console:{error:()=>{},warn:()=>{}},
      Deno:{env:{get:()=>undefined},serve:fn=>{callback=fn;}},
      fetch:trap('fetch'),
      require:id=>{
        if (id==='npm:@supabase/supabase-js@2.110.8') return {createClient:trap('client')};
        if (!id.startsWith('.')) throw Error('Unexpected dependency '+id);
        return load(path.resolve(path.dirname(file),id));
      },
    },{timeout:1500});
    return out;
  };
  load(path.join(base,name,'index.ts'));
  assert.equal(typeof callback,'function');
  return callback;
}

export async function edgeChecks() {
  const statuses={};
  for (const [name,expected] of Object.entries({
    'email-dispatch':401,'push-dispatch':401,'square-webhook':500,
    'pandadoc-webhook':500,'revenuecat-webhook':500,
  })) {
    const app=register(name);
    const post=headers=>app(new Request('https://fixture.invalid/'+name,{method:'POST',body:'{}',headers}));
    const result=await post({});
    assert.equal(result.status,expected,name);
    statuses[name]=result.status;
    if (name==='email-dispatch') {
      const bounce=await post({'svix-signature':'invalid-fixture'});
      assert.equal(bounce.status,503);
      statuses['email-bounce']=bounce.status;
    }
  }
  assert.deepEqual(blocked,[]);
  console.log('Actual unconfigured handler branches, no SDK or fetch attempts',statuses);
}
