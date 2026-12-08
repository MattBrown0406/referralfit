// Discharge and aftercare handoffs: the program's side, plain logic with no
// imports (scripts/discharge-test.mjs runs it in node). Migration
// 20261208140000_discharge_handoffs.sql, docs/DISCHARGE_HANDOFFS.md.
//
// The database checks everything again; these rules only catch mistakes
// before the request goes out, with the same wording.

export type DischargeType = 'completed' | 'stepped_down' | 'transferred' | 'ama' | 'administrative';

export const DISCHARGE_TYPE_CHOICES: { value: DischargeType; label: string }[] = [
  { value: 'completed', label: 'Successful completion' },
  { value: 'stepped_down', label: 'Stepped down to another level of care' },
  { value: 'transferred', label: 'Transferred' },
  { value: 'ama', label: 'AMA (left against medical advice)' },
  { value: 'administrative', label: 'Administrative discharge' },
];

export const MAX_APPOINTMENTS = 6;

export type HandoffNote = { id: string; body: string; createdAt: string };

export type SentHandoff = {
  id: string;
  dischargedOn: string;
  dischargeType: string;
  nextLevelOfCare: string;
  nextProvider: string;
  nextListingName: string | null;
  aftercarePlan: string;
  appointments: { on: string; with: string }[];
  familyRecommendations: string;
  contactName: string;
  contactPhone: string;
  sentAt: string;
  receivedAt: string | null;
  notes: HandoffNote[];
};

export type ProgramPlacement = {
  referralId: string;
  practiceName: string;
  clientLabel: string;
  referredOn: string | null;
  admittedOn: string | null;
  plannedOn: string | null;
  handoff: SentHandoff | null;
};

export type AppointmentRow = { on: string; with: string };

