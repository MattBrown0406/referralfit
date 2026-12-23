// A shared case team: pure rules for case-team.ts and the screens (only a
// rules import, so scripts/case-team-test.mjs runs them in plain node).
// Migration 20261208130000_case_teams.sql, docs/CASE_TEAMS.md.
//
// The server decides who sees what (the client's release, checked on every
// read). Nothing here widens it: these functions shape what the server sent.

import { contactIsClient } from './case-release-rules';

export type TeamScope = 'attendance' | 'progress' | 'assessment' | 'treatment_plan' | 'discharge' | 'other';
export type TeamStatus = 'invited' | 'active' | 'declined' | 'removed' | 'left';

/** The kinds of update, in the order shown (the release form's order). The same scopes a release covers. */
export const TEAM_SCOPES: { key: TeamScope; label: string }[] = [
  { key: 'attendance', label: 'Attendance' },
  { key: 'progress', label: 'Progress' },
  { key: 'assessment', label: 'Assessment' },
  { key: 'treatment_plan', label: 'Treatment plan' },
  { key: 'discharge', label: 'Discharge' },
  { key: 'other', label: 'Other' },
];

/** Minutes a post can be edited by its author (the server's case_team_posts_guard). */
export const EDIT_WINDOW_MINUTES = 15;
export const POST_MAX_LENGTH = 4000;
export const SHARE_TITLE_MAX_LENGTH = 80;

export const PAUSED_TEXT = 'Access paused: no release in force.';
export const TEAM_HINT = 'Practices on ReferralFit working with this family. They see the name below, the team and the case team posts. Never this file, contacts, documents or money.';

export type HomeTeamPractice = {
  orgId: string;
  name: string;
  status: TeamStatus;
  invitedAt: string;
  respondedAt: string | null;
  endedAt: string | null;
  releaseInForce: boolean;
  releaseUntil: string | null;
  scopes: TeamScope[];
};

export type TeamMemberPractice = { orgId: string; name: string; isHome: boolean; isMe: boolean };

export type CaseTeamView =
  | { role: 'home'; shareTitle: string; team: HomeTeamPractice[] }
  | { role: 'team'; status: 'invited' | 'active'; homeName: string; paused: true }
  | {
      role: 'team';
      status: 'invited' | 'active';
      homeName: string;
      paused: false;
      shareTitle: string;
      releaseUntil: string | null;
      scopes: TeamScope[];
      team: TeamMemberPractice[];
    };

export type TeamPost = {
  blocked?: boolean;
  blockable?: boolean;
  id: string;
  scope: TeamScope;
  body: string;
  createdAt: string;
  editedAt: string | null;
  authorName: string;
  authorOrgName: string;
  fromHome: boolean;
  /** Posted by the caller's own practice. */
  ownPractice: boolean;
  mine: boolean;
  canEdit: boolean;
};

export type SharedCase = {
  caseId: string;
  status: 'invited' | 'active';
  homeName: string;
  access: boolean;
  shareTitle: string | null;
  releaseUntil: string | null;
  invitedAt: string;
  lastPostAt: string | null;
};

export type TeamCandidate = { orgId: string; name: string; releaseUntil: string | null; scopes: TeamScope[]; status: TeamStatus | null };

const SCOPE_KEYS = TEAM_SCOPES.map((scope) => scope.key);
const STATUSES: TeamStatus[] = ['invited', 'active', 'declined', 'removed', 'left'];

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

export function isTeamScope(value: unknown): value is TeamScope {
  return typeof value === 'string' && (SCOPE_KEYS as string[]).includes(value);
}

function scopes(value: unknown): TeamScope[] {
  if (!Array.isArray(value)) return [];
  const set = new Set(value.filter(isTeamScope));
  return SCOPE_KEYS.filter((key) => set.has(key));
}

function status(value: unknown): TeamStatus | null {
  return typeof value === 'string' && (STATUSES as string[]).includes(value) ? (value as TeamStatus) : null;
}

/** get_case_team's answer, or null when it is not one. */
export function caseTeamFromJson(raw: unknown): CaseTeamView | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (row.role === 'home') {
    const team = Array.isArray(row.team) ? row.team : [];
    return {
      role: 'home',
      shareTitle: str(row.share_title),
      team: team.flatMap((item): HomeTeamPractice[] => {
        const practice = (item || {}) as Record<string, unknown>;
        const practiceStatus = status(practice.status);
        if (!str(practice.org_id) || !practiceStatus) return [];
        return [{
          orgId: str(practice.org_id),
          name: str(practice.name) || 'A practice',
          status: practiceStatus,
          invitedAt: str(practice.invited_at),
          respondedAt: strOrNull(practice.responded_at),
          endedAt: strOrNull(practice.ended_at),
          releaseInForce: practice.release_in_force === true,
          releaseUntil: strOrNull(practice.release_until),
          scopes: scopes(practice.scopes),
        }];
      }),
    };
  }
  if (row.role !== 'team') return null;
  const teamStatus = row.status === 'active' ? 'active' : row.status === 'invited' ? 'invited' : null;
  if (!teamStatus) return null;
  const homeName = str(row.home_name) || 'A practice';
  if (row.paused !== false) return { role: 'team', status: teamStatus, homeName, paused: true };
  const team = Array.isArray(row.team) ? row.team : [];
  return {
    role: 'team',
    status: teamStatus,
    homeName,
    paused: false,
    shareTitle: str(row.share_title) || 'Shared case',
    releaseUntil: strOrNull(row.release_until),
    scopes: scopes(row.scopes),
    team: team.flatMap((item): TeamMemberPractice[] => {
      const practice = (item || {}) as Record<string, unknown>;
      if (!str(practice.org_id)) return [];
      return [{ orgId: str(practice.org_id), name: str(practice.name) || 'A practice', isHome: practice.is_home === true, isMe: practice.is_me === true }];
    }),
  };
}

