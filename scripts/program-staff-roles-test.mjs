// Program staff roles (migration 20261208110000_program_staff_roles.sql,
// docs/PROGRAM_STAFF_ROLES.md): the portal's role rules and invitation
// links, the portal hiding what a role cannot use, and the migration's paste
// rules. The database tests (supabase/tests/program_staff_roles_test.sql)
// cover what each role can reach.
// Run with: node scripts/program-staff-roles-test.mjs

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(repoRoot, 'node_modules', '.cache', 'program-staff-roles-test');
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

const rules = require(transpileTo('portal/src/staff-rules.ts', 'staff-rules.js'));
const migration = read('supabase/migrations/20261208110000_program_staff_roles.sql');

// ─── What the portal shows each role ────────────────────────────────────────
const access = (role, capabilities) => rules.toCenterAccess({ global_partner_id: 'L1', role, capabilities });

check(() => assert.equal(rules.toCenterAccess(null), null));
check(() => assert.equal(rules.toCenterAccess({ global_partner_id: 'L1', role: 'owner', capabilities: ['staff'] }), null,
  'a role this portal does not know gets nothing'));
check(() => assert.equal(rules.toCenterAccess({ global_partner_id: '', role: 'director', capabilities: [] }), null));
check(() => assert.deepEqual(access('marketing', ['counts', 'view', 'listing', 'nonsense']).capabilities, ['view', 'counts', 'listing'],
  'only known capabilities, in one order'));
check(() => {
  const marketing = access('marketing', ['view', 'counts', 'listing']);
  assert.equal(rules.can(marketing, 'listing'), true);
  assert.equal(rules.can(marketing, 'counts'), true);
  assert.equal(rules.can(marketing, 'clients'), false);
  assert.equal(rules.can(marketing, 'beds'), false);
  assert.equal(rules.can(marketing, 'staff'), false);
  assert.equal(rules.can(null, 'view'), false);
});
check(() => assert.deepEqual(rules.fullAccess('L1'), {
  listingId: 'L1', role: 'director', capabilities: ['view', 'counts', 'listing', 'beds', 'clients', 'staff'],
}, 'a database without roles: the one manager keeps everything'));
check(() => {
  const list = /ARRAY\['view', 'counts', 'listing', 'beds', 'clients', 'staff'\]/.exec(migration);
  assert.ok(list, 'the migration lists the capabilities in the order the portal knows');
  assert.deepEqual(rules.fullAccess('x').capabilities, ['view', 'counts', 'listing', 'beds', 'clients', 'staff']);
});
check(() => {
  // The database's role table, read from the migration, matches what the
  // portal says about each role.
  const row = (cap) => new RegExp(`WHEN '${cap}'\\s+THEN ([^\\n]+)`).exec(migration)[1];
  assert.match(row('clients'), /\('director', 'admissions'\)/);
  assert.match(row('beds'), /\('director', 'admissions'\)/);
  assert.match(row('listing'), /\('director', 'marketing'\)/);
  assert.match(row('staff'), /p_role = 'director'/);
  assert.match(row('counts'), /\('director', 'admissions', 'marketing'\)/);
  assert.match(rules.ROLE_HELP.marketing, /never sees client or family details/i);
  assert.match(rules.ROLE_HELP.admissions, /client and family details/i);
});
check(() => assert.deepEqual(rules.STAFF_ROLES, ['director', 'admissions', 'marketing']));

// ─── Invitation links ───────────────────────────────────────────────────────
const token = 'ab'.repeat(32);
check(() => assert.equal(rules.staffInviteTokenFromLocation('/join', `#${token}`), token));
check(() => assert.equal(rules.staffInviteTokenFromLocation('/join/', `#${token.toUpperCase()}`), token, 'case does not matter'));
check(() => assert.equal(rules.staffInviteTokenFromLocation('/i', `#${token}`), null, 'a program invitation is not a staff invitation'));
check(() => assert.equal(rules.staffInviteTokenFromLocation('/join', '#abc'), null));
check(() => assert.equal(rules.staffInviteToken(`https://portal.referralfit.com/join#${token}`), token, 'a pasted link'));
check(() => assert.equal(rules.staffInviteToken(` ${token} `), token, 'a pasted token'));
check(() => assert.equal(rules.staffInviteToken(`https://evil.example/join#${token}x`), null));
check(() => assert.equal(rules.staffInviteLink('https://portal.referralfit.com/', token), `https://portal.referralfit.com/join#${token}`,
  'the token travels in the fragment, never to a server log'));
check(() => {
  const invite = rules.toStaffInvite({ listing_name: ' Juniper Ridge Recovery ', role: 'admissions', status: 'open' });
  assert.deepEqual(invite, { listingName: 'Juniper Ridge Recovery', role: 'admissions', status: 'open' });
  assert.equal(rules.staffInviteHeadline(invite), 'Join Juniper Ridge Recovery on ReferralFit as Admissions');
  assert.equal(rules.staffInviteStatusNote(invite), '');
});
check(() => assert.equal(rules.toStaffInvite({ listing_name: 'X', role: 'admissions', status: 'weird' }).status, 'inactive',
  'an answer this portal does not know never reads open'));
