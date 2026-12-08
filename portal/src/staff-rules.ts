// Program staff roles (migration 20261208110000_program_staff_roles.sql,
// docs/PROGRAM_STAFF_ROLES.md). The database decides what each role may do
// (public.center_role_can) and sends the list with the role
// (public.my_center_access); the portal only hides what a role cannot use.

export type StaffRole = 'director' | 'admissions' | 'marketing';
export type Capability = 'view' | 'counts' | 'listing' | 'beds' | 'clients' | 'staff';

export const STAFF_ROLES: StaffRole[] = ['director', 'admissions', 'marketing'];
const CAPABILITIES: Capability[] = ['view', 'counts', 'listing', 'beds', 'clients', 'staff'];

export const ROLE_LABELS: Record<StaffRole, string> = {
  director: 'Director',
  admissions: 'Admissions',
  marketing: 'Marketing',
};

export const ROLE_HELP: Record<StaffRole, string> = {
  director: 'Everything, including staff.',
  admissions: 'Placement requests, referrals and beds. Sees client and family details.',
  marketing: 'The listing, beds and referral counts. Never sees client or family details.',
};

export type CenterAccess = {
  listingId: string;
  role: StaffRole;
  capabilities: Capability[];
};

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === 'string' && (STAFF_ROLES as string[]).includes(value);
}

/** A my_center_access row, or null when the account is on no program's staff. */
export function toCenterAccess(row: Record<string, unknown> | null | undefined): CenterAccess | null {
  if (!row || typeof row.global_partner_id !== 'string' || !row.global_partner_id) return null;
  if (!isStaffRole(row.role)) return null;
  const listed = Array.isArray(row.capabilities) ? row.capabilities : [];
  return {
    listingId: row.global_partner_id,
    role: row.role,
    capabilities: CAPABILITIES.filter((capability) => listed.includes(capability)),
  };
}

/**
 * A database without staff roles (the portal deployed first): the only
 * account on a listing is its manager and may do everything, as before.
 */
export function fullAccess(listingId: string): CenterAccess {
  return { listingId, role: 'director', capabilities: [...CAPABILITIES] };
}

export function can(access: CenterAccess | null, capability: Capability): boolean {
  return Boolean(access && access.capabilities.includes(capability));
}

export const STAFF_TOKEN_STORAGE_KEY = 'referralfit-staff-invite';

/** The staff invitation link: /join#<64 hex>. */
export function staffInviteTokenFromLocation(pathname: string, hash: string): string | null {
  if (!/^\/join\/?$/.test(pathname)) return null;
  return staffInviteToken(hash.replace(/^#/, ''));
}

/** A token pasted on its own or inside its link. */
export function staffInviteToken(value: string): string | null {
  const text = value.trim().toLowerCase();
  const match = /^(?:https?:\/\/[^\s#]+\/join\/?#)?([0-9a-f]{64})$/.exec(text);
  return match ? match[1] : null;
}

export function staffInviteLink(portalOrigin: string, token: string): string {
  return `${portalOrigin.replace(/\/+$/, '')}/join#${token}`;
}

export type StaffInviteStatus = 'open' | 'used' | 'inactive';

export type StaffInvite = {
  listingName: string;
  role: StaffRole;
  status: StaffInviteStatus;
};

/** A public_center_staff_invite_open row. */
export function toStaffInvite(row: Record<string, unknown> | null | undefined): StaffInvite | null {
  if (!row || !isStaffRole(row.role)) return null;
  const status = row.status === 'open' || row.status === 'used' ? row.status : 'inactive';
  const listingName = typeof row.listing_name === 'string' && row.listing_name.trim() ? row.listing_name.trim() : 'a program';
  return { listingName, role: row.role, status };
}

export function staffInviteHeadline(invite: StaffInvite): string {
  return `Join ${invite.listingName} on ReferralFit as ${ROLE_LABELS[invite.role]}`;
}

export function staffInviteStatusNote(invite: StaffInvite): string {
  if (invite.status === 'used') return 'This invitation was already used. Ask your program\'s Director for a new one if you need it.';
  if (invite.status === 'inactive') return 'This invitation is no longer active. Ask your program\'s Director for a new one.';
  return '';
}

/** The message a Director sends with the link. No client details, ever. */
export function staffInviteMessage(listingName: string, role: StaffRole, link: string): string {
  return `You're invited to join ${listingName} on ReferralFit as ${ROLE_LABELS[role]}. Open this link within 7 days and sign in or create an account: ${link}`;
}

export function expiresText(iso: string, now = new Date()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const days = Math.ceil((then - now.getTime()) / 86_400_000);
  if (days <= 0) return 'expires today';
  return days === 1 ? 'expires tomorrow' : `expires in ${days} days`;
}
