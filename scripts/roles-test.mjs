// Practice roles (docs/PRACTICE_ROLES.md, migration
// 20261208100000_practice_roles.sql): the app's pure role rules, how a case
// reads its payment values, the per-person view lines, and static checks on
// the migration and the screens that must hide money from Staff.
// Run with: node scripts/roles-test.mjs

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(repoRoot, 'node_modules', '.cache', 'roles-test');
const require = createRequire(import.meta.url);
const ts = require(path.join(repoRoot, 'node_modules', 'typescript'));
const read = (rel) => readFileSync(path.join(repoRoot, rel), 'utf8');

function transpileTo(relSrc, outName) {
  const js = ts.transpileModule(read(relSrc), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const outPath = path.join(tmpDir, outName);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, js);
  return outPath;
}

let checks = 0;
const check = (fn) => { fn(); checks += 1; };

const roles = require(transpileTo('src/lib/roles.ts', 'lib/roles.js'));

// ─── Roles ──────────────────────────────────────────────────────────────────
check(() => assert.equal(roles.parseRole('owner'), 'owner'));
check(() => assert.equal(roles.parseRole('admin'), 'admin'));
check(() => assert.equal(roles.parseRole('member'), 'member'));
check(() => assert.equal(roles.parseRole('something-new'), 'member', 'an unknown role is the least access'));
check(() => assert.equal(roles.parseRole(null), 'member'));
check(() => assert.deepEqual(['owner', 'admin', 'member'].map(roles.roleLabel), ['Owner', 'Admin', 'Staff']));
check(() => assert.deepEqual(['owner', 'admin', 'member'].map(roles.canSeeMoney), [true, true, false]));
check(() => assert.deepEqual(['owner', 'admin', 'member'].map(roles.canManageTeam), [true, true, false]));
check(() => assert.match(roles.roleDescription('member'), /no payments/));

const me = 'AAAA0000-0000-0000-0000-000000000001';
const members = [
  { userId: 'aaaa0000-0000-0000-0000-000000000001', role: 'admin' },
  { userId: 'bbbb', role: 'owner' },
  { userId: 'cccc', role: 'member' },
];
check(() => assert.equal(roles.myRoleIn(members, me), 'admin', 'ids compare in lower case'));
// Audit C2: before the list loads the role is the one saved on the device,
// and Staff (no money) when none was ever saved; a solo workspace's only
// member is its owner.
check(() => assert.equal(roles.myRoleIn([], me), 'member', 'no list yet and nothing saved: Staff'));
check(() => assert.equal(roles.myRoleIn([], me, roles.roleWhenUnknown(null)), 'member'));
check(() => assert.equal(roles.myRoleIn([], me, roles.roleWhenUnknown({ role: 'owner', solo: true })), 'owner', 'saved solo: the owner'));
check(() => assert.equal(roles.myRoleIn([], me, roles.roleWhenUnknown({ role: 'admin', solo: false })), 'admin', 'saved admin of a team'));
check(() => assert.equal(roles.myRoleIn([], me, roles.roleWhenUnknown({ role: 'member', solo: false })), 'member'));
check(() => assert.equal(roles.roleWhenUnknown({ role: 'member', solo: true }), 'owner', 'a solo workspace has only its owner'));
check(() => assert.equal(roles.myRoleIn(members, me, 'owner'), 'admin', 'a loaded list always wins'));
check(() => assert.deepEqual(roles.parseSavedRole({ role: 'admin', solo: false }), { role: 'admin', solo: false }));
check(() => assert.deepEqual(roles.parseSavedRole({ role: 'weird', solo: true }), { role: 'member', solo: true }));
check(() => assert.equal(roles.parseSavedRole({ role: 'owner' }), null));
check(() => assert.equal(roles.parseSavedRole(null), null));
check(() => assert.deepEqual(roles.caseWithoutMoney({ id: 'c', paymentStatus: 'partial', paidAmount: 900, quotedAmount: 5000 }), { id: 'c', paymentStatus: 'quoted', paidAmount: 0, quotedAmount: 5000 }, 'a downgrade keeps the quote, drops what was paid'));
check(() => assert.deepEqual(roles.caseWithoutMoney({ id: 'c', paymentStatus: 'paid', paidAmount: 900, quotedAmount: null }), { id: 'c', paymentStatus: 'none', paidAmount: 0, quotedAmount: null }));
{
  const unchanged = { id: 'c', paymentStatus: 'quoted', paidAmount: 0, quotedAmount: 10 };
  check(() => assert.equal(roles.caseWithoutMoney(unchanged), unchanged, 'nothing to drop: the same object'));
}
check(() => assert.equal(roles.myRoleIn([{ userId: 'zzz', role: 'owner' }], me), 'member', 'not in the list: least access'));

