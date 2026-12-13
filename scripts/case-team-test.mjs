// A shared case team: the app's rules (src/lib/case-team-rules.ts) run in
// plain node, no build step (same transpile approach as case-release-test).
//
//   (a) the shared title: first name and last initial, never the case title
//   (b) rows from get_case_team, list_case_team_posts, list_shared_cases,
//       case_team_candidates: nothing a paused row should not carry
//   (c) the home card's chips and lines, invitable practices
//   (d) posts: validation, the 15-minute edit window, bylines, people
//   (e) the home timeline: team posts merged in, marked
//   (f) the wiring: RPC names, push kind and tap, the case file, Cases
//   (g) the migration: paste rules, grants, the gate on shared helpers

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(repoRoot, 'node_modules', '.cache', 'case-team-test');
const require = createRequire(import.meta.url);
const ts = require(path.join(repoRoot, 'node_modules', 'typescript'));

function transpileTo(relSrc, outName) {
  const source = readFileSync(path.join(repoRoot, relSrc), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const outPath = path.join(tmpDir, outName);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, js);
  return outPath;
}

const read = (rel) => readFileSync(path.join(repoRoot, rel), 'utf8');
transpileTo('src/lib/case-release-rules.ts', 'case-release-rules.js');
const rules = require(transpileTo('src/lib/case-team-rules.ts', 'case-team-rules.js'));
const migration = read('supabase/migrations/20261208130000_case_teams.sql');

let checks = 0;
function check(label, actual, expected) {
  assert.deepEqual(actual, expected, label);
  checks += 1;
}
function ok(label, value) {
  assert.ok(value, label);
  checks += 1;
}

// ─── (a) The shared title ────────────────────────────────────────────────────
check('first name and last initial', rules.shareTitleFromName('Jordan Rivera'), 'Jordan R.');
check('middle names are skipped', rules.shareTitleFromName('  Mary Ann  de la cruz '), 'Mary C.');
check('a single name stays', rules.shareTitleFromName('Jordan'), 'Jordan');
check('empty stays empty', rules.shareTitleFromName('   '), '');
check('the default comes from the client contact',
  rules.defaultShareTitle([{ name: 'Maria Rivera', relationship: 'mother' }, { name: 'Jordan Rivera', relationship: 'Self' }]), 'Jordan R.');
check('loved one counts as the client', rules.defaultShareTitle([{ name: 'Sam Lee', relationship: 'loved one' }]), 'Sam L.');
check('no client contact: nothing suggested (never the case title)', rules.defaultShareTitle([{ name: 'Maria Rivera', relationship: 'mother' }]), '');
check('a title is required', rules.validateShareTitle('  '), { error: 'Enter the name the team will see for this case.' });
check('and trimmed', rules.validateShareTitle(' Jordan R. '), { title: 'Jordan R.' });
ok('and kept short', 'error' in rules.validateShareTitle('x'.repeat(81)));

// ─── (b) Rows ────────────────────────────────────────────────────────────────
const home = rules.caseTeamFromJson({
  role: 'home',
  share_title: 'Jordan R.',
  team: [
    { org_id: 'a', name: 'Stone Family Coaching', status: 'active', invited_at: '2026-12-08T10:00:00Z', release_in_force: true,
      release_until: 'through Mar 8, 2027', scopes: ['progress', 'attendance', 'bogus'] },
    { org_id: 'b', name: 'Birch Therapy', status: 'invited', invited_at: '2026-12-08T11:00:00Z', release_in_force: false, scopes: [] },
    { org_id: '', name: 'No id', status: 'active' },
    { org_id: 'c', name: 'Weird', status: 'whatever' },
  ],
});
check('home: title and practices with a known status', [home.role, home.shareTitle, home.team.map((p) => p.orgId)], ['home', 'Jordan R.', ['a', 'b']]);
check('scopes are known ones, in the app order', home.team[0].scopes, ['attendance', 'progress']);

const paused = rules.caseTeamFromJson({ role: 'team', status: 'active', home_name: 'Cedar Interventions', paused: true, share_title: 'leak' });
check('paused: only the home practice name', paused, { role: 'team', status: 'active', homeName: 'Cedar Interventions', paused: true });
const team = rules.caseTeamFromJson({
  role: 'team', status: 'active', home_name: 'Cedar Interventions', paused: false, share_title: 'Jordan R.',
  release_until: 'until Discharge', scopes: ['progress'],
  team: [{ org_id: 'h', name: 'Cedar Interventions', is_home: true, is_me: false }, { org_id: 'a', name: 'Stone', is_home: false, is_me: true }],
});
check('team view', [team.paused, team.shareTitle, team.releaseUntil, team.scopes, team.team.length], [false, 'Jordan R.', 'until Discharge', ['progress'], 2]);
check('unknown answers are dropped', [rules.caseTeamFromJson(null), rules.caseTeamFromJson({ role: 'x' }), rules.caseTeamFromJson({ role: 'team', status: 'left' })], [null, null, null]);

