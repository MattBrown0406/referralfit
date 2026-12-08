// Referral partners on a case (docs/CASE_REFERRALS.md).
//
// The case file's "Referral partners" card lists every referral linked to
// the case (referrals.case_id) and attaches new ones by hand: "Referred by
// this partner" (inbound) or "Referred to this partner" (outbound). This file
// is the plain logic behind it. No React, no server: the writes are
// attach_case_referral / remove_case_referral (migration 20261208150000) and
// the ordinary referral update.

import type { Partner, Referral, ReferralDirection } from '../data';
import { matchLabelFromCaseTitle } from './case-hub';
import { labelCarriesCaseName } from './identifying-text';

/** The source a "Referred by" partner gives a case that has none. Must match the migration. */
export const PROFESSIONAL_REFERRAL_SOURCE = 'Professional referral';
/** A case with no lead source chosen. */
export const UNSPECIFIED_SOURCE = 'Unspecified';

/** The outcomes offered on the case sheet (the same four as logging a referral by hand). */
export const CASE_REFERRAL_OUTCOMES: Referral['outcome'][] = ['Introduced', 'Consulted', 'Placed', 'Pending'];

/** "Referred by" (inbound) or "Referred to" (outbound): the row's and the timeline's wording. */
export function caseReferralDirectionLabel(direction: ReferralDirection): 'Referred by' | 'Referred to' {
  return direction === 'Inbound' ? 'Referred by' : 'Referred to';
}

/** The two choices on the sheet. */
export function caseReferralChoiceLabel(direction: ReferralDirection): string {
  return direction === 'Inbound' ? 'Referred by this partner' : 'Referred to this partner';
}

/** The line under each choice. */
export function caseReferralChoiceHint(direction: ReferralDirection): string {
  return direction === 'Inbound'
    ? 'They sent this family to you.'
    : 'You sent this family to them.';
}

/**
 * The outcome a new link starts with. "Referred to" starts Pending: nothing
 * is known yet about the family at the partner. "Referred by" starts
 * Introduced: the family has already reached you (the Referrals screen's own
 * form starts an inbound referral there too). The member can change either.
 */
export function defaultCaseReferralOutcome(direction: ReferralDirection): Referral['outcome'] {
  return direction === 'Inbound' ? 'Introduced' : 'Pending';
}

/** How a partner is named on the card and the timeline: its organization, else the contact's name. Matches the migration. */
export function partnerLabel(partner: Pick<Partner, 'organization' | 'name'> | null | undefined): string {
  if (!partner) return 'A partner no longer in your network';
  return (partner.organization || '').trim() || (partner.name || '').trim();
}

/** The timeline entry written when a partner is attached. Matches the migration's wording. */
export function caseReferralEventBody(direction: ReferralDirection, partnerName: string, sourceSet: boolean): string {
  return `${caseReferralDirectionLabel(direction)} ${partnerName}${sourceSet ? ' (lead source set to Professional referral)' : ''}`;
}

/** The timeline entry written when a link is removed. Matches the migration's wording. */
export function caseReferralRemovedBody(direction: ReferralDirection, partnerName: string): string {
  return `Removed: ${caseReferralDirectionLabel(direction)} ${partnerName}`;
}

export type LeadSourceFields = { leadSource: string; leadSourceDetail: string };

/**
 * What a "Referred by" partner does to the case's attribution: a case whose
 * lead source is still Unspecified becomes a Professional referral, with the
 * partner's name as the source detail when no detail was typed. A source
 * someone chose is never changed. null: nothing changes. The server applies
 * the same rule in the same transaction as the referral; this is the
 * screen's copy until the next refresh.
 */
export function leadSourceAfterReferredBy(current: LeadSourceFields, partnerName: string): LeadSourceFields | null {
  const source = (current.leadSource || '').trim() || UNSPECIFIED_SOURCE;
  if (source !== UNSPECIFIED_SOURCE) return null;
  const detail = current.leadSourceDetail || '';
  const name = partnerName.trim().slice(0, 200);
  return {
    leadSource: PROFESSIONAL_REFERRAL_SOURCE,
    leadSourceDetail: detail.trim() || !name ? detail : name,
  };
}

/**
 * The de-identified client label a case's referral is saved with. The same
 * label a packet or Assign & refer uses for this case: its saved match's
 * label. With no match, or a match label that still carries a name from the
 * case, the initials a match starts with (matchLabelFromCaseTitle). Never
 * the case's title, which often names the family.
 */
export function caseReferralClientLabel(caseTitle: string, matchLabel: string | null | undefined, caseNames: readonly string[] = []): string {
  const fromMatch = (matchLabel || '').trim();
  const names = [caseTitle, ...caseNames].filter((name) => name && name.trim());
  if (fromMatch && !labelCarriesCaseName(fromMatch, names)) return fromMatch.slice(0, 120);
  return matchLabelFromCaseTitle(caseTitle) || 'Client';
}