export type HandoffForm = {
  dischargedOn: string;
  dischargeType: DischargeType | '';
  nextLevelOfCare: string;
  nextProvider: string;
  nextListingId: string;
  nextListingName: string;
  aftercarePlan: string;
  appointments: AppointmentRow[];
  familyRecommendations: string;
  contactName: string;
  contactPhone: string;
  releaseAttested: boolean;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** The staff member's own day, YYYY-MM-DD. */
export function localDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function daysBetween(from: string, to: string): number {
  if (!isDay(from) || !isDay(to)) return Number.NaN;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

/** "Dec 15, 2026". */
export function dayText(day: string | null | undefined): string {
  const value = (day || '').slice(0, 10);
  if (!isDay(value)) return value;
  const [y, m, d] = value.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export function dischargeTypeLabel(type: string): string {
  return DISCHARGE_TYPE_CHOICES.find((choice) => choice.value === type)?.label || type;
}

export function isMissingDischargeSchema(code: string | undefined): boolean {
  return code === 'PGRST202' || code === 'PGRST205' || code === '42P01' || code === '42703' || code === '42883';
}

export function emptyHandoffForm(today: string): HandoffForm {
  return {
    dischargedOn: today,
    dischargeType: '',
    nextLevelOfCare: '',
    nextProvider: '',
    nextListingId: '',
    nextListingName: '',
    aftercarePlan: '',
    appointments: [{ on: '', with: '' }],
    familyRecommendations: '',
    contactName: '',
    contactPhone: '',
    releaseAttested: false,
  };
}

/** A planned date: '' clears it; otherwise today (one day of slack) to a year out. */
export function validatePlannedDate(value: string, today: string): { plannedOn: string | null } | { problem: string } {
  const trimmed = value.trim();
  if (!trimmed) return { plannedOn: null };
  const ahead = daysBetween(today, trimmed);
  if (!isDay(trimmed) || ahead < -1 || ahead > 366) return { problem: 'Pick a planned discharge date from today to a year from now.' };
  return { plannedOn: trimmed };
}

/**
 * The form as the send_discharge_handoff payload, or the first problem.
 * Appointment rows left completely blank are dropped; half-filled rows are
 * a problem. `id` is made once per form so a retry never sends twice.
 */
export function validateHandoff(form: HandoffForm, today: string, id: string): { payload: Record<string, unknown> } | { problem: string } {
  if (!form.releaseAttested) return { problem: 'Confirm the client signed a release that lets you share this with the referring practice.' };
  const on = form.dischargedOn.trim();
  if (!isDay(on)) return { problem: 'Enter the discharge date' };
  const ahead = daysBetween(today, on);
  if (ahead > 1) return { problem: 'The discharge date cannot be in the future. Set a planned discharge date instead.' };
  if (ahead < -366) return { problem: 'The discharge date is more than a year ago' };
  if (!form.dischargeType) return { problem: 'Choose the type of discharge' };
  const plan = form.aftercarePlan.trim();
  if (!plan) return { problem: 'Enter the aftercare plan' };
  if (plan.length > 4000) return { problem: 'Keep the aftercare plan under 4,000 characters' };
  const level = form.nextLevelOfCare.trim();
  const provider = form.nextProvider.trim();
  if (level.length > 120 || provider.length > 200) return { problem: 'Keep the next level of care and where it is short' };
  const rows = form.appointments
    .map((row) => ({ on: row.on.trim(), with: row.with.trim() }))
    .filter((row) => row.on || row.with);
  if (rows.length > MAX_APPOINTMENTS) return { problem: `Add at most ${MAX_APPOINTMENTS} follow-up appointments` };
  if (rows.some((row) => !isDay(row.on) || !row.with)) return { problem: 'Each follow-up appointment needs a date and who it is with' };
  if (rows.some((row) => row.with.length > 200)) return { problem: 'Keep who the appointment is with under 200 characters' };
  const family = form.familyRecommendations.trim();
  if (family.length > 4000) return { problem: 'Keep the recommendations for the family under 4,000 characters' };
  const contact = form.contactName.trim();
  if (!contact || contact.length > 120) return { problem: 'Enter who the practice can call with questions' };
  const phone = form.contactPhone.trim();
  if (phone.replace(/[^0-9]/g, '').length < 7 || phone.length > 40) return { problem: 'Enter a phone number for questions' };
  return {
    payload: {
      id,
      discharged_on: on,
      discharge_type: form.dischargeType,
      next_level_of_care: level,
      next_provider: provider,
      next_listing_id: form.nextListingId || null,
      aftercare_plan: plan,
      appointments: rows,
      family_recommendations: family,
      contact_name: contact,
      contact_phone: phone,
      release_attested: true,
    },
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

export function sentHandoffFromJson(value: unknown): SentHandoff | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || !row.id) return null;
  const list = (raw: unknown) => (Array.isArray(raw) ? raw : [])
    .map((item) => (item && typeof item === 'object' ? item as Record<string, unknown> : {}));
  return {
    id: row.id,
    dischargedOn: text(row.discharged_on).slice(0, 10),
    dischargeType: text(row.discharge_type),
    nextLevelOfCare: text(row.next_level_of_care),
    nextProvider: text(row.next_provider),
    nextListingName: textOrNull(row.next_listing_name),
    aftercarePlan: text(row.aftercare_plan),
    appointments: list(row.appointments)
      .map((item) => ({ on: text(item.on).slice(0, 10), with: text(item.with) }))
      .filter((item) => item.on && item.with),
    familyRecommendations: text(row.family_recommendations),
    contactName: text(row.contact_name),
    contactPhone: text(row.contact_phone),
    sentAt: text(row.sent_at),
    receivedAt: textOrNull(row.received_at),
    notes: list(row.notes)
      .filter((item) => typeof item.id === 'string' && typeof item.body === 'string')
      .map((item) => ({ id: String(item.id), body: String(item.body), createdAt: text(item.created_at) })),
  };
}

export function placementsFromRows(data: unknown): ProgramPlacement[] {
  if (!Array.isArray(data)) return [];
  return data
    .map((item) => (item && typeof item === 'object' ? item as Record<string, unknown> : null))
    .filter((row): row is Record<string, unknown> => Boolean(row && typeof row.referral_id === 'string'))
    .map((row) => ({
      referralId: String(row.referral_id),
      practiceName: text(row.practice_name) || 'The practice',
      clientLabel: text(row.client_label) || 'Client',
      referredOn: textOrNull(text(row.referred_on).slice(0, 10)),
      admittedOn: textOrNull(text(row.admitted_on).slice(0, 10)),
      plannedOn: textOrNull(text(row.planned_discharge_on).slice(0, 10)),
      handoff: sentHandoffFromJson(row.handoff),
    }));
}

/** In care first (soonest planned date first, then newest admit), then discharged (newest first). */
export function splitPlacements(rows: ProgramPlacement[]): { inCare: ProgramPlacement[]; discharged: ProgramPlacement[] } {
  const inCare = rows.filter((row) => !row.handoff).sort((a, b) => {
    if (a.plannedOn && b.plannedOn && a.plannedOn !== b.plannedOn) return a.plannedOn < b.plannedOn ? -1 : 1;
    if (a.plannedOn && !b.plannedOn) return -1;
    if (!a.plannedOn && b.plannedOn) return 1;
    return (b.admittedOn || '').localeCompare(a.admittedOn || '');
  });
  const discharged = rows.filter((row) => row.handoff).sort((a, b) => (b.handoff?.sentAt || '').localeCompare(a.handoff?.sentAt || ''));
  return { inCare, discharged };
}

/** "Received by Harbor Interventions on Dec 9, 2026" or "Not yet marked received". */
export function receivedLine(practiceName: string, handoff: Pick<SentHandoff, 'receivedAt'>): string {
  return handoff.receivedAt
    ? `Received by ${practiceName} on ${dayText(handoff.receivedAt)}`
    : `Sent. ${practiceName} has not marked it received yet.`;
}

export function nextCareLine(handoff: Pick<SentHandoff, 'nextLevelOfCare' | 'nextProvider' | 'nextListingName'>): string {
  const where = handoff.nextProvider.trim() || (handoff.nextListingName || '').trim();
  const level = handoff.nextLevelOfCare.trim();
  if (level && where) return `${level} at ${where}`;
  return level || where;
}
