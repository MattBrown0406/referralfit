// Placement outcome reports: the practice's side, plain logic with no runtime
// imports (scripts/outcome-reports-test.mjs runs it in node). Migration
// 20261208170000_placement_outcome_reports.sql, docs/OUTCOME_REPORTS.md.
//
// Counts only. No money, no client labels, no case ids: the server never
// returns them, and the share text is built from counts and names of the
// program and the practice alone.

import type { BusinessPeriod } from './business';

/** The same choices as the Business dashboard. */
export type OutcomePeriod = BusinessPeriod;

export const OUTCOME_PERIODS: { label: string; value: OutcomePeriod }[] = [
  { label: '30D', value: 30 },
  { label: '90D', value: 90 },
  { label: '1Y', value: 365 },
  { label: 'ALL', value: 'all' },
];

/** Percentages show only when there are at least this many to count from. */
export const PERCENT_FLOOR = 5;

export const PERCENT_FLOOR_NOTE = `Percentages show once there are ${PERCENT_FLOOR} or more to count from. Below that, one family moves the number too much.`;

export type ProgramOutcomeRow = {
  partnerId: string;
  partnerName: string;
  /** The Directory listing the partner is linked to; null when not linked. */
  listingId: string | null;
  practiceName: string;
  sent: number;
  admitted: number;
  stillInCare: number;
  completed: number;
  steppedDown: number;
  leftEarly: number;
  unknown: number;
  /** Admitted clients whose result came from the program's discharge handoff. */
  programReported: number;
  lastReferredOn: string | null;
  /**
   * The program can send discharges in ReferralFit (its listing has a
   * Director or Admissions account): program_sends_discharges. null on a
   * server without the column (unknown).
   */
  sendsDischarges?: boolean | null;
};

export type OutcomeBucket = 'stillInCare' | 'completed' | 'steppedDown' | 'leftEarly' | 'unknown';

/** The five places an admitted client can be, in the order shown. */
export const OUTCOME_BUCKETS: { key: OutcomeBucket; label: string }[] = [
  { key: 'stillInCare', label: 'Still in care' },
  { key: 'completed', label: 'Successful completion' },
  { key: 'steppedDown', label: 'Stepped down or transferred' },
  { key: 'leftEarly', label: 'Left early (AMA or administrative discharge)' },
  { key: 'unknown', label: 'Not known' },
];

export type OutcomeSort = 'most' | 'fewest' | 'name';

export const OUTCOME_SORTS: { label: string; value: OutcomeSort }[] = [
  { label: 'Most sent', value: 'most' },
  { label: 'Fewest sent', value: 'fewest' },
  { label: 'A to Z', value: 'name' },
];

function count(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Rows from placement_outcome_report. Anything malformed is dropped. */
export function outcomeRowsFromRpc(data: unknown): ProgramOutcomeRow[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((raw) => {
    const row = (raw || {}) as Record<string, unknown>;
    const partnerId = text(row.partner_id);
    if (!partnerId) return [];
    const last = text(row.last_referred_on);
    return [{
      partnerId,
      partnerName: text(row.partner_name).trim() || 'Program',
      listingId: text(row.global_partner_id) || null,
      practiceName: text(row.practice_name).trim(),
      sent: count(row.sent),
      admitted: count(row.admitted),
      stillInCare: count(row.still_in_care),
      completed: count(row.completed),
      steppedDown: count(row.stepped_down),
      leftEarly: count(row.left_early),
      unknown: count(row.unknown_outcome),
      programReported: count(row.program_reported),
      lastReferredOn: isDay(last) ? last : null,
      sendsDischarges: typeof row.program_sends_discharges === 'boolean' ? row.program_sends_discharges : null,
    }];
  });
}

/** A server without the migration: the app shows nothing. */
export function isMissingOutcomeReport(error: unknown): boolean {
  const raw = (error as { code?: unknown } | null)?.code;
  const code = typeof raw === 'string' ? raw : undefined;
  return code === 'PGRST202' || code === 'PGRST205' || code === '42P01' || code === '42703' || code === '42883';
}

/**
 * Whole percent of `part` out of `of`, or null when there are fewer than
 * PERCENT_FLOOR to count from (and never for nothing).
 */
export function percentOf(part: number, of: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(of) || of < PERCENT_FLOOR || of <= 0) return null;
  return Math.round((Math.max(0, part) / of) * 100);
}

/** "5" or "5 (71%)". */
export function countWithPercent(part: number, of: number): string {
  const pct = percentOf(part, of);
  return pct == null ? String(part) : `${part} (${pct}%)`;
}

