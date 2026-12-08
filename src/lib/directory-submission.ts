// The "directory-ready" rule: what a partner — a treatment program, an
// interventionist, or a therapist — needs before a practice can submit it to
// the shared directory for ReferralFit's review. Until then it is simply
// saved to the practice's own list — saving is never blocked.
//
// Pure functions, no React/Supabase imports — unit-testable in plain node
// (scripts/directory-submission-test.mjs).
//
// KEEP IN LOCKSTEP with supabase/migrations/20260930120000_directory_submissions.sql
// (directory_text_is_blank, directory_submission_field_labels,
// directory_missing_fields, directory_missing_fields_message). The server is
// the authority — suggest_global_listing refuses an incomplete partner — and
// this mirror only decides what the app shows. The field keys, their order,
// their labels, and each test below have a line-for-line twin there; the node
// test reads the migration and fails when the key/label list drifts.

// Every partner type can be submitted: treatment programs and individual
// professionals alike. (Only programs auto-publish from the seed workspace;
// that is a separate server rule, partner_is_directory_program.)
export const DIRECTORY_LISTABLE_TYPES: readonly string[] = ['Inpatient', 'IOP / PHP', 'Sober Living', 'Detox', 'Interventionist', 'Therapist'];

// Individual professionals, as opposed to programs.
export const INDIVIDUAL_PROFESSIONAL_TYPES: readonly string[] = ['Interventionist', 'Therapist'];

// The partner form's "Private pay only" choice is stored as this existing
// insurance entry, which the rest of the app already treats as "no plan".
export const PRIVATE_PAY_ONLY = 'Cash pay';

export type DirectorySubmissionFieldKey =
  | 'organization'
  | 'name'
  | 'types'
  | 'city'
  | 'state'
  | 'phone'
  | 'email'
  | 'website'
  | 'monthly_cost'
  | 'insurance';

export type DirectorySubmissionField = { key: DirectorySubmissionFieldKey; label: string };

// Required fields in display order, with the plain-language label used in
// "Add <label> to submit this partner to the shared directory."
export const DIRECTORY_SUBMISSION_FIELDS: readonly DirectorySubmissionField[] = [
  { key: 'organization', label: 'organization name' },
  { key: 'name', label: 'contact person' },
  { key: 'types', label: 'partner type' },
  { key: 'city', label: 'city' },
  { key: 'state', label: 'state' },
  { key: 'phone', label: '10-digit phone number' },
  { key: 'email', label: 'email' },
  { key: 'website', label: 'website' },
  { key: 'monthly_cost', label: 'cost' },
  { key: 'insurance', label: 'insurance or private pay' },
];

export type DirectorySubmissionInput = {
  organization?: string | null;
  name?: string | null;
  types?: readonly string[] | null;
  city?: string | null;
  state?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  monthlyCost?: number | null;
  insurance?: readonly string[] | null;
  insuranceNetworks?: Record<string, unknown> | null;
};

// Blank = nothing but whitespace and dashes. The partner form stores an em
// dash for an empty city or state, so '—' must not count as an answer.
// Same character set as the SQL btrim: space, tab, newline, CR, em dash, en
// dash, hyphen.
export function directoryTextIsBlank(value: string | null | undefined): boolean {
  return (value ?? '').replace(/^[ \t\n\r—–-]+|[ \t\n\r—–-]+$/g, '') === '';
}

export function hasDirectoryType(types: readonly string[] | null | undefined): boolean {
  return (types ?? []).some((type) => DIRECTORY_LISTABLE_TYPES.includes(type));
}

// True when every type is an individual professional (and there is at least
// one). Display-only: picks the wording for the cost field, which is one
// column (monthly_cost) for programs and professionals alike.
export function isIndividualProfessional(types: readonly string[] | null | undefined): boolean {
  const list = types ?? [];
  return list.length > 0 && list.every((type) => INDIVIDUAL_PROFESSIONAL_TYPES.includes(type));
}

// Editing a saved partner: what the form does not show is kept as it is.
// - levels: the form edits types only. While the types are the same set,
//   the partner's levels (a directory listing's own, which can be more
//   detailed) stay; new types replace them.
// - 'Cash pay' next to plans: the form shows plans only (its "Private pay
//   only" box is for no plan at all), so a partner that takes cash as well
//   as plans keeps that entry while any plan is still chosen.
// Sending either back changed would record a directory override the
// practitioner never made.
export function partnerEditFields(
  form: { types: readonly string[]; insurance: readonly string[]; privatePayOnly: boolean },
  existing?: { types: readonly string[]; levels?: readonly string[] | null; insurance: readonly string[] } | null,
): { levels: string[]; insurance: string[] } {
  const sameTypes = Boolean(existing)
    && existing!.types.length === form.types.length
    && form.types.every((type) => existing!.types.includes(type));
  const levels = sameTypes && existing!.levels?.length ? [...existing!.levels] : [...form.types];
  let insurance: string[];
  if (form.insurance.length) {
    insurance = [...form.insurance];
    if (existing?.insurance.includes(PRIVATE_PAY_ONLY) && !insurance.includes(PRIVATE_PAY_ONLY)) insurance.push(PRIVATE_PAY_ONLY);
  } else {
    insurance = form.privatePayOnly ? [PRIVATE_PAY_ONLY] : [];
  }
  return { levels, insurance };
}

