import { asOfflineError, withHttpStatus } from './errors';
import {
  caseDischargesFromRows,
  isMissingDischargeSchema,
  upcomingFromRows,
  type CaseDischarge,
  type UpcomingDischarge,
} from './discharge-rules';
import { supabase } from './supabase';

// ─── Discharge and aftercare handoffs: the practice's side ──────────────────
// Migration 20261208140000_discharge_handoffs.sql, docs/DISCHARGE_HANDOFFS.md.
// A program a client was placed with sends the discharge and aftercare plan
// back to the practice; it may first set a planned discharge date. Every
// member of the practice reads them and can mark a handoff received.
//
// Online only, never cached (like releases and program referrals). Against a
// server without the migration the reads report available: false and the app
// shows nothing.

export * from './discharge-rules';

function failure(error: unknown, status: number | undefined, fallback: string): Error {
  const annotated = withHttpStatus(error, status);
  const offline = asOfflineError(annotated);
  if (offline instanceof Error && offline !== annotated) return offline;
  const message = (error as { message?: unknown } | null)?.message;
  return new Error(typeof message === 'string' && message ? message : fallback);
}

export async function fetchCaseDischarges(caseId: string): Promise<{ available: boolean; discharges: CaseDischarge[] }> {
  const { data, error, status } = await supabase.rpc('list_case_discharges', { p_case_id: caseId });
  if (error) {
    if (isMissingDischargeSchema(error)) return { available: false, discharges: [] };
    throw failure(error, status, 'The discharge could not be loaded.');
  }
  return { available: true, discharges: caseDischargesFromRows(data) };
}

export async function fetchUpcomingDischarges(): Promise<{ available: boolean; upcoming: UpcomingDischarge[] }> {
  const { data, error, status } = await supabase.rpc('upcoming_planned_discharges');
  if (error) {
    if (isMissingDischargeSchema(error)) return { available: false, upcoming: [] };
    throw failure(error, status, 'Planned discharges could not be loaded.');
  }
  return { available: true, upcoming: upcomingFromRows(data) };
}

/** "Received": the program sees that the practice has it. Returns when. */
export async function acknowledgeDischargeHandoff(handoffId: string): Promise<string> {
  const { data, error, status } = await supabase.rpc('acknowledge_discharge_handoff', { p_handoff_id: handoffId });
  if (error) throw failure(error, status, 'Could not mark it received.');
  return typeof data === 'string' ? data : new Date().toISOString();
}