check(() => assert.equal(rules.toStaffInvite({ listing_name: 'X', role: 'boss', status: 'open' }), null));
check(() => assert.match(rules.staffInviteStatusNote({ listingName: 'X', role: 'marketing', status: 'used' }), /already used/));
check(() => {
  const message = rules.staffInviteMessage('Juniper Ridge Recovery', 'marketing', `https://portal.referralfit.com/join#${token}`);
  assert.equal(message, `You're invited to join Juniper Ridge Recovery on ReferralFit as Marketing. Open this link within 7 days and sign in or create an account: https://portal.referralfit.com/join#${token}`);
});
check(() => {
  const now = new Date('2026-12-08T12:00:00Z');
  assert.equal(rules.expiresText('2026-12-15T12:00:00Z', now), 'expires in 7 days');
  assert.equal(rules.expiresText('2026-12-09T11:00:00Z', now), 'expires tomorrow');
  assert.equal(rules.expiresText('2026-12-08T11:00:00Z', now), 'expires today');
  assert.equal(rules.expiresText('nope', now), '');
});

// ─── The portal hides what a role cannot use ────────────────────────────────
const app = read('portal/src/App.tsx');
const staffPage = read('portal/src/Staff.tsx');
const referrals = read('portal/src/ProgramReferrals.tsx');
check(() => assert.match(app, /supabase\.rpc\('my_center_access'\)/, 'the portal asks the database for the role'));
check(() => assert.match(app, /PGRST202[\s\S]{0,800}fullAccess\(membership\.global_partner_id\)/,
  'on a database without roles it falls back to the old single manager'));
check(() => assert.match(app, /can\(access, 'clients'\) \? <PlacementRequests/, 'placement requests: Director and Admissions'));
check(() => assert.match(app, /can\(access, 'clients'\) \? \(\s*<ProgramReferrals onNotice=\{setNotice\} onError=\{setError\} \/>\s*\) : can\(access, 'counts'\) \? \(\s*<ProgramReferrals [^>]*countsOnly \/>/,
  'referrals in full for Admissions and Directors, counts only for Marketing'));
check(() => assert.match(app, /carriesBeds\(listing\.types\) && can\(access, 'beds'\)/, 'beds: Director and Admissions'));
check(() => assert.match(app, /can\(access, 'listing'\) \? \(<>\s*<Credentials/, 'the listing editor and credentials: Director and Marketing'));
check(() => assert.match(app, /can\(access, 'staff'\) \? \(\s*<Staff/, 'staff: Directors only'));
check(() => assert.match(app, /if \(can\(nextAccess, 'beds'\)\) await loadBeds/, 'bed counts are not even loaded for Marketing'));
check(() => assert.match(app, /join_center_staff/));
check(() => assert.match(app, /\(claim\|i\|join\)/, 'the join token leaves the address bar'));
check(() => assert.match(referrals, /countsOnly \? Promise\.resolve\(\{ data: \[\], error: null \}\) : supabase\.rpc\('list_program_referrals'\)/,
  'counts only never asks for the families'));
check(() => {
  for (const rpc of ['list_center_staff', 'list_center_staff_invites', 'create_center_staff_invite', 'revoke_center_staff_invite',
    'set_center_staff_role', 'remove_center_staff']) {
    assert.ok(staffPage.includes(`'${rpc}'`), rpc);
  }
});

// ─── The migration ──────────────────────────────────────────────────────────
check(() => assert.ok(/^[\x00-\x7F]*$/.test(migration), 'ASCII only'));
check(() => assert.ok(!migration.includes('\\'), 'no backslash anywhere'));
check(() => assert.ok(/^BEGIN;$/m.test(migration) && migration.trim().endsWith('COMMIT;'), 'one transaction'));
check(() => assert.ok(!/DROP (TABLE|FUNCTION|COLUMN)/i.test(migration), 'nothing an older build uses is dropped'));
check(() => assert.match(migration, /ALTER TABLE public\.center_staff_invites ENABLE ROW LEVEL SECURITY/));
check(() => assert.match(migration, /REVOKE ALL ON public\.center_staff_invites FROM PUBLIC, anon, authenticated/));

const docs = read('docs/PROGRAM_STAFF_ROLES.md');
check(() => assert.match(docs, /center_can/));
check(() => assert.match(docs, /listing_caller_can/));
check(() => assert.match(docs, /center_staff_recipients/));
check(() => assert.match(read('package.json'), /node scripts\/program-staff-roles-test\.mjs/, 'in npm test'));

console.log(`program-staff-roles-test: ${checks} checks passed`);
