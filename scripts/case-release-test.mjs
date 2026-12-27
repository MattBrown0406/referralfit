// Releases of information on a case: the app's rules
// (src/lib/case-release-rules.ts) run in plain node, no build step (same
// transpile approach as program-referral-test).
//
//   (a) status: active / expiring / expired / revoked, the same as the server
//   (b) the chip, the until / scope / signer lines, sorting
//   (c) the form: validation and the RPC payload
//   (d) rows from list_case_releases
//   (e) the wiring: RPC names, the case file, sample cases, no compliance claim
//   (f) the migration: paste rules, grants, the gate and the server's constants

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(repoRoot, 'node_modules', '.cache', 'case-release-test');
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
const rules = require(transpileTo('src/lib/case-release-rules.ts', 'case-release-rules.js'));
const migration = read('supabase/migrations/20261208120000_case_releases.sql');

let checks = 0;
function check(label, actual, expected) {
  assert.deepEqual(actual, expected, label);
  checks += 1;
}
function ok(label, value) {
  assert.ok(value, label);
  checks += 1;
}

const today = '2026-12-08';
const base = {
  id: 'r1', caseId: 'c1', signerContactId: 'k1', signerName: 'Jordan', signerRelationship: 'self', clientSigned: true,
  recipientKind: 'partner', recipientPartnerId: 'p1', recipientListingId: 'g1', recipientOrgId: null, recipientName: 'Cedar House',
  scopes: { attendance: true, progress: true, assessment: false, treatment_plan: false, discharge: false }, shareOther: '',
  purpose: 'Coordinate care', signedOn: '2026-12-01', expiresOn: '2027-06-01', expiresEvent: '', signedHow: 'paper',
  documentId: null, documentLabel: '', note: '', revokedAt: null, revokedBy: null, revokeNote: '', reminderFollowUpId: null,
  createdAt: '2026-12-01T10:00:00Z', createdBy: 'u1', updatedAt: '2026-12-01T10:00:00Z',
};

// ─── (a) status ─────────────────────────────────────────────────────────────
{
  const { releaseStatus, addDays, daysLeft, isDay } = rules;
  check('addDays crosses a month and a year', [addDays('2026-12-25', 10), addDays('2027-03-01', -1), addDays('2028-02-28', 1)],
    ['2027-01-04', '2027-02-28', '2028-02-29']);
  check('isDay refuses impossible days', [isDay('2026-02-29'), isDay('2028-02-29'), isDay('2026-13-01'), isDay('12/08/2026'), isDay('2026-12-08')],
    [false, true, false, false, true]);
  check('more than 30 days out is active', releaseStatus({ revokedAt: null, expiresOn: addDays(today, 31) }, today), 'active');
  check('30 days out is expiring', releaseStatus({ revokedAt: null, expiresOn: addDays(today, 30) }, today), 'expiring');
  check('the last day is still in force (expiring)', releaseStatus({ revokedAt: null, expiresOn: today }, today), 'expiring');
  check('the day after the last day is expired', releaseStatus({ revokedAt: null, expiresOn: addDays(today, -1) }, today), 'expired');
  check('an event-only release stays active', releaseStatus({ revokedAt: null, expiresOn: null }, today), 'active');
  check('revoked wins over everything', [
    releaseStatus({ revokedAt: '2026-12-08T00:00:00Z', expiresOn: addDays(today, 100) }, today),
    releaseStatus({ revokedAt: '2026-12-08T00:00:00Z', expiresOn: addDays(today, -100) }, today),
  ], ['revoked', 'revoked']);
  // Audit round 2 (T-5): signed on a later day than the server's is not in force yet.
  check('a future signed date is not yet in force', releaseStatus({ revokedAt: null, expiresOn: addDays(today, 100), signedOn: addDays(today, 1) }, today), 'not_yet');
  check('signed today is in force', releaseStatus({ revokedAt: null, expiresOn: addDays(today, 100), signedOn: today }, today), 'active');
  check('revoked still wins', releaseStatus({ revokedAt: 'x', expiresOn: null, signedOn: addDays(today, 1) }, today), 'revoked');
  check('the server day is UTC', [rules.serverDay(new Date('2026-12-09T02:00:00Z')), rules.serverDay(new Date('2026-12-08T23:59:00Z'))], ['2026-12-09', '2026-12-08']);
  // T-4: an expired release is renewed with a new one, never edited.
  check('edit is offered while in force or not yet in force', [
    rules.canEditRelease({ revokedAt: null, expiresOn: today }, today),
    rules.canEditRelease({ revokedAt: null, expiresOn: addDays(today, -1) }, today),
    rules.canEditRelease({ revokedAt: 'x', expiresOn: null }, today),
    rules.canEditRelease({ revokedAt: null, expiresOn: null, signedOn: addDays(today, 1) }, today),
  ], [true, false, false, true]);
  check('days left', [daysLeft('2026-12-08', today), daysLeft('2026-12-09', today), daysLeft('2027-01-07', today), daysLeft(null, today)],
    [0, 1, 30, null]);
}

