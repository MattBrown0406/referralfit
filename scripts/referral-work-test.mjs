import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const src = readFileSync(new URL('../src/lib/referral-work.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { pipeline, relationships, quarterStart, readiness, stepOrder } = await import(
  'data:text/javascript;base64,' + Buffer.from(js).toString('base64')
);
const today = '2026-12-12',
  now = Date.parse(today + 'T12:00:00Z');
const family = { id: 'a', status: 'inquiry', assignedTo: 'staff', createdAt: '2026-12-01' };
const incoming = { id: 'in', caseId: 'a', direction: 'Inbound', date: '2026-12-01', partnerId: 'sender' };
const referral = { id: 'out', caseId: 'a', direction: 'Outbound', date: '2026-12-01', partnerId: 'p' };
const step = {
  id: 'step',
  status: 'open',
  caseId: 'a',
  referralId: 'out',
  assignedTo: 'owner',
  dueOn: '2026-12-13',
};
const work = {
  events: {},
  handoffs: { out: { status: 'sent', at: '2026-12-10' } },
  plans: { a: { program: 'Other' } },
};
const p = {
  id: 'p',
  organization: 'Center',
  lastContact: '2026-10-01',
  contactedAt: '2026-10-01',
  touchCadenceDays: 14,
};
const cases = [family, { ...family, id: 'closed', status: 'closed' }, { ...family, id: 'demo', isSample: true }];
const rows = pipeline(
  cases,
  [incoming, referral, { ...referral, id: 'second', partnerId: 'other' }],
  [step],
  work,
  today,
  now,
  new Map([
    ['p', p],
    ['other', { organization: 'Other' }],
  ]),
);
assert.equal(rows.length, 2);
const first = rows.find((x) => x.id === 'out'),
  second = rows.find((x) => x.id === 'second');
assert.equal(first.reason, 'No acknowledgment');
assert.equal(first.owner, 'owner');
assert.equal(first.stage, 3);
assert.equal(first.source.id, 'in');
assert.equal(second.stage, 4);
assert.equal(second.step, undefined);
assert.equal(second.owner, 'staff');
assert.equal(pipeline(cases, [incoming], [], null, today, now)[0].reason, 'No next step');
assert.ok(stepOrder({ ...step, snoozedUntil: '2026-12-17' }, step) > 0);
const callback = { ...step, referralId: 'in', dueOn: '2026-12-10' };
assert.equal(pipeline(cases, [incoming], [callback], null, today, now)[0].step, callback);
const mixed = pipeline(cases, [incoming, referral], [callback], null, today, now);
assert.equal(mixed.find((x) => x.id === 'a').reason, 'Overdue');
assert.equal(mixed.find((x) => x.id === 'out').step, undefined);
const otherPlan = pipeline(
  cases,
  [referral],
  [],
  {
    ...work,
    handoffs: {},
    events: { a: today },
    plans: { a: { program: 'Another center', hold: '2026-12-11' } },
  },
  today,
  now,
);
assert.equal(otherPlan.find((x) => x.id === 'a').reason, 'Bed hold expired');
assert.equal(otherPlan.find((x) => x.id === 'out').reason, 'Waiting 3+ days');
assert.equal(
  pipeline([], [{ ...referral, caseId: undefined, admitted: true, completed: false }], [step], null, today, now)[0]
    .step,
  step,
);
const q = quarterStart(today);
const closed = relationships([p], [], [{ ...referral, caseId: 'closed' }], today, {}, q, cases)[0];
assert.equal(closed.unanswered, 0);
assert.equal(closed.outbound, 1);
assert.equal(q, '2026-10-01');
assert.equal(quarterStart(today, 1), '2027-01-01');
assert.equal(quarterStart('2026-01-02', -1), '2025-10-01');
const cohort = Array.from({ length: 5 }, (_, i) => ({ ...referral, id: String(i), admitted: i !== 1 }));
const summary = (refs, snoozes = {}) => relationships([p], [], refs, today, snoozes, q)[0];
assert.equal(summary(cohort).outcomes, '4 admitted of 5 decisions');
assert.equal(summary(cohort.slice(1)).outcomes, '');
assert.equal(summary([{ ...referral, date: '2026-09-30' }]).outbound, 0);
assert.equal(summary([], { p: '2026-12-19' }).reason, '');
assert.equal(summary([]).reason, 'Check-in due');
const recent = { respondedAt: today, bedAvailable: 'yes', likelyAccept: 'yes', dailyRate: 400 };
const checks = (a, v, plan) => readiness(a, v, false, null, plan, now, today);
assert.equal(checks(recent)[1].ok, true);
assert.equal(readiness(recent, undefined, false, false, null, now, today)[1].ok, false);
assert.equal(
  readiness({ ...recent, bedAvailable: 'waitlist' }, undefined, false, true, null, now, today)[1].ok,
  false,
);
const oon = { status: 'out_of_network', answeredAt: today, quotedOutOfPocket: 0 };
assert.equal(readiness(recent, oon, false, null, null, now, today, false)[2].ok, false);
assert.equal(readiness(recent, oon, false, null, null, now, today, true)[2].ok, true);
assert.equal(checks(recent, { ...oon, status: 'not_accepted' })[3].ok, false);
assert.equal(checks({ ...recent, respondedAt: '2026-12-09' })[1].ok, false);
assert.equal(checks(recent, undefined, { hold_until: '2026-12-01' })[1].ok, false);
assert.equal(checks(recent, { status: 'not_accepted', answeredAt: today })[2].ok, false);
assert.equal(checks(recent, { status: 'in_network', answeredAt: today, quotedOutOfPocket: 0 })[3].ok, true);
assert.equal(checks(recent, { status: 'in_network', answeredAt: '2026-10-21' })[2].ok, false);
assert.equal(
  checks(recent, undefined, { arrival_by: '2026-12-21', transport: 'Team' }).filter((x) => !x.ok).length,
  2,
);
console.log('Referral pipeline, relationship reviews and readiness checks passed.');
