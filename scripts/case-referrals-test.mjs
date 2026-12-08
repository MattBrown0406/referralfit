// Referral partners on a case (docs/CASE_REFERRALS.md).
//
// src/lib/case-referrals.ts runs here in plain node (the same transpile
// approach as case-hub-test); the app's wiring is read as text.
//
//   (a) direction labels and the timeline wording (must match the migration)
//   (b) the lead-source rule for "Referred by"
//   (c) the de-identified client label
//   (d) which links are locked (part of the placement record)
//   (e) the card's list, the partner search, dates, local partner counts
//   (f) wiring: the queue op, the store and RPC names, the case file, App.tsx

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(repoRoot, 'node_modules', '.cache', 'case-referrals-test');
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

transpileTo('src/data.ts', 'data.js');
for (const name of ['beds', 'directory-submission', 'partner-import', 'matching', 'integrity', 'errors', 'identifying-text', 'placement-requests', 'case-hub', 'case-referrals']) {
  transpileTo(`src/lib/${name}.ts`, `lib/${name}.js`);
}
const lib = require(path.join(tmpDir, 'lib', 'case-referrals.js'));

let checks = 0;
function check(name, run) {
  try {
    run();
    checks += 1;
  } catch (error) {
    console.error(`case-referrals: FAILED: ${name}`);
    throw error;
  }
}

const referral = (id, extra = {}) => ({
  id, partnerId: 'p1', direction: 'Inbound', date: '2026-12-01', clientLabel: 'R.F.', outcome: 'Introduced', note: '', caseId: 'c1', ...extra,
});
const migration = read('supabase/migrations/20261208150000_case_referral_links.sql');

// ─── (a) Labels ──────────────────────────────────────────────────────────────

check('Inbound reads "Referred by", Outbound "Referred to"', () => {
  assert.equal(lib.caseReferralDirectionLabel('Inbound'), 'Referred by');
  assert.equal(lib.caseReferralDirectionLabel('Outbound'), 'Referred to');
  assert.equal(lib.caseReferralChoiceLabel('Inbound'), 'Referred by this partner');
  assert.equal(lib.caseReferralChoiceLabel('Outbound'), 'Referred to this partner');
});

check('the timeline wording matches what the server writes', () => {
  assert.equal(lib.caseReferralEventBody('Inbound', 'Cedar House', false), 'Referred by Cedar House');
  assert.equal(lib.caseReferralEventBody('Outbound', 'Cedar House', false), 'Referred to Cedar House');
  assert.equal(lib.caseReferralEventBody('Inbound', 'Cedar House', true), 'Referred by Cedar House (lead source set to Professional referral)');
  assert.equal(lib.caseReferralRemovedBody('Outbound', 'Cedar House'), 'Removed: Referred to Cedar House');
  assert.ok(migration.includes("'Referred by '") && migration.includes("'Referred to '"));
  assert.ok(migration.includes("' (lead source set to Professional referral)'"));
  assert.ok(migration.includes("'Removed: '"));
  assert.ok(migration.includes(`'${lib.PROFESSIONAL_REFERRAL_SOURCE}'`));
});

check('a partner goes by its organization, else the contact name', () => {
  assert.equal(lib.partnerLabel({ organization: ' Cedar House ', name: 'Admissions' }), 'Cedar House');
  assert.equal(lib.partnerLabel({ organization: '', name: 'Dr. Lee' }), 'Dr. Lee');
  assert.equal(lib.partnerLabel(undefined), 'A partner no longer in your network');
});

check('a new link starts Pending for "Referred to" and Introduced for "Referred by"', () => {
  assert.equal(lib.defaultCaseReferralOutcome('Outbound'), 'Pending');
  assert.equal(lib.defaultCaseReferralOutcome('Inbound'), 'Introduced');
  assert.deepEqual([...lib.CASE_REFERRAL_OUTCOMES].sort(), ['Consulted', 'Introduced', 'Pending', 'Placed']);
});

// ─── (b) Lead source ─────────────────────────────────────────────────────────

check('an Unspecified source becomes Professional referral with the partner as the detail', () => {
  assert.deepEqual(lib.leadSourceAfterReferredBy({ leadSource: 'Unspecified', leadSourceDetail: '' }, 'Cedar House'),
    { leadSource: 'Professional referral', leadSourceDetail: 'Cedar House' });
  assert.deepEqual(lib.leadSourceAfterReferredBy({ leadSource: '', leadSourceDetail: '  ' }, 'Cedar House'),
    { leadSource: 'Professional referral', leadSourceDetail: 'Cedar House' });
});

