import { localDayOf } from '../app/helpers/dates';
import type { CaseRecord } from './cases';
import type { Receipt } from './practice-work';

/**
 * Cases whose payments on record do not match their dated receipts: a total
 * typed in, a refund set by status, or a payment Square may already hold. The
 * yearly figures leave that money out (or keep what was refunded), so the
 * screen says so. Cases with Square receipts are reconciled in Business.
 */
export function casesMissingPaymentDates(cases: CaseRecord[], receipts: Receipt[]): number {
  const byCase = new Map<string, { cents: number; review: boolean; square: boolean }>();
  for (const row of receipts) {
    const entry = byCase.get(row.case_id) ?? { cents: 0, review: false, square: false };
    if (row.cash_state === 'review') entry.review = true;
    if (row.receipt.startsWith('sq:')) entry.square = true;
    if (row.cash_state === 'counted' && row.currency === 'USD') entry.cents += Number(row.cents);
    byCase.set(row.case_id, entry);
  }
  return cases.filter((item) => {
    if (item.isSample) return false;
    const entry = byCase.get(item.id);
    if (entry?.review) return true;
    return !entry?.square && Math.round(item.paidAmount * 100) !== (entry?.cents ?? 0);
  }).length;
}

// Use the same dated USD receipts as Practice performance. A payment or
// refund belongs to its own local calendar year, even on a closed case.
export function annualRevenue(cases: CaseRecord[], receipts: Receipt[], today: string) {
  const ids = new Set(cases.filter(c => !c.isSample).map(c => c.id));
  const current = Number(today.slice(0, 4));
  const cents = new Map<number, number>([[current, 0], [current - 1, 0]]);
  for (const row of receipts) {
    if (!ids.has(row.case_id) || row.cash_state !== 'counted' || row.currency !== 'USD') continue;
    if (!Number.isFinite(Date.parse(row.occurred_at))) continue;
    const day = localDayOf(row.occurred_at);
    if (day > today) continue;
    const year = Number(day.slice(0, 4));
    cents.set(year, (cents.get(year) ?? 0) + Number(row.cents));
  }
  return cents;
}
