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

// The member's own role in a loaded member list. Before the list loads (or
// when it could not be read) a member is treated as the owner of a solo
// workspace: what a member may see is decided by the server, and a solo
// owner offline still sees their own payments from the saved copy.
export function myRoleIn(members: { userId: string; role: OrgRole }[], userId: string): OrgRole {
  if (!members.length) return 'owner';
  const me = members.find((member) => member.userId === userId.toLowerCase());
  return me ? me.role : 'member';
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
