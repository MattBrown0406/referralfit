import { checkedContent } from './content-safety';
import { useCallback, useEffect, useState } from 'react';

import { asOfflineError, withHttpStatus } from './errors';
import {
  caseTeamFromJson,
  candidatesFromRows,
  isMissingTeamSchema,
  postsFromRows,
  sharedCasesFromRows,
  teamErrorMessage,
  type CaseTeamView,
  type SharedCase,
  type TeamCandidate,
  type TeamPost,
  type TeamScope,
} from './case-team-rules';
import { supabase } from './supabase';

// ─── A shared case team ──────────────────────────────────────────────────────
// Migration 20261208130000_case_teams.sql, docs/CASE_TEAMS.md. Every read
// goes through an RPC that checks the caller's practice and the client's
// release on the server, so a revoked or expired release cuts access at once.
//
// Online only, never cached. Against a server without the migration the
// reads report available: false and nothing is shown.

export * from './case-team-rules';

function failure(error: unknown, status: number | undefined, fallback: string): Error {
  const annotated = withHttpStatus(error, status);
  const offline = asOfflineError(annotated);
  if (offline instanceof Error && offline !== annotated) return offline;
  return new Error(teamErrorMessage(error, fallback));
}

function notFound(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'P0002';
}

export type CaseTeamData = { available: boolean; view: CaseTeamView | null; posts: TeamPost[] };

/** The team and the posts the caller may read. view null: the caller's practice has no part in the case. */
export async function fetchCaseTeam(caseId: string): Promise<CaseTeamData> {
  const team = await supabase.rpc('get_case_team', { p_case_id: caseId });
  if (team.error) {
    if (isMissingTeamSchema(team.error)) return { available: false, view: null, posts: [] };
    if (notFound(team.error)) return { available: true, view: null, posts: [] };
    throw failure(team.error, team.status, 'The case team could not be loaded.');
  }
  const view = caseTeamFromJson(team.data);
  if (!view || (view.role === 'team' && (view.paused || view.status === 'invited'))) return { available: true, view, posts: [] };
  const posts = await supabase.rpc('list_case_team_posts', { p_case_id: caseId });
  if (posts.error) throw failure(posts.error, posts.status, 'Case team posts could not be loaded.');
  const checked = await checkedContent(postsFromRows(posts.data), caseId);
  return { available: true, view, posts: checked.map(post => post.blocked
    ? { ...post, body: '', authorName: 'Blocked user', authorOrgName: '', canEdit: false }
    : post) };
}

export async function fetchSharedCases(): Promise<{ available: boolean; cases: SharedCase[] }> {
  const { data, error, status } = await supabase.rpc('list_shared_cases');
  if (error) {
    if (isMissingTeamSchema(error)) return { available: false, cases: [] };
    throw failure(error, status, 'Shared cases could not be loaded.');
  }
  return { available: true, cases: sharedCasesFromRows(data) };
}

export async function fetchTeamCandidates(caseId: string): Promise<TeamCandidate[]> {
  const { data, error, status } = await supabase.rpc('case_team_candidates', { p_case_id: caseId });
  if (error) throw failure(error, status, 'Practices could not be loaded.');
  return candidatesFromRows(data);
}

export async function inviteTeamPractice(caseId: string, orgId: string, shareTitle: string | null): Promise<string> {
  const { data, error, status } = await supabase.rpc('invite_case_team_practice', {
    p_case_id: caseId, p_team_org_id: orgId, p_share_title: shareTitle,
  });
  if (error) throw failure(error, status, 'The practice could not be invited.');
  return typeof data === 'string' ? data : 'invited';
}

export async function setShareTitle(caseId: string, title: string): Promise<void> {
  const { error, status } = await supabase.rpc('set_case_share_title', { p_case_id: caseId, p_share_title: title });
  if (error) throw failure(error, status, 'The name could not be saved.');
}

export async function removeTeamPractice(caseId: string, orgId: string): Promise<void> {
  const { error, status } = await supabase.rpc('remove_case_team_practice', { p_case_id: caseId, p_team_org_id: orgId });
  if (error) throw failure(error, status, 'The practice could not be removed.');
}

export async function respondToTeamInvite(caseId: string, accept: boolean): Promise<string> {
  const { data, error, status } = await supabase.rpc('respond_case_team_invite', { p_case_id: caseId, p_accept: accept });
  if (error) throw failure(error, status, 'The invitation could not be answered.');
  return typeof data === 'string' ? data : '';
}

export async function leaveCaseTeam(caseId: string): Promise<void> {
  const { error, status } = await supabase.rpc('leave_case_team', { p_case_id: caseId });
  if (error) throw failure(error, status, 'Could not leave the case team.');
}

/** The client makes the id, so a retry does not post twice. */
export async function postToCaseTeam(postId: string, caseId: string, scope: TeamScope, body: string): Promise<void> {
  const { error, status } = await supabase.rpc('post_case_team_message', { p_post_id: postId, p_case_id: caseId, p_scope: scope, p_body: body });
  if (error) throw failure(error, status, 'The post could not be sent.');
}

export async function editCaseTeamPost(postId: string, body: string): Promise<void> {
  const { error, status } = await supabase.rpc('edit_case_team_post', { p_post_id: postId, p_body: body });
  if (error) throw failure(error, status, 'The post could not be changed.');
}

// ─── One copy per case for the screens that show it ──────────────────────────
// The case file's Case team card and its timeline both show the team; they
// share one load so a post shows in both at once.

type Entry = { data: CaseTeamData | null; error: string; loading: boolean };
const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const inflight = new Map<string, number>();

function emit(caseId: string) {
  for (const listener of Array.from(listeners.get(caseId) ?? [])) listener();
}

// Never re-use a generation after a sign-out, block, or screen remount.
let sequence = 0;
export function refreshBlockedAuthors(): void {
  clearCaseTeams();
  for (const id of listeners.keys()) reloadCaseTeam(id);
}
export function reloadCaseTeam(caseId: string): void {
  const generation = ++sequence;
  inflight.set(caseId, generation);
  const before = entries.get(caseId);
  entries.set(caseId, { data: before?.data ?? null, error: '', loading: true });
  emit(caseId);
  fetchCaseTeam(caseId)
    .then((data) => {
      if (inflight.get(caseId) !== generation) return;
      entries.set(caseId, { data, error: '', loading: false });
      emit(caseId);
    })
    .catch((error: unknown) => {
      if (inflight.get(caseId) !== generation) return;
      entries.set(caseId, { data: null, error: (error as Error).message || 'Could not load.', loading: false });
      emit(caseId);
    });
}

/** Forget every case's copy (sign-out). */
export function clearCaseTeams(): void {
  entries.clear();
  inflight.clear();
}

export function useCaseTeam(caseId: string | null): Entry & { reload: () => void } {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!caseId) return undefined;
    const listener = () => setTick((tick) => tick + 1);
    const set = listeners.get(caseId) ?? new Set();
    set.add(listener);
    listeners.set(caseId, set);
    if (set.size === 1) reloadCaseTeam(caseId);
    return () => {
      set.delete(listener);
      if (!set.size) {
        listeners.delete(caseId);
        entries.delete(caseId);
        inflight.delete(caseId);
      }
    };
  }, [caseId]);
  const reload = useCallback(() => { if (caseId) reloadCaseTeam(caseId); }, [caseId]);
  const entry = caseId ? entries.get(caseId) : undefined;
  return { data: entry?.data ?? null, error: entry?.error ?? '', loading: entry?.loading ?? Boolean(caseId), reload };
}
