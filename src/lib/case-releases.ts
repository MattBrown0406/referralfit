import { asOfflineError, withHttpStatus } from './errors';
import { isMissingReleaseSchema, releaseErrorMessage, releasesFromRows, type CaseRelease } from './case-release-rules';
import { supabase } from './supabase';

// ─── Releases of information on a case ───────────────────────────────────────
// Migration 20261208120000_case_releases.sql, docs/RELEASES.md. Every member
// of the practice reads and writes them; each add, edit and revocation is
// written to the case timeline by the server in the same step.
//
// Online only, never cached (like program referrals). Against a server
// without the migration the read reports available: false and the case file
// shows nothing.

export * from './case-release-rules';

function failure(error: unknown, status: number | undefined, fallback: string): Error {
  const annotated = withHttpStatus(error, status);
  const offline = asOfflineError(annotated);
  if (offline instanceof Error && offline !== annotated) return offline;
  return new Error(releaseErrorMessage(error, fallback));
}

export async function fetchCaseReleases(caseId: string): Promise<{ available: boolean; releases: CaseRelease[] }> {
  let result = await supabase.rpc('list_case_releases_with_use', { p_case_id: caseId });
  if (result.error && isMissingReleaseSchema(result.error)) {
    result = await supabase.rpc('list_case_releases', { p_case_id: caseId });
  }
  const { data, error, status } = result;
  if (error) {
    if (isMissingReleaseSchema(error)) return { available: false, releases: [] };
    throw failure(error, status, 'Releases could not be loaded.');
  }
  return { available: true, releases: releasesFromRows(data) };
}

/** Add or edit (by the form's id). Returns the release id. */
export async function saveCaseRelease(payload: Record<string, unknown>): Promise<string> {
  const { data, error, status } = await supabase.rpc('save_case_release', { p_release: payload });
  if (error) {
    if (isMissingReleaseSchema(error)) throw new Error('Releases need the latest ReferralFit update on the server.');
    throw failure(error, status, 'The release could not be saved.');
  }
  return typeof data === 'string' ? data : String(payload.id || '');
}

/** One way: a revoked release is never changed again. */
export async function revokeCaseRelease(releaseId: string, note: string): Promise<string> {
  const { data, error, status } = await supabase.rpc('revoke_case_release', { p_release_id: releaseId, p_note: note });
  if (error) throw failure(error, status, 'The release could not be revoked.');
  return typeof data === 'string' ? data : '';
}