/** Whether any figure on these rows is shown without a percentage because of the floor. */
export function anyBelowFloor(rows: Pick<ProgramOutcomeRow, 'sent' | 'admitted'>[]): boolean {
  return rows.some((row) => row.sent > 0 && (row.sent < PERCENT_FLOOR || (row.admitted > 0 && row.admitted < PERCENT_FLOOR)));
}

export function sortOutcomeRows(rows: ProgramOutcomeRow[], sort: OutcomeSort): ProgramOutcomeRow[] {
  const byName = (a: ProgramOutcomeRow, b: ProgramOutcomeRow) =>
    a.partnerName.localeCompare(b.partnerName, undefined, { sensitivity: 'base' }) || a.partnerId.localeCompare(b.partnerId);
  return [...rows].sort((a, b) => {
    if (sort === 'most') return b.sent - a.sent || byName(a, b);
    if (sort === 'fewest') return a.sent - b.sent || byName(a, b);
    return byName(a, b);
  });
}

/** Every program together, for the summary at the top. */
export function totalOutcomes(rows: ProgramOutcomeRow[]): Omit<ProgramOutcomeRow, 'partnerId' | 'partnerName' | 'listingId' | 'practiceName' | 'lastReferredOn'> {
  const total = { sent: 0, admitted: 0, stillInCare: 0, completed: 0, steppedDown: 0, leftEarly: 0, unknown: 0, programReported: 0 };
  for (const row of rows) {
    total.sent += row.sent;
    total.admitted += row.admitted;
    total.stillInCare += row.stillInCare;
    total.completed += row.completed;
    total.steppedDown += row.steppedDown;
    total.leftEarly += row.leftEarly;
    total.unknown += row.unknown;
    total.programReported += row.programReported;
  }
  return total;
}

function stamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The first referral day in the period, in the member's own day; null for
 * all time. Same rule as the Business dashboard: today counts as day one.
 */
export function periodSince(period: OutcomePeriod, now: Date = new Date()): string | null {
  if (period === 'all') return null;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - (period - 1));
  return stamp(start);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayLabel(day: string): string {
  if (!isDay(day)) return day;
  const [y, m, d] = day.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** "Referrals sent Sep 10, 2026 to Dec 8, 2026" or "All referrals sent, through Dec 8, 2026". */
export function periodLine(period: OutcomePeriod, now: Date = new Date()): string {
  const today = dayLabel(stamp(now));
  const since = periodSince(period, now);
  return since ? `Referrals sent ${dayLabel(since)} to ${today}` : `All referrals sent, through ${today}`;
}

/**
 * The plain-text summary a practice sends a program about its own results.
 * Built only from the counts and the two names: never a client label, case,
 * date of a single placement, or anything about money.
 */
export function outcomeShareText(row: ProgramOutcomeRow, period: OutcomePeriod, now: Date = new Date()): string {
  const practice = row.practiceName && row.practiceName !== 'A ReferralFit practice' ? row.practiceName : '';
  const lines = [
    `Placement outcomes: ${row.partnerName}`,
    `${periodLine(period, now)}${practice ? `, from ${practice}` : ''}.`,
    '',
    `Referrals sent: ${row.sent}`,
    `Admitted: ${row.admitted}`,
    ...OUTCOME_BUCKETS.map((bucket) => `${bucket.label}: ${row[bucket.key]}`),
    '',
    'Counts only. No client names or details are included.',
  ];
  return lines.join('\n');
}

/**
 * Rows as loaded, with the period they were loaded for. The screens show
 * (and Share sends) rows only under the period they belong to: while a new
 * period loads, nothing of the old one is left under the new label.
 */
export type OutcomesFor<T> = { period: OutcomePeriod; rows: T };

/** The rows for the period on screen, or null while that period is still loading. */
export function rowsForPeriod<T>(loaded: OutcomesFor<T> | null | undefined, period: OutcomePeriod): T | null {
  return loaded && loaded.period === period ? loaded.rows : null;
}

/**
 * Where a program's figures come from: the server counts a discharge handoff
 * first, then the practice's check-ins, and counts "still in care" while a
 * discharge can still come. A program that cannot send discharges in
 * ReferralFit (no Director or Admissions account on its listing:
 * program_sends_discharges false) is from the check-ins only (audit round 3,
 * B-6); on an older server (unknown) the line stays true either way.
 */
export function outcomeSourceLine(row: Pick<ProgramOutcomeRow, 'listingId' | 'programReported' | 'sendsDischarges'>): string {
  if (!row.listingId) return 'Not linked to a Directory listing: from your check-ins only.';
  if (!row.programReported && row.sendsDischarges === false) return 'This program does not send discharges in ReferralFit yet: from your check-ins only.';
  if (!row.programReported) return 'From your check-ins. Nothing reported by the program\'s discharge handoff yet.';
  return `${row.programReported} reported by the program's discharge handoff; the rest from your check-ins.`;
}