// ─── (b) the lines shown ────────────────────────────────────────────────────
{
  const { statusChip, untilText, scopeText, signerText, releaseDay, showsRedisclosureReminder, sortReleases, contactIsClient } = rules;
  check('chips', [
    statusChip({ revokedAt: null, expiresOn: '2027-06-01' }, today),
    statusChip({ revokedAt: null, expiresOn: '2026-12-08' }, today),
    statusChip({ revokedAt: null, expiresOn: '2026-12-09' }, today),
    statusChip({ revokedAt: null, expiresOn: '2026-12-20' }, today),
    statusChip({ revokedAt: null, expiresOn: '2026-12-01' }, today),
    statusChip({ revokedAt: 'x', expiresOn: null }, today),
  ], [
    { label: 'Active', tone: 'good' },
    { label: 'Ends today (UTC)', tone: 'warn' },
    { label: 'Expires tomorrow', tone: 'warn' },
    { label: 'Expires in 12 days', tone: 'warn' },
    { label: 'Expired', tone: 'off' },
    { label: 'Revoked', tone: 'off' },
  ]);
  check('a future signed date reads "Not yet in force"', statusChip({ revokedAt: null, expiresOn: '2027-06-01', signedOn: '2026-12-09' }, today),
    { label: 'Not yet in force', tone: 'warn' });
  check('days read like the server writes them', [releaseDay('2027-03-05'), releaseDay('2026-12-31')], ['Mar 5, 2027', 'Dec 31, 2026']);
  check('until', [
    untilText({ expiresOn: '2027-03-05', expiresEvent: '' }),
    untilText({ expiresOn: null, expiresEvent: ' discharge from treatment ' }),
    untilText({ expiresOn: '2027-03-05', expiresEvent: 'discharge' }),
  ], ['Through Mar 5, 2027', 'Until discharge from treatment', 'Through Mar 5, 2027 or discharge, whichever is first']);
  check('scope line', scopeText({ ...base, shareOther: ' Drug test results ' }), 'Attendance and participation · Progress · Drug test results');
  check('signer line', [signerText(base), signerText({ ...base, clientSigned: false, signerName: 'Maria', signerRelationship: 'mother' }),
    signerText({ ...base, clientSigned: false, signerName: 'Maria', signerRelationship: '' })],
  ['Jordan (client)', 'Maria (mother)', 'Maria']);
  check('the redisclosure reminder: client-signed and in force only', [
    showsRedisclosureReminder(base, today),
    showsRedisclosureReminder({ ...base, clientSigned: false }, today),
    showsRedisclosureReminder({ ...base, revokedAt: 'x' }, today),
    showsRedisclosureReminder({ ...base, expiresOn: '2026-12-01' }, today),
    showsRedisclosureReminder({ ...base, expiresOn: '2026-12-20' }, today),
  ], [true, false, false, false, true]);
  check('the client is recognized by relationship', ['self', 'Client', 'subject', 'mother', ''].map(contactIsClient), [true, true, true, false, false]);
  const sorted = sortReleases([
    { ...base, id: 'revoked', revokedAt: 'x', signedOn: '2026-12-07' },
    { ...base, id: 'expired', expiresOn: '2026-12-01', signedOn: '2026-01-01' },
    { ...base, id: 'later', expiresOn: '2027-06-01' },
    { ...base, id: 'event', expiresOn: null, expiresEvent: 'discharge' },
    { ...base, id: 'soon', expiresOn: '2026-12-20' },
  ], today).map((release) => release.id);
  check('in force first by soonest expiry, then expired, then revoked', sorted, ['soon', 'later', 'event', 'expired', 'revoked']);
}

