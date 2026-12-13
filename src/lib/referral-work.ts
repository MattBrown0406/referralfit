import type { Partner, Referral } from '../data';
import type { CaseRecord } from './cases';
import type { FollowUp } from './store';
import type { PlacementRecipient } from './placement-requests';
import type { VobRequest } from './insurance';
import type { Admission } from './practice-work';

export const notes = {
  received: [
    'Introduction received',
    'Thank you for the introduction. We received it and will coordinate next steps.',
    'Progress',
  ],
  reached: [
    'Family reached',
    'We connected with the family. Thank you for helping us make contact.',
    'Attendance',
  ],
  consult: [
    'Consultation complete',
    'The consultation is complete. Thank you for helping us connect.',
    'Attendance',
  ],
  deciding: ['Decision pending', 'We are at the decision stage. Thank you for staying involved.', 'Progress'],
  engaged: [
    'Working together',
    'Our team is working with the family. Thank you for the introduction.',
    'Progress',
  ],
  admitted: [
    'Placement',
    'The case has reached placement. Thank you for helping coordinate the referral.',
    'Attendance',
  ],
  aftercare: [
    'Continuing care',
    'The case has moved into continuing care. Thank you for your support.',
    'Discharge',
  ],
  closed: [
    'Case closed',
    'Our work on this referral has closed. Thank you for collaborating with us.',
    'Progress',
  ],
};
export type Update = {
  ref_id: string;
  case_id: string;
  partner_id: string;
  milestone: keyof typeof notes;
  email: string;
  release_id: string | null;
  version: string | null;
  purpose: string;
  expires_event: string;
  expires_on: string | null;
  portal: boolean;
  state: 'sent' | 'skipped' | 'review' | null;
  mine: boolean;
  at: string;
};
export type Work = {
  updates: Update[];
  events: Record<string, string>;
  plans: Record<string, { program: string; arrival: string | null; hold: string | null }>;
  handoffs: Record<string, { status: string; at: string }>;
  preferences: Record<string, { channel: string; hours: string }>;
  reviews: Record<string, { action: string; due_on: string; follow_up_id: string }>;
  commitments: Record<string, { due: number; done: number; overdue: number }>;
  answers: Record<
    string,
    { asked: number; answered: number; hours: number | null; beds: number | null; declines: number | null }
  >;
};

