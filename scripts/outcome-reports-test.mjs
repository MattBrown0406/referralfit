// Placement outcome reports (docs/OUTCOME_REPORTS.md): the app's rules
// (src/lib/outcome-reports-rules.ts) run in plain node, no build step (same
// transpile approach as discharge-test).
//
//   (a) percentages and the floor of five
//   (b) rows from placement_outcome_report, totals, sorting
//   (c) the period (same rule as the Business dashboard)
//   (d) the share text: counts and the two names only, no identifiers, no money
//   (e) the wiring: RPC name and arguments, Referrals, the partner profile
//   (f) the migration: paste rules, grants, no money, no identifiers returned

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(repoRoot, 'node_modules', '.cache', 'outcome-reports-test');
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
const rules = require(transpileTo('src/lib/outcome-reports-rules.ts', 'outcome-reports-rules.js'));
const migration = read('supabase/migrations/20261208170000_placement_outcome_reports.sql');

let checks = 0;
function check(label, actual, expected) {
  assert.deepEqual(actual, expected, label);
  checks += 1;
}
function ok(label, value) {
  assert.ok(value, label);
  checks += 1;
}

// ─── (a) percentages ─────────────────────────────────────────────────────────

check('the floor is five', rules.PERCENT_FLOOR, 5);
check('4 to count from: no percentage', rules.percentOf(2, 4), null);
check('5 to count from: a percentage', rules.percentOf(2, 5), 40);
check('rounded to a whole percent', rules.percentOf(2, 7), 29);
check('nothing to count from', rules.percentOf(0, 0), null);
check('all of them', rules.percentOf(6, 6), 100);
check('count alone below the floor', rules.countWithPercent(3, 4), '3');
check('count and percent at the floor', rules.countWithPercent(3, 5), '3 (60%)');
check('zero of enough is 0%', rules.countWithPercent(0, 8), '0 (0%)');
ok('the floor note says why in one line', rules.PERCENT_FLOOR_NOTE.includes('5 or more') && !rules.PERCENT_FLOOR_NOTE.includes('\n'));
check('below the floor when sent is under five', rules.anyBelowFloor([{ sent: 4, admitted: 0 }]), true);
check('below the floor when admitted is under five', rules.anyBelowFloor([{ sent: 9, admitted: 3 }]), true);
check('not below the floor when both are five or more', rules.anyBelowFloor([{ sent: 9, admitted: 5 }]), false);
check('none admitted does not need the note', rules.anyBelowFloor([{ sent: 6, admitted: 0 }]), false);

// ─── (b) rows ────────────────────────────────────────────────────────────────

const rpc = [
  {
    partner_id: 'p1', partner_name: 'Cedar House', global_partner_id: 'g1', practice_name: 'Rivera Interventions',
    sent: 11, admitted: 10, still_in_care: 1, completed: 3, stepped_down: 2, left_early: 2, unknown_outcome: 2,
    program_reported: 6, last_referred_on: '2026-12-08', program_sends_discharges: true,
  },
  {
    partner_id: 'p2', partner_name: '  ', global_partner_id: null, practice_name: 'Rivera Interventions',
    sent: '5', admitted: 4, still_in_care: 1, completed: 0, stepped_down: 0, left_early: 1, unknown_outcome: 2,
    program_reported: 0, last_referred_on: null,
  },
  { partner_name: 'no id' },
  null,
  {
    partner_id: 'p3', partner_name: 'Alder Ridge', global_partner_id: 'g3', practice_name: 'Rivera Interventions',
    sent: 5, admitted: -1, still_in_care: 'x', completed: 0, stepped_down: 0, left_early: 0, unknown_outcome: 0,
    program_reported: 0, last_referred_on: 'yesterday',
  },
];
const rows = rules.outcomeRowsFromRpc(rpc);
check('malformed rows are dropped', rows.map((row) => row.partnerId), ['p1', 'p2', 'p3']);
check('a full row', rows[0], {
  partnerId: 'p1', partnerName: 'Cedar House', listingId: 'g1', practiceName: 'Rivera Interventions',
  sent: 11, admitted: 10, stillInCare: 1, completed: 3, steppedDown: 2, leftEarly: 2, unknown: 2,
  programReported: 6, sendsDischarges: true, lastReferredOn: '2026-12-08',
});
check('a blank name reads Program; no listing is null; numeric strings count', [rows[1].partnerName, rows[1].listingId, rows[1].sent], ['Program', null, 5]);
check('negative and junk counts are zero; a bad day is null', [rows[2].admitted, rows[2].stillInCare, rows[2].lastReferredOn], [0, 0, null]);
check('not an array', rules.outcomeRowsFromRpc({}), []);

check('most sent first, then name', rules.sortOutcomeRows(rows, 'most').map((row) => row.partnerId), ['p1', 'p3', 'p2']);
check('fewest sent first, then name', rules.sortOutcomeRows(rows, 'fewest').map((row) => row.partnerId), ['p3', 'p2', 'p1']);
check('A to Z', rules.sortOutcomeRows(rows, 'name').map((row) => row.partnerName), ['Alder Ridge', 'Cedar House', 'Program']);
check('sorting does not change the input', rows.map((row) => row.partnerId), ['p1', 'p2', 'p3']);
check('sort choices', rules.OUTCOME_SORTS.map((option) => option.value), ['most', 'fewest', 'name']);