const shared = rules.sharedCasesFromRows([
  { case_id: 'k1', status: 'active', home_name: 'Cedar', access: true, share_title: 'Jordan R.', release_until: 'through Mar 8, 2027',
    invited_at: '2026-12-08T10:00:00Z', last_post_at: '2026-12-08T12:00:00Z' },
  { case_id: 'k2', status: 'invited', home_name: 'Pine', access: false, share_title: 'leak', release_until: 'leak', last_post_at: 'leak' },
  { case_id: 'k3', status: 'removed', home_name: 'Gone', access: true },
]);
check('Shared with me: current rows only', shared.map((row) => row.caseId), ['k1', 'k2']);
check('a paused row carries no title, dates or activity', [shared[1].shareTitle, shared[1].releaseUntil, shared[1].lastPostAt], [null, null, null]);

const posts = rules.postsFromRows([
  { id: 'p1', scope: 'progress', body: 'Older', created_at: '2026-12-08T10:00:00Z', author_name: 'Holly', author_org_name: 'Cedar', from_home: true },
  { id: 'p2', scope: 'attendance', body: 'Newer', created_at: '2026-12-08T11:00:00Z', edited_at: '2026-12-08T11:05:00Z', author_name: 'Tess',
    author_org_name: 'Stone', from_home: false, own_practice: true, mine: true, can_edit: true },
  { id: 'p3', scope: 'nonsense', body: 'x', created_at: '2026-12-08T12:00:00Z' },
]);
check('posts: known scopes, newest first', posts.map((post) => post.id), ['p2', 'p1']);
const candidates = rules.candidatesFromRows([
  { org_id: 'a', name: 'Stone', release_until: 'through Mar 8, 2027', scopes: ['progress'], status: 'active' },
  { org_id: 'b', name: 'Birch', scopes: ['assessment'], status: null },
  { org_id: 'c', name: 'Lake', scopes: ['other'], status: 'removed' },
]);
check('invitable: not on the team now', rules.invitableCandidates(candidates).map((c) => c.orgId), ['b', 'c']);

// ─── (c) The home card ───────────────────────────────────────────────────────
check('chip: on the team', rules.homeStatusChip({ status: 'active', releaseInForce: true }), { label: 'On the team', tone: 'good' });
check('chip: on the team without a release reads paused', rules.homeStatusChip({ status: 'active', releaseInForce: false }), { label: 'Paused', tone: 'warn' });
check('chip: invited', rules.homeStatusChip({ status: 'invited', releaseInForce: true }).label, 'Invited');
check('chip: left', rules.homeStatusChip({ status: 'left', releaseInForce: true }).label, 'Left');
check('release text in force', rules.homeReleaseText(home.team[0]),
  'Client release through Mar 8, 2027. They may read and post: Attendance, Progress.');
ok('release text without a release says they see nothing', rules.homeReleaseText(home.team[1]).startsWith('No client release in force'));
check('release line for the team', rules.releaseLine('through Mar 8, 2027'), "Shared under the client's release, through Mar 8, 2027.");
check('paused text', rules.PAUSED_TEXT, 'Access paused: no release in force.');

// ─── (d) Posts ───────────────────────────────────────────────────────────────
check('a kind of update is required', rules.validatePost(null, 'Hi', null), { error: 'Choose what kind of update this is.' });
check('a scope the release does not cover is refused', rules.validatePost('assessment', 'Hi', ['progress']),
  { error: "The client's release does not cover this kind of update." });