// ─── (c) the form ──────────────────────────────────────────────────────────
{
  const { emptyReleaseForm, formFromRelease, validateReleaseForm } = rules;
  const empty = emptyReleaseForm('rel-1', today);
  check('a new form starts signed today, nothing chosen', [empty.signedOn, empty.signedHow, empty.recipientKind, empty.clientSigned], [today, '', 'partner', false]);
  const good = { ...empty, signerContactId: 'k1', signerName: 'Jordan', signerRelationship: 'self', clientSigned: true,
    recipientPartnerId: 'p1', recipientName: 'Cedar House', scopes: { ...empty.scopes, progress: true },
    purpose: ' Coordinate care ', expiresOn: '2027-06-01', signedHow: 'paper', documentId: 'd1' };
  check('a complete form becomes the RPC argument', validateReleaseForm(good, 'c1', today), { payload: {
    id: 'rel-1', case_id: 'c1', signer_contact_id: 'k1', signer_name: 'Jordan', signer_relationship: 'self', client_signed: true,
    recipient_kind: 'partner', recipient_partner_id: 'p1', recipient_listing_id: null, recipient_name: 'Cedar House',
    share_attendance: false, share_progress: true, share_assessment: false, program_use: null, share_treatment_plan: false, share_discharge: false,
    share_other: '', purpose: 'Coordinate care', signed_on: today, expires_on: '2027-06-01', expires_event: '', signed_how: 'paper',
    document_id: 'd1', note: '',
  } });
  const permitted = { ...good, programUse: 'insurance', scopes: { ...good.scopes, assessment: true } };
  for (const patch of [{recipientName:'Another program'}, {recipientListingId:'new'}, {signerName:'New signer'},
    {documentId:'d2'}, {signedOn:'2025-01-01'}, {purpose:'Different purpose'}, {clientSigned:false}]) {
    check('reconfirm use on '+Object.keys(patch)[0], rules.applyReleasePatch(permitted,patch).programUse, undefined);
  }
  check('note keeps confirmed purpose', rules.applyReleasePatch(permitted,{note:'Filed'}).programUse,'insurance');
  check('explicit assessment use', validateReleaseForm(permitted,'c1',today).payload.program_use, 'insurance');
  check('use cleared on removed signature', validateReleaseForm({...permitted,clientSigned:false},'c1',today).payload.program_use, null);
  for(const allowed of [undefined,'insurance','clinical','both']) for(const request of ['insurance','clinical','both'])
    check('allowed '+allowed+' request '+request, rules.permittedUse(allowed,request), allowed==='both'||allowed===request);
  const errors = (form) => validateReleaseForm(form, 'c1', today).error;
  check('the first thing to fix', [
    errors({ ...good, signerContactId: '', signerName: ' ' }),
    errors({ ...good, recipientPartnerId: '' }),
    errors({ ...good, recipientKind: 'listing', recipientListingId: '' }),
    errors({ ...good, recipientKind: 'other', recipientName: '' }),
    errors({ ...good, scopes: { ...empty.scopes } }),
    errors({ ...good, purpose: '' }),
    errors({ ...good, signedOn: '12/08/2026' }),
    errors({ ...good, signedOn: '2026-12-15' }),
    errors({ ...good, expiresOn: '2027-02-30' }),
    errors({ ...good, expiresOn: '', expiresEvent: '' }),
    errors({ ...good, expiresOn: '2026-11-01' }),
    errors({ ...good, signedHow: '' }),
  ], [
    'Choose who signed the release.',
    'Choose who may receive the information.',
    'Choose who may receive the information.',
    'Enter who may receive the information.',
    'Check what may be shared.',
    'Enter the purpose of the release.',
    'Enter the date it was signed as YYYY-MM-DD.',
    'The signed date cannot be in the future.',
    'Enter the expiration date as YYYY-MM-DD.',
    'Enter when the release expires: a date, an event, or both.',
    'The release cannot expire before it was signed.',
    'Choose how it was signed.',
  ]);
  ok('other text alone is something to share', 'payload' in validateReleaseForm({ ...good, scopes: { ...empty.scopes }, shareOther: 'Lab results' }, 'c1', today));
  ok('an event alone is an expiration', 'payload' in validateReleaseForm({ ...good, expiresOn: '', expiresEvent: 'Discharge' }, 'c1', today));
  ok('tomorrow is allowed (the server day may be ahead)', 'payload' in validateReleaseForm({ ...good, signedOn: '2026-12-09' }, 'c1', today));
  const other = validateReleaseForm({ ...good, recipientKind: 'other', recipientPartnerId: 'p1', recipientName: ' Dr. Lee ' }, 'c1', today).payload;
  check('a typed recipient carries no ids', [other.recipient_partner_id, other.recipient_listing_id, other.recipient_name], [null, null, 'Dr. Lee']);
  check('editing a practice release picks it as its listing', formFromRelease({ ...base, recipientKind: 'practice', recipientPartnerId: null,
    recipientListingId: 'g9', recipientOrgId: 'o9', recipientName: 'Stone Family Coaching' }).recipientKind, 'listing');
  check('a release whose listing is gone can only be named', formFromRelease({ ...base, recipientKind: 'listing', recipientPartnerId: null,
    recipientListingId: null }).recipientKind, 'other');
  // Audit round 2 (T-1): a partner release whose partner is gone keeps its listing, never "someone else".
  const orphan = formFromRelease({ ...base, recipientKind: 'partner', recipientPartnerId: null, recipientListingId: 'g7', recipientName: 'Cedar House' });
  check('a partner release with its partner gone stays its listing', [orphan.recipientKind, orphan.recipientListingId, orphan.recipientName],
    ['listing', 'g7', 'Cedar House']);
  check('and saves to the same listing', validateReleaseForm(orphan, 'c1', today).payload.recipient_listing_id, 'g7');
  check('with neither partner nor listing it can only be named', formFromRelease({ ...base, recipientKind: 'partner', recipientPartnerId: null,
    recipientListingId: null }).recipientKind, 'other');
  const back = validateReleaseForm(formFromRelease(base), 'c1', today);
  check('a saved release round-trips through the form', [back.payload.id, back.payload.recipient_partner_id, back.payload.expires_on, back.payload.signed_how],
    ['r1', 'p1', '2027-06-01', 'paper']);
}