// "Cash price" for a program, "Typical fee" for an interventionist or
// therapist.
export function directoryCostLabel(types: readonly string[] | null | undefined): string {
  return isIndividualProfessional(types) ? 'Typical fee' : 'Cash price';
}

// --- A program's price for its usual stay -----------------------------------
// A hard 90-day program lists "$45,000 for 90 days" rather than looking three
// times dearer than a 30-day one; sober living rent and IOP fees can be listed
// by the week. monthly_cost stays the 30-day equivalent that ranking, budgets
// and cost estimates read (the server keeps it in step:
// 20261206100000_stay_length_price.sql).
export const STAY_LENGTHS = [7, 14, 30, 60, 90] as const;
export type StayLength = (typeof STAY_LENGTHS)[number];
export const DEFAULT_STAY_LENGTH: StayLength = 30;

export function isStayLength(value: unknown): value is StayLength {
  return typeof value === 'number' && (STAY_LENGTHS as readonly number[]).includes(value);
}

/** "1 week", "2 weeks", "30 days"... */
export function stayLengthLabel(days: StayLength): string {
  if (days === 7) return '1 week';
  if (days === 14) return '2 weeks';
  return `${days} days`;
}

/**
 * A row's stay price, when it has a whole one (stay_cost + stay_days). Both
 * keys are always present (undefined when there is none), so laying it over
 * an older copy clears a stay that was removed.
 */
export function stayPriceFromRow(row: { stay_cost?: number | null; stay_days?: number | null }): { stayCost: number | undefined; stayDays: StayLength | undefined } {
  const cost = Number(row.stay_cost ?? 0);
  const days = Number(row.stay_days ?? 0);
  return cost > 0 && isStayLength(days) ? { stayCost: cost, stayDays: days } : { stayCost: undefined, stayDays: undefined };
}

/** The most a stay price can be (the stay_cost CHECK in 20261206100000). */
export const MAX_STAY_PRICE = 10_000_000;

/** A price the server would refuse for this stay, as a message, else null. */
export function stayPriceProblem(price: number | null | undefined, days: StayLength, types: readonly string[] | null | undefined): string | null {
  if (typeof price !== 'number' || price <= MAX_STAY_PRICE) return null;
  if (isIndividualProfessional(types) || days === DEFAULT_STAY_LENGTH) return null;
  return `A price for a stay can be at most $${MAX_STAY_PRICE.toLocaleString('en-US')}.`;
}

/**
 * What a form's price saves: a program's price for the chosen stay (and its
 * 30-day equivalent), or a professional's typical fee as it is.
 */
// The stay keys are always present (undefined when there is none) so a spread
// over an older partner clears a stay it no longer has. A 30-day price is
// saved as the monthly cost with no stay, as before stays existed; writers
// send the empty stay explicitly, so switching from "$45,000 for 90 days" to
// "$15,000 for 30 days" clears the stay even though the 30-day figure is
// unchanged.
export function priceFromForm(price: number | null | undefined, days: StayLength, types: readonly string[] | null | undefined): { monthlyCost: number; stayCost: number | undefined; stayDays: StayLength | undefined } {
  const whole = typeof price === 'number' && Number.isFinite(price) && price > 0 ? Math.round(price) : 0;
  if (!whole) return { monthlyCost: 0, stayCost: undefined, stayDays: undefined };
  if (isIndividualProfessional(types) || days === DEFAULT_STAY_LENGTH) return { monthlyCost: whole, stayCost: undefined, stayDays: undefined };
  return { monthlyCost: stayPriceMonthly(whole, days), stayCost: whole, stayDays: days };
}

/** A form's price field and stay, from what is on file. */
export function priceForForm(program: ProgramPrice): { price: string; stayDays: StayLength } {
  if (isIndividualProfessional(program.types)) {
    const fee = Number(program.monthlyCost ?? 0);
    return { price: fee > 0 ? String(Math.round(fee)) : '', stayDays: DEFAULT_STAY_LENGTH };
  }
  const listed = listedPrice(program);
  return listed ? { price: String(Math.round(listed.price)), stayDays: listed.days } : { price: '', stayDays: DEFAULT_STAY_LENGTH };
}

/** The 30-day equivalent of a price for a stay (stay_price_monthly in SQL). */
export function stayPriceMonthly(price: number, days: StayLength): number {
  return Math.round((price * 30) / days);
}

export type ProgramPrice = {
  monthlyCost?: number | null;
  stayCost?: number | null;
  stayDays?: number | null;
  types?: readonly string[] | null;
};

