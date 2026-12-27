import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import type { Referral, ReferralDirection } from '../../data';
import { removeCaseReferral, type CaseEvent, type CaseRecord } from '../../lib/cases';
import {
  caseReferralClientLabel,
  caseReferralDateProblem,
  caseReferralDirectionLabel,
  caseReferralDirectionLock,
  caseReferralEventBody,
  caseReferralLock,
  caseReferralRemoveLock,
  caseReferralRemovedBody,
  defaultCaseReferralOutcome,
  leadSourceAfterReferredBy,
  partnerCountsAfter,
  partnerLabel,
} from '../../lib/case-referrals';
import { StoreError } from '../../lib/errors';
import { attachCaseReferral, flushWriteQueue, pendingWritesForReferral, updateCaseReferral } from '../../lib/store';
import { countUse } from '../../lib/usage';
import { makeEmptyPartnerForm } from '../helpers/forms';
import { localDateStamp } from '../helpers/dates';
import { makeId } from '../helpers/async';
import type { SessionStateModel, SnapshotSyncModel } from './session';
import type { NetworkStateModel } from './network';
import type { CaseStateModel, CaseFileModel } from './cases';
import type { DirectoryStateModel } from './directory';

// Referral partners on a case (docs/CASE_REFERRALS.md): the case file's card
// and its sheet ("Add a referral partner" / editing one link). The sheet is
// shown inside the case file's own native sheet (CaseDetailModal swaps its
// contents), like every other case form; so is the partner form opened from
// it with "New partner".
export type CaseReferralForm = {
  caseId: string;
  /** null: a new link. Otherwise the referral being edited. */
  referralId: string | null;
  partnerId: string;
  /** No default: the member picks "Referred by" or "Referred to". */
  direction: ReferralDirection | null;
  date: string;
  outcome: Referral['outcome'];
  /** The outcome was picked by hand, so choosing a direction keeps it. */
  outcomeChosen: boolean;
  note: string;
  search: string;
};

