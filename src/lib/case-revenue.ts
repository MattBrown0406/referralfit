import { localDayOf } from '../app/helpers/dates';
import type { CaseRecord } from './cases';
import type { Receipt } from './practice-work';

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