/** The price as the program listed it: its stay price, else the monthly cost for 30 days. */
export function listedPrice(program: ProgramPrice): { price: number; days: StayLength } | null {
  const stay = Number(program.stayCost ?? 0);
  if (stay > 0 && isStayLength(program.stayDays)) return { price: stay, days: program.stayDays };
  const monthly = Number(program.monthlyCost ?? 0);
  return monthly > 0 ? { price: monthly, days: DEFAULT_STAY_LENGTH } : null;
}

function dollarsText(value: number): string {
  return `$${Math.round(value).toLocaleString('en-US')}`;
}

/**
 * A price for 60 or 90 days is the program's set length of stay (a hard
 * 90-day program): every family cost reflects the whole stay (Matt,
 * 2026-12-06). Shorter prices (1 week, 2 weeks, 30 days) are rates for as long
 * as the family stays. Ranking and the monthly budget still compare the 30-day
 * figure, so a set stay never looks dearer than it is.
 */
export const FIXED_STAY_LENGTHS: readonly StayLength[] = [60, 90];

/** The program's set length of stay, or null when its price is a rate. */
export function fixedStayDays(program: ProgramPrice): StayLength | null {
  if (isIndividualProfessional(program.types)) return null;
  const listed = listedPrice(program);
  return listed && FIXED_STAY_LENGTHS.includes(listed.days) ? listed.days : null;
}

/**
 * The price line, as the program listed it, with the 30-day figure beside it:
 * "$45,000 for the full 90-day stay (about $15,000 per 30 days)",
 * "$1,500 per week (about $6,429 per 30 days)", "$15,000 per 30 days", or a
 * professional's "$2,500 typical fee". short, for lists: "$45,000 for 90 days
 * (~$15,000/mo)", "$1,500/week (~$6,429/mo)", "$15,000/mo". Null when no price
 * is on file.
 */
export function programPriceText(program: ProgramPrice, options: { short?: boolean } = {}): string | null {
  if (isIndividualProfessional(program.types)) {
    const fee = Number(program.monthlyCost ?? 0);
    return fee > 0 ? `${dollarsText(fee)} typical fee` : null;
  }
  const listed = listedPrice(program);
  if (!listed) return null;
  const price = dollarsText(listed.price);
  if (listed.days === 30) return options.short ? `${price}/mo` : `${price} per 30 days`;
  const monthly = dollarsText(stayPriceMonthly(listed.price, listed.days));
  if (options.short) {
    return `${listed.days === 7 ? `${price}/week` : `${price} for ${stayLengthLabel(listed.days)}`} (~${monthly}/mo)`;
  }
  const main = listed.days === 7
    ? `${price} per week`
    : FIXED_STAY_LENGTHS.includes(listed.days) ? `${price} for the full ${listed.days}-day stay` : `${price} for ${stayLengthLabel(listed.days)}`;
  return `${main} (about ${monthly} per 30 days)`;
}

const EMAIL_PATTERN = /^[^@ \t\n\r]+@[^@ \t\n\r]+\.[^@ \t\n\r]+$/;

// The missing required fields in display order; an empty list means the
// partner is directory-ready.
export function directoryMissingFields(input: DirectorySubmissionInput): DirectorySubmissionField[] {
  const networks = input.insuranceNetworks;
  const missing: Record<DirectorySubmissionFieldKey, boolean> = {
    organization: directoryTextIsBlank(input.organization),
    name: directoryTextIsBlank(input.name),
    // Unlike the seed auto-publish test, an untyped partner is not ready.
    types: !hasDirectoryType(input.types),
    city: directoryTextIsBlank(input.city),
    state: directoryTextIsBlank(input.state),
    phone: (input.phone ?? '').replace(/[^0-9]/g, '').length < 10,
    email: !EMAIL_PATTERN.test((input.email ?? '').replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '')),
    website: directoryTextIsBlank(input.website),
    monthly_cost: !(Number(input.monthlyCost ?? 0) > 0),
    insurance: !(
      (input.insurance ?? []).some((plan) => !directoryTextIsBlank(plan))
      || (networks != null && typeof networks === 'object' && !Array.isArray(networks) && Object.keys(networks).length > 0)
    ),
  };
  return DIRECTORY_SUBMISSION_FIELDS.filter((field) => missing[field.key]);
}

// "Add email and cost to submit this partner to the shared directory."
// Returns '' when nothing is missing. Same sentence the server
// raises from suggest_global_listing.
export function directoryMissingFieldsMessage(missing: readonly DirectorySubmissionField[]): string {
  const labels = missing.map((field) => field.label);
  if (labels.length === 0) return '';
  const list = labels.length === 1
    ? labels[0]
    : labels.length === 2
      ? `${labels[0]} and ${labels[1]}`
      : `${labels.slice(0, -1).join(', ')}, and ${labels[labels.length - 1]}`;
  return `Add ${list} to submit this partner to the shared directory.`;
}