export function useCaseReferrals(
  sessionState: SessionStateModel,
  networkState: NetworkStateModel,
  caseState: CaseStateModel,
  directoryState: DirectoryStateModel,
  snapshotSync: SnapshotSyncModel,
  caseFile: CaseFileModel,
) {
  const { activeUserId } = sessionState;
  const {
    partners, setPartners, referrals, setReferrals, referralMatches, touches, followUps, scorecards, showAddPartner, setShowAddPartner,
    setEditingPartnerId,
  } = networkState;
  const { cases, setCases, setCaseEvents, caseContacts, activeCaseId } = caseState;
  const { setPartnerForm, partnerSavedHandlerRef } = directoryState;
  const { settleOptimisticWrite, mutationSlotAvailable } = snapshotSync;
  const { applyCaseEvent, readBackCaseAfterServerChange } = caseFile;
  const [caseReferralForm, setCaseReferralForm] = useState<CaseReferralForm | null>(null);
  // The partner form is up over the case file, opened from the sheet's "New
  // partner". App.tsx leaves its own partner sheet out meanwhile.
  const [caseReferralAddingPartner, setCaseReferralAddingPartner] = useState(false);
  useEffect(() => {
    if (!showAddPartner) setCaseReferralAddingPartner(false);
  }, [showAddPartner]);
  // The sheet belongs to the open case file: closing it, opening another or
  // a reset for another account (activeCaseId goes to null) closes the sheet
  // too, so it never saves to a case no longer on screen (audit round 3, C-4).
  useEffect(() => {
    setCaseReferralForm((current) => (current && current.caseId === activeCaseId ? current : null));
  }, [activeCaseId]);
  useEffect(() => {
    setCaseReferralForm(null);
    setCaseReferralAddingPartner(false);
  }, [activeUserId]);

  function openAddCaseReferral(record: CaseRecord, program?: { listing: string; program: string }) {
    const matches = program ? partners.filter(p => !p.isSample && p.globalPartnerId === program.listing) : [];
    const target = matches.length === 1 ? matches[0].id : '';
    setCaseReferralForm({
      caseId: record.id, referralId: null, partnerId: target, direction: program ? 'Outbound' : null, date: localDateStamp(),
      outcome: program ? defaultCaseReferralOutcome('Outbound') : 'Pending', outcomeChosen: false, note: '', search: target ? '' : program?.program ?? '',
    });
  }

  function openEditCaseReferral(record: CaseRecord, referral: Referral) {
    setCaseReferralForm({
      caseId: record.id, referralId: referral.id, partnerId: referral.partnerId, direction: referral.direction, date: referral.date,
      outcome: referral.outcome, outcomeChosen: true, note: referral.note, search: '',
    });
  }

  function closeCaseReferralForm() {
    setCaseReferralForm(null);
  }

  // A direction picked on a new link sets the outcome it starts with, until
  // an outcome is picked by hand.
  function chooseCaseReferralDirection(direction: ReferralDirection) {
    setCaseReferralForm((current) => current ? {
      ...current,
      direction,
      outcome: current.outcomeChosen ? current.outcome : defaultCaseReferralOutcome(direction),
    } : current);
  }

  // "New partner": the usual partner form, over the case file. Saving picks
  // the new partner on this sheet; closing it comes back here unchanged.
  function openNewPartnerForCaseReferral() {
    const caseId = caseReferralForm?.caseId;
    if (!caseId) return;
    setEditingPartnerId(null);
    setPartnerForm(makeEmptyPartnerForm());
    partnerSavedHandlerRef.current = (partner) => {
      setCaseReferralForm((current) => current && current.caseId === caseId ? { ...current, partnerId: partner.id, search: '' } : current);
    };
    setCaseReferralAddingPartner(true);
    setShowAddPartner(true);
  }

  function saveCaseReferral(record: CaseRecord) {
    const form = caseReferralForm;
    if (!form || form.caseId !== record.id) return;
    if (form.referralId) {
      saveCaseReferralEdit(record, form);
      return;
    }
    const partner = partners.find((item) => item.id === form.partnerId);
    if (!partner) {
      Alert.alert('Choose a partner', 'Pick the partner who referred this family, or the one you referred them to.');
      return;
    }
    const direction = form.direction;
    if (!direction) {
      Alert.alert('Referred by or referred to?', 'Choose whether this partner referred the family to you, or you referred the family to them.');
      return;
    }
    const dateProblem = caseReferralDateProblem(form.date, localDateStamp());
    if (dateProblem) {
      Alert.alert('Check the date', dateProblem);
      return;
    }
    if (!mutationSlotAvailable('The referral partner')) return;
    const match = referralMatches.find((item) => item.id === record.matchProfileId) || referralMatches.find((item) => item.caseId === record.id);
    const referral: Referral = {
      id: makeId('r'),
      partnerId: partner.id,
      direction,
      date: form.date.trim(),
      clientLabel: caseReferralClientLabel(record.title, match?.clientLabel, caseContacts.map((contact) => contact.name)),
      outcome: form.outcome,
      note: form.note.trim(),
      caseId: record.id,
    };
    const name = partnerLabel(partner);
    const sourceChange = direction === 'Inbound' ? leadSourceAfterReferredBy(record, name) : null;
    const occurredAt = new Date().toISOString();
    const event: CaseEvent = {
      id: makeId('e'),
      caseId: record.id,
      kind: 'referral',
      body: caseReferralEventBody(direction, name, Boolean(sourceChange)),
      referralId: referral.id,
      occurredAt,
    };
    const nextReferrals = [referral, ...referrals];
    const nextPartners = partnerCountsAfter(partners, partner.id, direction, 1);
    setReferrals(nextReferrals);
    setPartners(nextPartners);
    // The Business dashboard counts the case under its lead source.
    const nextCases = sourceChange ? cases.map((item) => item.id === record.id ? { ...item, ...sourceChange } : item) : undefined;
    if (nextCases) setCases(nextCases);
    applyCaseEvent(event);
    setCaseReferralForm(null);
    void settleOptimisticWrite(
      () => attachCaseReferral(referral, event, activeUserId),
      { partners: nextPartners, referrals: nextReferrals, referralMatches, touches, followUps, scorecards },
      { partners, referrals, referralMatches, touches, followUps, scorecards },
      () => {
        setReferrals((current) => current.filter((item) => item.id !== referral.id));
        setPartners((current) => partnerCountsAfter(current, partner.id, direction, -1));
        if (sourceChange) {
          setCases((current) => current.map((item) => item.id === record.id
            ? { ...item, leadSource: record.leadSource, leadSourceDetail: record.leadSourceDetail }
            : item));
        }
        setCaseEvents((current) => current.filter((item) => item.id !== event.id));
        // What was typed comes back, unless another form is up by now.
        setCaseReferralForm((current) => current ?? form);
      },
      'The referral partner',
      nextCases,
      nextCases ? cases : undefined,
    ).then((saved) => {
      if (saved) countUse('referral_logged');
    });
  }

  function saveCaseReferralEdit(record: CaseRecord, form: CaseReferralForm) {
    const existing = referrals.find((item) => item.id === form.referralId);
    if (!existing || existing.caseId !== record.id) {
      setCaseReferralForm(null);
      Alert.alert('Not on this case anymore', 'This referral was removed or moved. Pull to refresh.');
      return;
    }
    const locked = caseReferralLock(existing, followUps) !== null;
    const note = form.note.trim();
    let updated: Referral;
    if (locked) {
      updated = { ...existing, note };
    } else {
      if (!form.direction) return;
      const dateProblem = caseReferralDateProblem(form.date, localDateStamp());
      if (dateProblem) {
        Alert.alert('Check the date', dateProblem);
        return;
      }
      // "Referred by" stays (caseReferralDirectionLock); the server refuses the switch too.
      const direction = caseReferralDirectionLock(existing) ? existing.direction : form.direction;
      updated = { ...existing, direction, date: form.date.trim(), outcome: form.outcome, note };
    }
    if (updated.direction === existing.direction && updated.date === existing.date && updated.outcome === existing.outcome && updated.note === existing.note) {
      setCaseReferralForm(null);
      return;
    }
    if (!mutationSlotAvailable('The referral change')) return;
    const nextReferrals = referrals.map((item) => item.id === existing.id ? updated : item);
    const moved = updated.direction !== existing.direction;
    const nextPartners = moved
      ? partnerCountsAfter(partnerCountsAfter(partners, existing.partnerId, existing.direction, -1), existing.partnerId, updated.direction, 1)
      : partners;
    setReferrals(nextReferrals);
    if (moved) setPartners(nextPartners);
    setCaseReferralForm(null);
    void settleOptimisticWrite(
      () => updateCaseReferral(updated, activeUserId),
      { partners: nextPartners, referrals: nextReferrals, referralMatches, touches, followUps, scorecards },
      { partners, referrals, referralMatches, touches, followUps, scorecards },
      () => {
        setReferrals((current) => current.map((item) => item.id === existing.id ? existing : item));
        if (moved) {
          setPartners((current) => partnerCountsAfter(partnerCountsAfter(current, existing.partnerId, updated.direction, -1), existing.partnerId, existing.direction, 1));
        }
        setCaseReferralForm((current) => current ?? form);
      },
      'The referral change',
    );
  }

  // Remove asks first. It deletes the referral itself (from the Referrals
  // screen and the partner's counts too), so it is offered only for a link
  // attached by hand; a referral that is part of the placement record stays.
  async function confirmRemoveCaseReferral(record: CaseRecord, referral: Referral) {
    const lock = caseReferralRemoveLock(referral, followUps, partners.find((item) => item.id === referral.partnerId));
    if (lock) {
      Alert.alert('This referral stays', lock);
      return;
    }
    // A change to this referral still on the device would bring it back (a
    // queued attach is replayed after the removal: the server cannot tell it
    // from a new one) or be set aside (a queued edit). Send what is queued
    // first; if anything still names it, wait (audit round 2, R3).
    let unsent: boolean;
    try {
      await flushWriteQueue(activeUserId).catch(() => undefined);
      unsent = await pendingWritesForReferral(activeUserId, referral.id);
    } catch {
      unsent = true;
    }
    if (unsent) {
      Alert.alert('Still syncing', 'A change to this referral has not reached the server yet. Try again in a moment. If it was set aside, review it from the sync notice first.');
      return;
    }
    const name = partnerLabel(partners.find((item) => item.id === referral.partnerId));
    // A "Referred by" link may have set the case's lead source. Whether the
    // server puts it back depends on its version, so the copy only says to look.
    const sourceNote = referral.direction === 'Inbound' ? ' If this partner set the case\'s lead source, check it afterwards.' : '';
    Alert.alert(
      'Remove this referral?',
      `${caseReferralDirectionLabel(referral.direction)} ${name}. The referral is deleted from your referral history too (the Referrals screen and the partner's counts). The timeline keeps a note that it was removed.${sourceNote}`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: () => removeCaseReferralLink(record, referral, name) },
      ],
    );
  }

  function removeCaseReferralLink(record: CaseRecord, referral: Referral, name: string) {
    if (!mutationSlotAvailable('Removing the referral partner')) return;
    const event: CaseEvent = {
      id: makeId('e'),
      caseId: record.id,
      kind: 'referral',
      body: caseReferralRemovedBody(referral.direction, name),
      occurredAt: new Date().toISOString(),
    };
    const nextReferrals = referrals.filter((item) => item.id !== referral.id);
    const nextPartners = partnerCountsAfter(partners, referral.partnerId, referral.direction, -1);
    setReferrals(nextReferrals);
    setPartners(nextPartners);
    applyCaseEvent(event);
    setCaseReferralForm(null);
    void settleOptimisticWrite(
      async () => {
        const result = await removeCaseReferral(referral.id, record.id, event.id);
        if (result === 'missing') {
          throw new StoreError('It is not on the server yet (added while offline and not synced), or it was already removed. Pull to refresh, then try again if it is still listed.', false);
        }
      },
      { partners: nextPartners, referrals: nextReferrals, referralMatches, touches, followUps, scorecards },
      { partners, referrals, referralMatches, touches, followUps, scorecards },
      () => {
        setReferrals((current) => (current.some((item) => item.id === referral.id) ? current : [referral, ...current]));
        setPartners((current) => partnerCountsAfter(current, referral.partnerId, referral.direction, 1));
        setCaseEvents((current) => current.filter((item) => item.id !== event.id));
      },
      'Removing the referral partner',
    ).then((saved) => {
      // A Referred by link may have set the lead source, which the server
      // sets back; read the case and its timeline entry back (B-3).
      if (saved && referral.direction === 'Inbound') readBackCaseAfterServerChange(record.id);
    });
  }

  return {
    caseReferralForm, setCaseReferralForm, caseReferralAddingPartner, openAddCaseReferral, openEditCaseReferral, closeCaseReferralForm,
    chooseCaseReferralDirection, openNewPartnerForCaseReferral, saveCaseReferral, confirmRemoveCaseReferral,
  };
}

export type CaseReferralsModel = ReturnType<typeof useCaseReferrals>;
