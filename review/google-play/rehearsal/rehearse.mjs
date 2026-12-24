// Rehearses the reporting safeguards and deletion-request receipt with real Auth,
// PostgREST and a non-superuser owner, on a DISPOSABLE local Supabase stack only.
// It refuses any other address. Fictional people; nothing is sent anywhere.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';

const config = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { encoding: 'utf8' }));
assert.equal(config.API_URL, 'http://127.0.0.1:55421', 'Disposable local stack only');
const key = config.PUBLISHABLE_KEY || config.ANON_KEY;
const auth = { persistSession: false, autoRefreshToken: false };
const client = token => createClient(config.API_URL, key, { auth,
  ...(token ? { global: { headers: { Authorization: 'Bearer ' + token } } } : {}) });
const admin = createClient(config.API_URL, config.SERVICE_ROLE_KEY, { auth });
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
// Password sign-in through the same non-superuser role production deploys with.
const psql = sql => execFileSync('docker', ['exec', '-i', 'supabase_db_referent', 'psql', '-U', 'postgres', '-d', 'postgres',
  '-qAtX', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const refuse = (sql, text) => assert.throws(() => psql(sql), error => String(error.stderr).includes(text), 'Expected refusal: ' + text);
const data = result => { if (result.error) throw new Error(result.error.code + ' ' + result.error.message); return result.data; };
const denied = (result, label) => assert.ok(result.error, label + ' must be refused');
const step = text => console.log('ok  ' + text);

const safety = file('../../../supabase/migrations/20261221170000_content_safety.sql');
const safetyBack = file('../moderation/rollback-empty.sql');
const requests = file('../../../supabase/migrations/20261224120000_account_erasure_requests.sql');
const requestsBack = file('./rollback-empty-requests.sql');
const routines = `SELECT md5(string_agg(p.oid::regprocedure||md5(p.prosrc)||coalesce(p.proacl::text,'')||p.prosecdef||p.proowner, ',' ORDER BY p.oid))
  FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND proname IN
  ('list_case_team_posts','case_team_notify','prepare_account_deletion','delete_own_account','account_deletion_check')`;

async function person(label) {
  const email = `${label}-${randomUUID()}@example.test`, password = randomUUID() + 'aA1!';
  const { user } = data(await admin.auth.admin.createUser({ email, password, email_confirm: true }));
  const signIn = async () => {
    const { session } = data(await client().auth.signInWithPassword({ email, password }));
    return { token: session.access_token, refresh: session.refresh_token, api: client(session.access_token) };
  };
  return { id: user.id, signIn, ...await signIn() };
}
// PostgREST reloads its schema shortly after DDL.
async function available(api, name, args, expected) {
  for (let i = 0; i < 40; i++) {
    const { error } = await api.rpc(name, args);
    if ((error?.code === 'PGRST202') !== expected) return;
    await sleep(250);
  }
  throw new Error(name + ' did not become ' + (expected ? 'available' : 'unavailable'));
}

assert.equal(psql("SELECT rolsuper FROM pg_roles WHERE rolname=current_user"), 'f', 'Must match production: not a superuser');
// The stack starts with the whole migration chain. Remove these two to rehearse
// the change from what production runs today.
psql(safetyBack); psql(requestsBack);
const before = psql(routines);
const viewer = await person('viewer'), writer = await person('writer'), outsider = await person('outsider');
const flags = (api, kind, ids, c = null) => api.rpc('content_safety_flags', { p_kind: kind, p_ids: ids, p_case: c });
const act = (api, user, kind, id, c, action, concern = null, feature = null) => api.rpc('content_safety_action',
  { p_expected_user: user, p_kind: kind, p_id: id, p_case: c, p_action: action, p_concern: concern, p_feature: feature });
await available(viewer.api, 'content_safety_flags', { p_kind: 'listing', p_ids: [], p_case: null }, false);
step('before install the endpoints are missing, as in production before this change');

// Install, remove, prove the originals came back exactly, install again.
psql(safety); psql(requests);
psql(safetyBack); psql(requestsBack);
assert.equal(psql(routines), before);
psql(safety); psql(requests);
const verdict = psql(file('../moderation/verify-safety.sql'));
assert.equal(verdict.split('\n').filter(line => line.endsWith('|OK')).length, 4, verdict);
await available(viewer.api, 'content_safety_flags', { p_kind: 'listing', p_ids: [], p_case: null }, true);
await available(viewer.api, 'account_erasure_status', { p_expected_user: viewer.id }, true);
step('install, rollback and reinstall work as a non-superuser; original routines restored exactly');

const ids = { case: randomUUID(), one: randomUUID(), two: randomUUID(), listing: randomUUID() };
psql(`BEGIN;
INSERT INTO cases(id,owner_id,title,status) VALUES('${ids.case}','${viewer.id}','Example','inquiry');
INSERT INTO case_team_posts(id,case_id,org_id,from_home,author_org_id,author_org_name,author_id,author_name,scope,body)
 SELECT p.id::uuid,'${ids.case}',c.org_id,false,c.org_id,'Practice','${writer.id}','Writer','other',p.body FROM cases c,
 (VALUES('${ids.one}','One'),('${ids.two}','Two')) p(id,body) WHERE c.id='${ids.case}';
INSERT INTO global_partners(id,name,organization,status,created_by) VALUES('${ids.listing}','Demo','Demo','active','${writer.id}');
COMMIT;`);
const posts = async () => data(await viewer.api.rpc('list_case_team_posts', { p_case_id: ids.case }));

// Directory: exactly what build 3 does to show a page.
const found = data(await viewer.api.rpc('search_global_partners', { p_query: null, p_limit: 200, p_offset: 0 }));
assert.ok(found.some(row => row.id === ids.listing));
assert.equal(data(await flags(viewer.api, 'listing', found.map(row => row.id))).length, found.length, 'A missing flag would blank the Directory');
step('every Directory listing gets a flag, so build 3 can show the page');

const receipt = data(await act(viewer.api, viewer.id, 'post', ids.one, ids.case, 'report', 'user')).ticket;
assert.equal(data(await act(viewer.api, viewer.id, 'post', ids.one, ids.case, 'report', 'user')).ticket, receipt);
data(await act(viewer.api, viewer.id, 'listing', ids.listing, null, 'report', 'privacy'));
data(await act(viewer.api, viewer.id, 'ai', null, null, 'report', 'danger', 'assessment'));
data(await act(viewer.api, viewer.id, 'post', ids.one, ids.case, 'block'));
assert.deepEqual((await posts()).map(row => row.body), ['Team post hidden', 'Team post hidden']);
data(await act(viewer.api, viewer.id, 'listing', ids.listing, null, 'block'));
assert.equal(data(await flags(viewer.api, 'listing', [ids.listing]))[0].blocked, true);
assert.equal(data(await flags(outsider.api, 'listing', [ids.listing]))[0].blocked, false, 'A block is private to the blocker');
step('report, repeat report, block and private block');

const org = psql(`SELECT org_id FROM cases WHERE id='${ids.case}'`);
psql(`INSERT INTO notification_preferences(user_id,push_enabled,case_team_post) VALUES('${viewer.id}',true,true)
 ON CONFLICT(user_id) DO UPDATE SET push_enabled=true,case_team_post=true;
 INSERT INTO push_tokens(user_id,expo_push_token,platform) VALUES('${viewer.id}','ExpoPushToken[fixtureOnly000]','android');`);
const alerts = () => { psql(`SELECT case_team_notify('${ids.case}','${writer.id}','${org}',false,'other')`);
  return Number(psql(`SELECT count(*) FROM notification_outbox WHERE user_id='${viewer.id}' AND kind='case_team_post'`)); };
assert.equal(alerts(), 0);
data(await act(viewer.api, viewer.id, 'post', ids.two, ids.case, 'unblock'));
assert.deepEqual((await posts()).map(row => row.body).sort(), ['One', 'Two']);
assert.equal(alerts(), 1);
psql(`DELETE FROM notification_outbox WHERE user_id='${viewer.id}'`);
step('blocked alerts are skipped; unblock restores posts and alerts');

// Who may not use it.
denied(await flags(client(), 'listing', [ids.listing]), 'Signed out');
denied(await flags(admin, 'listing', [ids.listing]), 'Service key');
denied(await act(viewer.api, writer.id, 'post', ids.one, ids.case, 'block'), 'Another account');
denied(await act(outsider.api, outsider.id, 'post', ids.one, ids.case, 'report', 'content'), 'Outside the case');
assert.deepEqual(data(await flags(outsider.api, 'post', [ids.one], ids.case)), []);
for (const schema of ['rf_safety', 'rf_requests'])
  denied(await viewer.api.schema(schema).from(schema === 'rf_safety' ? 'reports' : 'erasure').select('*'), schema + ' over the API');
const second = await viewer.signIn();
data(await flags(second.api, 'listing', [ids.listing]));
data(await admin.auth.admin.signOut(second.token, 'local'));
denied(await flags(second.api, 'listing', [ids.listing]), 'Signed-out session with an unexpired token');
denied(await second.api.rpc('account_erasure_status', { p_expected_user: viewer.id }), 'Signed-out session status');
data(await flags(viewer.api, 'listing', [ids.listing]));
const banned = await person('banned');
data(await admin.auth.admin.updateUserById(banned.id, { ban_duration: '1h' }));
denied(await flags(banned.api, 'listing', [ids.listing]), 'Banned account');
step('signed-out, service, wrong account, outsider, stale session, banned and direct table access refused');

// Reads while the same account refreshes its session on another device.
const other = await viewer.signIn();
let refresh = other.refresh;
await Promise.all([
  (async () => { for (let i = 0; i < 15; i++) refresh = data(await client().auth.refreshSession({ refresh_token: refresh })).session.refresh_token; })(),
  ...Array.from({ length: 4 }, async () => { for (let i = 0; i < 25; i++) data(await flags(viewer.api, 'listing', [ids.listing])); }),
]);
step('100 Directory checks succeeded during 15 session refreshes');

// Reviewer: only through an explicit, temporary assignment.
refuse('SET ROLE rf_content_reviewer', 'permission denied');
psql(`GRANT rf_content_reviewer TO postgres WITH INHERIT FALSE, SET TRUE;
 SET ROLE rf_content_reviewer;
 SELECT rf_safety.resolve('${receipt}','restricted');`);
assert.equal(psql('SET ROLE rf_content_reviewer; SELECT count(*) FROM rf_safety.inbox'), '2');
refuse('SET ROLE rf_content_reviewer; SELECT * FROM rf_safety.reports', 'permission denied');
refuse('SET ROLE rf_content_reviewer; SELECT * FROM auth.users', 'permission denied');
refuse(safetyBack, 'Preserve reports');
psql('REVOKE rf_content_reviewer FROM postgres GRANTED BY postgres');
step('reviewer sees only the inbox; rollback refuses while reports exist');

// Deletion requests: the three calls build 3 can make.
const ask = (who, orgId, sole) => who.api.rpc('request_account_erasure', { p_expected_user: who.id, p_expected_org: orgId, p_sole_owner: sole });
const status = who => who.api.rpc('account_erasure_status', { p_expected_user: who.id });
const orgOf = who => psql(`SELECT org_id FROM org_members WHERE user_id='${who.id}'`);
assert.equal(data(await status(outsider)), null);
const unsure = data(await ask(outsider, null, false));
assert.equal(unsure.status, 'action_required');
const sure = data(await ask(outsider, orgOf(outsider), true));
assert.deepEqual([sure.status, sure.requested_at], ['pending', unsure.requested_at]);
assert.deepEqual(data(await ask(outsider, orgOf(outsider), true)), sure);
assert.deepEqual(data(await ask(outsider, null, false)), sure, 'A later unsure request cannot weaken a confirmed one');
denied(await viewer.api.rpc('account_erasure_status', { p_expected_user: outsider.id }), 'Reading someone else’s request');
denied(await client().rpc('account_erasure_status', { p_expected_user: outsider.id }), 'Signed-out status');
denied(await admin.rpc('request_account_erasure', { p_expected_user: outsider.id, p_expected_org: null, p_sole_owner: false }), 'Service request');
assert.equal(psql(`SELECT count(*) FROM auth.users WHERE id='${outsider.id}'`), '1');
psql(`UPDATE org_members SET org_id='${orgOf(viewer)}',role='member' WHERE user_id='${banned.id}'`);
assert.equal(data(await ask(viewer, orgOf(viewer), false)).status, 'action_required', 'An owner with members must hand over first');
psql(`DELETE FROM org_members WHERE user_id='${banned.id}'`);
refuse(requestsBack, 'Preserve deletion requests');
step('deletion request receipt, status, repeat, mismatch, owner with members and privacy; nothing deleted');

// The route released iPhone builds use must still work, with all new records present.
data(await act(viewer.api, viewer.id, 'post', ids.one, ids.case, 'block'));
data(await writer.api.rpc('prepare_account_deletion'));
data(await writer.api.rpc('delete_own_account'));
for (const who of [viewer, outsider]) { data(await who.api.rpc('prepare_account_deletion')); data(await who.api.rpc('delete_own_account')); }
data(await admin.auth.admin.deleteUser(banned.id));
assert.equal(psql(`SELECT count(*) FROM auth.users WHERE id IN ('${viewer.id}','${writer.id}','${outsider.id}','${banned.id}')`), '0');
assert.equal(psql('SELECT (SELECT count(*) FROM rf_safety.blocks)+(SELECT count(*) FROM rf_safety.reports)+(SELECT count(*) FROM rf_requests.erasure)'), '0');
step('existing iPhone account deletion still works and clears blocks, reports and requests');

psql(`DELETE FROM global_partners WHERE id='${ids.listing}'`);
psql(safetyBack); psql(requestsBack);
assert.equal(psql(routines), before);
await available(client(), 'content_safety_flags', { p_kind: 'listing', p_ids: [], p_case: null }, false);
step('final rollback leaves the original routines unchanged');
console.log('Rehearsal passed.');
