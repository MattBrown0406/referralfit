// Discharge and aftercare handoffs: the practice's side, plain logic with no
// imports (scripts/discharge-test.mjs runs it in node). Migration
// 20261208140000_discharge_handoffs.sql, docs/DISCHARGE_HANDOFFS.md.

export type DischargeType = 'completed' | 'stepped_down' | 'transferred' | 'ama' | 'administrative';

export const DISCHARGE_TYPE_LABELS: Record<DischargeType, string> = {
  completed: 'Successful completion',
  stepped_down: 'Stepped down to another level of care',
  transferred: 'Transferred',
  ama: 'AMA (left against medical advice)',
  administrative: 'Administrative discharge',
};

export type DischargeAppointment = { on: string; with: string };
export type DischargeNote = { id: string; body: string; createdAt: string };

export type DischargeHandoff = {
  id: string;
  referralId: string;
  programName: string;
  dischargedOn: string;
  dischargeType: DischargeType | string;
  nextLevelOfCare: string;
  nextProvider: string;
  nextListingId: string | null;
  nextListingName: string | null;
  aftercarePlan: string;
  appointments: DischargeAppointment[];
  familyRecommendations: string;
  contactName: string;
  contactPhone: string;
  releaseAttestedAt: string;
  sentAt: string;
  receivedAt: string | null;
  notes: DischargeNote[];
};

/** One program on a case that planned a discharge or sent a handoff. */
export type CaseDischarge = {
  referralId: string;
  globalPartnerId: string | null;
  programName: string;
  plannedOn: string | null;
  plannedSetAt: string | null;
  handoff: DischargeHandoff | null;
  receivedBy: string | null;
};

export type UpcomingDischarge = {
  caseId: string;
  referralId: string;
  programName: string;
  plannedOn: string;
  assignedTo: string | null;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day typed as YYYY-MM-DD. */
export function isDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** The member's own day, YYYY-MM-DD. */
export function localDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD); NaN when either is not a day. */
export function daysBetween(from: string, to: string): number {
  if (!isDay(from) || !isDay(to)) return Number.NaN;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

/** "Dec 15, 2026". */
export function dischargeDay(day: string): string {
  if (!isDay(day)) return day;
  const [y, m, d] = day.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export function dischargeTypeLabel(type: string): string {
  return DISCHARGE_TYPE_LABELS[type as DischargeType] || type;
}

/** "Today", "Tomorrow", "In 3 days", "Dec 15, 2026" (further out or past). */
export function plannedWhen(plannedOn: string, today: string): string {
  const left = daysBetween(today, plannedOn);
  if (left === 0) return 'Today';
  if (left === 1) return 'Tomorrow';
  if (left > 1 && left <= 7) return `In ${left} days`;
  return dischargeDay(plannedOn);
}

/**
 * Today's list: planned discharges from today through seven days out, in the
 * member's own day, soonest first. In a team on "Mine", only cases assigned
 * to the member or to nobody.
 */
export function upcomingForToday(rows: UpcomingDischarge[], today: string, mine: string | null = null): UpcomingDischarge[] {
  return rows
    .filter((row) => {
      const left = daysBetween(today, row.plannedOn);
      return left >= 0 && left <= 7;
    })
    .filter((row) => !mine || !row.assignedTo || row.assignedTo.toLowerCase() === mine.toLowerCase())
    .sort((a, b) => (a.plannedOn === b.plannedOn ? a.caseId.localeCompare(b.caseId) : a.plannedOn < b.plannedOn ? -1 : 1));
}

/** Server and older-server errors that mean "this feature is not on the server yet". */
export function isMissingDischargeSchema(error: unknown): boolean {
  const raw = (error as { code?: unknown } | null)?.code;
  const code = typeof raw === 'string' ? raw : undefined;
  return code === 'PGRST202' || code === 'PGRST205' || code === '42P01' || code === '42703' || code === '42883';
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function day(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 10) : '';
}

export function handoffFromJson(value: unknown): DischargeHandoff | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || !row.id) return null;
  const appointments = Array.isArray(row.appointments)
    ? (row.appointments as unknown[])
      .map((item) => (item && typeof item === 'object' ? item as Record<string, unknown> : {}))
      .map((item) => ({ on: day(item.on), with: text(item.with) }))
      .filter((item) => item.on && item.with)
    : [];
  const notes = Array.isArray(row.notes)
    ? (row.notes as unknown[])
      .map((item) => (item && typeof item === 'object' ? item as Record<string, unknown> : {}))
      .filter((item) => typeof item.id === 'string' && typeof item.body === 'string')
      .map((item) => ({ id: String(item.id), body: String(item.body), createdAt: text(item.created_at) }))
    : [];
  return {
    id: row.id,
    referralId: text(row.referral_id),
    programName: text(row.program_name) || 'The program',
    dischargedOn: day(row.discharged_on),
    dischargeType: text(row.discharge_type),
    nextLevelOfCare: text(row.next_level_of_care),
    nextProvider: text(row.next_provider),
    nextListingId: textOrNull(row.next_listing_id),
    nextListingName: textOrNull(row.next_listing_name),
    aftercarePlan: text(row.aftercare_plan),
    appointments,
    familyRecommendations: text(row.family_recommendations),
    contactName: text(row.contact_name),
    contactPhone: text(row.contact_phone),
    releaseAttestedAt: text(row.release_attested_at),
    sentAt: text(row.sent_at),
    receivedAt: textOrNull(row.received_at),
    notes,
  };
}

