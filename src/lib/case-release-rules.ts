// Releases of information on a case: pure rules for case-releases.ts and the
// case file's Releases section (no imports, so scripts/case-release-test.mjs
// runs them in plain node). Migration 20261208120000_case_releases.sql,
// docs/RELEASES.md.
//
// ReferralFit keeps track of releases. The signed document is the legal
// record: nothing here says a release is valid or compliant.

export type ReleaseStatus = 'not_yet' | 'active' | 'expiring' | 'expired' | 'revoked';
export type ReleaseRecipientKind = 'partner' | 'listing' | 'practice' | 'other';
export type ReleaseSignedHow = 'paper' | 'e_signature';
export const PROGRAM_USES = { clinical: 'Clinical evaluation', insurance: 'Insurance verification', both: 'Both purposes' } as const;
export type ProgramUse = keyof typeof PROGRAM_USES;
export function permittedUse(allowed: unknown, requested: ProgramUse) {
  return allowed === 'both' || allowed === requested;
}
export type ReleaseScopeKey = 'attendance' | 'progress' | 'assessment' | 'treatment_plan' | 'discharge';

/** The checkboxes, in the order shown. "Other" is a text field beside them. */
export const RELEASE_SCOPES: { key: ReleaseScopeKey; label: string }[] = [
  { key: 'attendance', label: 'Attendance and participation' },
  { key: 'progress', label: 'Progress' },
  { key: 'assessment', label: 'Assessment and diagnosis' },
  { key: 'treatment_plan', label: 'Treatment plan and recommendations' },
  { key: 'discharge', label: 'Discharge and aftercare plan' },
];

/** Days before the expiry that a release reads "Expires soon" (the server's case_release_status). */
export const EXPIRING_WITHIN_DAYS = 30;
/** Days before the expiry that the reminder follow-up is due (case_release_sync_reminder). */
export const REMINDER_DAYS_BEFORE = 14;

export const RELEASE_DISCLAIMER = 'ReferralFit keeps track of releases. The signed document is the legal record.';
export const REDISCLOSURE_REMINDER =
  'If this covers substance use treatment records under 42 CFR Part 2, send the required redisclosure notice with anything you share.';

export type CaseRelease = {
  id: string;
  caseId: string;
  signerContactId: string | null;
  signerName: string;
  signerRelationship: string;
  clientSigned: boolean;
  recipientKind: ReleaseRecipientKind;
  recipientPartnerId: string | null;
  recipientListingId: string | null;
  recipientOrgId: string | null;
  recipientName: string;
  scopes: Record<ReleaseScopeKey, boolean>;
  shareOther: string;
  purpose: string;
  programUse?: ProgramUse;
  signedOn: string;
  expiresOn: string | null;
  expiresEvent: string;
  signedHow: ReleaseSignedHow;
  documentId: string | null;
  documentLabel: string;
  note: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeNote: string;
  reminderFollowUpId: string | null;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
};

/** The add/edit form. Dates are typed as YYYY-MM-DD. */
export type ReleaseForm = {
  id: string;
  /** A case contact, or '' for someone typed in. */
  signerContactId: string;
  signerName: string;
  signerRelationship: string;
  clientSigned: boolean;
  recipientKind: 'partner' | 'listing' | 'other';
  recipientPartnerId: string;
  recipientListingId: string;
  /** The name shown for a picked partner or listing; the typed name for other. */
  recipientName: string;
  scopes: Record<ReleaseScopeKey, boolean>;
  shareOther: string;
  purpose: string;
  programUse?: ProgramUse;
  signedOn: string;
  expiresOn: string;
  expiresEvent: string;
  signedHow: ReleaseSignedHow | '';
  documentId: string;
  note: string;
};

// A changed authorization must be checked against the signed copy again.
export function applyReleasePatch(form: ReleaseForm, patch: Partial<ReleaseForm>): ReleaseForm {
  const next = { ...form, ...patch };
  if ((Object.keys(patch) as (keyof ReleaseForm)[]).some(key =>
    key !== 'note' && key !== 'programUse' && form[key] !== next[key]
  )) next.programUse = undefined;
  return next;
}

