import { StoreError } from './errors';
import { isNetworkError, isTransientServerError } from './store';
import { supabase } from './supabase';
import { mapPersonWork, parseRole, type OrgRole, type PersonWork } from './roles';

export type { OrgRole } from './roles';

// Workspace (org) client API — Phase 1 of the platform buildout. Every user
// belongs to exactly one org (a personal one by default). Members of the same
// org share the whole workspace: partners, referrals, cases, follow-ups.

export type OrgMember = {
  userId: string;
  role: OrgRole;
  displayName: string;
  joinedAt: string;
};

export type OrgInvite = {
  id: string;
  code: string;
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
};

export type Workspace = {
  orgId: string;
  name: string;
  myRole: OrgRole;
  members: OrgMember[];
  openInvites: OrgInvite[];
  leadSettings: LeadSettings;
  // The owner's switch for the per-person work view (docs/PRACTICE_ROLES.md).
  // null on a server without the roles migration.
  perPersonView: boolean | null;
};

// Lead capture settings on the workspace row. The intake token is generated
// and rotated server-side only; the target is the owner's to edit.
export type LeadSettings = {
  intakeToken: string;
  leadResponseTargetMinutes: number;
};

export const DEFAULT_LEAD_RESPONSE_TARGET_MINUTES = 15;

export const DEFAULT_LEAD_SETTINGS: LeadSettings = {
  intakeToken: '',
  leadResponseTargetMinutes: DEFAULT_LEAD_RESPONSE_TARGET_MINUTES,
};

function mapLeadSettings(row: { intake_token?: unknown; lead_response_target_minutes?: unknown } | null): LeadSettings {
  const target = Number(row?.lead_response_target_minutes);
  return {
    intakeToken: typeof row?.intake_token === 'string' ? row.intake_token : '',
    leadResponseTargetMinutes: Number.isInteger(target) && target >= 1 && target <= 1440 ? target : DEFAULT_LEAD_RESPONSE_TARGET_MINUTES,
  };
}

function fail(error: { message?: string } | null, fallback: string): never {
  throw new StoreError(error?.message || fallback, false);
}

// A lost connection, or a passing server failure (5xx, a gateway page), is
// reported as offline (isNetworkError recognises it), so the launch opens the
// saved copy under the workspace last verified on this device instead of
// failing during an outage. Writes are unaffected: each one still needs the
// server to confirm the workspace (store.ts assertWorkspaceFence).
export async function fetchCurrentOrgId(): Promise<string> {
  const { data, error, status } = await supabase.rpc('current_org_id');
  if (error) {
    const failure = Object.assign(error, { httpStatus: status });
    if (isNetworkError(failure) || isTransientServerError(failure) || status === 0) {
      throw new StoreError('Offline: the server cannot be reached right now.', false);
    }
    fail(error, 'Could not resolve the active workspace.');
  }
  if (typeof data !== 'string' || !data) throw new StoreError('No active workspace is available.', false);
  return data.toLowerCase();
}

export async function fetchWorkspace(userId: string): Promise<Workspace | null> {
  let [orgResult, membersResult, invitesResult] = await Promise.all([
    supabase.from('orgs').select('id, name, intake_token, lead_response_target_minutes, per_person_view').maybeSingle(),
    supabase.from('org_members').select('user_id, role, display_name, created_at').order('created_at'),
    supabase.from('org_invites').select('id, code, expires_at, accepted_at, created_at').order('created_at', { ascending: false }),
  ]);
  // Until the lead-capture migration is applied the two columns do not exist
  // (42703); the workspace screen still works, just without the intake card.
  // Before the roles migration per_person_view is missing (42703) too.
  if (orgResult.error?.code === '42703') {
    orgResult = await supabase.from('orgs').select('id, name, intake_token, lead_response_target_minutes').maybeSingle();
  }
  if (orgResult.error?.code === '42703') {
    orgResult = await supabase.from('orgs').select('id, name').maybeSingle();
  }
  if (orgResult.error) fail(orgResult.error, 'Could not load the workspace.');
  if (!orgResult.data) return null;
  if (membersResult.error) fail(membersResult.error, 'Could not load workspace members.');
  if (invitesResult.error) fail(invitesResult.error, 'Could not load workspace invites.');

  const members: OrgMember[] = (membersResult.data || []).map(mapMemberRow);
  const me = members.find((member) => member.userId === userId.toLowerCase());
  const now = Date.now();
  const openInvites: OrgInvite[] = (invitesResult.data || [])
    .filter((row) => !row.accepted_at && Date.parse(row.expires_at) > now)
    .map((row) => ({
      id: row.id,
      code: row.code,
      expiresAt: row.expires_at,
      acceptedAt: row.accepted_at,
      createdAt: row.created_at,
    }));

  return {
    orgId: orgResult.data.id,
    name: orgResult.data.name,
    myRole: me?.role ?? 'member',
    members,
    openInvites,
    leadSettings: mapLeadSettings(orgResult.data),
    perPersonView: typeof (orgResult.data as { per_person_view?: unknown }).per_person_view === 'boolean'
      ? Boolean((orgResult.data as { per_person_view?: unknown }).per_person_view)
      : null,
  };
}

function mapMemberRow(row: { user_id: unknown; role: unknown; display_name: string | null; created_at: string }): OrgMember {
  return {
    userId: String(row.user_id).toLowerCase(),
    role: parseRole(row.role),
    displayName: row.display_name || 'Member',
    joinedAt: row.created_at,
  };
}