// ─── (d) rows ──────────────────────────────────────────────────────────────
{
  const { releasesFromRows, releaseErrorMessage, isMissingReleaseSchema } = rules;
  const [row] = releasesFromRows([{ id: 'r1', case_id: 'c1', signer_name: 'Maria', signer_relationship: 'mother', client_signed: false,
    recipient_kind: 'practice', recipient_listing_id: 'g1', recipient_org_id: 'o1', recipient_name: 'Stone Family Coaching',
    share_attendance: true, share_discharge: true, share_other: null, purpose: 'Aftercare', signed_on: '2026-12-01',
    expires_on: null, expires_event: 'Discharge', signed_how: 'e_signature', document_id: null, document_label: null,
    revoked_at: null, created_at: '2026-12-01T00:00:00Z' }, null, { no: 'id' }]);
  check('a row from list_case_releases', [row.recipientKind, row.recipientOrgId, row.clientSigned, row.scopes.attendance, row.scopes.discharge,
    row.scopes.progress, row.shareOther, row.expiresOn, row.signedHow, row.documentLabel],
  ['practice', 'o1', false, true, true, false, '', null, 'e_signature', '']);
  check('unusable rows are dropped', releasesFromRows([null, { no: 'id' }]).length, 0);
  check('not an array reads as none', releasesFromRows(null), []);
  check('a revoked release says so', releaseErrorMessage({ message: 'x', hint: 'revoked' }, 'f'),
    'This release was revoked and cannot be changed. Add a new release instead.');
  check('server messages pass through', releaseErrorMessage({ message: 'Check what may be shared' }, 'f'), 'Check what may be shared');
  check('missing schema codes', ['PGRST202', 'PGRST205', '42P01', '42883', 'P0002', '22023'].map((code) => isMissingReleaseSchema({ code })),
    [true, true, true, true, false, false]);
}