export function quarterStart(day: string, offset = 0) {
  const [year, month] = day.split('-').map(Number);
  return new Date(Date.UTC(year, 3 * (Math.floor((month - 1) / 3) + offset), 1)).toISOString().slice(0, 10);
}
export function dayGap(day: string, today: string) {
  return Math.floor((Date.parse(today) - Date.parse(day)) / 86400000);
}
export function effectiveDue(step: FollowUp) {
  return step.snoozedUntil || step.dueOn;
}
export function stepOrder(a: FollowUp, b: FollowUp) {
  return (
    effectiveDue(a).localeCompare(effectiveDue(b)) || (a.dueTime || '24:00').localeCompare(b.dueTime || '24:00')
  );
}
export const stages = [
  'New inquiry',
  'Consultation',
  'Reviewing programs',
  'Awaiting acceptance',
  'Admission planned',
  'Outcome & aftercare',
] as const;
export function pipeline(
  cases: CaseRecord[],
  referrals: Referral[],
  steps: FollowUp[],
  work: Work | null,
  today: string,
  now: number,
  partners = new Map<string, Partner>(),
) {
  const open = steps.filter((f) => f.status === 'open' && !f.isSample).sort(stepOrder);
  const byCase = new Map<string, FollowUp>(),
    byRef = new Map<string, FollowUp>();
  for (const f of open) {
    if (f.caseId && !f.referralId && !byCase.has(f.caseId)) byCase.set(f.caseId, f);
    if (f.referralId && !byRef.has(f.referralId)) byRef.set(f.referralId, f);
  }
  const live = cases.filter((c) => !c.isSample && c.status !== 'closed' && c.status !== 'lost');
  const known = new Map(live.map((c) => [c.id, c]));
  const linked = new Set<string>();
  const planned = new Set<string>();
  const collapsed = new Map<string, FollowUp>();
  const inbound = new Map<string, Referral>();
  for (const r of referrals)
    if (!r.isSample && r.direction === 'Inbound' && r.caseId && r.date > (inbound.get(r.caseId)?.date || ''))
      inbound.set(r.caseId, r);
  function row(c?: CaseRecord, r?: Referral) {
    const id = c?.id || '';
    // A plan is case-wide and names a program, not every option on the case.
    const scheduled = work?.plans[id];
    const program = r && partners.get(r.partnerId)?.organization;
    const plan =
      !r || (program && scheduled?.program.trim().toLowerCase() === program.trim().toLowerCase())
        ? scheduled
        : undefined;
    const handoff = r && work?.handoffs[r.id];
    const step = [r ? byRef.get(r.id) : collapsed.get(id), byCase.get(id)]
      .filter((f): f is FollowUp => !!f)
      .sort(stepOrder)[0];
    const placed = r ? r.admitted || r.outcome === 'Placed' : c?.status === 'placed' || c?.status === 'aftercare';
    const stage = placed
      ? 5
      : plan
        ? 4
        : r?.direction === 'Outbound'
          ? 3
          : c?.matchProfileId || ['deciding', 'engaged', 'intervention'].includes(c?.status || '')
            ? 2
            : c?.status === 'consult' || c?.firstReachedAt || r?.outcome === 'Consulted'
              ? 1
              : 0;
    // Activity with another program must not restart this option's waiting clock.
    const last = [
      ...(r ? [] : [c?.stageChangedAt, c?.firstTouchAt, c?.firstReachedAt, c?.createdAt, work?.events[id]]),
      handoff?.at,
      r?.packetSentAt,
      r?.lastCheckInAt,
      r?.date,
    ]
      .filter((d): d is string => !!d)
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    const due = step && effectiveDue(step);
    const reason =
      !placed && plan?.hold && Date.parse(plan.hold) <= now
        ? 'Bed hold expired'
        : !placed && plan?.arrival && Date.parse(plan.arrival) <= now
          ? 'Verify arrival'
          : due && (due < today || (due === today && step.dueTime && Date.parse(due + 'T' + step.dueTime) < now))
            ? 'Overdue'
            : !placed && handoff?.status === 'sent' && now - Date.parse(handoff.at) >= 86400000
              ? 'No acknowledgment'
              : stage === 3 &&
                  (last?.length === 10 ? dayGap(last, today) >= 3 : now - Date.parse(last) >= 72 * 3600000)
                ? 'Waiting 3+ days'
                : !step
                  ? 'No next step'
                  : '';
    return {
      id: r?.id || id,
      c,
      r,
      source: inbound.get(id),
      stage,
      last,
      step,
      due,
      reason,
      owner: step?.assignedTo || c?.assignedTo,
      handoff,
      plan,
    };
  }
  const rows: ReturnType<typeof row>[] = [];
  for (const r of referrals) {
    if (r.isSample || (r.caseId && !known.has(r.caseId))) continue;
    if (r.caseId && (r.direction === 'Inbound' || r.admitted === false)) {
      const step = byRef.get(r.id);
      const prior = collapsed.get(r.caseId);
      if (step && (!prior || stepOrder(step, prior) < 0)) collapsed.set(r.caseId, step);
      continue;
    }
    if (!r.caseId && !byRef.has(r.id) && (r.admitted != null || r.completed != null || r.outcome === 'Placed'))
      continue;
    const option = row(known.get(r.caseId || ''), r);
    if (r.caseId) {
      linked.add(r.caseId);
      if (option.plan) planned.add(r.caseId);
    }
    rows.push(option);
  }
  for (const c of live) {
    // Preserve the case's own work without attributing it to an unrelated program.
    if (!linked.has(c.id) || collapsed.has(c.id) || (work?.plans[c.id] && !planned.has(c.id))) {
      rows.push(row(c));
    }
  }
  return rows.sort(
    (a, b) =>
      Number(!!b.reason) - Number(!!a.reason) ||
      (a.due || '').localeCompare(b.due || '') ||
      Date.parse(a.last) - Date.parse(b.last),
  );
}

export function relationships(
  partners: Partner[],
  steps: FollowUp[],
  refs: Referral[],
  today: string,
  snoozes: Record<string, string>,
  quarter: string,
  cases: CaseRecord[] = [],
) {
  const closed = new Set(cases.filter((c) => c.status === 'closed' || c.status === 'lost').map((c) => c.id));
  const next = new Map<string, FollowUp[]>(),
    activity = new Map<string, Referral[]>();
  for (const f of steps)
    if (f.status === 'open' && f.partnerId && !f.caseId && !f.referralId && !f.isSample) {
      if (!next.has(f.partnerId)) next.set(f.partnerId, []);
      next.get(f.partnerId)!.push(f);
    }
  for (const r of refs)
    if (!r.isSample) {
      if (!activity.has(r.partnerId)) activity.set(r.partnerId, []);
      activity.get(r.partnerId)!.push(r);
    }
  const until = quarterStart(quarter, 1);
  return partners
    .filter((p) => !p.isSample)
    .map((p) => {
      const agenda = (next.get(p.id) || []).sort(stepOrder);
      const promises = agenda.filter((f) => f.kind === 'partner_promise');
      const history = (activity.get(p.id) || []).sort((a, b) => b.date.localeCompare(a.date));
      const cohort = history.filter((r) => r.date >= quarter && r.date < until);
      const decisions = cohort.filter((r) => r.direction === 'Outbound' && r.admitted != null);
      const unanswered = history.filter(
        (r) =>
          r.direction === 'Outbound' &&
          r.admitted == null &&
          r.outcome !== 'Placed' &&
          !(r.caseId && closed.has(r.caseId)),
      );
      const age = dayGap(p.lastContact, today);
      const cadence = snoozes[p.id] > today ? undefined : p.touchCadenceDays;
      const due = agenda[0] && -dayGap(effectiveDue(agenda[0]), today);
      const reason =
        due != null && due <= 6
          ? agenda[0].title
          : unanswered.some((r) => dayGap(r.date, today) >= 3)
            ? 'Ask about an outstanding introduction'
            : cadence && age >= cadence - 6
              ? age >= cadence
                ? 'Check-in due'
                : 'Check in this week'
              : !p.contactedAt && !(snoozes[p.id] > today)
                ? 'Introduce yourself'
                : '';
      const priority = promises.some((f) => effectiveDue(f) <= today)
        ? -1
        : due != null && due <= 0
          ? 0
          : reason
            ? 1
            : 2;
      return {
        p,
        agenda,
        promises,
        last: history[0],
        unanswered: unanswered.length,
        reason,
        priority,
        age,
        inbound: cohort.filter((r) => r.direction === 'Inbound').length,
        outbound: cohort.filter((r) => r.direction === 'Outbound').length,
        outcomes:
          decisions.length >= 5
            ? decisions.filter((r) => r.admitted).length + ' admitted of ' + decisions.length + ' decisions'
            : '',
      };
    })
    .sort((a, b) => a.priority - b.priority || b.age - a.age || a.p.organization.localeCompare(b.p.organization));
}