check('a detail already typed is kept', () => {
  assert.deepEqual(lib.leadSourceAfterReferredBy({ leadSource: 'Unspecified', leadSourceDetail: 'Met at a conference' }, 'Cedar House'),
    { leadSource: 'Professional referral', leadSourceDetail: 'Met at a conference' });
});

check('a source someone chose is never changed', () => {
  for (const leadSource of ['Website', 'Professional referral', 'Other', 'Inbound call']) {
    assert.equal(lib.leadSourceAfterReferredBy({ leadSource, leadSourceDetail: '' }, 'Cedar House'), null, leadSource);
  }
});

check('the server applies the same rule (only when Unspecified, detail only when empty)', () => {
  assert.match(migration, /coalesce\(nullif\(btrim\(c\.lead_source\), ''\), 'Unspecified'\) = 'Unspecified'/);
  assert.match(migration, /CASE WHEN btrim\(coalesce\(c\.lead_source_detail, ''\)\) = ''/);
  assert.match(migration, /IF v_direction = 'inbound' THEN\s+UPDATE public\.cases/);
});

// ─── (c) Client label ────────────────────────────────────────────────────────

check('the label is the case match\'s label when it carries no name', () => {
  assert.equal(lib.caseReferralClientLabel('Marlow family - daughter Quinn, 27', 'M.F.'), 'M.F.');
});

check('with no match, the initials a match starts with, never the title', () => {
  assert.equal(lib.caseReferralClientLabel('Marlow family — daughter Quinn, 27', null), 'M.F.');
  assert.equal(lib.caseReferralClientLabel('Henderson', ''), 'H.');
  assert.ok(!lib.caseReferralClientLabel('Rivera family', undefined).includes('Rivera'));
});

check('a match label that names the family falls back to initials', () => {
  assert.equal(lib.caseReferralClientLabel('Rivera family', 'Rivera'), 'R.F.');
  assert.equal(lib.caseReferralClientLabel('Rivera family', 'Jordan R', ['Jordan']), 'R.F.');
});

check('a title with no letters still gets a label', () => {
  assert.equal(lib.caseReferralClientLabel('1234', null), 'Client');
});

// ─── (d) Locks ───────────────────────────────────────────────────────────────

check('a link attached by hand is editable and removable', () => {
  assert.equal(lib.caseReferralLock(referral('r1'), []), null);
  assert.equal(lib.caseReferralLock(referral('r1', { admitted: null }), [{ referralId: 'other' }]), null);
});

check('the placement record stays: match, packet, admit answer, follow-ups', () => {
  assert.ok(lib.caseReferralLock(referral('r1', { matchProfileId: 'm1' }), []));
  assert.ok(lib.caseReferralLock(referral('r1', { packetSentAt: '2026-12-01T00:00:00Z' }), []));
  assert.ok(lib.caseReferralLock(referral('r1', { admitted: true }), []));
  assert.ok(lib.caseReferralLock(referral('r1', { admitted: false }), []));
  assert.ok(lib.caseReferralLock(referral('r1'), [{ referralId: 'r1' }]));
});

// Audit round 2 (R1, D-2, R5, D-1).
check('an admit answer keeps a link: a program\'s discharge plan may hang on it', () => {
  const lock = lib.caseReferralLock(referral('r1', { direction: 'Outbound', outcome: 'Placed', admitted: true }), []);
  assert.match(lock, /admit answer/);
  assert.match(lock, /discharge/);
  assert.equal(lib.caseReferralLock(referral('r1', { direction: 'Outbound', outcome: 'Consulted' }), []), null);
});