check('totals add every program', rules.totalOutcomes(rows.slice(0, 2)), {
  sent: 16, admitted: 14, stillInCare: 2, completed: 3, steppedDown: 2, leftEarly: 3, unknown: 4, programReported: 6,
});
check('the five buckets, in order', rules.OUTCOME_BUCKETS.map((bucket) => bucket.key), ['stillInCare', 'completed', 'steppedDown', 'leftEarly', 'unknown']);
ok('left early names both kinds of discharge', rules.OUTCOME_BUCKETS.find((bucket) => bucket.key === 'leftEarly').label === 'Left early (AMA or administrative discharge)');

check('missing schema codes', ['PGRST202', 'PGRST205', '42P01', '42703', '42883'].map((code) => rules.isMissingOutcomeReport({ code })), [true, true, true, true, true]);
check('a real error is not missing schema', rules.isMissingOutcomeReport({ code: '42501' }), false);

// ─── (c) the period ──────────────────────────────────────────────────────────

const now = new Date(2026, 11, 8, 15, 30);
check('the periods are the Business dashboard choices', rules.OUTCOME_PERIODS.map((option) => option.value), [30, 90, 365, 'all']);
check('30 days: today is day one', rules.periodSince(30, now), '2026-11-09');
check('90 days', rules.periodSince(90, now), '2026-09-10');
check('a year', rules.periodSince(365, now), '2025-12-09');
check('all time has no start', rules.periodSince('all', now), null);
check('across a month end', rules.periodSince(30, new Date(2026, 2, 1, 9)), '2026-01-31');
check('the period line', rules.periodLine(90, now), 'Referrals sent Sep 10, 2026 to Dec 8, 2026');
check('the all-time line', rules.periodLine('all', now), 'All referrals sent, through Dec 8, 2026');

// Business uses the same rule (periodStart in src/lib/business.ts).
ok('Business counts today as day one too', read('src/lib/business.ts').includes('start.setDate(start.getDate() - (period - 1));'));

// ─── (d) the share text ──────────────────────────────────────────────────────

const shareRow = {
  ...rows[0],
  lastReferredOn: '2026-11-17',
  // Fields that must never reach the text even if a caller passes them.
  clientLabel: 'JR, 34M', client_label: 'Rivera family', caseId: 'c-123', referralId: 'r-456', note: 'Mom called Tuesday',
};
const text = rules.outcomeShareText(shareRow, 90, now);
check('the share text', text, [
  'Placement outcomes: Cedar House',
  'Referrals sent Sep 10, 2026 to Dec 8, 2026, from Rivera Interventions.',
  '',
  'Referrals sent: 11',
  'Admitted: 10',
  'Still in care: 1',
  'Successful completion: 3',
  'Stepped down or transferred: 2',
  'Left early (AMA or administrative discharge): 2',
  'Not known: 2',
  '',
  'Counts only. No client names or details are included.',
].join('\n'));
for (const secret of ['JR, 34M', 'Rivera family', 'c-123', 'r-456', 'Mom called', 'Nov 17', '2026-11-17', 'g1', 'p1']) {
  ok(`the share text never carries ${secret}`, !text.includes(secret));
}
ok('no money in the share text', !/\$|fee|commission|payment|paid|invoice|price|cost/i.test(text));
ok('no percentages in the share text (counts only)', !text.includes('%'));
check('the placeholder practice name is left out',
  rules.outcomeShareText({ ...rows[0], practiceName: 'A ReferralFit practice' }, 'all', now).split('\n')[1],
  'All referrals sent, through Dec 8, 2026.');

// ─── (e) the wiring ──────────────────────────────────────────────────────────

const api = read('src/lib/outcome-reports.ts');
ok('the app calls the RPC', api.includes("supabase.rpc('placement_outcome_report'"));
ok('with the period start and an optional partner', api.includes('p_since: periodSince(period)') && api.includes('args.p_partner_id = partnerId'));
ok('a server without it hides the feature', api.includes('isMissingOutcomeReport(error)') && api.includes('available: false'));
const referrals = read('src/app/screens/ReferralsScreen.tsx');
ok('Referrals opens Outcomes by program', referrals.includes('<OutcomesByProgramButton />'));
const button = read('src/app/components/OutcomesByProgramButton.tsx');
ok('the button opens the sheet', button.includes('<OutcomesByProgramSheet visible={open}'));
const partnerSheet = read('src/app/sheets/PartnerDetailModal.tsx');
ok('the partner profile shows Placement outcomes, never for a sample program',
  partnerSheet.includes('samplePartner ? null : <PlacementOutcomesCard'));
const sheet = read('src/lib/OutcomesByProgramSheet.tsx');
ok('the sheet uses the share sheet with the share text', sheet.includes('Share.share(') && sheet.includes('outcomeShareText(row, period)'));
ok('the sheet has the period picker, sort and the floor note',
  sheet.includes('OUTCOME_PERIODS.map') && sheet.includes('OUTCOME_SORTS.map') && sheet.includes('PERCENT_FLOOR_NOTE'));