export function isMissingReleaseSchema(error: unknown): boolean {
  const raw = (error as { code?: unknown } | null)?.code;
  const code = typeof raw === 'string' ? raw : undefined;
  return code === 'PGRST202' || code === 'PGRST205' || code === '42P01' || code === '42703' || code === '42883';
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day typed as YYYY-MM-DD. */
export function isDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** YYYY-MM-DD plus whole days (calendar arithmetic, no time zones). */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/** The member's own day as YYYY-MM-DD. */
export function localDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The server's day (UTC, as CURRENT_DATE reads it) as YYYY-MM-DD. Whether a
 * release is in force for sharing (case_releases_in_force) turns over at UTC
 * midnight, so the status the card shows is told by this day, not the
 * member's own (audit round 2, T-5).
 */
export function serverDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Same rule as the server's case_release_status: revoked, else expired after
 * its last day, else expiring when the last day is within 30 days (today
 * included), else active. A release that ends on an event only has no day to
 * pass and stays active. Signed on a later day than `today` (typed ahead, or
 * the server's day is behind the member's): not yet in force, as
 * case_releases_in_force reads it (signed_on <= current_date).
 */
export function releaseStatus(release: { revokedAt: string | null; expiresOn: string | null; signedOn?: string }, today: string): ReleaseStatus {
  if (release.revokedAt) return 'revoked';
  if (release.signedOn && isDay(release.signedOn) && release.signedOn > today) return 'not_yet';
  if (release.expiresOn) {
    if (release.expiresOn < today) return 'expired';
    if (release.expiresOn <= addDays(today, EXPIRING_WITHIN_DAYS)) return 'expiring';
  }
  return 'active';
}

/** Whole days from today to the expiry (0 = expires today). Null without a date. */
export function daysLeft(expiresOn: string | null, today: string): number | null {
  if (!expiresOn || !isDay(expiresOn) || !isDay(today)) return null;
  const [a, b] = [expiresOn, today].map((day) => {
    const [y, m, d] = day.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((a - b) / 86400000);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Mar 5, 2027", as the timeline and reminder titles write it. */
export function releaseDay(day: string): string {
  if (!isDay(day)) return day;
  const [y, m, d] = day.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/**
 * The status chip: label and tone. `today` is the server's day (serverDay):
 * the last day ends at UTC midnight, so it says so.
 */
export function statusChip(release: { revokedAt: string | null; expiresOn: string | null; signedOn?: string }, today: string): { label: string; tone: 'good' | 'warn' | 'off' } {
  const status = releaseStatus(release, today);
  if (status === 'revoked') return { label: 'Revoked', tone: 'off' };
  if (status === 'expired') return { label: 'Expired', tone: 'off' };
  if (status === 'not_yet') return { label: 'Not yet in force', tone: 'warn' };
  if (status === 'expiring') {
    const left = daysLeft(release.expiresOn, today);
    if (left === 0) return { label: 'Ends today (UTC)', tone: 'warn' };
    if (left === 1) return { label: 'Expires tomorrow', tone: 'warn' };
    return { label: `Expires in ${left} days`, tone: 'warn' };
  }
  return { label: 'Active', tone: 'good' };
}

/** "Through Mar 5, 2027", "Until discharge", or both. */
export function untilText(release: { expiresOn: string | null; expiresEvent: string }): string {
  const event = release.expiresEvent.trim();
  if (release.expiresOn && event) return `Through ${releaseDay(release.expiresOn)} or ${event}, whichever is first`;
  if (release.expiresOn) return `Through ${releaseDay(release.expiresOn)}`;
  return event ? `Until ${event}` : '';
}

/** What may be shared, as one line. */
export function scopeText(release: { scopes: Record<ReleaseScopeKey, boolean>; shareOther: string }): string {
  const parts = RELEASE_SCOPES.filter((scope) => release.scopes[scope.key]).map((scope) => scope.label);
  const other = release.shareOther.trim();
  if (other) parts.push(other);
  return parts.join(' · ');
}

/** "Jordan (client)", "Maria (mother)", "Maria". */
export function signerText(release: { signerName: string; signerRelationship: string; clientSigned: boolean }): string {
  if (release.clientSigned) return `${release.signerName} (client)`;
  const relationship = release.signerRelationship.trim();
  return relationship ? `${release.signerName} (${relationship})` : release.signerName;
}

export function signedHowLabel(how: ReleaseSignedHow): string {
  return how === 'e_signature' ? 'E-signature' : 'Signed on paper';
}

/**
 * The 42 CFR Part 2 redisclosure reminder goes on a client-signed release
 * that is still in force: that is when the client's treatment information may
 * go out under it.
 */
export function showsRedisclosureReminder(release: CaseRelease, today: string): boolean {
  const status = releaseStatus(release, today);
  return release.clientSigned && (status === 'active' || status === 'expiring');
}

/** Relationships that mean the contact is the client (the person the case is about). */
export function contactIsClient(relationship: string): boolean {
  return ['self', 'client', 'subject', 'patient', 'loved one'].includes(relationship.trim().toLowerCase());
}

/** In force first (soonest expiry first), then expired, then revoked; newest signed first within each. */
export function sortReleases(releases: CaseRelease[], today: string): CaseRelease[] {
  const rank: Record<ReleaseStatus, number> = { expiring: 0, active: 0, not_yet: 0, expired: 1, revoked: 2 };
  return releases.slice().sort((a, b) => {
    const byStatus = rank[releaseStatus(a, today)] - rank[releaseStatus(b, today)];
    if (byStatus) return byStatus;
    if (releaseStatus(a, today) !== 'revoked' && releaseStatus(a, today) !== 'expired') {
      const ax = a.expiresOn || '9999-12-31';
      const bx = b.expiresOn || '9999-12-31';
      if (ax !== bx) return ax.localeCompare(bx);
    }
    return b.signedOn.localeCompare(a.signedOn) || b.createdAt.localeCompare(a.createdAt);
  });
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
function idOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}
function dayOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value.slice(0, 10) : null;
}

export function releaseFromRow(row: Record<string, unknown>): CaseRelease {
  const kind = text(row.recipient_kind);
  return {
    id: text(row.id),
    caseId: text(row.case_id),
    signerContactId: idOrNull(row.signer_contact_id),
    signerName: text(row.signer_name),
    signerRelationship: text(row.signer_relationship),
    clientSigned: row.client_signed === true,
    recipientKind: (['partner', 'listing', 'practice', 'other'].includes(kind) ? kind : 'other') as ReleaseRecipientKind,
    recipientPartnerId: idOrNull(row.recipient_partner_id),
    recipientListingId: idOrNull(row.recipient_listing_id),
    recipientOrgId: idOrNull(row.recipient_org_id),
    recipientName: text(row.recipient_name),
    scopes: {
      attendance: row.share_attendance === true,
      progress: row.share_progress === true,
      assessment: row.share_assessment === true,
      treatment_plan: row.share_treatment_plan === true,
      discharge: row.share_discharge === true,
    },
    shareOther: text(row.share_other),
    purpose: text(row.purpose),
    programUse: row.program_use === 'insurance' || row.program_use === 'clinical' || row.program_use === 'both' ? row.program_use : undefined,
    signedOn: dayOrNull(row.signed_on) || '',
    expiresOn: dayOrNull(row.expires_on),
    expiresEvent: text(row.expires_event),
    signedHow: row.signed_how === 'e_signature' ? 'e_signature' : 'paper',
    documentId: idOrNull(row.document_id),
    documentLabel: text(row.document_label),
    note: text(row.note),
    revokedAt: idOrNull(row.revoked_at),
    revokedBy: idOrNull(row.revoked_by),
    revokeNote: text(row.revoke_note),
    reminderFollowUpId: idOrNull(row.reminder_follow_up_id),
    createdAt: text(row.created_at),
    createdBy: idOrNull(row.created_by),
    updatedAt: text(row.updated_at),
  };
}

export function releasesFromRows(data: unknown): CaseRelease[] {
  if (!Array.isArray(data)) return [];
  return data
    .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && typeof (row as { id?: unknown }).id === 'string')
    .map(releaseFromRow);
}

const NO_SCOPES: Record<ReleaseScopeKey, boolean> = { attendance: false, progress: false, assessment: false, treatment_plan: false, discharge: false };

export function emptyReleaseForm(id: string, today: string): ReleaseForm {
  return {
    id,
    signerContactId: '',
    signerName: '',
    signerRelationship: '',
    clientSigned: false,
    recipientKind: 'partner',
    recipientPartnerId: '',
    recipientListingId: '',
    recipientName: '',
    scopes: { ...NO_SCOPES },
    shareOther: '',
    purpose: '',
    signedOn: today,
    expiresOn: '',
    expiresEvent: '',
    signedHow: '',
    documentId: '',
    note: '',
  };
}

/**
 * Edit is offered on a release that is not revoked and not expired: an
 * expired release is renewed with a new signed release, never by moving its
 * date (audit round 2, T-4; the server refuses that too). `today` is the
 * server's day (serverDay).
 */
export function canEditRelease(release: { revokedAt: string | null; expiresOn: string | null; signedOn?: string }, today: string): boolean {
  const status = releaseStatus(release, today);
  return status !== 'revoked' && status !== 'expired';
}

/** The form for editing a saved release. */
export function formFromRelease(release: CaseRelease): ReleaseForm {
  // Editing never changes who the release names (audit round 2, T-1). A
  // practice is picked as its Directory listing. A partner release whose
  // partner is gone (deleted, or a merge that left it unset) but whose
  // listing is known stays that listing, not "someone else" (which would
  // pause a team practice). With neither, it can only be named.
  const kind: ReleaseForm['recipientKind'] = release.recipientKind === 'partner' && release.recipientPartnerId ? 'partner'
    : (release.recipientKind === 'listing' || release.recipientKind === 'practice' || release.recipientKind === 'partner') && release.recipientListingId ? 'listing'
    : 'other';
  return {
    id: release.id,
    signerContactId: release.signerContactId || '',
    signerName: release.signerName,
    signerRelationship: release.signerRelationship,
    clientSigned: release.clientSigned,
    recipientKind: kind,
    recipientPartnerId: kind === 'partner' ? release.recipientPartnerId || '' : '',
    recipientListingId: kind === 'listing' ? release.recipientListingId || '' : '',
    recipientName: release.recipientName,
    scopes: { ...release.scopes },
    shareOther: release.shareOther,
    purpose: release.purpose,
    programUse: release.programUse,
    signedOn: release.signedOn,
    expiresOn: release.expiresOn || '',
    expiresEvent: release.expiresEvent,
    signedHow: release.signedHow,
    documentId: release.documentId || '',
    note: release.note,
  };
}

/**
 * The form as save_case_release's argument, or the first thing to fix (the
 * server checks the same and more: the contact, partner, listing and document
 * must belong to this case and workspace).
 */
export function validateReleaseForm(form: ReleaseForm, caseId: string, today: string): { payload: Record<string, unknown> } | { error: string } {
  const signerName = form.signerName.trim();
  if (!form.signerContactId && !signerName) return { error: 'Choose who signed the release.' };
  if (form.recipientKind === 'partner' && !form.recipientPartnerId) return { error: 'Choose who may receive the information.' };
  if (form.recipientKind === 'listing' && !form.recipientListingId) return { error: 'Choose who may receive the information.' };
  if (form.recipientKind === 'other' && !form.recipientName.trim()) return { error: 'Enter who may receive the information.' };
  const anyScope = RELEASE_SCOPES.some((scope) => form.scopes[scope.key]) || !!form.shareOther.trim();
  if (!anyScope) return { error: 'Check what may be shared.' };
  if (!form.purpose.trim()) return { error: 'Enter the purpose of the release.' };
  const signedOn = form.signedOn.trim();
  if (!isDay(signedOn)) return { error: 'Enter the date it was signed as YYYY-MM-DD.' };
  if (signedOn > addDays(today, 1)) return { error: 'The signed date cannot be in the future.' };
  const expiresOn = form.expiresOn.trim();
  const expiresEvent = form.expiresEvent.trim();
  if (expiresOn && !isDay(expiresOn)) return { error: 'Enter the expiration date as YYYY-MM-DD.' };
  if (!expiresOn && !expiresEvent) return { error: 'Enter when the release expires: a date, an event, or both.' };
  if (expiresOn && expiresOn < signedOn) return { error: 'The release cannot expire before it was signed.' };
  if (!form.signedHow) return { error: 'Choose how it was signed.' };
  return {
    payload: {
      id: form.id,
      case_id: caseId,
      signer_contact_id: form.signerContactId || null,
      signer_name: signerName,
      signer_relationship: form.signerRelationship.trim(),
      client_signed: form.clientSigned,
      recipient_kind: form.recipientKind,
      recipient_partner_id: form.recipientKind === 'partner' ? form.recipientPartnerId : null,
      recipient_listing_id: form.recipientKind === 'listing' ? form.recipientListingId : null,
      recipient_name: form.recipientName.trim(),
      share_attendance: form.scopes.attendance,
      share_progress: form.scopes.progress,
      share_assessment: form.scopes.assessment,
      program_use: form.clientSigned && form.scopes.assessment ? form.programUse ?? null : null,
      share_treatment_plan: form.scopes.treatment_plan,
      share_discharge: form.scopes.discharge,
      share_other: form.shareOther.trim(),
      purpose: form.purpose.trim(),
      signed_on: signedOn,
      expires_on: expiresOn || null,
      expires_event: expiresEvent,
      signed_how: form.signedHow,
      document_id: form.documentId || null,
      note: form.note.trim(),
    },
  };
}

/** A server refusal, in the words the section shows. */
export function releaseErrorMessage(error: unknown, fallback: string): string {
  const hint = (error as { hint?: unknown } | null)?.hint;
  if (hint === 'revoked') return 'This release was revoked and cannot be changed. Add a new release instead.';
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
}
