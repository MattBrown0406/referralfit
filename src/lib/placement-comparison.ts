// A newer unanswered request supersedes an older answer for that purpose.
// Keep separate timestamps for benefits and clinical decisions.
export type ResponseRow = {
  id: string;
  listing: string;
  program: string;
  purpose: 'both' | 'insurance' | 'clinical';
  sent: string;
  ends: string;
  active: boolean;
  reply: null | {
    submitted: string;
    revision: number;
    clinical: keyof typeof clinicalLabels | null;
    benefits: keyof typeof benefitLabels | null;
    availability: keyof typeof availabilityLabels | null;
    estimate: number | null;
    request: string | null;
  };
};
export const clinicalLabels = {
  reviewing: 'Under review',
  accepted: 'Clinically accepted',
  declined: 'Not a fit',
  info: 'Information needed',
};
export const benefitLabels = {
  checking: 'Checking',
  in_network: 'In network',
  out_network: 'Out of network',
  not_covered: 'Not covered',
  info: 'Information needed',
};
export const availabilityLabels = { open: 'Available', waitlist: 'Waitlist', full: 'Full', unknown: 'Unconfirmed' };
export type Comparison = { listing: string; program: string; clinical?: ResponseRow; insurance?: ResponseRow };
export function groupResponses(rows: ResponseRow[], now: number) {
  const programs = new Map<string, Comparison>();
  for (const row of [...rows].sort((a, b) => Date.parse(b.sent) - Date.parse(a.sent))) {
    const entry: Comparison = programs.get(row.listing) ?? { listing: row.listing, program: row.program };
    if (row.purpose !== 'insurance') entry.clinical ??= row;
    if (row.purpose !== 'clinical') entry.insurance ??= row;
    programs.set(row.listing, entry);
  }
  // Resolve supersession before filtering so an ended recheck cannot
  // bring an old estimate or acceptance back into the current comparison.
  for (const entry of programs.values()) {
    for (const key of ['clinical', 'insurance'] as const) {
      const row = entry[key];
      if (row && (!row.active || !(Date.parse(row.ends) > now))) delete entry[key];
    }
  }
  return [...programs.values()].filter((item) => item.clinical || item.insurance);
}
export function canReview(previous: Comparison, current?: Comparison) {
  return (
    current?.listing === previous.listing &&
    current.clinical?.reply?.clinical === 'accepted' &&
    (['clinical', 'insurance'] as const).every(
      (key) =>
        previous[key]?.id === current[key]?.id && previous[key]?.reply?.revision === current[key]?.reply?.revision,
    )
  );
}
export function questions(item: Comparison) {
  return [
    ...new Set(
      [
        item.clinical?.reply?.clinical === 'info' ? item.clinical.reply.request : null,
        item.insurance?.reply?.benefits === 'info' ? item.insurance.reply.request : null,
      ].filter((q): q is string => !!q),
    ),
  ];
}