// Who is in the workspace, for the assignee pickers, the Today filter, and
// the names on timeline rows. RLS limits this to the caller's own org.
export async function fetchWorkspaceMembers(): Promise<OrgMember[]> {
  const { data, error } = await supabase.from('org_members').select('user_id, role, display_name, created_at').order('created_at');
  if (error) fail(error, 'Could not load workspace members.');
  return (data || []).map(mapMemberRow);
}

// Display name for a member id; a member who has left reads as "a former
// teammate" rather than vanishing from the record.
export function memberDisplayName(members: OrgMember[], userId: string | undefined | null): string {
  if (!userId) return '';
  const member = members.find((item) => item.userId === userId.toLowerCase());
  return member ? member.displayName : 'a former teammate';
}

// Lightweight read for the app shell (Today clock, quick-add, dashboard
// target). Any failure falls back to the defaults; nothing else depends on it.
export async function fetchLeadSettings(): Promise<LeadSettings> {
  const { data, error } = await supabase.from('orgs').select('intake_token, lead_response_target_minutes').maybeSingle();
  if (error) fail(error, 'Could not load lead settings.');
  return mapLeadSettings(data);
}

// A server from before admins could edit the practice's profile changes no
// row for an admin, without an error: say so instead of "saved".
const NOT_SAVED_FOR_ROLE = 'Not saved. Only the practice owner can change this right now.';

export async function updateLeadResponseTarget(orgId: string, minutes: number): Promise<void> {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new StoreError('Enter a target between 1 and 1440 minutes.', false);
  }
  const { data, error } = await supabase.from('orgs').update({ lead_response_target_minutes: minutes }).eq('id', orgId).select('id');
  if (error) fail(error, 'Could not save the first-call target.');
  if (Array.isArray(data) && !data.length) throw new StoreError(NOT_SAVED_FOR_ROLE, false);
}

// "Make a new link": the old token stops working the moment this returns.
export async function rotateIntakeToken(): Promise<string> {
  const { data, error } = await supabase.rpc('rotate_intake_token');
  if (error) fail(error, 'Could not make a new intake link.');
  if (typeof data !== 'string' || !data) throw new StoreError('The new intake link was not returned.', false);
  return data;
}

export async function renameWorkspace(orgId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new StoreError('Workspace name is required.', false);
  const { data, error } = await supabase.from('orgs').update({ name: trimmed }).eq('id', orgId).select('id');
  if (error) fail(error, 'Could not rename the workspace.');
  if (Array.isArray(data) && !data.length) throw new StoreError(NOT_SAVED_FOR_ROLE, false);
}

export async function createWorkspaceInvite(): Promise<{ code: string; expiresAt: string }> {
  const { data, error } = await supabase.rpc('create_org_invite');
  if (error) fail(error, 'Could not create an invite code.');
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.code) throw new StoreError('The invite code was not returned.', false);
  return { code: row.code, expiresAt: row.expires_at };
}

// The device's own date, YYYY-MM-DD.
function deviceDate(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// A server without the function (or with an older signature).
function missingFunction(error: { code?: string | null } | null): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883';
}

// Cancel one open invite code (the owner or an admin; the server checks).
// The code stops working at once (audit A1). A server without
// revoke_org_invite says so in a short message.
export async function revokeWorkspaceInvite(inviteId: string): Promise<void> {
  const { error } = await supabase.rpc('revoke_org_invite', { p_invite_id: inviteId });
  if (!error) return;
  if (missingFunction(error)) throw new StoreError('Codes cannot be cancelled yet. This one stops working when it expires.', false);
  fail(error, 'Could not cancel the invite code.');
}

export async function acceptWorkspaceInvite(code: string): Promise<void> {
  const { error } = await supabase.rpc('accept_org_invite', { p_code: code.trim().toLowerCase() });
  if (error) fail(error, 'Could not join the workspace with that code.');
}

export async function removeWorkspaceMember(userId: string): Promise<void> {
  const { error } = await supabase.rpc('remove_org_member', { p_user_id: userId });
  if (error) fail(error, 'Could not remove that member.');
}

// ─── Roles (docs/PRACTICE_ROLES.md) ─────────────────────────────────────────

// Admin or Staff, by the owner or an admin. The server refuses anything the
// role table does not allow.
export async function setWorkspaceMemberRole(userId: string, role: 'admin' | 'member'): Promise<void> {
  const { error } = await supabase.rpc('set_org_member_role', { p_user_id: userId, p_role: role });
  if (error) fail(error, 'Could not change that role.');
}

// The owner hands the workspace to another member and becomes an admin.
export async function transferWorkspaceOwnership(userId: string): Promise<void> {
  const { error } = await supabase.rpc('transfer_org_ownership', { p_user_id: userId });
  if (error) fail(error, 'Could not transfer ownership.');
}

export async function setPerPersonView(on: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_per_person_view', { p_on: on });
  if (error) fail(error, 'Could not change the per-person view.');
}

// Work per member over the last `days` days. Owner and admins, while the
// owner has the view on.
// Overdue is counted against `today`, the device's own date (audit C4: the
// server's date is UTC, which is tomorrow for part of a US evening). A
// server without p_today is asked again without it.
export async function fetchPersonWork(days: number, today: string = deviceDate()): Promise<PersonWork[]> {
  let { data, error } = await supabase.rpc('team_work_by_person', { p_days: days, p_today: today });
  if (error && missingFunction(error)) ({ data, error } = await supabase.rpc('team_work_by_person', { p_days: days }));
  if (error) fail(error, 'Could not load the per-person view.');
  return ((data || []) as Record<string, unknown>[]).flatMap((row) => {
    const work = mapPersonWork(row);
    return work ? [work] : [];
  });
}
