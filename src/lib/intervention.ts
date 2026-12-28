// Same behavior-based prompts in both apps. No numerical predictor or diagnostic cutoffs.
export const questions = [
  [
    'limitTrust',
    'When you set a limit, how often does your loved one appear to expect you will give in?',
    'Credibility of limits',
    'Ask what happened the last two times a limit was tested. Agree on one promise the family can safely keep.',
  ],
  [
    'limitKept',
    'How often has someone announced a limit and then backed away when it was tested?',
    'Follow-through',
    'Identify which part was under your control and what made it hard to follow through.',
  ],
  [
    'limitSplit',
    'How often has your loved one received a different answer by asking another relative?',
    'Conflicting responses',
    'Agree on who will respond and a pause before anyone makes a commitment.',
  ],
  [
    'rescueMoney',
    'How often has someone given money or covered a debt after agreeing not to?',
    'Financial rescue',
    'Review the last request and choose a consistent response that protects essential needs.',
  ],
  [
    'rescueFeelings',
    'How often have you taken over a responsibility to ease guilt, distress or fear?',
    'Emotional rescue',
    'Practice acknowledging distress without making a new commitment.',
  ],
  [
    'rescueCover',
    'How often has someone minimized the effects of use or made excuses to an employer, school or relative?',
    'Covering consequences',
    'Discuss one situation where responsibility could safely stay with your loved one.',
  ],
  [
    'rescueSecrets',
    'How often has someone kept a payment or broken agreement secret from others involved?',
    'Secrecy',
    'Ask privately what made openness difficult. Respect privacy and avoid unsafe disclosures.',
  ],
  [
    'rescueConflict',
    'How often have you given up a reasonable limit to avoid an argument?',
    'Avoiding conflict',
    'Identify what makes it difficult to pause. Ask privately whether anyone fears retaliation.',
  ],
  [
    'rescueControl',
    'How often have you tried to manage your loved one’s choices through checking, bargaining or repeated ultimatums?',
    'Control',
    'Separate your own choices from decisions only your loved one can make.',
  ],
  [
    'rescueSelf',
    'How often have you missed sleep, work, medical visits or your own support because of the situation?',
    'Personal wellbeing',
    'Protect one appointment or support activity and identify backup help.',
  ],
  [
    'limitFear',
    'How often have threats, intimidation or fear for anyone’s safety affected a decision to hold a limit?',
    'Safety when setting limits',
    'Discuss safety privately with qualified support before any joint conversation.',
  ],
] as const;
export const intro =
  'Family support and follow-through · Think about the past 30 days. Answer from your own experience. Leave out names. This is optional. A change made for safety or basic care is not a failure.';
export const options = [
  'Never',
  'Once',
  'More than once',
  'No opportunity to observe',
  'Unsure',
  'Prefer not to answer',
];
export const values = ['never', 'once', 'repeated', 'na', 'unsure', 'skip'];
export type Facts = Record<string, unknown>;
export function profile(a: Facts) {
  const answered = questions.filter(([k]) => ['never', 'once', 'repeated'].includes(String(a[k])));
  const concerns = answered.filter(([k]) => a[k] !== 'never');
  const safety =
    a.urgent === true ||
    concerns.some(([k]) => k === 'limitFear') ||
    ['violenceHistory', 'suicideIdeation', 'homicidalIdeation', 'suicideAttemptsHistory'].some(
      (k) => a[k] === 'yes',
    ) ||
    !!String(a.immediateSafetyConcerns ?? '').trim();
  const credibility =
    a.limitTrust === 'repeated' ||
    a.limitKept === 'repeated' ||
    (a.limitTrust === 'once' && a.limitKept === 'once');
  const divided =
    a.limitSplit === 'repeated' || a.familyUnityLevel === 'conflicted' || a.familyUnityLevel === 'divided';
  const incomplete = ['limitTrust', 'limitKept', 'limitFear'].some((k) => !answered.some((q) => q[0] === k));
  const advice = safety
    ? 'Pause any joint intervention. Speak privately with a qualified professional about safety. In the US, call 911 for immediate danger or call or text 988 for crisis support.'
    : credibility
      ? 'Seek a professional interventionist before trying this on your own. Repeated reversals or an expectation that limits will change can undermine credibility. Rebuild trust with one realistic agreement you can keep.'
      : divided
        ? 'Consult a professional interventionist before proceeding. Work through conflicting commitments with a facilitator.'
        : incomplete
          ? 'There is too little information about safety or follow-through. Review these privately with a professional before deciding how to proceed.'
          : 'Review one realistic boundary and how to maintain it. A checklist cannot establish that an intervention is safe. Seek professional help if you have doubts.';
  return {
    safety,
    credibility,
    divided,
    incomplete,
    advice,
    answered: answered.length,
    concerns,
    priority: safety
      ? 'safety'
      : credibility
        ? 'credibility'
        : divided
          ? 'alignment'
          : incomplete
            ? 'unknown'
            : 'review',
  };
}
export const readiness = {
  alignment: 'Family agrees on a shared response',
  letters: 'Letters reviewed',
  limits: 'Boundaries rehearsed',
  money: 'Financial response agreed',
  placement: 'Program availability confirmed',
  benefits: 'Payment arrangements verified',
  transport: 'Transportation and backup confirmed',
  refusal: 'A plan if treatment is declined',
  coaching: 'Individual preparation complete',
};
export const outcomes = {
  accepted: [
    'Treatment accepted',
    'Confirm permission, transport and program contact',
    'Verify arrival with the program',
    'Schedule family orientation',
  ],
  refused: [
    'Treatment declined',
    'Pause and respect the decision',
    'Review agreed limits with each supporter',
    'Choose a follow-up contact and time',
  ],
  delayed: [
    'Admission delayed',
    'Reconfirm timing with admissions',
    'Agree on interim support',
    'Verify a backup option',
  ],
  early: [
    'Left treatment early',
    'Request professional reassessment',
    'Review immediate needs privately',
    'Offer a supported family meeting',
  ],
  completed: [
    'Treatment completed',
    'Review discharge instructions with consent',
    'Confirm first appointment and transport',
    'Review the first week at home',
  ],
  returned: [
    'Return to use',
    'Seek professional review and check immediate safety',
    'Review the family response without blame',
    'Arrange a follow-up assessment',
  ],
} as const;
export const intervals = [7, 30, 60, 90, 180, 365];
export function dueDay(start: string, now = Date.now()) {
  const days = Math.floor((now - Date.parse(start)) / 86400000);
  return intervals.filter((n) => n <= days).pop() ?? 0;
}
export const accountability = [
  'Admission confirmed',
  'Authorized family contact',
  'Family programming offered',
  'Agreed updates received',
  'Discharge coordinated',
  'Aftercare appointment confirmed',
  'Unexpected departure communicated',
];
