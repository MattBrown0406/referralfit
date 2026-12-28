import { templates, type Topic } from './family-starter';
export const milestones = {
  scheduled: 'Intervention scheduled',
  refusal: 'Treatment declined',
  acceptance: 'Treatment accepted',
  admission: 'Admitted',
  transition: 'Discharge approaching',
  aftercare: 'Aftercare started',
};
export type Focus = Topic | keyof typeof milestones;
export const jobs = {
  participant: 'Participant',
  coordinator: 'Coordinator',
  support: 'Support partner',
  transport: 'Transportation',
  boundaries: 'Boundary support',
};
export const needs = {
  boundaries: 'Keeping limits',
  communication: 'Communication',
  support: 'Outside support',
  money: 'Financial decisions',
  personal: 'Personal wellbeing',
  preparation: 'Preparing to talk',
  home: 'Living arrangements',
  accountability: 'Following through',
};
export const obstacles = {
  time: 'Time',
  uncertainty: 'Uncertainty',
  conflict: 'Conflict',
  pressure: 'Pressure',
  exhaustion: 'Exhaustion',
  none: 'None reported today',
};
export const strengths = {
  listening: 'Listening',
  organizing: 'Organizing',
  consistency: 'Consistency',
  asking: 'Asking for help',
  reflection: 'Reflection',
  unsure: 'Exploring strengths',
};
export const support = {
  rehearse: 'Rehearse one sentence together before using it.',
  written: 'Offer a two-line written reminder and ask them to edit it.',
  partner: 'Ask who they would choose as a support partner and agree on a check-in time.',
  pause: 'Offer time to think before responding. Agree on a time to return.',
  private: 'Offer a private conversation before inviting any group discussion.',
};
type Check = { at: string; confidence: number; need: keyof typeof needs };
export type Person = Check & {
  key: string;
  alias: string;
  obstacle: keyof typeof obstacles;
  strength: keyof typeof strengths;
  help: keyof typeof support;
  ai: boolean;
  history: (Check & {
    obstacle: keyof typeof obstacles;
    strength: keyof typeof strengths;
    help: keyof typeof support;
  })[];
  work: { stage: Focus; due: string | null; done: string | null; late: boolean }[];
};
export type Stage = {
  stage: Focus;
  total: number;
  done: number;
  late: number;
  due: string | null;
  last_done: string | null;
  latest: string;
};
export type Report = { asOf: string; since: string; expires: string; stages: Stage[]; people: Person[] };
export type PlanStatus = {
  state: 'none' | 'expired' | 'pending' | 'attached';
  reference?: string;
  shared?: string;
  attached?: string;
  expires?: string;
  topics?: Topic[];
  aiAllowed?: boolean;
  allowInvites?: boolean;
  active?: boolean;
  milestones?: { stage: keyof typeof milestones; at: string }[];
  waiting?: number;
  invitations?: {
    contact: string;
    revision: string;
    job: keyof typeof jobs;
    state: 'prepared' | 'sent' | 'joined' | 'approval' | 'expired';
    expires: string;
  }[];
};
export const label = (focus: Focus) => ({ ...titles, ...milestones })[focus];
const titles: Record<Topic, string> = {
  alignment: 'Shared decisions',
  boundaries: 'Boundaries',
  money: 'Money requests',
  support: 'Support network',
  home: 'Living arrangements',
  conversation: 'Invitation to talk',
  continuity: 'Continuity of care',
  enabling: 'Returning responsibilities',
  communication: 'Communication',
  preparation: 'Intervention preparation',
  expectations: 'Treatment expectations',
  discharge: 'Returning home',
  personal: 'Personal recovery',
  accountability: 'Accountability',
};
// Discussion prompts, never inferred facts about a person or a diagnosis.
const guides: Record<Focus, [string, string, string]> = {
  alignment: [
    'Where have two different answers to one request created confusion?',
    'Have each willing person repeat the shared response in their own words.',
    'Record one agreement and one issue still open.',
  ],
  boundaries: [
    'Which limit depends only on what the family can do?',
    'Practice “I care about you. Here is what I can offer today.”',
    'Name the action, the owner and when to review it.',
  ],
  money: [
    'Who gets the next request when one person says no?',
    'Compare paying a verified expense directly with declining it. Decide who checks before a promise.',
    'Record one consistent response and whether a second request changed it.',
  ],
  support: [
    'Who is carrying the coordination alone?',
    'Schedule one outside support call and arrange backup coverage.',
    'Check whether the call happened and what help is still needed.',
  ],
  home: [
    'What would make a shared living agreement workable for everyone?',
    'Write down one household expectation, one exception and who reviews changes.',
    'Check that everyone can name the plan and a safe alternative.',
  ],
  conversation: [
    'Which words could make it easier to listen?',
    'Practice one observation, its impact and an invitation. Leave room to decline.',
    'Ask the listener what they heard before adding explanations.',
  ],
  continuity: [
    'What helped during a previous transition and what got in the way?',
    'Choose a follow-up contact and agree on what to do if the call is missed.',
    'Verify a date and a backup contact.',
  ],
  enabling: [
    'Which responsibility has someone else taken over?',
    'Offer help with planning while leaving the decision and the next call to the person responsible.',
    'Describe what was offered and who took the next step.',
  ],
  communication: [
    'How do conflicting updates travel through the family?',
    'Choose one contact, a backup and an agreed audience. Check consent before passing on an update.',
    'Review one message for accuracy and permission.',
  ],
  preparation: [
    'Who feels ready to participate, and who needs an alternative?',
    'Rehearse one invitation and a respectful response to either decision. Decide when to pause.',
    'Confirm roles, a pause signal and a follow-up time.',
  ],
  expectations: [
    'What does each person expect the program to share?',
    'Ask which family services exist and what permission is required for updates.',
    'Document a family session date or a named follow-up contact.',
  ],
  discharge: [
    'What is still uncertain about returning home?',
    'Walk through the first evening, transport and next appointment. Write down an alternative for a delay.',
    'Check that the plan includes the first night and a follow-up date.',
  ],
  personal: [
    'What part of your own life do you want time for this week?',
    'Protect one activity you control and choose a reminder.',
    'Ask what changed, what helped and what to adjust.',
  ],
  accountability: [
    'When an agreement slips, what makes repair easier?',
    'Schedule a short review. Invite each person to own one action and request one change.',
    'Review the action together without grading the person.',
  ],
  scheduled: [
    'Has each participant chosen a role and a way to opt out?',
    'Confirm a private rehearsal, a coordinator, backup transport and a stop signal. Review timing before sharing any details.',
    'Verify that participants can describe both possible next steps.',
  ],
  refusal: [
    'How can the family stay connected without arguing over a decision?',
    'Acknowledge the choice, pause the discussion and keep the agreed limits. Choose who will offer a follow-up and when.',
    'Check in with each willing participant and revisit what support remains available.',
  ],
  acceptance: [
    'Is a place confirmed or is there only an offer?',
    'Check availability, permission to coordinate, transport and backup options with the program.',
    'Confirm an arrival time and who will verify it.',
  ],
  admission: [
    'Who will support the family while their loved one is in care?',
    'Ask about family programming, approved updates and a first family session. Schedule support outside the program.',
    'Confirm one family appointment and the next agreed contact.',
  ],
  transition: [
    'Which handoff could fall through before discharge?',
    'Verify the first appointment, transport and a backup plan. Agree on a household check-in.',
    'Confirm the appointment and a person to call if plans change.',
  ],
  aftercare: [
    'How will the family support follow-through without taking over?',
    'Agree who owns scheduling and who can help on request. Set a family review separate from treatment appointments.',
    'Review one week of commitments and choose an adjustment.',
  ],
};
export function trend(p: Person) {
  const earlier = p.history.slice(1).find((x) => x.need === p.need);
  if (!earlier) return 'No earlier rating for this need. Ask what a small improvement would look like.';
  const diff = p.confidence - earlier.confidence;
  return (
    'Previously ' +
    earlier.confidence +
    '/5 on ' +
    new Date(earlier.at).toLocaleDateString() +
    '. ' +
    (diff < 0
      ? 'Ask what became harder and offer a smaller step.'
      : diff > 0
        ? 'Ask what helped and what is worth repeating.'
        : 'Ask whether this level of support still fits.')
  );
}
const adaptations = {
  time: 'Choose a five-minute version.',
  uncertainty: 'Clarify one unknown before asking for a decision.',
  conflict: 'Offer separate practice before a joint discussion.',
  pressure: 'Practice asking for time before agreeing.',
  exhaustion: 'Offer a rest period and a backup person.',
  none: 'Check whether the current pace is sustainable.',
};
export function followUp(p: Person) {
  const prior = p.history[1];
  const changes = [];
  if (prior && prior.need !== p.need)
    changes.push(
      'Priority shifted from ' +
        needs[prior.need].toLowerCase() +
        '. Ask whether the earlier goal still needs support.',
    );
  if (prior && prior.obstacle === p.obstacle && p.obstacle !== 'none')
    changes.push('The same barrier came up again. Ask what needs to change in the plan.');
  if (prior && prior.help !== p.help)
    changes.push('Support preference changed. Check before repeating the previous approach.');
  const late = p.work.filter((w) => w.late).length;
  if (late) changes.push(late + ' overdue. Review the load together before adding work.');
  else if (p.work.length && p.work.every((w) => w.done))
    changes.push('All assigned steps are marked complete. Ask what felt useful and what took extra effort.');
  const [question, , indicator] = guides[p.need];
  return [...changes, adaptations[p.obstacle], support[p.help], question, 'At the next review · ' + indicator].join(
    ' ',
  );
}
export function manualPlan(focus: Focus, p?: Person) {
  const [clarify, practice, measure] = guides[focus];
  const small =
    p &&
    (p.confidence <= 2 ||
      p.work.some((w) => w.late) ||
      p.confidence < (p.history.slice(1).find((h) => h.need === p.need)?.confidence ?? 0));
  return {
    firstWeek: [
      'Day 1 · ' +
        clarify +
        (small ? ' Choose a five-minute first step.' : ' Agree on one action and who owns it.'),
      'Day 3 · ' +
        practice +
        (p ? ' ' + support[p.help] : ' Check separately with anyone who wants a different role.'),
      'Day 7 · ' + measure + ' Decide what to repeat, change or stop.',
    ].join('\n'),
    cycle:
      'Explore how one request leads to a response and how others react. Check for practical barriers before assuming disagreement.',
    clarify,
    strength: p
      ? 'Ask how they might use ' + strengths[p.strength].toLowerCase() + ' in this step.'
      : 'Ask for an example of a time the family handled this together. Identify what worked.',
    roles: p
      ? 'Let this person choose what to own and who, if anyone, should assist.'
      : 'Ask for a willing point person and backup. Agree on who can receive updates.',
    practice,
    backup:
      'If the step is missed, ask what got in the way, shorten the task and agree on a new time without blame.',
    measure,
    individual: p
      ? [needs[p.need] + '.', trend(p), followUp(p)].join(' ')
      : 'Ask each person privately what feels manageable. Do not assume everyone shares the same priority.',
    title: label(focus),
    detail: [
      small ? 'Start with one small part and ask for help if useful.' : '',
      focus in templates ? templates[focus as Topic] : '',
      practice,
      measure,
    ]
      .filter(Boolean)
      .join(' '),
  };
}
export type Draft = ReturnType<typeof manualPlan>;
export function familySummary(report: Report) {
  const totals = report.stages.reduce(
    (a, s) => ({ total: a.total + s.total, done: a.done + s.done, late: a.late + s.late }),
    { total: 0, done: 0, late: 0 },
  );
  const common = (Object.keys(needs) as Person['need'][])
    .filter((k) => report.people.filter((p) => p.need === k).length >= 2)
    .map((k) => needs[k]);
  const next = report.stages.filter((s) => s.due).sort((a, b) => a.due!.localeCompare(b.due!))[0];
  return {
    ...totals,
    contributors: report.people.length,
    assigned: report.people.filter((p) => p.work.length > 0).length,
    withCompletion: report.people.filter((p) => p.work.some((w) => w.done)).length,
    barriers: (Object.keys(obstacles) as Person['obstacle'][])
      .filter((k) => k !== 'none' && report.people.filter((p) => p.obstacle === k).length >= 2)
      .map((k) => obstacles[k] + ' · ' + adaptations[k]),
    assets: (Object.keys(strengths) as Person['strength'][])
      .filter((k) => k !== 'unsure' && report.people.filter((p) => p.strength === k).length >= 2)
      .map((k) => strengths[k]),
    review: next ? guides[next.stage][0] + ' ' + guides[next.stage][2] : undefined,
    common,
    next,
    focus:
      next?.stage ?? (Object.keys(needs) as Person['need'][]).find((k) => common.includes(needs[k])) ?? 'alignment',
    advice: !totals.total
      ? 'Agree on one shared action and a review date. No assigned work has been observed in this sharing period.'
      : totals.late
        ? 'Ask about barriers before adding tasks. Revisit the earliest overdue agreement and offer backup.'
        : totals.done === totals.total
          ? 'Ask what the family wants to keep doing and which agreement needs revisiting.'
          : 'Confirm who owns the next step and when the family will check back.',
  };
}