// Audit round 3 (B-5): Placed alone does not lock. A mistaken Placed can be
// corrected (the server refuses only with discharge details, shown as the
// error); an inbound Placed is never locked for being Placed.
check('a Placed link with no admit answer can be edited; removal waits only when a Directory program sees it', () => {
  const placedOut = referral('r1', { direction: 'Outbound', outcome: 'Placed', admitted: null });
  assert.equal(lib.caseReferralLock(placedOut, []), null);
  assert.equal(lib.caseReferralLock(referral('r1', { direction: 'Inbound', outcome: 'Placed', admitted: null }), []), null);
  assert.equal(lib.caseReferralRemoveLock(placedOut, [], { globalPartnerId: undefined }), null, 'a partner kept by hand: removable');
  assert.match(lib.caseReferralRemoveLock(placedOut, [], { globalPartnerId: 'g1' }), /program sees this placement/);
  assert.equal(lib.caseReferralRemoveLock(referral('r1', { direction: 'Inbound', outcome: 'Placed', admitted: null }), [], { globalPartnerId: 'g1' }), null, 'never for an inbound link');
  assert.equal(lib.caseReferralRemoveLock(referral('r1', { direction: 'Outbound', outcome: 'Consulted' }), [], { globalPartnerId: 'g1' }), null);
  assert.match(lib.caseReferralRemoveLock(referral('r1', { packetSentAt: '2026-12-01T00:00:00Z' }), [], null), /packet/, 'the edit locks hold');
  const modelText = read('src/app/model/caseReferrals.ts');
  assert.match(modelText, /const lock = caseReferralRemoveLock\(referral, followUps, partners\.find/);
  assert.match(read('src/app/sheets/CaseReferralSheet.tsx'), /editing && !lock && !removeLock \?/);
});

check('a follow-up of any status keeps it (done check-ins are flagged on the referral)', () => {
  assert.match(lib.caseReferralLock(referral('r1', { hasFollowUps: true }), []), /follow-up/);
  assert.equal(lib.caseReferralLock(referral('r1', { hasFollowUps: false }), []), null);
});

check('each lock says why, in plain words', () => {
  assert.match(lib.caseReferralLock(referral('r1', { packetSentAt: '2026-12-01T00:00:00Z' }), []), /packet/);
  assert.match(lib.caseReferralLock(referral('r1', { admitted: true }), []), /admit answer/);
});

check('"Referred by" never becomes "Referred to"; the other way is allowed', () => {
  assert.ok(lib.caseReferralDirectionLock({ direction: 'Inbound' }));
  assert.equal(lib.caseReferralDirectionLock({ direction: 'Outbound' }), null);
});

check('the snapshot flags referrals any follow-up names; the edit keeps an inbound direction', () => {
  const storeText = read('src/lib/store.ts');
  assert.match(storeText, /supabase\.from\('follow_ups'\)\.select\('id, referral_id'\)\.not\('referral_id', 'is', null\)/);
  assert.match(storeText, /referralsWithFollowUps\.has\(row\.id\) \? \{ \.\.\.mapReferralRow\(row\), hasFollowUps: true \}/);
  assert.doesNotMatch(storeText.slice(storeText.indexOf('function referralToRow'), storeText.indexOf('function matchToRow')), /hasFollowUps|has_follow_ups/, 'never written');
  const modelText = read('src/app/model/caseReferrals.ts');
  assert.match(modelText, /const direction = caseReferralDirectionLock\(existing\) \? existing\.direction : form\.direction;/);
});

// Audit round 3 (B-3, C-4).
check('removing a Referred by link reads the case back; Business details send only what changed', () => {
  const modelText = read('src/app/model/caseReferrals.ts');
  assert.match(modelText, /if \(saved && referral\.direction === 'Inbound'\) readBackCaseAfterServerChange\(record\.id\);/);
  const casesText = read('src/app/model/cases.ts');
  assert.match(casesText, /function readBackCaseAfterServerChange\(caseId: string\)/);
  assert.match(casesText, /\? \{ \.\.\.item, leadSource: fresh\.leadSource, leadSourceDetail: fresh\.leadSourceDetail \}/);
  assert.match(casesText, /confirmed = await updateCaseBusinessDetailsWithEvent\(activeCase\.id, event\.id, patch, event\.body\);/);
  assert.match(casesText, /if \(leadSource !== \(opened\.leadSource\.trim\(\) \|\| 'Unspecified'\) && leadSource !== activeCase\.leadSource\) patch\.leadSource = leadSource;/);
  assert.match(read('src/app/sheets/CaseDetailModal.tsx'), /setCaseBusinessForm\(\{ \.\.\.opened, opened \}\);/);
});

check('the referral sheet closes with its case file and on an account change', () => {
  const modelText = read('src/app/model/caseReferrals.ts');
  assert.match(modelText, /setCaseReferralForm\(\(current\) => \(current && current\.caseId === activeCaseId \? current : null\)\);\s*\}, \[activeCaseId\]\);/);
  assert.match(modelText, /setCaseReferralForm\(null\);\s*setCaseReferralAddingPartner\(false\);\s*\}, \[activeUserId\]\);/);
});

