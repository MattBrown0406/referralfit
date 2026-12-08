// Discharge and aftercare handoffs (docs/DISCHARGE_HANDOFFS.md): the app's
// rules (src/lib/discharge-rules.ts) and the portal's rules
// (portal/src/discharge-rules.ts) run in plain node, no build step (same
// transpile approach as case-release-test).
//
//   (a) app: days, labels, "Today / Tomorrow / In N days", the Today list
//   (b) app: rows from list_case_discharges / upcoming_planned_discharges
//   (c) portal: the handoff form, the planned date, the list
//   (d) the wiring: RPC names, the case file, Today, the push kind and its tap
//   (e) the migration: paste rules, grants, RLS, no shared function redefined

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(repoRoot, 'node_modules', '.cache', 'discharge-test');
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
const app = require(transpileTo('src/lib/discharge-rules.ts', 'app-discharge-rules.js'));
const portal = require(transpileTo('portal/src/discharge-rules.ts', 'portal-discharge-rules.js'));
const migration = read('supabase/migrations/20261208140000_discharge_handoffs.sql');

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

// ─── (a) app rules ──────────────────────────────────────────────────────────
{
  check('a real day', app.isDay('2026-02-28'), true);
  check('not a real day', app.isDay('2026-02-30'), false);
  check('days between', app.daysBetween('2026-12-08', '2026-12-15'), 7);
  check('across a month', app.daysBetween('2026-11-30', '2026-12-01'), 1);
  ok('not a day is NaN', Number.isNaN(app.daysBetween('x', today)));
  check('the day reads plainly', app.dischargeDay('2026-12-15'), 'Dec 15, 2026');
  check('local day', app.localDay(new Date(2026, 11, 8, 23, 30)), '2026-12-08');
  check('type labels', app.dischargeTypeLabel('ama'), 'AMA (left against medical advice)');
  // Matt 2026-12-08: the five labels (stored values unchanged).
  check('all five labels', Object.entries(app.DISCHARGE_TYPE_LABELS), [
    ['completed', 'Successful completion'],
    ['stepped_down', 'Stepped down to another level of care'],
    ['transferred', 'Transferred'],
    ['ama', 'AMA (left against medical advice)'],
    ['administrative', 'Administrative discharge'],
  ]);
  check('an unknown type shows as sent', app.dischargeTypeLabel('other'), 'other');
  check('today', app.plannedWhen('2026-12-08', today), 'Today');
  check('tomorrow', app.plannedWhen('2026-12-09', today), 'Tomorrow');
  check('in N days', app.plannedWhen('2026-12-15', today), 'In 7 days');
  check('further out is a date', app.plannedWhen('2026-12-16', today), 'Dec 16, 2026');
  check('past is a date', app.plannedWhen('2026-12-07', today), 'Dec 7, 2026');

  const rows = [
    { caseId: 'c3', referralId: 'r3', programName: 'Pine', plannedOn: '2026-12-15', assignedTo: 'U2' },
    { caseId: 'c1', referralId: 'r1', programName: 'Cedar', plannedOn: '2026-12-09', assignedTo: null },
    { caseId: 'c2', referralId: 'r2', programName: 'Cedar', plannedOn: '2026-12-07', assignedTo: 'u1' },
    { caseId: 'c4', referralId: 'r4', programName: 'Oak', plannedOn: '2026-12-16', assignedTo: 'u1' },
    { caseId: 'c5', referralId: 'r5', programName: 'Oak', plannedOn: '2026-12-08', assignedTo: 'u1' },
  ];
  check('Today: today through seven days, soonest first', app.upcomingForToday(rows, today).map((row) => row.caseId), ['c5', 'c1', 'c3']);
  check('Mine keeps mine and unassigned', app.upcomingForToday(rows, today, 'u1').map((row) => row.caseId), ['c5', 'c1']);
  check('Mine matches ids in any case', app.upcomingForToday(rows, today, 'u2').map((row) => row.caseId), ['c1', 'c3']);

  for (const code of ['PGRST202', 'PGRST205', '42P01', '42703', '42883']) ok(`${code} means not on the server yet`, app.isMissingDischargeSchema({ code }));
  ok('a refusal is not "missing"', !app.isMissingDischargeSchema({ code: '42501' }));
  ok('no error object is not "missing"', !app.isMissingDischargeSchema(null));

  check('next line: level at where', app.nextCareLine({ nextLevelOfCare: 'IOP', nextProvider: 'Bridge', nextListingName: null }), 'IOP at Bridge');
  check('next line: the listing when no provider is typed', app.nextCareLine({ nextLevelOfCare: '', nextProvider: ' ', nextListingName: 'Bridge House' }), 'Bridge House');
  check('next line: empty', app.nextCareLine({ nextLevelOfCare: '', nextProvider: '', nextListingName: null }), '');
  check('headline', app.handoffHeadline({ dischargeType: 'completed', dischargedOn: '2026-12-08' }), 'Successful completion · Dec 8, 2026');
}

