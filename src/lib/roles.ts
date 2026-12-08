// Practice roles (docs/PRACTICE_ROLES.md). Pure rules, no imports, so the
// node test runs them as they are. The server enforces every rule here
// (20261208100000_practice_roles.sql); the app uses them to show only what
// a member can do.
//
//   Owner  everything, including billing, transfer of ownership, deleting
//          the practice and the per-person view switch
//   Admin  everything about the work and the money, and the team (but never
//          removes or demotes the owner, or makes anyone owner)
//   Staff  the work and the quoted fee; no payments, revenue or Business
//
// Staff is stored as 'member', which older builds already know.

export type OrgRole = 'owner' | 'admin' | 'member';

export function parseRole(value: unknown): OrgRole {
  return value === 'owner' || value === 'admin' ? value : 'member';
}

export function roleLabel(role: OrgRole): string {
  return role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : 'Staff';
}

export function roleDescription(role: OrgRole): string {
  if (role === 'owner') return 'Everything, including billing and ownership';
  if (role === 'admin') return 'Cases, payments and the team';
  return 'Cases, leads and quotes; no payments';
}

// Payments, paid revenue, balances, the Business dashboard, Square and
// PandaDoc records.
export function canSeeMoney(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}

// Invite, remove, change roles.
export function canManageTeam(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}

// The practice's profile: its directory listing, its name, the intake link
// and the first-call target (Matt, 2026-12-08: admins too). Billing,
// ownership and deleting the practice stay the owner's.
export function canEditPractice(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}

// The member's own role in a loaded member list. Before the list loads (or
// when it could not be read) the role is `whenUnknown`: the role last seen
// for this account in this workspace on this device (roleWhenUnknown), and
// Staff when none was ever seen, so money never shows to someone who may be
// Staff (audit C2). It used to be the owner, which showed Staff the payment
// screens at a cold launch or offline.
export function myRoleIn(members: { userId: string; role: OrgRole }[], userId: string, whenUnknown: OrgRole = 'member'): OrgRole {
  if (!members.length) return whenUnknown;
  const me = members.find((member) => member.userId === userId.toLowerCase());
  return me ? me.role : 'member';
}

// The role last seen for this account in this workspace, saved on the
// device with the offline copies (store.ts readSavedRole), and whether the
// workspace had only this member then.
export type SavedRole = { role: OrgRole; solo: boolean };

// The role to use while the member list is not known: a solo workspace's
// only member is its owner; otherwise the role last seen; Staff when the
// device has never seen one.
export function roleWhenUnknown(saved: SavedRole | null | undefined): OrgRole {
  if (!saved) return 'member';
  return saved.solo ? 'owner' : parseRole(saved.role);
}

export function parseSavedRole(value: unknown): SavedRole | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as { role?: unknown; solo?: unknown };
  if (typeof record.role !== 'string' || typeof record.solo !== 'boolean') return null;
  return { role: parseRole(record.role), solo: record.solo };
}

// A case as a role without money sees it: the quote stays, nothing paid
// (what the server gives Staff). Used for a saved copy read before the
// role is known to see money, and on a step down to Staff.
export function caseWithoutMoney<T extends { paymentStatus: string; paidAmount: number; quotedAmount: number | null }>(record: T): T {
  const paymentStatus = effectivePaymentStatus(null, record.quotedAmount);
  return record.paidAmount === 0 && record.paymentStatus === paymentStatus ? record : { ...record, paidAmount: 0, paymentStatus } as T;
}

// A case list read from this device's saved copy (offline) was saved under
// the role then: when the role now cannot see money, the copy shows none
// either (audit round 2, G-3). A server copy is already stripped by the
// server for that role.
export function casesForRole<T extends { paymentStatus: string; paidAmount: number; quotedAmount: number | null }>(cases: T[], source: string, role: OrgRole): T[] {
  return source === 'cache' && !canSeeMoney(role) ? cases.map(caseWithoutMoney) : cases;
}

export type MemberAction = 'make_admin' | 'make_staff' | 'make_owner' | 'remove';