// Owner: everything on others, never on themselves.
check(() => assert.deepEqual(roles.memberActions('owner', 'bbbb', { userId: 'cccc', role: 'member' }), ['make_admin', 'make_owner', 'remove']));
check(() => assert.deepEqual(roles.memberActions('owner', 'bbbb', { userId: 'aaaa', role: 'admin' }), ['make_staff', 'make_owner', 'remove']));
check(() => assert.deepEqual(roles.memberActions('owner', 'bbbb', { userId: 'bbbb', role: 'owner' }), []));
// Admin: never touches the owner, never makes an owner, may step down.
check(() => assert.deepEqual(roles.memberActions('admin', 'aaaa', { userId: 'bbbb', role: 'owner' }), []));
check(() => assert.deepEqual(roles.memberActions('admin', 'aaaa', { userId: 'cccc', role: 'member' }), ['make_admin', 'remove']));
check(() => assert.deepEqual(roles.memberActions('admin', 'aaaa', { userId: 'dddd', role: 'admin' }), ['make_staff', 'remove']));
check(() => assert.deepEqual(roles.memberActions('admin', 'AAAA', { userId: 'aaaa', role: 'admin' }), ['make_staff']));
// Staff: nothing.
check(() => assert.deepEqual(roles.memberActions('member', 'cccc', { userId: 'dddd', role: 'member' }), []));
check(() => assert.deepEqual(roles.memberActions('member', 'cccc', { userId: 'cccc', role: 'member' }), []));
check(() => assert.deepEqual(['make_admin', 'make_staff', 'make_owner', 'remove'].map(roles.memberActionLabel), ['Make admin', 'Make staff', 'Make owner', 'Remove']));

// ─── Payment values on a case ───────────────────────────────────────────────
check(() => assert.equal(roles.effectivePaymentStatus('paid', null), 'paid'));
check(() => assert.equal(roles.effectivePaymentStatus('refunded', 500), 'refunded'));
check(() => assert.equal(roles.effectivePaymentStatus('none', 500), 'quoted'));
check(() => assert.equal(roles.effectivePaymentStatus('quoted', null), 'none'));
check(() => assert.equal(roles.effectivePaymentStatus(null, null), 'none'));

const record = { id: 'c1', paymentStatus: 'partial', paidAmount: 900, quotedAmount: 5000 };
check(() => assert.deepEqual(roles.casePayment(record, null), { paymentStatus: 'partial', paidAmount: 900 }, 'no case_payments yet: the cases columns'));
check(() => assert.deepEqual(roles.casePayment(record, new Map()), { paymentStatus: 'quoted', paidAmount: 0 }, 'no row (Staff, or nothing paid): the quote only'));
check(() => assert.deepEqual(roles.casePayment({ ...record, quotedAmount: null }, new Map()), { paymentStatus: 'none', paidAmount: 0 }));
check(() => assert.deepEqual(
  roles.casePayment({ ...record, paymentStatus: 'quoted', paidAmount: 0 }, new Map([['c1', { case_id: 'c1', payment_status: 'deposit', paid_amount: '1500' }]])),
  { paymentStatus: 'deposit', paidAmount: 1500 },
  'the case_payments row wins over a blanked mirror',
));
check(() => assert.deepEqual(
  roles.casePayment(record, new Map([['c1', { case_id: 'c1', payment_status: 'none', paid_amount: 'x' }]])),
  { paymentStatus: 'quoted', paidAmount: 0 },
));