export function caseDischargesFromRows(data: unknown): CaseDischarge[] {
  if (!Array.isArray(data)) return [];
  return data
    .map((item) => (item && typeof item === 'object' ? item as Record<string, unknown> : null))
    .filter((row): row is Record<string, unknown> => Boolean(row && typeof row.referral_id === 'string'))
    .map((row) => ({
      referralId: String(row.referral_id),
      globalPartnerId: textOrNull(row.global_partner_id),
      programName: text(row.program_name) || 'The program',
      plannedOn: textOrNull(day(row.planned_discharge_on)),
      plannedSetAt: textOrNull(row.planned_set_at),
      handoff: handoffFromJson(row.handoff),
      receivedBy: textOrNull(row.received_by),
    }));
}

export function upcomingFromRows(data: unknown): UpcomingDischarge[] {
  if (!Array.isArray(data)) return [];
  return data
    .map((item) => (item && typeof item === 'object' ? item as Record<string, unknown> : null))
    .filter((row): row is Record<string, unknown> => Boolean(row && typeof row.case_id === 'string' && isDay(day(row.planned_on))))
    .map((row) => ({
      caseId: String(row.case_id),
      referralId: text(row.referral_id),
      programName: text(row.program_name) || 'The program',
      plannedOn: day(row.planned_on),
      assignedTo: textOrNull(row.assigned_to),
    }));
}

/** The one-line summary of where the client goes next. */
export function nextCareLine(handoff: Pick<DischargeHandoff, 'nextLevelOfCare' | 'nextProvider' | 'nextListingName'>): string {
  const where = handoff.nextProvider.trim() || (handoff.nextListingName || '').trim();
  const level = handoff.nextLevelOfCare.trim();
  if (level && where) return `${level} at ${where}`;
  return level || where;
}

/** The card's heading line: "Successful completion · Dec 8, 2026". */
export function handoffHeadline(handoff: Pick<DischargeHandoff, 'dischargeType' | 'dischargedOn'>): string {
  return `${dischargeTypeLabel(handoff.dischargeType)} · ${dischargeDay(handoff.dischargedOn)}`;
}

const STILL_IN_CARE_TYPES: ReadonlySet<string> = new Set(['stepped_down', 'transferred']);

/**
 * The referrals a program sent a discharge handoff for, from the Discharge
 * card's rows, and whether any handoff is not marked received yet.
 */
export function handoffsIn(rows: readonly Pick<CaseDischarge, 'referralId' | 'handoff'>[]): { referralIds: string[]; unreceived: boolean } {
  const withHandoff = rows.filter((row) => row.handoff);
  return {
    // Only a discharge where the client left care retires the check-ins; after
    // a step-down or transfer the client is still in care and they stay open
    // (the server does the same in discharge_deliver).
    referralIds: withHandoff.filter((row) => !STILL_IN_CARE_TYPES.has(String(row.handoff?.dischargeType))).map((row) => row.referralId),
    unreceived: withHandoff.some((row) => !row.handoff?.receivedAt),
  };
}

/**
 * Open follow-ups without the 7 / 30 / 90 day check-ins of a placement the
 * program sent the discharge for (audit round 3, B-4): the handoff answers
 * them, and the server cancels them (a check-in answered anyway must not
 * undo the outcome the handoff filled in). The same list when there is
 * nothing to hide.
 */
export function withoutCheckInsAfterHandoff<T extends { kind?: string; status?: string; referralId?: string }>(
  followUps: T[],
  handoffReferralIds: ReadonlySet<string>,
): T[] {
  if (!handoffReferralIds.size) return followUps;
  return followUps.filter((item) => !(item.kind === 'check_in' && item.status === 'open' && item.referralId && handoffReferralIds.has(item.referralId)));
}

/**
 * Whether a 7 / 30 / 90 day check-in answer leaves the referral's final
 * answer (completed or left) as it is (audit round 4, A4-2). Only "Still
 * enrolled" on a referral the program sent a discharge for keeps it: the
 * handoff filled the answer in, and the server guards it the same way.
 * Without a handoff a check-in answer may change it either way, so "Still
 * enrolled" can correct a mistaken "Completed".
 */
export function checkInKeepsFinalAnswer(
  completedProgram: boolean | null,
  current: { id?: string; completed?: boolean | null } | undefined,
  handoffReferralIds: ReadonlySet<string>,
): boolean {
  if (completedProgram !== null || !current?.id || !handoffReferralIds.has(current.id)) return false;
  return current.completed === true || current.completed === false;
}
