// Version 1 sends ONLY these template IDs. Never pass through text from the form or the model.
export const templates = {
  alignment: 'Compare one decision together and agree on a response.',
  boundaries: 'Write one boundary you can keep and practice saying it.',
  money: 'Agree on what financial help you can offer and who will respond.',
  support: 'Choose a support person and schedule a check-in for yourself.',
  home: 'Discuss living arrangements and agree on a backup plan.',
  conversation: 'Practice a short, respectful invitation to talk about help.',
  enabling: 'Identify one responsibility to return to your loved one and agree on a supportive response.',
  communication: 'Choose a family spokesperson and schedule a short check-in to compare what each person heard.',
  preparation: 'Meet with the professional to rehearse the invitation, clarify roles and plan for a refusal.',
  expectations: 'Ask the program about family participation, authorized updates and who will coordinate care.',
  discharge: 'Before discharge, confirm the next appointment, transportation and a backup contact.',
  personal: 'Each family member can choose one personal recovery goal and a date to review it.',
  accountability: 'Set a weekly review of one agreement. Decide who will check in and what to do if it is missed.',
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
  if (['limitKept','limitTrust','rescueConflict','limitFear'].some(k=>['once','repeated'].includes(String(a[k]))))
    reasons.boundaries = 'Review credibility, safety and ability to maintain limits with a professional before planning an intervention.';
  if (a.limitSplit === 'repeated') reasons.alignment='Review conflicting responses privately.';
  if (a.rescueMoney === 'repeated') reasons.money='Review how money requests are handled.';
  if (a.rescueSelf === 'repeated') reasons.personal='Discuss the caregiver’s own support and wellbeing.';
  if (['rescueCover','rescueFeelings','rescueControl','rescueSecrets'].some(k=>a[k]==='repeated')) reasons.enabling='Explore responsibilities and what is making change difficult.';
  // Each reason repeats only what the family answered: a concern about threats
  // or trust is not a report of enabling.
  if (a.familyEnabling === 'yes' || a.familyEnabling === 'some')
    reasons.enabling ??= 'The family reported enabling behaviors.';
  if (reasons.alignment) reasons.communication = 'Family members may benefit from a shared communication plan.';
  if (a.familyReadyIntervention === 'yes' || a.familyReadyIntervention === 'mostly')
    reasons.preparation = 'The family described readiness for an intervention.';
  else if (a.familyReadyIntervention === 'unsure')
    reasons.preparation = 'The family is unsure it is ready for an intervention.';
  if (a.treatmentPreferences || a.priorTreatment === 'yes')
    reasons.expectations = 'Treatment preferences or prior care were reported.';
  if (a.priorTreatment === 'yes' || reasons.home)
    reasons.discharge = 'Review continuity of care and the home environment.';
  if (a.supportNetwork || a.familyUnityLevel) reasons.personal ??= 'Include each family member’s own recovery.';
  if (reasons.boundaries || reasons.money || reasons.alignment)
    reasons.accountability = 'Review shared agreements and responsibilities.';
  return reasons;
}

export function validTopics(value: unknown, allowed = Object.keys(templates)): value is Topic[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= Object.keys(templates).length &&
    new Set(value).size === value.length &&
    value.every((k) => typeof k === 'string' && allowed.includes(k) && Object.hasOwn(templates, k))
  );
}

export const careSteps = {
  "acceptance": "Confirm the admission date, availability and travel plan with the accepting program.",
  "admission": "Confirm who will speak with the treatment team and schedule a family check-in.",
  "transition": "Review discharge arrangements, transportation and the first follow-up appointment.",
  "aftercare": "Check in about aftercare attendance, family boundaries and the next support meeting."
} as const;
export type CareStage = keyof typeof careSteps;
