// Offline regression checks using a synthetic practice. No network or real patient data.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { PGlite } = require('@electric-sql/pglite');
const ts = require('typescript');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const cache = {};
function load(name) {
  if (cache[name]) return cache[name];
  const exports = (cache[name] = {});
  const js = ts.transpileModule(read('src/lib/' + name + '.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('exports', 'require', js)(exports, (file) => load(file.slice(2)));
  return exports;
}
const { questions, profile, dueDay } = load('intervention');
assert.equal(questions.length, 11);
const schema = load('assessment-schema');
assert.equal(read('src/lib/assessment-schema.ts'), read('portal/src/assessment-schema.ts'));
const fields = schema.SECTIONS.flatMap((s) => s.fields);
const { reviewFacts } = load('assessment-review');
for (const [id] of questions) {
  const matches = fields.filter((f) => f.id === id);
  assert.equal(matches.length, 1);
  assert.ok(!matches[0].showIf && !matches[0].required);
  assert.ok(
    reviewFacts({ [id]: 'repeated', willingnessToChange: '9' }).some((v) => v.includes(matches[0].label)),
    id,
  );
  assert.ok(
    !reviewFacts({ [id]: 'private-raw' })
      .join(' ')
      .includes('private-raw'),
  );
}
assert.equal(profile({ limitTrust: 'repeated', willingness: 10 }).priority, 'credibility');
assert.equal(profile({ limitTrust: 'once', limitKept: 'once' }).priority, 'credibility');
assert.equal(profile({ limitKept: 'repeated', limitFear: 'once' }).priority, 'safety');
assert.equal(profile({ limitSplit: 'repeated' }).priority, 'alignment');
assert.equal(profile({ limitTrust: 'na', limitKept: 'skip', limitFear: 'unsure' }).priority, 'unknown');
assert.equal(dueDay('2026-01-01', Date.parse('2027-01-01')), 365);
const db = new PGlite();
try {
  await db.exec(`create role anon; create role authenticated;create schema auth;create schema rf_exchange;
 create table auth.users(id uuid primary key default gen_random_uuid());
 insert into auth.users default values;
 create function auth.uid() returns uuid language sql as $$ select id from auth.users limit 1 $$;
 create function public.current_org_id() returns uuid language sql as $$ select current_setting('test.org')::uuid $$;
 create function public.current_org_role() returns text language sql as $$ select current_setting('test.role') $$;
 create table cases(id uuid primary key,org_id uuid,status text,is_sample boolean default false);
 create table partners(id uuid primary key,org_id uuid,organization text,is_sample boolean default false);
 create table referrals(id uuid primary key,org_id uuid,case_id uuid,partner_id uuid,direction text,admitted boolean,admitted_on date,referred_on date,is_sample boolean default false);
 create table family_assessments(id uuid primary key,case_id uuid,status text,answers jsonb,urgent text[],submitted_at timestamptz);
 create function rf_exchange.project_answers(p_assessment uuid,p_purpose text) returns jsonb language sql as $$ select '{"existing":true}'::jsonb $$;`);
  await db.exec(read('supabase/migrations/20261228210000_intervention_review.sql'));
  await db.exec(`do $$
 declare org uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); res jsonb;
 begin
 perform set_config('test.org',org::text,true);
 perform set_config('test.role','member',true);
 assert not has_function_privilege('anon','public.intervention_desk(text,uuid,jsonb)','execute');
 assert public.family_assessment_urgent('{"limitFear":"repeated"}') @> array['safety_concern'];
 assert cardinality(public.family_assessment_urgent('{"limitFear":"skip","immediateSafetyConcerns":"None"}'))=0;
 insert into public.cases values(c,org,'open',false);
 insert into public.partners values(p,org,'Test',false);
 insert into public.referrals values(r,org,c,p,'outbound',true,current_date,current_date,false);
 insert into public.family_assessments values(a,c,'submitted','{"limitKept":"repeated","limitTrust":"private","immediateSafetyConcerns":"None"}','{}',now());
 assert rf_exchange.project_answers(a,'insurance')='{"existing":true}'::jsonb;
 assert rf_exchange.project_answers(a,'clinical')='{"existing":true,"limitKept":"repeated"}'::jsonb;
 assert rf_exchange.project_answers(a,'both')=rf_exchange.project_answers(a,'clinical');
 res:=public.intervention_desk('read',c);
 assert res#>>'{facts,limitKept}'='repeated' and res::text not like '%private%';
 assert public.intervention_desk('check',c,'{"key":"letters","value":"confirmed","version":0}')->>'version'='1';
 assert public.intervention_desk('check',c,'{"key":"money","value":"confirmed","version":0}') is null;
 res:=public.intervention_desk('event',c,'{"value":"refused","version":1}');
 assert res#>>'{history,0,checks,letters}'='confirmed';
 assert public.intervention_desk('task',c,jsonb_build_object('eventId',res#>>'{history,0,id}','version',2,'key','0','value','done'))#>>'{history,0,tasks,0}'='done';
 assert public.intervention_desk('track',c,jsonb_build_object('referral',r,'key','year','value','yes','version',3)) is null;
 assert public.intervention_desk('track',c,jsonb_build_object('referral',r,'key','0','value','yes','version',3)) is not null;
 assert public.intervention_desk('verify',null,jsonb_build_object('partner',p,'key','population','value','conflict'))#>>'{summary,0,0}'='1';
 assert public.intervention_desk('alerts') ? p::text;
 assert public.intervention_desk('verify',null,jsonb_build_object('partner',p,'key','population','value','confirmed')) is null;
 perform set_config('test.role','owner',true);
 res:=public.intervention_desk('brief');
 assert res#>>'{conflicts,0,key}'='population' and res#>>'{cases,0,converted}'='true';
 assert public.intervention_desk('verify',null,jsonb_build_object('partner',p,'key','population','value','confirmed')) is not null;
 perform set_config('test.org',gen_random_uuid()::text,true);
 assert public.intervention_desk('read',c) is null;
 assert public.intervention_desk('criteria',null,jsonb_build_object('partner',p)) is null;
 assert public.intervention_desk('brief')->'cases'='[]'::jsonb;
 end $$;`);
  console.log(
    'Intake, review facts, safety, consent projection, outcomes, program review and org isolation passed.',
  );
} finally {
  await db.close();
}
