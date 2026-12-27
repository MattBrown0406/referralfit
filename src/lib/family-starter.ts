// Version 1 sends ONLY these template IDs. Never pass through text from the form or the model.
export const templates = {
  alignment: 'Compare one decision together and agree on a response.',
  boundaries: 'Write one boundary you can keep and practice saying it.',
  money: 'Agree on what financial help you can offer and who will respond.',
  support: 'Choose a support person and schedule a check-in for yourself.',
  home: 'Discuss living arrangements and agree on a backup plan.',
  conversation: 'Practice a short, respectful invitation to talk about help.',
  continuity: 'Review what helped before and name one follow-up contact.',
};
export type Topic = keyof typeof templates;
export function suggestedTopics(a: Record<string, unknown>): Partial<Record<Topic, string>> {
  const reasons: Partial<Record<Topic, string>> = {};
  if (a.familyUnityLevel === 'divided' || a.familyUnityLevel === 'conflicted')
    reasons.alignment = 'Family members report disagreement.';
  if (a.familyEnabling === 'yes' || a.familyEnabling === 'some')
    reasons.boundaries = 'The family reported difficulty with enabling.';
  if (a.financialImpact === 'moderate' || a.financialImpact === 'severe')
    reasons.money = 'The assessment describes financial strain.';
  if (a.supportNetwork === 'weak' || a.supportNetwork === 'none')
    reasons.support = 'Limited outside support was reported.';
  if (a.stableLiving === 'no' || a.peopleUsingInHome === 'yes')
    reasons.home = 'The family raised concerns about the living situation.';
  if (a.familyReadyIntervention === 'unsure' || ['1', '2', '3', '4', '5', '6'].some((v) => v === a.willingnessToChange))
    reasons.conversation = 'Readiness for help is uncertain.';
  if (a.priorTreatment === 'yes') reasons.continuity = 'There was a previous treatment attempt.';
  return reasons;
}

export function validTopics(value: unknown, allowed = Object.keys(templates)): value is Topic[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 7 &&
    new Set(value).size === value.length &&
    value.every((k) => typeof k === 'string' && allowed.includes(k) && Object.hasOwn(templates, k))
  );
}