check('remove waits while a change to the referral is still on the device (R3)', () => {
  const modelText = read('src/app/model/caseReferrals.ts');
  const confirm = modelText.slice(modelText.indexOf('async function confirmRemoveCaseReferral'), modelText.indexOf('function removeCaseReferralLink'));
  assert.ok(confirm.indexOf('await flushWriteQueue(activeUserId)') > 0);
  assert.ok(confirm.indexOf('pendingWritesForReferral(activeUserId, referral.id)') > confirm.indexOf('await flushWriteQueue(activeUserId)'));
  assert.ok(confirm.indexOf("'Still syncing'") < confirm.indexOf("'Remove this referral?'"), 'asked before the confirm');
  assert.match(confirm, /check it afterwards/, 'a "Referred by" removal says to look at the lead source');
});

check('the server refuses the same removals', () => {
  for (const term of ['match_profile_id IS NOT NULL', 'packet_sent_at IS NOT NULL', 'admitted IS NOT NULL', 'FROM public.follow_ups f WHERE f.referral_id', 'FROM public.match_profiles m WHERE m.referral_id']) {
    assert.ok(migration.includes(term), term);
  }
});

// ─── (e) List, search, dates, counts ─────────────────────────────────────────

check('the card lists this case\'s referrals, newest first', () => {
  const list = lib.caseReferralsFor([
    referral('a', { date: '2026-11-01' }), referral('b', { caseId: 'c2' }), referral('c', { date: '2026-12-05' }), referral('d', { caseId: undefined }),
  ], 'c1');
  assert.deepEqual(list.map((item) => item.id), ['c', 'a']);
});

check('the partner search matches organization, contact and city; the picked one stays first', () => {
  const partners = [
    { id: '1', organization: 'Cedar House', name: 'Admissions', city: 'Bend', favorite: false },
    { id: '2', organization: 'Pine Ridge', name: 'Dana Ortiz', city: 'Salem', favorite: true },
    { id: '3', organization: '', name: 'Dr. Lee', city: 'Portland', favorite: false },
  ];
  assert.deepEqual(lib.partnersForPick(partners, '').map((item) => item.id), ['2', '1', '3']);
  assert.deepEqual(lib.partnersForPick(partners, 'dana').map((item) => item.id), ['2']);
  assert.deepEqual(lib.partnersForPick(partners, 'portland').map((item) => item.id), ['3']);
  assert.deepEqual(lib.partnersForPick(partners, 'cedar bend').map((item) => item.id), ['1']);
  assert.deepEqual(lib.partnersForPick(partners, 'zzz', '3').map((item) => item.id), ['3']);
});

check('dates: a real day, not in the future', () => {
  assert.equal(lib.caseReferralDateProblem('2026-12-08', '2026-12-08'), null);
  assert.equal(lib.caseReferralDateProblem('2026-02-28', '2026-12-08'), null);
  assert.match(lib.caseReferralDateProblem('2026-12-09', '2026-12-08'), /future/);
  assert.match(lib.caseReferralDateProblem('2026-02-30', '2026-12-08'), /YYYY-MM-DD/);
  assert.match(lib.caseReferralDateProblem('12/08/2026', '2026-12-08'), /YYYY-MM-DD/);
  assert.match(lib.caseReferralDateProblem('1999-12-31', '2026-12-08'), /year/);
});

check('local partner counts follow a link added, moved or removed', () => {
  const partners = [{ id: 'p1', inbound: 2, outbound: 0 }, { id: 'p2', inbound: 1, outbound: 1 }];
  assert.deepEqual(lib.partnerCountsAfter(partners, 'p1', 'Inbound', 1)[0], { id: 'p1', inbound: 3, outbound: 0 });
  assert.deepEqual(lib.partnerCountsAfter(partners, 'p1', 'Outbound', -1)[0], { id: 'p1', inbound: 2, outbound: 0 });
  assert.deepEqual(lib.partnerCountsAfter(partners, 'p1', 'Inbound', 1)[1], partners[1]);
});

// ─── (f) Wiring ──────────────────────────────────────────────────────────────

