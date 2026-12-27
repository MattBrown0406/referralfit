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
    await db.exec(`create schema auth;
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
    await invoke(crypto.randomUUID());
    const repeated = await counts();
    console.log('New ID for the same open verification', repeated);
    assert.deepEqual(repeated, control, 'RF9: a new request ID duplicates the open verification and its follow-up.');
  } finally {
    await db.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = e.code === 'ERR_ASSERTION' ? 1 : 2;
});