export function postsFromRows(rows: unknown): TeamPost[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((raw): TeamPost[] => {
    const row = (raw || {}) as Record<string, unknown>;
    if (!str(row.id) || !isTeamScope(row.scope)) return [];
    return [{
      id: str(row.id),
      scope: row.scope,
      body: str(row.body),
      createdAt: str(row.created_at),
      editedAt: strOrNull(row.edited_at),
      authorName: str(row.author_name) || 'Member',
      authorOrgName: str(row.author_org_name) || 'A practice',
      fromHome: row.from_home === true,
      ownPractice: row.own_practice === true,
      mine: row.mine === true,
      canEdit: row.can_edit === true,
    }];
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function sharedCasesFromRows(rows: unknown): SharedCase[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((raw): SharedCase[] => {
    const row = (raw || {}) as Record<string, unknown>;
    const rowStatus = row.status === 'active' ? 'active' : row.status === 'invited' ? 'invited' : null;
    if (!str(row.case_id) || !rowStatus) return [];
    const access = row.access === true;
    return [{
      caseId: str(row.case_id),
      status: rowStatus,
      homeName: str(row.home_name) || 'A practice',
      access,
      shareTitle: access ? strOrNull(row.share_title) : null,
      releaseUntil: access ? strOrNull(row.release_until) : null,
      invitedAt: str(row.invited_at),
      lastPostAt: access ? strOrNull(row.last_post_at) : null,
    }];
  });
}

export function candidatesFromRows(rows: unknown): TeamCandidate[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((raw): TeamCandidate[] => {
    const row = (raw || {}) as Record<string, unknown>;
    if (!str(row.org_id)) return [];
    return [{ orgId: str(row.org_id), name: str(row.name) || 'A practice', releaseUntil: strOrNull(row.release_until), scopes: scopes(row.scopes), status: status(row.status) }];
  });
}

/** "Jordan Rivera" -> "Jordan R."; a single name stays as it is. */
export function shareTitleFromName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const first = words[0];
  if (words.length === 1) return first.slice(0, SHARE_TITLE_MAX_LENGTH);
  const last = words[words.length - 1];
  return `${first} ${last.charAt(0).toUpperCase()}.`.slice(0, SHARE_TITLE_MAX_LENGTH);
}

/**
 * The name the team sees, suggested from the client's own contact on the
 * case (first name and last initial). Never the case's internal title: with
 * no client contact the member types one.
 */
export function defaultShareTitle(contacts: { name: string; relationship: string }[]): string {
  const client = contacts.find((contact) => contactIsClient(contact.relationship) && contact.name.trim());
  return client ? shareTitleFromName(client.name) : '';
}

export function scopeLabel(scope: TeamScope): string {
  return TEAM_SCOPES.find((item) => item.key === scope)?.label ?? 'Other';
}

export function scopesText(list: TeamScope[]): string {
  return list.length ? list.map(scopeLabel).join(', ') : 'nothing';
}

/** The line a team practice sees about the release, e.g. "Shared under the client's release, through Jun 1, 2027." */
export function releaseLine(until: string | null): string {
  return until ? `Shared under the client's release, ${until}.` : "Shared under the client's release.";
}

/** How a practice stands, for the home practice's Case team card. */
export function homeStatusChip(practice: Pick<HomeTeamPractice, 'status' | 'releaseInForce'>): { label: string; tone: 'good' | 'warn' | 'off' } {
  switch (practice.status) {
    case 'invited':
      return { label: 'Invited', tone: 'warn' };
    case 'active':
      return practice.releaseInForce ? { label: 'On the team', tone: 'good' } : { label: 'Paused', tone: 'warn' };
    case 'declined':
      return { label: 'Declined', tone: 'off' };
    case 'left':
      return { label: 'Left', tone: 'off' };
    default:
      return { label: 'Removed', tone: 'off' };
  }
}

/** The release line on the home practice's card. */
export function homeReleaseText(practice: Pick<HomeTeamPractice, 'releaseInForce' | 'releaseUntil' | 'scopes'>): string {
  if (!practice.releaseInForce) return 'No client release in force for this practice: they see nothing until there is one.';
  return `Client release ${practice.releaseUntil || 'in force'}. They may read and post: ${scopesText(practice.scopes)}.`;
}

/** Practices that may join: named by a release in force and not on the team now. */
export function invitableCandidates(candidates: TeamCandidate[]): TeamCandidate[] {
  return candidates.filter((candidate) => candidate.status !== 'invited' && candidate.status !== 'active');
}

/** Still editable now (the server checks again). */
export function canStillEdit(post: Pick<TeamPost, 'canEdit' | 'mine' | 'createdAt'>, now: Date = new Date()): boolean {
  if (!post.canEdit || !post.mine) return false;
  const created = Date.parse(post.createdAt);
  if (!Number.isFinite(created)) return false;
  return now.getTime() - created <= EDIT_WINDOW_MINUTES * 60_000;
}

/** "Tess · Stone Family Coaching · Progress · edited" */
export function postByline(post: TeamPost): string {
  return [post.authorName, post.authorOrgName, scopeLabel(post.scope), post.editedAt ? 'edited' : ''].filter(Boolean).join(' · ');
}

/** The people who posted, by practice, from the posts the caller can read. */
export function peopleByPractice(posts: TeamPost[]): Map<string, string[]> {
  const byPractice = new Map<string, string[]>();
  for (const post of posts.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const names = byPractice.get(post.authorOrgName) ?? [];
    if (!names.includes(post.authorName)) names.push(post.authorName);
    byPractice.set(post.authorOrgName, names);
  }
  return byPractice;
}

export type TimelineItem<E> = { kind: 'event'; at: string; event: E } | { kind: 'team_post'; at: string; post: TeamPost };

/** The home case timeline: its own entries and the case team posts, newest first. */
export function mergeTimeline<E extends { occurredAt: string }>(events: E[], posts: TeamPost[]): TimelineItem<E>[] {
  const items: TimelineItem<E>[] = [
    ...events.map((event): TimelineItem<E> => ({ kind: 'event', at: event.occurredAt, event })),
    ...posts.map((post): TimelineItem<E> => ({ kind: 'team_post', at: post.createdAt, post })),
  ];
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** How a team post reads on the home timeline. */
export function timelinePostLabel(post: TeamPost): string {
  return post.fromHome ? `To the case team · ${scopeLabel(post.scope)}` : `From ${post.authorOrgName} · ${scopeLabel(post.scope)}`;
}

/** Check a post before it is sent. allowed: the scopes this practice may post in (null: any). */
export function validatePost(scope: TeamScope | null, body: string, allowed: TeamScope[] | null): { error: string } | { scope: TeamScope; body: string } {
  const text = body.trim();
  if (!scope) return { error: 'Choose what kind of update this is.' };
  if (allowed && !allowed.includes(scope)) return { error: "The client's release does not cover this kind of update." };
  if (!text) return { error: 'Write the update first.' };
  if (text.length > POST_MAX_LENGTH) return { error: 'Keep a post under 4,000 characters.' };
  return { scope, body: text };
}

/**
 * One post being sent: its id is made once per draft and kept until the post
 * goes through or the draft changes (audit round 2, T-3). A retry after a
 * timeout sends the same id, and the server answers a repeat with the post
 * it already has, so it never lands twice.
 */
export type PostAttempt = { id: string; caseId: string; scope: TeamScope; body: string };

export function postAttemptFor(previous: PostAttempt | null, caseId: string, scope: TeamScope, body: string, makeId: () => string): PostAttempt {
  if (previous && previous.caseId === caseId && previous.scope === scope && previous.body === body) return previous;
  return { id: makeId(), caseId, scope, body };
}

export function validateShareTitle(title: string): { error: string } | { title: string } {
  const text = title.trim();
  if (!text) return { error: 'Enter the name the team will see for this case.' };
  if (text.length > SHARE_TITLE_MAX_LENGTH) return { error: `Keep the name under ${SHARE_TITLE_MAX_LENGTH} characters.` };
  return { title: text };
}

/** A server without the migration: the feature is not shown. */
export function isMissingTeamSchema(error: unknown): boolean {
  const raw = (error as { code?: unknown } | null)?.code;
  const code = typeof raw === 'string' ? raw : undefined;
  return code === 'PGRST202' || code === 'PGRST205' || code === '42P01' || code === '42883';
}

export function teamErrorMessage(error: unknown, fallback: string): string {
  const hint = (error as { hint?: unknown } | null)?.hint;
  if (hint === 'paused') return PAUSED_TEXT;
  if (hint === 'scope') return "The client's release does not cover this kind of update.";
  if (hint === 'edit_window') return `A post can be edited for ${EDIT_WINDOW_MINUTES} minutes. Post a correction instead.`;
  if (hint === 'no_release') return "No release from the client names this practice right now. Add the release first.";
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
}