// ─── (b) app rows ───────────────────────────────────────────────────────────
{
  const handoff = {
    id: 'h1', referral_id: 'r1', program_name: 'Cedar House', discharged_on: '2026-12-08', discharge_type: 'stepped_down',
    next_level_of_care: 'IOP', next_provider: '', next_listing_id: 'g2', next_listing_name: 'Bridge',
    aftercare_plan: 'Plan', appointments: [{ on: '2026-12-10', with: 'Dr. Lee' }, { on: '', with: 'nobody' }, 'junk'],
    family_recommendations: '', contact_name: 'Ana', contact_phone: '555-0100',
    release_attested_at: '2026-12-08T10:00:00Z', sent_at: '2026-12-08T10:00:00Z', received_at: null,
    notes: [{ id: 'n1', body: 'Fixed date', created_at: '2026-12-09T09:00:00Z' }, { body: 'no id' }],
  };
  const rows = app.caseDischargesFromRows([
    { referral_id: 'r1', global_partner_id: 'g1', program_name: 'Cedar House', planned_discharge_on: '2026-12-08', planned_set_at: null, handoff, received_by: null },
    { referral_id: 'r2', global_partner_id: 'g3', program_name: '', planned_discharge_on: null, handoff: null, received_by: null },
    { nope: true },
    null,
  ]);
  check('rows without an id are dropped', rows.length, 2);
  check('the handoff is read', rows[0].handoff.dischargeType, 'stepped_down');
  check('half appointments are dropped', rows[0].handoff.appointments, [{ on: '2026-12-10', with: 'Dr. Lee' }]);
  check('notes without an id are dropped', rows[0].handoff.notes.map((note) => note.id), ['n1']);
  check('no handoff yet', rows[1].handoff, null);
  check('a missing program name reads plainly', rows[1].programName, 'The program');
  check('no planned date is null', rows[1].plannedOn, null);
  check('not an array', app.caseDischargesFromRows({}), []);
  check('handoff not an object', app.handoffFromJson([]), null);

  const upcoming = app.upcomingFromRows([
    { case_id: 'c1', referral_id: 'r1', program_name: 'Cedar', planned_on: '2026-12-10', assigned_to: null },
    { case_id: 'c2', referral_id: 'r2', program_name: 'Cedar', planned_on: 'soon', assigned_to: null },
  ]);
  check('upcoming rows need a real day', upcoming.map((row) => row.caseId), ['c1']);
}