check('text is required', rules.validatePost('progress', '  ', ['progress']), { error: 'Write the update first.' });
check('a good post is trimmed', rules.validatePost('progress', ' Went well. ', ['progress']), { scope: 'progress', body: 'Went well.' });
check('home posts in any scope', rules.validatePost('discharge', 'Plan set', null), { scope: 'discharge', body: 'Plan set' });
ok('4,000 characters at most', 'error' in rules.validatePost('other', 'x'.repeat(4001), null));
const at = (iso) => new Date(iso);
check('editable for 15 minutes', rules.canStillEdit(posts[0] && { ...posts[0], mine: true, canEdit: true }, at('2026-12-08T11:15:00Z')), true);
check('not after', rules.canStillEdit({ ...posts[1], createdAt: '2026-12-08T10:00:00Z' }, at('2026-12-08T10:15:01Z')), false);
check('only your own', rules.canStillEdit({ ...posts[1], mine: false }, at('2026-12-08T11:01:00Z')), false);
check('the server must allow it too', rules.canStillEdit({ ...posts[1], canEdit: false }, at('2026-12-08T11:01:00Z')), false);
check('byline', rules.postByline(posts[0]), 'Tess · Stone · Attendance · edited');
check('people who posted, by practice', Array.from(rules.peopleByPractice(posts).entries()), [['Cedar', ['Holly']], ['Stone', ['Tess']]]);
check('error hints read plainly', rules.teamErrorMessage({ hint: 'paused', message: 'x' }, 'f'), 'Access paused: no release in force.');
check('edit window hint', rules.teamErrorMessage({ hint: 'edit_window' }, 'f'), 'A post can be edited for 15 minutes. Post a correction instead.');
check('missing migration', [rules.isMissingTeamSchema({ code: 'PGRST202' }), rules.isMissingTeamSchema({ code: 'P0002' })], [true, false]);

// ─── (e) The home timeline ───────────────────────────────────────────────────
const merged = rules.mergeTimeline(
  [{ id: 'e1', occurredAt: '2026-12-08T10:30:00Z' }, { id: 'e2', occurredAt: '2026-12-08T04:00:00-08:00' }],
  posts,
);
check('timeline: entries and posts, newest first', merged.map((item) => item.kind === 'event' ? item.event.id : item.post.id), ['e2', 'p2', 'e1', 'p1']);
check('a post from another practice is marked with it', rules.timelinePostLabel(posts[0]), 'From Stone · Attendance');
check('a home post says it went to the team', rules.timelinePostLabel(posts[1]), 'To the case team · Progress');
check('scope labels', rules.TEAM_SCOPES.map((scope) => scope.key), ['attendance', 'progress', 'assessment', 'treatment_plan', 'discharge', 'other']);