// ─── Per-person view ────────────────────────────────────────────────────────
check(() => assert.deepEqual([...roles.PERSON_VIEW_PERIODS], [7, 30, 90]));
check(() => assert.equal(roles.mapPersonWork({ display_name: 'x' }), null));
const work = roles.mapPersonWork({
  user_id: 'ABC', display_name: '', role: 'admin', open_cases: 3, leads_taken: '1', follow_ups_done: 0, follow_ups_overdue: -2, placements: 2.7,
});
check(() => assert.deepEqual(work, {
  userId: 'abc', displayName: 'Member', role: 'admin', openCases: 3, leadsTaken: 1, followUpsDone: 0, followUpsOverdue: 0, placements: 2,
}));
check(() => assert.equal(roles.personWorkLine(work), '3 open cases · 1 lead taken · 0 follow-ups done · 0 overdue · 2 placements'));

// ─── The migration ──────────────────────────────────────────────────────────
const migration = read('supabase/migrations/20261208100000_practice_roles.sql');
check(() => assert.ok(/^[\x00-\x7F]*$/.test(migration), 'migration is ASCII only'));
check(() => assert.ok(!migration.includes('\\'), 'migration has no backslashes'));
check(() => assert.match(migration.trim(), /^(--[^\n]*\n|\s)*BEGIN;/, 'migration starts with BEGIN'));
check(() => assert.match(migration.trim(), /COMMIT;$/, 'migration ends with COMMIT'));
for (const name of [
  'current_org_is_manager', 'org_has_staff', 'case_payments_refresh', 'cases_payment_mirror', 'record_case_payment',
  'update_case_payment_with_event', 'set_org_member_role', 'transfer_org_ownership', 'set_per_person_view', 'team_work_by_person',
  'practice_receipts_in', 'practice_coaching_due', 'save_case_payment', 'current_org_has_staff',
]) {
  check(() => assert.match(migration, new RegExp(`FUNCTION public\\.${name}\\(`), `defines ${name}`));
}
check(() => assert.match(migration, /CREATE TABLE public\.case_payments \(/));
check(() => assert.match(migration, /ALTER TABLE public\.case_payments ENABLE ROW LEVEL SECURITY/));
check(() => assert.ok(!/ALTER PUBLICATION supabase_realtime ADD TABLE public\.case_payments/.test(migration), 'payments never go to realtime'));
// Old builds: the signatures they call stay as they are.
check(() => assert.match(migration, /FUNCTION public\.record_case_payment\(\s*p_case_id uuid,\s*p_event_id uuid,\s*p_amount integer,\s*p_note text/));
check(() => assert.match(migration, /FUNCTION public\.update_case_payment_with_event\(\s*p_case_id uuid,\s*p_event_id uuid,\s*p_patch jsonb/));
// Older builds in a practice with Staff: their paid totals and statuses are
// refused with words that say to update; the current app has its own path.
const UPDATE_WORDS = 'Update ReferralFit to change payments.';
const oldRpc = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.update_case_payment_with_event('));
const oldRpcBody = oldRpc.slice(0, oldRpc.indexOf('$$;'));
check(() => assert.match(oldRpcBody, /current_org_has_staff\(\)/, 'the old RPC checks for Staff'));
check(() => assert.match(oldRpcBody, /p_patch \? 'paid_amount' THEN\s*RAISE EXCEPTION 'Update ReferralFit to change payments\./, 'an old paid total is refused'));
check(() => assert.match(oldRpcBody, /RETURN QUERY SELECT \* FROM public\.save_case_payment\(p_case_id, p_event_id, p_patch\);/, 'otherwise the old RPC is the new one'));
const mirrorFn = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.cases_payment_mirror()'));
check(() => assert.match(mirrorFn.slice(0, mirrorFn.indexOf('$$;')), /IF v_staff AND v_uid IS NOT NULL[\s\S]{0,200}NEW\.paid_amount IS DISTINCT FROM OLD\.paid_amount[\s\S]{0,400}Update ReferralFit to change payments\./, 'a direct money write where Staff are is refused'));
check(() => assert.ok(migration.split(UPDATE_WORDS).length - 1 >= 4, 'the same words everywhere'));
const casesSource = read('src/lib/cases.ts');
check(() => assert.match(casesSource, /supabase\.rpc\('save_case_payment', args\);\s*if \(error\?\.code === 'PGRST202' \|\| error\?\.code === '42883'\) \{\s*\(\{ data, error, status \} = await supabase\.rpc\('update_case_payment_with_event', args\)\);/, 'the app uses its own path, the old one only before the migration'));
check(() => assert.ok(!/from\('cases'\)\.update\(\{[^}]*paid_amount/.test(casesSource), 'the app never writes paid_amount on cases directly'));

check(() => assert.ok(!/DROP (TABLE|FUNCTION|COLUMN)[^;]*(payment_status|paid_amount|quoted_amount)/i.test(migration), 'no payment column dropped'));
// Every new SECURITY DEFINER function pins its search_path.
for (const match of migration.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\([\s\S]*?\$\$/g)) {
  if (/SECURITY DEFINER/.test(match[0])) check(() => assert.match(match[0], /SET search_path/, `${match[1]} pins search_path`));
}

// ─── Screens: Staff never get the money surfaces ────────────────────────────
const casesScreen = read('src/app/screens/CasesScreen.tsx');
check(() => assert.match(casesScreen, /\{canSeeMoney \? \(\s*<TouchableOpacity[\s\S]*?Open business dashboard/));
check(() => assert.match(casesScreen, /\{canSeeMoney \? \(\s*<View style=\{styles\.caseRevenueCard\}>/));
const detail = read('src/app/sheets/CaseDetailModal.tsx');
check(() => assert.match(detail, /casePaymentForm && canSeeMoney/));
check(() => assert.match(detail, /!canSeeMoney \? null : sampleCase/));
check(() => assert.match(read('App.tsx'), /visible=\{showBusinessDashboard && app\.canSeeMoney\}/));
check(() => assert.match(read('src/lib/PracticeCasePanel.tsx'), /canSeeMoney && !!receipts\.length/));
check(() => assert.match(read('src/lib/cases.ts'), /from\('case_payments'\)/));

// ─── Audit round 1: the app side (C1, C2, C3, A1, C4) ─────────────────────
const session = read('src/app/model/session.ts');
// C2: the role saved on the device decides money before the list loads; the
// list is read before the server's cases; a step down drops what was shown.
check(() => assert.match(session, /const myRole: OrgRole = myRoleIn\(members, activeUserId, roleWhenUnknown\(savedRole\)\);/));
check(() => assert.match(session, /const savedRole = await readSavedRole\(userId, orgId\);[\s\S]{0,300}const launchCase = canSeeMoneyFor\(roleWhenUnknown\(savedRole\)\) \? \(record: CaseRecord\) => record : caseWithoutMoney;/, 'the saved copy shows money only to a role that sees it'));
check(() => assert.match(session, /setCases\(launchCopy\.caseList\.list\.cases\.map\(launchCase\)\);/));
check(() => assert.match(session, /const membersRead = offlineBound \? null : fetchWorkspaceMembers\(\)[\s\S]*?if \(launchMembers\) setMembers\(launchMembers\);\s*const result = await hydrate\(userId\);/, 'members load before the server copy of the cases'));
check(() => assert.match(session, /void persistSavedRole\(userId, orgId, \{ role: myRole, solo: members\.length === 1 \}\);/));
check(() => assert.match(session, /if \(canSeeMoney \|\| !before\) return;\s*setCases\(\(current\) => current\.map\(caseWithoutMoney\)\);\s*setCaseEvents\(\(current\) => current\.filter\(\(event\) => event\.kind !== 'payment'\)\);/, 'a step down drops paid amounts and payment entries'));
check(() => assert.match(session, /setMembers\(\[\]\);\s*setSavedRole\(null\);/, 'an account change forgets the saved role in memory'));
check(() => assert.match(detail, /caseEvents\.filter\(\(event\) => canSeeMoney \|\| event\.kind !== 'payment'\)/, 'the timeline hides payment entries without money'));
const store = read('src/lib/store.ts');
const savedRoleSource = read('src/lib/saved-role.ts');
check(() => assert.match(savedRoleSource, /export const ROLE_KEY_PREFIX = 'referralfit-role-v1:';/));
check(() => assert.match(store, /const ROLE_KEY_PREFIX = 'referralfit-role-v1:';/, 'store.ts wipes the same key'));
check(() => assert.match(store, /const ACCOUNT_DATA_PREFIXES = \[[\s\S]{0,300}ROLE_KEY_PREFIX,/, 'the web wipe removes it'));
check(() => assert.ok((store.match(/accountStorageKey\(ROLE_KEY_PREFIX, fence\.userId\)/g) || []).length === 3, 'a workspace change, a join and an account deletion remove it'));
// C1: a role change in the same workspace never resets the account.
const realtime = session.slice(session.indexOf("table: 'org_members'"), session.indexOf('.subscribe();', session.indexOf("table: 'org_members'")));
check(() => assert.match(realtime, /if \(orgId === activeOrgIdRef\.current\) \{[\s\S]{0,600}if \(nextRole !== myRoleRef\.current\) applyOwnRoleChange\(userId, nextRole\);\s*return;\s*\}/));
check(() => assert.doesNotMatch(realtime.slice(0, realtime.indexOf('await bindLocalWorkspace')), /setWorkspaceEpoch/, 'same workspace: no epoch bump'));
check(() => assert.match(session, /const applyOwnRoleChange = useCallback\(\(userId: string, nextRole: OrgRole\) => \{[\s\S]{0,500}void refreshFromServerRef\.current\?\.\('pull'\)/, 'read again in place'));
const workspaceScreen = read('src/lib/WorkspaceScreen.tsx');
check(() => assert.match(workspaceScreen, /await transferWorkspaceOwnership\(member\.userId\);\s*await load\(\);[\s\S]{0,100}onRoleChanged\('admin'\);/, 'giving ownership away reads again in place, once'));
check(() => assert.match(workspaceScreen, /if \(isMe\) onRoleChanged\(role\);/));
check(() => assert.match(read('App.tsx'), /onRoleChanged=\{\(role\) => app\.applyOwnRoleChange\(activeUserId, role\)\}/));
check(() => assert.match(detail, /<PracticeCasePanel key=\{`practice:\$\{app\.activeUserId\}\$\{record\.id\}\$\{canSeeMoney \? ':money' : ''\}`\}/, 'the case money panel is re-keyed on the role'));
// C3: the Business flag is cleared when money goes away.
const casesModel = read('src/app/model/cases.ts');
check(() => assert.match(casesModel, /if \(canSeeMoney\) return;\s*if \(showBusinessDashboard\) setShowBusinessDashboard\(false\);\s*if \(casePaymentForm\) setCasePaymentForm\(null\);/));
check(() => assert.match(casesModel, /\(showBusinessDashboard && canSeeMoney\)/, 'a hidden Business sheet never counts as open'));
// A1: Cancel on each open invite code.
const org = read('src/lib/org.ts');
check(() => assert.match(org, /supabase\.rpc\('revoke_org_invite', \{ p_invite_id: inviteId \}\);[\s\S]{0,200}if \(missingFunction\(error\)\) throw new StoreError\('Codes cannot be cancelled yet\./));
check(() => assert.match(workspaceScreen, /await revokeWorkspaceInvite\(inviteId\);\s*await load\(\);/));
check(() => assert.match(workspaceScreen, /accessibilityLabel=\{`Cancel invite code \$\{invite\.code\}`\}/));
// C4: the device's own date for overdue, with a fallback for an older server.
check(() => assert.match(org, /supabase\.rpc\('team_work_by_person', \{ p_days: days, p_today: today \}\);\s*if \(error && missingFunction\(error\)\) \(\{ data, error \} = await supabase\.rpc\('team_work_by_person', \{ p_days: days \}\)\);/));
check(() => assert.match(org, /function missingFunction\(error[^)]*\): boolean \{\s*return error\?\.code === 'PGRST202' \|\| error\?\.code === '42883';/));

// Audit round 2 (G-2, G-3): a role change in place never comes back through
// a refresh that read before it; an offline case list shows money only to a
// role that sees it.
{
  const own = { paymentStatus: 'paid', paidAmount: 500, quotedAmount: 500 };
  check(() => assert.equal(roles.casesForRole([own], 'cache', 'member')[0].paidAmount, 0, 'saved copy, Staff: no money'));
  check(() => assert.equal(roles.casesForRole([own], 'cache', 'admin')[0], own, 'saved copy, Admin: as saved'));
  check(() => assert.equal(roles.casesForRole([own], 'remote', 'member')[0], own, 'the server already strips it'));
  const sessionSource = read('src/app/model/session.ts');
  const change = sessionSource.slice(sessionSource.indexOf('const applyOwnRoleChange'), sessionSource.indexOf('// Membership changes can happen'));
  check(() => assert.ok(change.indexOf('ownRoleSerialRef.current += 1;') > 0 && change.includes('void running.then(again, again);'), 'waits for the running refresh, then reads again'));
  check(() => assert.match(sessionSource, /const stillCurrent = \(\) => generation === authGenerationRef\.current && activeUserIdRef\.current === userId\s*&& roleSerial === ownRoleSerialRef\.current;/));
  check(() => assert.match(sessionSource, /setCases\(casesForRole\(caseLoad\.list\.cases, caseLoad\.source, myRoleRef\.current\)\);/));
  check(() => assert.match(sessionSource, /setCases\(caseListLoad \? casesForRole\(activeCaseList, caseListLoad\.source, listRole\) : activeCaseList\);/));
  check(() => assert.match(read('src/app/model/cases.ts'), /setCases\(casesForRole\(load\.list\.cases, load\.source, myRoleRef\.current\)\);/));
}

// Matt 2026-12-08: admins edit the practice's profile (directory listing,
// name, intake link, first-call target). Billing, ownership and deleting the
// practice stay the owner's.
{
  check(() => assert.deepEqual(['owner', 'admin', 'member'].map(roles.canEditPractice), [true, true, false]));
  const screen = read('src/lib/WorkspaceScreen.tsx');
  check(() => assert.match(screen, /const editsPractice = workspace \? canEditPractice\(workspace\.myRole\) : false;/));
  check(() => assert.match(screen, /\{editsPractice \? \(\s*<TouchableOpacity accessibilityRole="button" onPress=\{\(\) => setEditingName/));
  check(() => assert.match(screen, /\{editsPractice \? \(\s*<TouchableOpacity accessibilityRole="button" accessibilityLabel="Make a new intake link"/));
  check(() => assert.match(screen, /disabled=\{!editsPractice(?: \|\| busy)?\}/));
  check(() => assert.match(screen, /function saveTarget\(\) \{[\s\S]{0,300}if \(busy\) return;[\s\S]{0,200}setEditingTarget\(null\)/, 'a busy workspace keeps the target editor open'));
  check(() => assert.match(read('src/lib/directory.ts'), /const canEdit = roleResult\.data === 'owner' \|\| roleResult\.data === 'admin';/));
  const orgSource = read('src/lib/org.ts');
  check(() => assert.equal((orgSource.match(/if \(Array\.isArray\(data\) && !data\.length\) throw new StoreError\(NOT_SAVED_FOR_ROLE, false\);/g) || []).length, 2, 'an older server that changes nothing says so'));
}

console.log(`roles: ${checks} checks passed`);