// ─── (c) portal rules ──────────────────────────────────────────────────────
{
  check('the types match the app', portal.DISCHARGE_TYPE_CHOICES.map((choice) => choice.label),
    Object.values(app.DISCHARGE_TYPE_LABELS));
  check('the type keys match the server', portal.DISCHARGE_TYPE_CHOICES.map((choice) => choice.value).join(','),
    'completed,stepped_down,transferred,ama,administrative');
  ok('the server knows the same types', migration.includes("discharge_type IN ('completed', 'stepped_down', 'transferred', 'ama', 'administrative')"));

  check('a blank planned date clears it', portal.validatePlannedDate('', today), { plannedOn: null });
  check('a planned date', portal.validatePlannedDate('2026-12-20', today), { plannedOn: '2026-12-20' });
  ok('a planned date too far out', 'problem' in portal.validatePlannedDate('2027-12-10', today));
  ok('a planned date in the past', 'problem' in portal.validatePlannedDate('2026-12-01', today));

  const good = {
    ...portal.emptyHandoffForm(today),
    dischargeType: 'completed', aftercarePlan: '  IOP three days a week  ', contactName: 'Ana', contactPhone: '(555) 010-0100',
    appointments: [{ on: '2026-12-10', with: 'Dr. Lee' }, { on: '', with: '' }],
    releaseAttested: true, nextListingId: 'g2',
  };
  const sent = portal.validateHandoff(good, today, 'id-1');
  ok('a good form', 'payload' in sent);
  check('the payload', sent.payload, {
    id: 'id-1', discharged_on: today, discharge_type: 'completed', next_level_of_care: '', next_provider: '', next_listing_id: 'g2',
    aftercare_plan: 'IOP three days a week', appointments: [{ on: '2026-12-10', with: 'Dr. Lee' }], family_recommendations: '',
    contact_name: 'Ana', contact_phone: '(555) 010-0100', release_attested: true,
  });
  const problem = (patch) => {
    const result = portal.validateHandoff({ ...good, ...patch }, today, 'id-1');
    return 'problem' in result ? result.problem : '';
  };
  check('the release comes first', problem({ releaseAttested: false, aftercarePlan: '' }), 'Confirm the client signed a release that lets you share this with the referring practice.');
  check('no future discharge', problem({ dischargedOn: '2026-12-10' }), 'The discharge date cannot be in the future. Set a planned discharge date instead.');
  check('one day of slack', problem({ dischargedOn: '2026-12-09' }), '');
  check('a type', problem({ dischargeType: '' }), 'Choose the type of discharge');
  check('a plan', problem({ aftercarePlan: '  ' }), 'Enter the aftercare plan');
  check('half an appointment', problem({ appointments: [{ on: '2026-12-10', with: '' }] }), 'Each follow-up appointment needs a date and who it is with');
  check('at most six', problem({ appointments: Array.from({ length: 7 }, () => ({ on: '2026-12-10', with: 'Dr. Lee' })) }), 'Add at most 6 follow-up appointments');
  check('a contact', problem({ contactName: '' }), 'Enter who the practice can call with questions');
  check('a phone', problem({ contactPhone: '555-01' }), 'Enter a phone number for questions');
  for (const message of [
    'Confirm the client signed a release that lets you share this with the referring practice.',
    'The discharge date cannot be in the future. Set a planned discharge date instead.',
    'Choose the type of discharge', 'Enter the aftercare plan', 'Each follow-up appointment needs a date and who it is with',
    'Enter who the practice can call with questions', 'Enter a phone number for questions', 'Add at most 6 follow-up appointments',
    'Pick a planned discharge date from today to a year from now.',
  ]) ok(`the server says the same: ${message}`, migration.includes(message));

  const placements = portal.placementsFromRows([
    { referral_id: 'r1', practice_name: 'Harbor', client_label: 'J.D.', admitted_on: '2026-11-01', planned_discharge_on: null, handoff: null },
    { referral_id: 'r2', practice_name: 'Harbor', client_label: 'A.B.', admitted_on: '2026-11-10', planned_discharge_on: '2026-12-20', handoff: null },
    { referral_id: 'r3', practice_name: 'Summit', client_label: 'C.D.', admitted_on: '2026-10-01', planned_discharge_on: null,
      handoff: { id: 'h3', discharged_on: '2026-12-01', discharge_type: 'completed', aftercare_plan: 'x', sent_at: '2026-12-01T10:00:00Z', received_at: '2026-12-02T10:00:00Z' } },
    { referral_id: 'r4', practice_name: 'Summit', client_label: '', admitted_on: '2026-11-20', planned_discharge_on: null, handoff: null },
  ]);
  const { inCare, discharged } = portal.splitPlacements(placements);
  check('in care: planned first, then newest admit', inCare.map((row) => row.referralId), ['r2', 'r4', 'r1']);
  check('discharged', discharged.map((row) => row.referralId), ['r3']);
  check('a missing client label', placements[3].clientLabel, 'Client');
  check('received by the practice', portal.receivedLine('Summit', discharged[0].handoff), 'Received by Summit on Dec 2, 2026');
  check('not yet received', portal.receivedLine('Harbor', { receivedAt: null }), 'Sent. Harbor has not marked it received yet.');
}