// ─── (f) The wiring ──────────────────────────────────────────────────────────
const api = read('src/lib/case-team.ts');
for (const rpc of ['get_case_team', 'list_case_team_posts', 'list_shared_cases', 'case_team_candidates', 'invite_case_team_practice',
  'set_case_share_title', 'remove_case_team_practice', 'respond_case_team_invite', 'leave_case_team', 'post_case_team_message', 'edit_case_team_post']) {
  ok(`the app calls ${rpc}`, api.includes(`'${rpc}'`));
  ok(`the migration defines ${rpc}`, migration.includes(`FUNCTION public.${rpc}(`));
}
ok('the app never reads the team tables directly', !/from\('case_team/.test(api) && !/from\('case_teams'/.test(api));
const push = read('src/lib/push.ts');
ok('push: the kind and its preference column', push.includes("'case_team_post'") && push.includes("case_team_post: preferences.caseTeamPost"));
ok('push: an older server without the column still saves the rest', /OPTIONAL_PREFERENCE_COLUMNS = \[[^\]]*'case_team_post'/.test(push));
const notifications = read('src/lib/notifications.ts');
ok('a tap opens the shared case', notifications.includes("case 'case_team_post':") && notifications.includes("target: 'shared_case'"));
const live = read('src/app/model/live.ts');
ok('the practice\'s own case opens its file; another practice\'s opens the shared sheet',
  live.includes("target === 'shared_case'") && live.includes('setSharedCaseId(caseId)'));
ok('a post push not on the case list reads again, then asks the server whose case it is (T-6)',
  live.includes("await refreshFromServer('pull').catch(() => undefined);") && live.includes("if (team?.view?.role === 'home') {")
  && live.indexOf("fetchCaseTeam(caseId)") < live.indexOf("setSharedCaseId(caseId)", live.indexOf("fetchCaseTeam(caseId)")));
{
  const attempt = rules.postAttemptFor(null, 'c1', 'progress', 'Doing well', () => 'post-1');
  check('a retried draft keeps its post id (T-3)', rules.postAttemptFor(attempt, 'c1', 'progress', 'Doing well', () => 'post-2').id, 'post-1');
  check('a changed draft gets a new one', rules.postAttemptFor(attempt, 'c1', 'progress', 'Doing well today', () => 'post-2').id, 'post-2');
  check('another case gets a new one', rules.postAttemptFor(attempt, 'c2', 'progress', 'Doing well', () => 'post-3').id, 'post-3');
  for (const rel of ['src/app/sheets/CaseTeamSection.tsx', 'src/app/sheets/SharedCaseSheet.tsx']) {
    const source = read(rel);
    ok(`${rel} sends the draft's id and drops it after success`, source.includes("postAttemptFor(postAttempt.current, caseId, checked.scope, checked.body, () => makeId('post'))")
      && source.includes('await postToCaseTeam(attempt.id, caseId, checked.scope, checked.body);\n      postAttempt.current = null;')
      && !source.includes("postToCaseTeam(makeId('post')"));
  }
}
const caseFile = read('src/app/sheets/CaseDetailModal.tsx');
ok('the case file shows the Case team card, not for a sample case', /\{!sampleCase && \(\s*<CaseTeamSection/.test(caseFile));
ok('the case timeline carries the team posts', caseFile.includes('<CaseTimelineWithTeam'));
ok('Cases lists Shared with me', read('src/app/screens/CasesScreen.tsx').includes('<SharedWithMeSection'));
ok('App renders the shared case sheet', read('App.tsx').includes('<SharedCaseSheet'));
const sheet = read('src/app/sheets/SharedCaseSheet.tsx');
ok('the shared sheet never touches the case file, contacts, documents or money',
  !/caseContacts|caseDocuments|case_payments|quotedAmount|paidAmount|list_case_releases/.test(sheet));
// Audit round 3: a team practice posts to the home practice only (A-2,
// Matt's T-2); Shared with me reads again after each refresh (C-2).
ok('a team practice posts to the home practice, by name', sheet.includes('POST TO {view.homeName.toUpperCase()}')
  && sheet.includes('<Text style={styles.primaryButtonText}>Post to {view.homeName}</Text>')
  && sheet.includes("Other practices on this team don't see your posts.")
  && !sheet.includes('POST TO THE CASE TEAM') && !sheet.includes('Post to the team'));
ok('the home practice view still posts to the team', read('src/app/sheets/CaseTeamSection.tsx').includes('POST TO THE CASE TEAM'));
ok('Shared with me reads again after a refresh', sheet.includes('}, [openCaseId, refreshKey]);')
  && read('src/app/screens/CasesScreen.tsx').includes('refreshKey={app.serverRefreshCount}')
  && read('src/app/model/session.ts').includes('setServerRefreshCount((count) => count + 1);'));

// ─── (g) The migration ───────────────────────────────────────────────────────
ok('ASCII only', /^[\x00-\x7F]*$/.test(migration));
ok('no backslashes', !migration.includes('\\'));
ok('wrapped in BEGIN/COMMIT', /^BEGIN;$/m.test(migration) && /^COMMIT;$/m.test(migration));
for (const table of ['case_teams', 'case_team_practices', 'case_team_posts']) {
  ok(`${table}: RLS on`, migration.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`));
  ok(`${table}: no client grants`, migration.includes(`REVOKE ALL ON public.${table} FROM PUBLIC, anon, authenticated;`)
    && !new RegExp(`GRANT [A-Z, ]+ ON public\\.${table} TO`).test(migration));
}
ok('every SECURITY DEFINER function pins search_path',
  (migration.match(/SECURITY DEFINER/g) || []).length === (migration.match(/SECURITY DEFINER\s*\n\s*SET search_path/g) || []).length);
ok('the gate keeps its signature', migration.includes('CREATE OR REPLACE FUNCTION public.case_release_active(\n  p_case_id uuid,\n  p_recipient_org uuid DEFAULT NULL,\n  p_recipient_listing uuid DEFAULT NULL,\n  p_scope text DEFAULT NULL\n)'));
ok('the gate is still for authenticated and service_role only',
  migration.includes('GRANT EXECUTE ON FUNCTION public.case_release_active(uuid, uuid, uuid, text) TO authenticated, service_role;'));
ok('the edit window is 15 minutes in the server too', migration.includes("interval '15 minutes'") && rules.EDIT_WINDOW_MINUTES === 15);
ok('the push data is the case id only', migration.includes("'case_team_post', jsonb_build_object('case_id', p_case_id)"));
ok('the preference defaults on', migration.includes('ADD COLUMN IF NOT EXISTS case_team_post boolean NOT NULL DEFAULT true'));
ok('the outbox kind list keeps every earlier kind',
  ['new_lead', 'assigned_to_me', 'overdue_mine', 'directory_decision', 'directory_submission', 'bed_opened', 'placement_response']
    .every((kind) => migration.includes(`'${kind}'`)));

console.log(`case-team-test: ${checks} checks passed`);