ok('the sheet is a centered page on the web and two columns when wide',
  sheet.includes('...WEB_PAGE') && sheet.includes('width >= 700'));
ok('no money on the screens', ![sheet, read('src/lib/PlacementOutcomesCard.tsx')].some((source) => /formatMoney|paid_amount|quoted|canSeeMoney/.test(source)));

// Audit round 2 (D-5, D-6): rows belong to the period they were loaded for,
// and the source line is true whether or not the program can send discharges.
check('rows show only under their own period', rules.rowsForPeriod({ period: 90, rows: ['a'] }, 90), ['a']);
check('a new period shows nothing of the old one while it loads', rules.rowsForPeriod({ period: 90, rows: ['a'] }, 30), null);
check('nothing loaded yet', rules.rowsForPeriod(null, 'all'), null);
check('source: not linked', rules.outcomeSourceLine({ listingId: null, programReported: 0 }), 'Not linked to a Directory listing: from your check-ins only.');
check('source: linked, nothing from the program', rules.outcomeSourceLine({ listingId: 'g1', programReported: 0 }),
  'From your check-ins. Nothing reported by the program\'s discharge handoff yet.');
check('source: linked, some from the program', rules.outcomeSourceLine({ listingId: 'g1', programReported: 2 }),
  '2 reported by the program\'s discharge handoff; the rest from your check-ins.');
// Audit round 3 (B-6): program_sends_discharges.
check('source: the program cannot send discharges', rules.outcomeSourceLine({ listingId: 'g1', programReported: 0, sendsDischarges: false }),
  'This program does not send discharges in ReferralFit yet: from your check-ins only.');
check('source: the program can send them', rules.outcomeSourceLine({ listingId: 'g1', programReported: 0, sendsDischarges: true }),
  'From your check-ins. Nothing reported by the program\'s discharge handoff yet.');
check('source: an older server (unknown) keeps the line', rules.outcomeSourceLine({ listingId: 'g1', programReported: 0, sendsDischarges: null }),
  'From your check-ins. Nothing reported by the program\'s discharge handoff yet.');
check('source: reported earlier still counts', rules.outcomeSourceLine({ listingId: 'g1', programReported: 1, sendsDischarges: false }),
  '1 reported by the program\'s discharge handoff; the rest from your check-ins.');
check('mapped from the column', rules.outcomeRowsFromRpc([{ partner_id: 'p1', program_sends_discharges: false }])[0].sendsDischarges, false);
check('missing column: unknown', rules.outcomeRowsFromRpc([{ partner_id: 'p1' }])[0].sendsDischarges, null);
ok('the sheet keeps rows with their period', sheet.includes('setLoaded({ period: which, rows: result.rows })') && sheet.includes('const rows = rowsForPeriod(loaded, period);'));
const card = read('src/lib/PlacementOutcomesCard.tsx');
ok('the card keeps its row with its period, and Share needs one', card.includes('const row = rowsForPeriod(loaded, period);') && card.includes("{row && row !== 'none' ? ("));
ok('both say where the figures come from', sheet.includes('outcomeSourceLine(row)') && card.includes('outcomeSourceLine(row)'));

// ─── (f) the migration ───────────────────────────────────────────────────────

ok('ASCII only', !/[^\x00-\x7F]/.test(migration));
ok('no backslashes', !migration.includes('\\'));
ok('one transaction', migration.includes('\nBEGIN;\n') && migration.trimEnd().endsWith('COMMIT;'));
ok('a definer function with a fixed search path',
  /FUNCTION public\.placement_outcome_report\(p_since date DEFAULT NULL, p_partner_id uuid DEFAULT NULL\)[\s\S]*SECURITY DEFINER\s+SET search_path = public/.test(migration));
ok('closed to anon, open to signed-in members',
  migration.includes('REVOKE ALL ON FUNCTION public.placement_outcome_report(date, uuid) FROM PUBLIC, anon;')
  && migration.includes('GRANT EXECUTE ON FUNCTION public.placement_outcome_report(date, uuid) TO authenticated;'));
ok('scoped to the caller\'s workspace', migration.includes('public.current_org_id()') && migration.includes('auth.uid() IS NOT NULL'));
const returns = migration.slice(migration.indexOf('RETURNS TABLE'), migration.indexOf('LANGUAGE sql'));
ok('returns no client label, case or referral id', !/client_label|case_id|referral_id/.test(returns));
const code = migration.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
ok('reads nothing about money', !/amount|payment|fee|price|cost|invoice/i.test(code));
ok('creates no table and changes no existing function', !/CREATE TABLE|ALTER TABLE|DROP /i.test(code)
  && (code.match(/CREATE OR REPLACE FUNCTION/g) || []).length === 1);
ok('sample rows are left out', code.includes('NOT r.is_sample AND NOT p.is_sample'));

console.log(`outcome-reports-test: ${checks} checks passed`);