export function readiness(
  answer: PlacementRecipient | undefined,
  vob: VobRequest | undefined,
  cash: boolean,
  bed: boolean | null,
  plan: Admission | null,
  now: number,
  today: string,
  oonBenefits?: boolean | null,
) {
  const fresh = (at: string | undefined | null, days: number) =>
    !!at && now >= Date.parse(at) && now - Date.parse(at) <= days * 86400000;
  const current = fresh(answer?.respondedAt, 2) ? answer : undefined;
  const verified = !cash && fresh(vob?.answeredAt, 30) ? vob : undefined;
  const covered =
    verified?.status === 'in_network' || (verified?.status === 'out_of_network' && oonBenefits === true);
  const quote = covered ? verified?.quotedOutOfPocket : null;
  const holdExpired = !!plan?.hold_until && Date.parse(plan.hold_until) <= now;
  const booked = !!plan && !holdExpired && !!plan.arrival_by && Date.parse(plan.arrival_by) > now;
  const rows: { label: string; value: string; ok: boolean; question?: string }[] = [];
  function add(label: string, value: string, ok: boolean, question?: string) {
    rows.push({ label, value, ok, question });
  }
  const accepted = current?.likelyAccept;
  add(
    'Clinical fit',
    current?.status === 'declined'
      ? 'Declined'
      : accepted === 'yes'
        ? 'Likely fit'
        : accepted === 'no'
          ? 'Unlikely'
          : accepted === 'maybe'
            ? 'Needs review'
            : 'Verify fit',
    accepted === 'yes' && current?.status !== 'declined',
    'Can admissions review fit?',
  );
  const reported = current?.bedAvailable;
  const conflict = reported && bed != null && (reported === 'yes') !== bed;
  const available = reported || (bed === true ? 'yes' : bed === false ? 'no' : null);
  add(
    'Bed',
    holdExpired
      ? 'Hold expired'
      : conflict
        ? 'Reports differ · Recheck'
        : available === 'yes'
          ? 'Reported open'
          : available === 'no'
            ? 'Full'
            : available === 'waitlist'
              ? 'Waitlist'
              : 'Unconfirmed',
    available === 'yes' && !conflict && !holdExpired,
    'Is a bed available, and how long can it be held?',
  );
  if (!cash)
    add(
      'Benefits',
      verified?.status === 'in_network'
        ? 'In network'
        : verified?.status === 'out_of_network'
          ? oonBenefits === false
            ? 'No out-of-network benefits'
            : 'Out of network'
          : verified?.status === 'not_accepted'
            ? 'Not accepted'
            : vob?.answeredAt
              ? 'Recheck benefits'
              : 'Verify benefits',
      covered,
    );
  add(
    'Cost',
    quote != null
      ? 'Family estimate $' + quote
      : current?.dailyRate
        ? 'Quoted $' + current.dailyRate + '/day'
        : 'Request estimate',
    quote != null || !!(cash && current?.dailyRate),
    'What are the current rates and additional fees?',
  );
  add(
    'Admission',
    booked
      ? 'Plan on file'
      : current?.earliestAdmitOn && current.earliestAdmitOn >= today
        ? 'Earliest ' + current.earliestAdmitOn
        : 'Confirm arrival',
    booked,
    'What arrival dates and times are available?',
  );
  add(
    'Transport',
    plan?.transport?.trim() ? 'Owner on file' : 'Assign in case',
    !!plan?.transport?.trim(),
    'What transportation options are available?',
  );
  return rows;
}