// ─── (d) the wiring ────────────────────────────────────────────────────────
{
  const lib = read('src/lib/discharge-handoffs.ts');
  for (const rpc of ['list_case_discharges', 'upcoming_planned_discharges', 'acknowledge_discharge_handoff']) {
    ok(`the app calls ${rpc}`, lib.includes(`supabase.rpc('${rpc}'`));
    ok(`the migration defines ${rpc}`, migration.includes(`CREATE OR REPLACE FUNCTION public.${rpc}(`));
  }
  const page = read('portal/src/Discharges.tsx');
  for (const rpc of ['list_program_placements', 'set_planned_discharge', 'send_discharge_handoff', 'add_discharge_handoff_note']) {
    ok(`the portal calls ${rpc}`, page.includes(`supabase.rpc('${rpc}'`));
    ok(`the migration defines ${rpc}`, migration.includes(`CREATE OR REPLACE FUNCTION public.${rpc}(`));
  }
  ok('the portal hides on an older server', page.includes("if (isMissingDischargeSchema(error.code)) { setAvailable(false); return; }"));
  ok('the portal asks for the release', page.includes('The client signed a release that lets us share this with'));
  ok('a retry never sends twice', page.includes('validateHandoff(form, today, sendId)') && page.includes('p_id: noteId'));
  const portalApp = read('portal/src/App.tsx');
  ok('only Directors and Admissions see it', portalApp.includes("{can(access, 'clients') ? <Discharges onNotice={setNotice} onError={setError} /> : null}"));
  const caseFile = read('src/app/sheets/CaseDetailModal.tsx');
  ok('the case file shows the card, not on sample cases', /\{!sampleCase && \(\s*<DischargeCard\b/.test(caseFile));
  const home = read('src/app/screens/HomeScreen.tsx');
  ok('Today shows planned discharges', home.includes('<DischargesToday key={'));
  const push = read('src/lib/push.ts');
  ok('the push kind is known', push.includes("| 'discharge_handoff'"));
  ok('its switch is listed', push.includes("{ key: 'discharge_handoff', label: 'A program sends a discharge handoff'"));
  ok('an older server without the column still saves the rest', /const OPTIONAL_PREFERENCE_COLUMNS = \[[^\]]*'discharge_handoff'/.test(push));
  const notifications = read('src/lib/notifications.ts');
  ok('a tap opens the case', /case 'discharge_handoff':[\s\S]{0,200}target: 'case'/.test(notifications));
  const card = read('src/lib/DischargeCard.tsx');
  ok('the card hides on an older server', card.includes('result.available ? result.discharges : []'));
}

// ─── (e) the migration ─────────────────────────────────────────────────────
{
  ok('ASCII only', /^[\x00-\x7F]*$/.test(migration));
  ok('no backslash anywhere', !migration.includes('\\'));
  ok('one BEGIN/COMMIT', /^BEGIN;$/m.test(migration) && migration.trim().endsWith('COMMIT;'));
  for (const table of ['discharge_plans', 'discharge_handoffs', 'discharge_handoff_notes']) {
    ok(`${table}: RLS on`, migration.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`));
  }
  ok('clients cannot touch the tables', migration.includes('REVOKE ALL ON public.discharge_plans, public.discharge_handoffs, public.discharge_handoff_notes FROM PUBLIC, anon, authenticated;')
    && !/GRANT [A-Z, ]+ ON public\.discharge_/.test(migration));
  const created = [...migration.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-z_]+)\(/g)].map((match) => match[1]);
  const revoked = [...migration.matchAll(/REVOKE ALL ON FUNCTION public\.([a-z_]+)\([^)]*\) FROM PUBLIC, anon/g)].map((match) => match[1]);
  check('every function is revoked from PUBLIC and anon', [...new Set(revoked)].sort(), [...new Set(created)].sort());
  const definers = [...migration.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-z_]+)\([\s\S]*?AS \$\$/g)]
    .filter((match) => match[0].includes('SECURITY DEFINER'));
  ok('every SECURITY DEFINER function pins its search_path', definers.length >= 10 && definers.every((match) => /SET search_path = /.test(match[0])));
  const granted = [...migration.matchAll(/GRANT EXECUTE ON FUNCTION public\.([a-z_]+)\(/g)].map((match) => match[1]).sort();
  check('only these are callable', granted, [
    'acknowledge_discharge_handoff', 'add_discharge_handoff_note', 'discharge_type_label', 'list_case_discharges',
    'list_program_placements', 'placement_discharge_outcomes', 'send_discharge_handoff', 'set_planned_discharge',
    'upcoming_planned_discharges',
  ]);
  ok('the outcome read is for members and the server', migration.includes('GRANT EXECUTE ON FUNCTION public.placement_discharge_outcomes() TO authenticated, service_role;'));
  ok('a sent handoff cannot be changed', migration.includes('A sent discharge handoff cannot be changed. Add a note instead.'));
  ok('the push has its own switch, on by default', migration.includes('ADD COLUMN IF NOT EXISTS discharge_handoff boolean NOT NULL DEFAULT true'));
  ok('the push copy is generic', migration.includes("'A program sent a discharge and aftercare update. Open ReferralFit to read it.'"));
  ok('the follow-up is an ordinary one older builds show', migration.includes("'Call the family about the aftercare plan'"));
  ok('no shared function is redefined (the case-team migration owns those)',
    !/CREATE OR REPLACE FUNCTION public\.(notify_enqueue|notification_copy|notification_wants|org_move_workspace_rows|sample_delete_rows|create_lead_internal|center_can|center_listing_for)\(/.test(migration));
  ok('no existing table is altered except the push preference',
    [...migration.matchAll(/ALTER TABLE public\.([a-z_]+)/g)].map((match) => match[1])
      .every((name) => ['discharge_plans', 'discharge_handoffs', 'discharge_handoff_notes', 'notification_preferences', 'notification_outbox'].includes(name)));
}

// ─── Audit round 3 (B-4): a handoff refreshes the app and retires the check-ins ──
{
  const handoff = { id: 'h1', receivedAt: null, dischargeType: 'completed' };
  check('the referrals with a handoff, and one not received',
    app.handoffsIn([{ referralId: 'r1', handoff }, { referralId: 'r2', handoff: null }, { referralId: 'r3', handoff: { id: 'h3', receivedAt: '2026-12-08T10:00:00Z', dischargeType: 'ama' } }]),
    { referralIds: ['r1', 'r3'], unreceived: true });
  check('a step-down or transfer keeps the check-ins (client still in care)',
    app.handoffsIn([{ referralId: 'r4', handoff: { id: 'h4', receivedAt: null, dischargeType: 'stepped_down' } }, { referralId: 'r5', handoff: { id: 'h5', receivedAt: 'x', dischargeType: 'transferred' } }]),
    { referralIds: [], unreceived: true });
  check('all received', app.handoffsIn([{ referralId: 'r3', handoff: { id: 'h3', receivedAt: '2026-12-08T10:00:00Z', dischargeType: 'administrative' } }]), { referralIds: ['r3'], unreceived: false });
  const followUps = [
    { id: 'f1', kind: 'check_in', status: 'open', referralId: 'r1' },
    { id: 'f2', kind: 'check_in', status: 'open', referralId: 'r2' },
    { id: 'f3', kind: 'follow_up', status: 'open', referralId: 'r1' },
    { id: 'f4', kind: 'check_in', status: 'done', referralId: 'r1' },
  ];
  check('open check-ins of a discharged placement are not offered',
    app.withoutCheckInsAfterHandoff(followUps, new Set(['r1'])).map((item) => item.id), ['f2', 'f3', 'f4']);
  ok('nothing to hide: the same list', app.withoutCheckInsAfterHandoff(followUps, new Set()) === followUps);
  const card = read('src/lib/DischargeCard.tsx');
  ok('the card reports handoffs and asks once for a refresh', card.includes('if (seen.referralIds.length) callbacks.current.onHandoffs?.(seen.referralIds);')
    && card.includes('if (seen.unreceived && !askedRefresh.current) {'));
  const caseFile = read('src/app/sheets/CaseDetailModal.tsx');
  ok('the case file refreshes for an unreceived handoff and hides its check-ins', caseFile.includes('onUnreceivedHandoff={refreshAfterServerChange}')
    && caseFile.includes('const linkedFollowUps = withoutCheckInsAfterHandoff(followUps, handoffReferralIds)'));
  ok('Today hides them too', read('src/app/model/today.ts').includes('buildTodaySections(withoutCheckInsAfterHandoff(followUps, handoffReferralIds),'));
  ok('a discharge push tap reads everything again', read('src/lib/notifications.ts').includes("{ target: 'case', caseId: data.case_id.toLowerCase(), refresh: true }")
    && read('src/app/model/live.ts').includes("if (refresh || (target === 'case' && caseId && !latestCasesRef.current.some((item) => item.id === caseId))) {"));
  ok('the check-in answer goes through the handoff rule', read('src/app/model/referrals.ts').includes('const keepFinal = checkInKeepsFinalAnswer(completedProgram, current, handoffReferralIds);'));
  // Audit round 4 (A4-2): only a referral with a discharge handoff keeps its final answer.
  const handoffs = new Set(['r1']);
  ok('"Still enrolled" keeps a final answer a handoff filled in',
    app.checkInKeepsFinalAnswer(null, { id: 'r1', completed: true }, handoffs) && app.checkInKeepsFinalAnswer(null, { id: 'r1', completed: false }, handoffs));
  ok('"Still enrolled" corrects a mistaken "Completed" when there is no handoff',
    !app.checkInKeepsFinalAnswer(null, { id: 'r2', completed: true }, handoffs) && !app.checkInKeepsFinalAnswer(null, { id: 'r2', completed: false }, new Set()));
  ok('a new final answer always replaces the old one',
    !app.checkInKeepsFinalAnswer(true, { id: 'r1', completed: false }, handoffs) && !app.checkInKeepsFinalAnswer(false, { id: 'r1', completed: true }, handoffs));
  ok('nothing to keep: no final answer yet, or no referral',
    !app.checkInKeepsFinalAnswer(null, { id: 'r1', completed: null }, handoffs) && !app.checkInKeepsFinalAnswer(null, undefined, handoffs));
  ok('the list is cleared with the account', read('src/app/model/session.ts').includes('setHandoffReferralIds(new Set());'));
}

console.log(`discharge handoffs: ${checks} checks ok`);
