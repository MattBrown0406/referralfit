import { asOfflineError, withHttpStatus } from './errors';
import { isMissingOutcomeReport, outcomeRowsFromRpc, periodSince, type OutcomePeriod, type ProgramOutcomeRow } from './outcome-reports-rules';
import { supabase } from './supabase';

// ─── Placement outcome reports ──────────────────────────────────────────────
// Migration 20261208170000_placement_outcome_reports.sql, docs/OUTCOME_REPORTS.md.
// Per program partner: referrals sent in the period (by referral date),
// admitted, and where each admitted client is now. Every member of the
// practice reads it. Online only, never cached. Against a server without the
// migration the read reports available: false and the app shows nothing.

export * from './outcome-reports-rules';

function failure(error: unknown, status: number | undefined): Error {
  const annotated = withHttpStatus(error, status);
  const offline = asOfflineError(annotated);
  if (offline instanceof Error && offline !== annotated) return offline;
  const message = (error as { message?: unknown } | null)?.message;
  return new Error(typeof message === 'string' && message ? message : 'Outcomes could not be loaded.');
}

export async function fetchOutcomeReport(
  period: OutcomePeriod,
  partnerId?: string,
): Promise<{ available: boolean; rows: ProgramOutcomeRow[] }> {
  const args: { p_since: string | null; p_partner_id?: string } = { p_since: periodSince(period) };
  if (partnerId) args.p_partner_id = partnerId;
  const { data, error, status } = await supabase.rpc('placement_outcome_report', args);
  if (error) {
    if (isMissingOutcomeReport(error)) return { available: false, rows: [] };
    throw failure(error, status);
  }
  return { available: true, rows: outcomeRowsFromRpc(data) };
}