/** The referrals linked to a case, newest first. */
export function caseReferralsFor(referrals: readonly Referral[], caseId: string): Referral[] {
  return referrals
    .filter((referral) => referral.caseId === caseId)
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

export type CaseReferralFollowUpRef = { referralId?: string };

/**
 * Why a link cannot be changed or removed from the card, in plain words; null
 * when it was attached by hand and may be edited and removed. It is part of
 * the placement record when:
 *   - it has an admit answer: a program's discharge plan and handoff may
 *     hang on it (discharge_placements), so removing or re-pointing it would
 *     lose them;
 *   - it was sent with a packet or assigned from a match;
 *   - any follow-up names it, done or open (a check-in, a consult): the
 *     open ones are in `followUps`, the rest are flagged on the referral
 *     itself by the snapshot (hasFollowUps).
 * The server refuses the same removals (remove_case_referral) and, from
 * 1.7's second audit round, edits to a referral with discharge rows or an
 * admit answer; anything it refuses comes back as an ordinary error.
 * Placed alone does not lock (audit round 3, B-5): a mistaken Placed can be
 * corrected, and the server refuses only when a program sent discharge
 * details for it ("A program sent discharge details ..."), shown as the
 * error. Removing one the program sees is caseReferralRemoveLock's.
 */
export function caseReferralLock(referral: Referral, followUps: readonly CaseReferralFollowUpRef[]): string | null {
  if (referral.admitted === true || referral.admitted === false) {
    return 'It has an admit answer, so it stays on this case as it is: a program\'s discharge plan may be tied to it. The admit answer is recorded from Today. You can still add a note.';
  }
  if (referral.matchProfileId || referral.packetSentAt) {
    return 'Sent with a packet or assigned from a match, so it stays on this case as it is. You can still add a note.';
  }
  if (referral.hasFollowUps || followUps.some((item) => item.referralId === referral.id)) {
    return 'A follow-up or check-in is tied to it, so it stays on this case as it is. You can still add a note.';
  }
  return null;
}

/**
 * Why a link cannot be removed from the case; null when it can. The edit
 * locks (caseReferralLock), plus an outbound Placed referral to a partner
 * linked to a Directory listing: the program sees it as its client, and the
 * server refuses the removal (remove_case_referral, HINT placed). Changing
 * its outcome first, when it was not a placement, frees it.
 */
export function caseReferralRemoveLock(
  referral: Referral,
  followUps: readonly CaseReferralFollowUpRef[],
  partner: Pick<Partner, 'globalPartnerId'> | null | undefined,
): string | null {
  const lock = caseReferralLock(referral, followUps);
  if (lock) return lock;
  if (referral.direction === 'Outbound' && referral.outcome === 'Placed' && partner?.globalPartnerId) {
    return 'The program sees this placement in ReferralFit, so it stays on this case. Change its outcome first if it was not a placement.';
  }
  return null;
}

/**
 * Why "Referred by" cannot be switched to "Referred to" on an unlocked link;
 * null when it can. A partner who referred the family to the practice stays
 * a referral in: rows logged when a program referred the family through
 * ReferralFit look like this too, and turning one into an outbound
 * placement would send its label to that program. The server refuses the
 * same change. A referral out can still be switched to a referral in.
 */
export function caseReferralDirectionLock(referral: Pick<Referral, 'direction'>): string | null {
  return referral.direction === 'Inbound'
    ? 'Stays "Referred by". If you also referred the family to this partner, add that as its own referral partner.'
    : null;
}

/** A YYYY-MM-DD day that exists. */
function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** null when the referral date is fine; otherwise what to fix. `today` is the device's YYYY-MM-DD. */
export function caseReferralDateProblem(value: string, today: string): string | null {
  const day = value.trim();
  if (!isDay(day)) return 'Enter the date as YYYY-MM-DD (for example 2026-12-08).';
  if (day > today) return 'The referral date cannot be in the future.';
  if (day < '2000-01-01') return 'Check the year of the referral date.';
  return null;
}

/** Partners matching what was typed in the sheet's search box (organization, contact, city), favorites first, then by name. */
export function partnersForPick<T extends Pick<Partner, 'id' | 'organization' | 'name' | 'city' | 'favorite'>>(partners: readonly T[], query: string, selectedId = ''): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (partner: T) => {
    if (!words.length) return true;
    const text = `${partner.organization} ${partner.name} ${partner.city}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };
  return partners
    .filter((partner) => partner.id === selectedId || hit(partner))
    .sort((a, b) => Number(b.id === selectedId) - Number(a.id === selectedId)
      || Number(Boolean(b.favorite)) - Number(Boolean(a.favorite))
      || partnerLabel(a).localeCompare(partnerLabel(b)));
}

/** The local partner counts after a link is added (+1) or removed (-1), the way the Referrals screen shows them. */
export function partnerCountsAfter<T extends { id: string; inbound: number; outbound: number }>(partners: readonly T[], partnerId: string, direction: ReferralDirection, change: 1 | -1): T[] {
  return partners.map((partner) => partner.id === partnerId
    ? {
        ...partner,
        inbound: Math.max(0, partner.inbound + (direction === 'Inbound' ? change : 0)),
        outbound: Math.max(0, partner.outbound + (direction === 'Outbound' ? change : 0)),
      }
    : partner);
}
