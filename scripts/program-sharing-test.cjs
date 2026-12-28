// Standalone, isolated PostgreSQL. Only upstream identity and notification services are stubbed.
const { PGlite } = require('@electric-sql/pglite');
const fs = require('fs'),
  assert = require('node:assert/strict'),
  ts = require('typescript');
const permission = {};
new Function(
  'exports',
  ts.transpileModule(fs.readFileSync('portal/src/program-permission.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText,
)(permission);
const base = fs.readFileSync('supabase/migrations/20261109140000_family_assessment.sql', 'utf8');
const original = base.slice(
  base.indexOf('CREATE OR REPLACE FUNCTION public.public_family_assessment_submit('),
  base.indexOf('REVOKE ALL ON FUNCTION public.public_family_assessment_submit('),
);
const db = new PGlite();
(async () => {
  const [actor, org, client, listing, other, release, aid, no] = Array.from({ length: 8 }, () => crypto.randomUUID());
  const q = async (s, args = []) => (await db.query(s, args)).rows[0]?.v;
  await db.exec(`create role anon; create role authenticated; create schema auth;
create function auth.uid() returns uuid language sql as $$ select '${actor}'::uuid $$;
create function current_org_id() returns uuid language sql as $$ select '${org}'::uuid $$;
create function discharge_caller_listing() returns uuid language sql as $$select current_setting('demo.listing')::uuid$$;
create function center_staff_recipients(uuid,text) returns setof uuid language sql as $$select '${actor}'::uuid$$;
create function family_assessment_for_token(text) returns uuid language sql as $$ select $1::uuid $$;
create function family_assessment_practice(uuid) returns table(practice_name text) language sql as $$ select 'Freedom Interventions, LLC'::text $$;
create function family_assessment_urgent(jsonb) returns text[] language sql as $$select '{}'::text[]$$;
create function family_assessment_notify_user(uuid) returns uuid language sql as $$select null::uuid$$;
create table cases(id uuid primary key,org_id uuid,is_sample boolean default false,status text default 'engaged');
create table case_events(owner_id uuid,org_id uuid,case_id uuid,kind text,body text,occurred_at timestamptz);
create table global_partners(id uuid primary key,organization text,name text,status text default 'active',owner_org_id uuid);
create table partners(id uuid default gen_random_uuid(),org_id uuid,global_partner_id uuid,is_sample boolean default false);
create table case_releases(id uuid primary key,org_id uuid,case_id uuid,client_signed boolean,share_assessment boolean,revoked_at timestamptz,signed_on date default current_date,expires_on date,recipient_partner_id uuid,recipient_listing_id uuid,recipient_kind text,recipient_name text,purpose text,updated_at timestamptz default now());
create table family_assessments(id uuid primary key,case_id uuid,status text default 'started',revision integer default 1,answers jsonb,submitted_at timestamptz,started_at timestamptz,last_saved_at timestamptz,urgent text[],consent_name text,consent_version text,consent_text text,consent_at timestamptz,consent_client text);
insert into cases(id,org_id) values('${client}','${org}');
insert into family_assessments(id,case_id) values('${aid}','${client}'),('${no}','${client}');
insert into global_partners(id,organization) values('${listing}','Example');
insert into partners(org_id,global_partner_id) values('${org}','${listing}');
${original}`);
  await db.exec(fs.readFileSync('supabase/migrations/20261227140000_program_consent.sql', 'utf8'));
  const migration = fs.readFileSync('supabase/migrations/20261227170000_program_replies.sql', 'utf8');
  // Narrow fixture without the full release editor. The clean Supabase run covers that RPC.
  await db.exec(
    migration.slice(0, migration.indexOf('-- Retain')) + migration.slice(migration.indexOf('-- Delivery rules')),
  );
  await db.exec(`
    alter table family_assessments add column created_at timestamptz default now();
    update family_assessments set created_at=now()-interval '1 day' where id='${no}';
    create table referrals(id uuid, case_id uuid, org_id uuid, is_sample boolean, direction text,
      admitted boolean, admitted_on date, referred_on date);
    create table discharge_plans(referral_id uuid, planned_on date);
    create table discharge_handoffs(referral_id uuid, discharged_on date);
  `);
  await db.exec(fs.readFileSync('supabase/migrations/20261227190000_care_stage.sql', 'utf8'));
  const stage = () => q('select assessment_care_stage($1) v', [aid]);
  const answers = {
    fullName: 'Example Client',
    dateOfBirth: '1992-02-29',
    insuranceProvider: 'Example Plan',
    insurancePolicyNumber: 'DEMO',
    primarySubstances: 'demo',
    substancesUsed: [{ substance: 'demo', unknown: 'EXCLUDED', lastUsed: { private: 'EXCLUDED' } }],
    overdoseHistory: 'no',
    overdoseDetails: 'EXCLUDED',
    dsmBehaviors: { tolerance: true, secret: 'EXCLUDED' },
    relapseTriggers: ['demo', { private: 'EXCLUDED' }],
    contactName: 'EXCLUDED',
    insuranceCardFront: 'EXCLUDED',
    unknown: 'EXCLUDED',
    familyMembersParticipating: ['EXCLUDED'],
  };
  const words = permission.programPermission('Freedom Interventions, LLC', answers.fullName);
  const submit = (id, ok, text = words) =>
    q("select public_family_assessment_submit_v2($1,$2,true,'Example Parent','2026-12-27','test',1,$3,$4) v", [
      id,
      JSON.stringify(answers),
      ok,
      text,
    ]);
  await assert.rejects(submit(aid, true, 'stale'));
  await submit(no, false);
  await submit(aid, true);
  await assert.rejects(submit(aid, true));
  const list = (id = aid) => q("select assessment_delivery($1,'list') v", [id]);
  assert.equal((await list(no)).permission, 'absent');
  assert.equal((await list()).programs.length, 0);
  await db.exec(
    `insert into case_releases(id,org_id,case_id,client_signed,share_assessment,recipient_kind,recipient_name,purpose) values('${release}','${org}','${client}',true,true,'other','Treatment programs selected by this practice','Both');`,
  );
  assert.equal((await list(no)).programs.length, 0);
  assert.equal((await list()).programs.length, 0, 'free text does not enable sharing');
  await db.exec("update case_releases set program_use='insurance'");
  const rev = (await list()).programs[0].release_updated;
  const send = (scope, ok = true, id = aid, action = 'send') =>
    q("select assessment_delivery($1,$2,$3,$4,$5,$6,$7,'Example') v", [id, action, listing, release, scope, ok, rev]);
  for (const action of ['preview', 'send']) {
    await assert.rejects(send('clinical', true, aid, action));
    await assert.rejects(send('both', true, aid, action));
  }
  await db.exec("update case_releases set program_use='clinical'");
  await assert.rejects(send('insurance', true, aid, 'preview'));
  await assert.rejects(send('both'));
  await db.exec("update case_releases set program_use='both'");
  assert.equal((await list()).programs[0].insurance_ready, true);
  const replaceAnswers = (value) =>
    db.query('update family_assessments set answers=$1 where id=$2', [JSON.stringify(value), aid]);
  for (const patch of [
    { dateOfBirth: undefined },
    { dateOfBirth: '1993-02-29' },
    { dateOfBirth: '2999-01-01' },
    { fullName: '  ' },
    { fullName: null },
    { fullName: ['invalid'] },
  ]) {
    await replaceAnswers({ ...answers, ...patch });
    assert.equal((await list()).programs[0].insurance_ready, false);
    for (const scope of ['insurance', 'both']) {
      await assert.rejects(send(scope, false, aid, 'preview'), /full legal name/);
      await assert.rejects(send(scope), /full legal name/);
    }
  }
  await replaceAnswers({ ...answers, dateOfBirth: undefined });
  assert.ok((await send('clinical', false, aid, 'preview')).answers.primarySubstances);
  await replaceAnswers(answers);
  await assert.rejects(send('clinical', false));
  await assert.rejects(send('insurance', true, no));
  await assert.rejects(send('marketing'));
  const read = (id) => q('select program_assessments($1) v', [id]);
  // Simulate a different authenticated author at the program. Case timeline
  // writes must stay with the practice that owns the case.
  await db.exec(`create or replace function auth.uid() returns uuid language sql as $$
    select case when current_setting('demo.viewer',true)='admissions' then '${other}'::uuid else '${actor}'::uuid end $$;
    alter table case_events add check (owner_id=auth.uid());`);
  const compare = () => q('select placement_comparison($1) v', [aid]);
  const reply = (id, version, clinical, benefits, availability, amount, request) =>
    q('select reply_to_assessment($1,$2,$3,$4,$5,$6,$7) v', [
      id,
      version,
      clinical,
      benefits,
      availability,
      amount,
      request,
    ]);
  await assert.rejects(q('select placement_comparison($1) v', [crypto.randomUUID()]));
  assert.equal(await q("select has_table_privilege('authenticated','rf_exchange.replies','select') v"), false);
  assert.equal(
    await q(
      "select has_function_privilege('anon','public.reply_to_assessment(uuid,integer,text,text,text,numeric,text)','execute') v",
    ),
    false,
  );
  for (const scope of ['insurance', 'clinical', 'both']) {
    const preview = (await send(scope, false, aid, 'preview')).answers;
    const id = (await send(scope)).history.find((h) => h.purpose === scope).id;
    await assert.rejects(send(scope));
    await db.exec(`set demo.listing='${other}'`);
    await assert.rejects(read(id));
    const c = scope === 'insurance' ? null : 'accepted';
    const b = scope === 'clinical' ? null : 'in_network';
    await assert.rejects(reply(id, 0, c, b));
    await db.exec(`set demo.listing='${listing}'`);
    await db.exec("set demo.viewer='admissions'");
    const detail = await read(id);
    if (!c) await assert.rejects(reply(id, 0, 'accepted', b));
    if (!b) await assert.rejects(reply(id, 0, c, 'in_network'));
    await assert.rejects(reply(id, 0, c, b, null, -1));
    await assert.rejects(reply(id, 0, c, b, null, null, 'Unnecessary question'));
    assert.equal(await reply(id, 0, c ? 'info' : null, b ? 'info' : null, null, null, 'Need clarification'), 1);
    assert.equal(await stage(), null, 'a request for information is not clinical acceptance');
    await assert.rejects(reply(id, 0, c, b), { code: 'PT409' });
    assert.equal(await reply(id, 1, c, b, c ? 'open' : null, b ? 0 : null), 2);
    assert.equal(await stage(), c ? 'acceptance' : null, 'benefits alone cannot trigger acceptance');
    const viewed = await q('select program_inbox($1) v', [id]);
    assert.equal(viewed.reply.revision, 2);
    assert.equal(viewed.reply.author, undefined);
    assert.equal(viewed.reply.estimate, b ? 0 : null);
    await db.exec("set demo.viewer='practice'");
    assert.deepEqual((await compare()).find((r) => r.id === id).reply, viewed.reply);
    assert.ok((await q('select program_inbox() v')).some((r) => r.id === id && r.replied));
    assert.deepEqual(preview, detail.answers);
    assert.ok(!JSON.stringify(detail).includes('EXCLUDED'));
    if (scope !== 'insurance') {
      assert.deepEqual(detail.answers.substancesUsed, [{ substance: 'demo' }]);
      assert.deepEqual(detail.answers.dsmBehaviors, { tolerance: true });
      assert.deepEqual(detail.answers.relapseTriggers, ['demo']);
    }
    assert.equal(!!detail.answers.primarySubstances, scope !== 'insurance');
    assert.equal(!!detail.answers.insurancePolicyNumber, scope !== 'clinical');
    if (scope !== 'clinical') {
      assert.equal(detail.answers.fullName, answers.fullName);
      assert.equal(detail.answers.dateOfBirth, answers.dateOfBirth);
    }
    if (scope === 'insurance') {
      assert.deepEqual(Object.keys(detail.answers).sort(), [
        'dateOfBirth',
        'fullName',
        'insurancePolicyNumber',
        'insuranceProvider',
      ]);
      await replaceAnswers({ ...answers, dateOfBirth: undefined });
      await assert.rejects(read(id));
      await replaceAnswers(answers);
      await q("select assessment_delivery($1,'stop',$2) v", [aid, id]);
      await assert.rejects(reply(id, 2, c, b), { code: '42501' });
      await assert.rejects(q('select program_inbox($1) v', [id]), { code: '42501' });
      await assert.rejects(read(id));
    }
  }
  assert.equal((await read(null)).length, 2);
  await db.exec("update family_assessments set program_permission_practice='Different practice'");
  assert.equal((await read(null)).length, 0);
  await db.exec("update family_assessments set program_permission_practice='Freedom Interventions, LLC'");
  await db.exec('update case_releases set revoked_at=now()');
  assert.equal((await read(null)).length, 0);
  await db.exec('update case_releases set revoked_at=null, expires_on=current_date-1');
  assert.equal((await read(null)).length, 0);
  await db.exec('update case_releases set expires_on=null');
  assert.equal((await read(null)).length, 2);
  for (const state of ['closed', 'lost']) {
    await db.query('update cases set status=$1', [state]);
    assert.equal((await read(null)).length, 0);
    await db.exec("update cases set status='engaged'");
    assert.equal((await read(null)).length, 0, 'reopening cannot reactivate a program grant');
    await send('both');
    assert.equal((await read(null)).length, 1);
  }
  await q("select assessment_delivery($1,'withdraw') v", [aid]);
  assert.equal((await read(null)).length, 0);
  assert.equal(await stage(), null, 'withdrawal clears the acceptance suggestion');
  await assert.rejects(send('clinical'));
  assert.equal(await q('select count(*) v from rf_exchange.views'), 6);
  assert.ok((await compare()).every((r) => !r.active && r.reply === null));
  assert.equal(await q('select count(*) v from rf_exchange.replies'), 6);
  console.log(
    'Release purposes, authorized replies, stale responses, updates, estimates, comparisons and access controls passed.',
  );
  console.log(
    'Consent and program portal passed: decline, stale terms, no release, approval, previews, scopes, wrong listing, duplicates, revocation, expiry, case reopening, withdrawal and reads.',
  );
})()
  .catch((e) => {
    console.error(e.message, e.where, e.detail, e.stack?.slice(0, 350));
    process.exitCode = 1;
  })
  .finally(() => db.close());