// ─── (e) wiring and copy ───────────────────────────────────────────────────
{
  const api = read('src/lib/case-releases.ts');
  const section = read('src/app/sheets/CaseReleasesSection.tsx');
  const caseFile = read('src/app/sheets/CaseDetailModal.tsx');
  const rulesSource = read('src/lib/case-release-rules.ts');
  for (const rpc of ['list_case_releases', 'save_case_release', 'revoke_case_release']) {
    ok(`the app calls ${rpc}`, api.includes(`supabase.rpc('${rpc}'`));
    ok(`the migration defines ${rpc}`, migration.includes(`CREATE OR REPLACE FUNCTION public.${rpc}(`));
  }
  ok('the app passes p_case_id, p_release, p_release_id and p_note', ['p_case_id: caseId', 'p_release: payload', 'p_release_id: releaseId', 'p_note: note'].every((arg) => api.includes(arg)));
  ok('the case file shows the section', caseFile.includes('<CaseReleasesSection'));
  ok('status is told by the server\'s day', section.includes('const statusDay = serverDay();') && section.includes('statusChip(release, statusDay)')
    && section.includes('sortReleases(loaded.releases, statusDay)'));
  ok('no Edit on an expired release', section.includes('{canEditRelease(release, statusDay) ? ('));
  ok('not for a sample case', /\{!sampleCase && \(\s*<CaseReleasesSection/.test(caseFile));
  ok('the server refuses sample cases too', migration.includes("'Releases are not kept for sample cases.'"));
  ok('revoking asks first and says it cannot be undone', section.includes('This cannot be undone'));
  ok('the disclaimer is shown', section.includes('RELEASE_DISCLAIMER') && rulesSource.includes('The signed document is the legal record.'));
  const copy = [section, rulesSource].join('\n');
  ok('no compliance claim in the copy', !/\b(HIPAA[- ]compliant|Part 2[- ]compliant|compliant release|legally valid|meets (HIPAA|42 CFR))/i.test(copy));
  ok('the reminder names the rule without claiming it is met', rulesSource.includes('42 CFR Part 2') && rulesSource.includes('redisclosure notice'));
  ok('matching never reads releases', !read('src/lib/matching.ts').includes('release'));
  ok('the node test is in npm test', JSON.parse(read('package.json')).scripts.test.includes('node scripts/case-release-test.mjs'));
}

// ─── (f) the migration ─────────────────────────────────────────────────────
{
  ok('ASCII only', /^[\x00-\x7F]*$/.test(migration));
  ok('no backslash anywhere', !migration.includes('\\'));
  ok('one BEGIN/COMMIT', /^BEGIN;$/m.test(migration) && migration.trim().endsWith('COMMIT;'));
  ok('RLS on, clients read only', migration.includes('ALTER TABLE public.case_releases ENABLE ROW LEVEL SECURITY;')
    && migration.includes('REVOKE ALL ON public.case_releases FROM PUBLIC, anon, authenticated;')
    && migration.includes('GRANT SELECT ON public.case_releases TO authenticated;'));
  ok('the read is scoped to the workspace', migration.includes('USING (org_id = public.current_org_id())'));
  const created = [...migration.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-z_]+)\(/g)].map((match) => match[1]);
  const revoked = [...migration.matchAll(/REVOKE ALL ON FUNCTION public\.([a-z_]+)\([^)]*\) FROM PUBLIC, anon/g)].map((match) => match[1]);
  check('every function is revoked from PUBLIC and anon', [...new Set(revoked)].sort(), [...new Set(created)].sort());
  const definers = [...migration.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-z_]+)\([\s\S]*?AS \$\$/g)]
    .filter((match) => match[0].includes('SECURITY DEFINER'));
  ok('every SECURITY DEFINER function pins its search_path', definers.length >= 6 && definers.every((match) => /SET search_path = /.test(match[0])));
  ok('the gate has the documented signature',
    migration.includes('CREATE OR REPLACE FUNCTION public.case_release_active(\n  p_case_id uuid,\n  p_recipient_org uuid DEFAULT NULL,\n  p_recipient_listing uuid DEFAULT NULL,\n  p_scope text DEFAULT NULL\n)\nRETURNS boolean'));
  ok('the gate needs the client\'s own release', /AND r\.client_signed\s+AND r\.revoked_at IS NULL/.test(migration));
  ok('the gate is for signed-in members and the server only',
    migration.includes('GRANT EXECUTE ON FUNCTION public.case_release_active(uuid, uuid, uuid, text) TO authenticated, service_role;'));
  ok('the server and the app agree on 30 days', migration.includes('p_expires_on <= p_today + 30') && rules.EXPIRING_WITHIN_DAYS === 30);
  ok('the server and the app agree on the reminder lead', migration.includes('r.expires_on - 14') && rules.REMINDER_DAYS_BEFORE === 14);
  ok('the scopes the gate knows are the form\'s scopes plus other',
    migration.includes("('attendance', 'progress', 'assessment', 'treatment_plan', 'discharge', 'other')")
    && rules.RELEASE_SCOPES.map((scope) => scope.key).join(',') === 'attendance,progress,assessment,treatment_plan,discharge');
  ok('the row follows its case when a workspace moves', migration.includes('ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE'));
  ok('the reminder is an ordinary follow-up older builds show', migration.includes("v_title, v_due, 'follow_up', 'open'"));
  ok('no existing function or table is redefined',
    !/CREATE OR REPLACE FUNCTION public\.(org_move_workspace_rows|record_outreach_sent|create_lead_internal|sample_delete_rows)\(/.test(migration)
    && !/ALTER TABLE public\.(cases|follow_ups|case_events|case_documents|case_contacts|partners)\b/.test(migration));
}

console.log(`case releases: ${checks} checks ok`);