const store = read('src/lib/store.ts');
const model = read('src/app/model/caseReferrals.ts');
const detail = read('src/app/sheets/CaseDetailModal.tsx');
const sheet = read('src/app/sheets/CaseReferralSheet.tsx');
const app = read('App.tsx');
const directory = read('src/app/model/directory.ts');

check('the queue op is known everywhere an op kind is (read, rows, label, send, saved copy)', () => {
  assert.ok(store.includes("{ kind: 'referral.attach_case'; referral: Record<string, unknown>; event: Record<string, unknown> }"));
  assert.ok(store.includes("if (op.kind === 'referral.attach_case') return Boolean(op.referral && typeof op.referral === 'object' && op.event && typeof op.event === 'object');"));
  assert.ok(store.includes("case 'referral.attach_case': create('referrals', op.referral); parentsOf(op.event); break;"));
  assert.ok(store.includes("case 'referral.attach_case': return `Add a referral partner to a case"));
  assert.ok(store.includes("supabase.rpc('attach_case_referral', { p_expected_owner_id: userId, p_referral: op.referral, p_event: op.event })"));
  assert.ok(store.includes("case 'referral.attach_case': createRow('referrals', op.referral); break;"));
});

check('attaching goes through the offline-safe path with ids made on the device', () => {
  assert.match(store, /export async function attachCaseReferral[\s\S]*?runOrQueue\(expectedUserId, \{ kind: 'referral\.attach_case'/);
  assert.match(model, /id: makeId\('r'\)/);
  assert.match(model, /attachCaseReferral\(referral, event, activeUserId\)/);
  assert.ok(migration.includes('ON CONFLICT (id) DO NOTHING;\n  GET DIAGNOSTICS v_rows = ROW_COUNT;'));
});

check('an edit sends only direction, date, outcome and note', () => {
  assert.ok(store.includes("const CASE_REFERRAL_EDIT_COLUMNS = ['direction', 'referred_on', 'outcome', 'note'] as const;"));
  assert.match(store, /export async function updateCaseReferral[\s\S]*?kind: 'referral\.update'/);
});

check('remove asks first and is online only', () => {
  assert.match(model, /Alert\.alert\(\s*'Remove this referral\?'/);
  assert.match(model, /style: 'destructive', onPress: \(\) => removeCaseReferralLink/);
  assert.match(read('src/lib/cases.ts'), /export async function removeCaseReferral[\s\S]*?withStableCaseAccount[\s\S]*?rpc\('remove_case_referral'/);
});

check('the case file shows the card and swaps in the sheet; the partner form returns to it', () => {
  assert.ok(detail.includes('{CaseReferralPartnersCard(app, record)}'));
  assert.ok(detail.includes('if (app.caseReferralForm?.caseId === activeCase.id) return CaseReferralSheet(app, activeCase);'));
  assert.ok(sheet.includes('if (caseReferralAddingPartner && showAddPartner) return AddPartnerModal({ app });'));
  assert.ok(app.includes('{app.caseReferralAddingPartner ? null : AddPartnerModal({ app })}'));
  assert.match(directory, /const savedHandler = existing \? null : partnerSavedHandlerRef\.current;/);
  assert.match(directory, /function closePartnerForm\(\) \{\s+partnerSavedHandlerRef\.current = null;/);
});

check('a sample case picks sample partners only, and offers no New partner', () => {
  assert.ok(sheet.includes('const pickable = partnersForMatch(partners, sampleCase);'));
  assert.ok(sheet.includes('{sampleCase ? null : ('));
});

check('no role gate: the card is shown to every member', () => {
  const card = read('src/app/sheets/CaseReferralPartnersCard.tsx');
  assert.ok(!/canSeeMoney|isOwner|isAdmin|\.role\b|myRole|canManage/.test(card));
  assert.ok(!/canSeeMoney|isOwner|isAdmin|\.role\b|myRole|canManage/.test(sheet + model));
});

check('the migration is transit-safe and runs as the caller', () => {
  assert.ok(/^[\x00-\x7F]*$/.test(migration), 'ASCII only');
  assert.ok(!migration.includes('\\'), 'no backslashes');
  assert.equal((migration.match(/LANGUAGE plpgsql SECURITY INVOKER\nSET search_path = public/g) || []).length, 2);
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.attach_case_referral(uuid, jsonb, jsonb) FROM PUBLIC, anon;'));
  assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.remove_case_referral(uuid, uuid, uuid) FROM PUBLIC, anon;'));
});

console.log(`case-referrals: ${checks} checks passed`);