// What the signed-in member can do to one member of the team, in menu order.
export function memberActions(
  myRole: OrgRole,
  myUserId: string,
  target: { userId: string; role: OrgRole },
): MemberAction[] {
  if (!canManageTeam(myRole) || target.role === 'owner') return [];
  const isMe = target.userId === myUserId.toLowerCase();
  if (isMe) return target.role === 'admin' ? ['make_staff'] : [];
  const actions: MemberAction[] = [target.role === 'admin' ? 'make_staff' : 'make_admin'];
  if (myRole === 'owner') actions.push('make_owner');
  actions.push('remove');
  return actions;
}

export function memberActionLabel(action: MemberAction): string {
  switch (action) {
    case 'make_admin': return 'Make admin';
    case 'make_staff': return 'Make staff';
    case 'make_owner': return 'Make owner';
    case 'remove': return 'Remove';
  }
}

// ─── Payments on a case ─────────────────────────────────────────────────────

export type PaymentStatusValue = 'none' | 'quoted' | 'deposit' | 'paid' | 'partial' | 'refunded';

// What a case shows: a payment status when there is one, otherwise
// 'quoted' with a quote and 'none' without (same rule as the server's
// case_payment_effective_status).
export function effectivePaymentStatus(status: string | null | undefined, quotedAmount: number | null | undefined): PaymentStatusValue {
  if (status === 'deposit' || status === 'paid' || status === 'partial' || status === 'refunded') return status;
  return quotedAmount != null ? 'quoted' : 'none';
}

export type CasePaymentRow = { case_id: string; payment_status: string; paid_amount: number | string | null };

// The payment values for one case. `rows` is what case_payments returned
// (null when the server has no case_payments yet: then the cases columns
// are the real values and stay as they are). Staff get no rows, so a case
// shows its quote and nothing paid.
export function casePayment(
  record: { id: string; paymentStatus: string; paidAmount: number; quotedAmount: number | null },
  rows: Map<string, CasePaymentRow> | null,
): { paymentStatus: PaymentStatusValue; paidAmount: number } {
  if (!rows) return { paymentStatus: record.paymentStatus as PaymentStatusValue, paidAmount: record.paidAmount };
  const row = rows.get(record.id);
  if (!row) return { paymentStatus: effectivePaymentStatus(null, record.quotedAmount), paidAmount: 0 };
  const paid = Number(row.paid_amount);
  return {
    paymentStatus: effectivePaymentStatus(row.payment_status, record.quotedAmount),
    paidAmount: Number.isFinite(paid) ? paid : 0,
  };
}

// ─── Per-person view ────────────────────────────────────────────────────────

export const PERSON_VIEW_PERIODS = [7, 30, 90] as const;
export type PersonViewPeriod = (typeof PERSON_VIEW_PERIODS)[number];

export type PersonWork = {
  userId: string;
  displayName: string;
  role: OrgRole;
  openCases: number;
  leadsTaken: number;
  followUpsDone: number;
  followUpsOverdue: number;
  placements: number;
};

function count(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

export function mapPersonWork(row: Record<string, unknown>): PersonWork | null {
  if (typeof row.user_id !== 'string') return null;
  return {
    userId: row.user_id.toLowerCase(),
    displayName: typeof row.display_name === 'string' && row.display_name ? row.display_name : 'Member',
    role: parseRole(row.role),
    openCases: count(row.open_cases),
    leadsTaken: count(row.leads_taken),
    followUpsDone: count(row.follow_ups_done),
    followUpsOverdue: count(row.follow_ups_overdue),
    placements: count(row.placements),
  };
}

export function personWorkLine(work: PersonWork): string {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    plural(work.openCases, 'open case', 'open cases'),
    plural(work.leadsTaken, 'lead taken', 'leads taken'),
    plural(work.followUpsDone, 'follow-up done', 'follow-ups done'),
    `${work.followUpsOverdue} overdue`,
    plural(work.placements, 'placement', 'placements'),
  ].join(' · ');
}
