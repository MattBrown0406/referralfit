// Run from the repository root. For isolated setup see docs/CASE_WORKFLOW_AUDIT.md.
// The database only exists in memory. No endpoints or credentials are used.
const { PGlite } = require('@electric-sql/pglite');
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
  const db = new PGlite();
  const read = (pattern) => readFileSync('supabase/migrations/' + pattern + '.sql', 'utf8');
  const ddl = read('20261001170000_insurance_workflow')
    .split('CREATE TABLE IF NOT EXISTS public.vob_requests (')[1]
    .split('COMMENT ON TABLE public.vob_requests')[0];
  const fn = read('20261024120000_directory_membership_hardening')
    .split('CREATE OR REPLACE FUNCTION public.request_vob(p_request jsonb)')[1]
    .split('REVOKE ALL ON FUNCTION public.request_vob')[0];
  const [u, o, c, p] = Array.from({ length: 4 }, () => crypto.randomUUID());
  try {
    await db.exec(`create role anon; create role authenticated;
create table case_benefits(case_id uuid primary key,org_id uuid,carrier text,plan_name text,member_id_last4 text,subscriber_relationship text,updated_at timestamptz);
create schema auth;
create function auth.uid() returns uuid language sql as $$select '${u}'::uuid$$;
create function public.current_org_id() returns uuid language sql as $$select '${o}'::uuid$$;
create function public.next_business_day(t date) returns date language sql as $$select t+1$$;
create table auth.users(id uuid primary key);
create table orgs(id uuid primary key);
create table cases(id uuid,org_id uuid,primary key(id,org_id));
create table partners(id uuid,org_id uuid,organization text,global_partner_id uuid,primary key(id,org_id));
create table global_partners(id uuid primary key);
create table follow_ups(id uuid primary key,owner_id uuid,org_id uuid,partner_id uuid,case_id uuid,title text,due_on date,kind text,waiting_on text,assigned_to uuid,status text);
create table case_events(id uuid primary key,owner_id uuid,org_id uuid,case_id uuid,kind text,body text,occurred_at timestamptz);
insert into auth.users values('${u}');insert into orgs values('${o}'); insert into cases values('${c}','${o}'); insert into partners values('${p}','${o}','Example',null);
CREATE TABLE IF NOT EXISTS public.vob_requests (${ddl}
CREATE OR REPLACE FUNCTION public.request_vob(p_request jsonb)${fn}`);
    await db.exec(read('20261227120000_policy_verification'));
    const invoke = (id) =>
      db.query('select id from request_vob($1::jsonb)', [JSON.stringify({ id, case_id: c, partner_id: p })]);

    const counts = async () =>
      (
        await db.query(
          'select count(*) requests,(select count(*) from follow_ups) reminders, (select count(*) from case_events) timeline_entries from vob_requests',
        )
      ).rows[0];
    const first = crypto.randomUUID();
    await invoke(first);
    await invoke(first);
    const control = await counts();
    console.log('Same ID replay', control);
    assert.deepEqual(control, { requests: 1, reminders: 1, timeline_entries: 1 });
    const duplicate = await invoke(crypto.randomUUID());
    assert.equal(duplicate.rows[0].id, first);
    const repeated = await counts();
    console.log('New ID for the same open verification', repeated);
    assert.deepEqual(repeated, control, 'RF9: a new request ID duplicates the open verification and its follow-up.');
    await db.query("insert into case_benefits(case_id,org_id,carrier) values ($1,$2,'Aetna')", [c, o]);
    const revision = async () => (await db.query('select plan_revision from case_benefits')).rows[0].plan_revision;
    const old = await revision();
    const second = crypto.randomUUID();
    await invoke(second);
    assert.equal((await counts()).requests, 2);
    await db.exec("update case_benefits set updated_at=now(),carrier='aetna'");
    assert.equal(await revision(), old);
    await db.exec("update case_benefits set carrier='Cigna'");
    assert.notEqual(await revision(), old);
    await assert.rejects(
      db.query('select * from request_vob($1::jsonb)', [
        JSON.stringify({ case_id: c, partner_id: p, plan_revision: old }),
      ]),
      /plan changed/,
    );
    await db.query("update vob_requests set status='in_network',answered_at=now() where id=$1", [second]);
    assert.equal(
      (await db.query('select plan_revision from vob_requests where id=$1', [second])).rows[0].plan_revision,
      old,
    );
    const current = crypto.randomUUID();
    await invoke(current);
    await invoke(crypto.randomUUID());
    assert.equal((await counts()).requests, 3);
    await db.query("update vob_requests set status='in_network',answered_at=now() where id=$1", [current]);
    await invoke(crypto.randomUUID());
    for (const name of ['Example Outside', ' example outside ']) {
      await db.query('select * from request_vob($1::jsonb)', [JSON.stringify({ case_id: c, program_name: name })]);
    }
    assert.deepEqual(await counts(), { requests: 5, reminders: 5, timeline_entries: 5 });
    console.log('Plan changes, stale form, late answer, recheck and typed program passed.');
  } finally {
    await db.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = e.code === 'ERR_ASSERTION' ? 1 : 2;
});
