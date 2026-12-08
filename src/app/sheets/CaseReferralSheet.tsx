import { KeyboardAvoidingView, Modal, Platform, SafeAreaView, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { shortDate, type ReferralDirection } from '../../data';
import type { CaseRecord } from '../../lib/cases';
import {
  CASE_REFERRAL_OUTCOMES,
  caseReferralChoiceHint,
  caseReferralChoiceLabel,
  caseReferralDirectionLabel,
  caseReferralDirectionLock,
  caseReferralLock,
  caseReferralRemoveLock,
  leadSourceAfterReferredBy,
  partnerLabel,
  partnersForPick,
} from '../../lib/case-referrals';
import SampleBadge from '../../lib/SampleBadge';
import { caseIsSample, partnerIsSample, partnersForMatch } from '../../lib/sample-data';
import { localDateStamp, localDayOf } from '../helpers/dates';
import { styles } from '../styles';
import { COLORS } from '../theme';
import { AppIcon } from '../components/AppIcon';
import { FormField } from '../components/FormField';
import { Pill } from '../components/Pill';
import { AddPartnerModal } from './AddPartnerModal';
import type { AppModel } from '../useAppModel';

// Partners listed before the search box is needed; the search reaches all.
const PARTNERS_SHOWN = 30;

// "Add a referral partner" and editing one link (docs/CASE_REFERRALS.md).
// Shown in place of the case file inside its own native sheet, like every
// case form; "New partner" shows the usual partner form the same way and
// comes back here with the new partner picked.
export function CaseReferralSheet(app: AppModel, record: CaseRecord) {
  const {
    caseReferralForm: form, setCaseReferralForm, caseReferralAddingPartner, showAddPartner, closeCaseReferralForm, chooseCaseReferralDirection,
    openNewPartnerForCaseReferral, saveCaseReferral, confirmRemoveCaseReferral, partners, referrals, followUps, sampleIdx,
  } = app;
  if (!form) return null;
  if (caseReferralAddingPartner && showAddPartner) return AddPartnerModal({ app });
  const sampleCase = caseIsSample(record, sampleIdx);
  // A sample case takes sample partners only, a real case real ones (the
  // database refuses a mix).
  const pickable = partnersForMatch(partners, sampleCase);
  const editing = form.referralId ? referrals.find((item) => item.id === form.referralId) ?? null : null;
  const lock = editing ? caseReferralLock(editing, followUps) : null;
  const directionLock = editing ? caseReferralDirectionLock(editing) : null;
  const partner = partners.find((item) => item.id === form.partnerId) ?? null;
  // Placed with a Directory program: the program sees it, so it is not removed (the server refuses too).
  const removeLock = editing && !lock ? caseReferralRemoveLock(editing, followUps, partner) : null;
  const shown = partnersForPick(pickable, form.search, form.partnerId);
  const today = localDateStamp();
  const opened = localDayOf(record.createdAt);
  const sourceNote = !editing && form.direction === 'Inbound' && partner && leadSourceAfterReferredBy(record, partnerLabel(partner))
    ? `The lead source is Unspecified, so it becomes Professional referral (${partnerLabel(partner)}).`
    : null;
  const update = (patch: Partial<NonNullable<typeof form>>) => setCaseReferralForm((current) => current ? { ...current, ...patch } : current);
  const title = editing ? `${caseReferralDirectionLabel(editing.direction)} ${partnerLabel(partner)}` : 'Add a referral partner';
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={closeCaseReferralForm}>
      <SafeAreaView style={styles.modalPage}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalHandle} />
          <View style={styles.modalHeader}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Back to case file" onPress={closeCaseReferralForm} style={styles.closeButton}><AppIcon name="arrow-back" size={21} /></TouchableOpacity>
            <Text style={styles.modalHeaderTitle} numberOfLines={1}>{editing ? 'Referral partner' : 'Add a referral partner'}</Text>
            <TouchableOpacity accessibilityRole="button" style={styles.modalHeaderAction} onPress={() => saveCaseReferral(record)}><Text style={styles.saveText}>Save</Text></TouchableOpacity>
          </View>
          {/* Its own scroll view (the key): it shares one native sheet with the case file. */}
          <ScrollView key="case-referral" contentContainerStyle={styles.formContent} keyboardShouldPersistTaps="handled">
            <Text style={styles.formIntro}>{editing ? title : `For ${record.title}. It is saved to your Referrals too, under the case's initials, never the family's name.`}</Text>

            {editing ? null : (
              <>
                <Text style={styles.fieldLabel}>PARTNER</Text>
                <View style={[styles.searchBox, { marginBottom: 10 }]}>
                  <AppIcon name="search" size={17} color={COLORS.gray} />
                  <TextInput
                    accessibilityLabel="Search your partners"
                    value={form.search}
                    onChangeText={(search) => update({ search })}
                    placeholder="Search your partners"
                    placeholderTextColor="#91A09B"
                    autoCorrect={false}
                    style={styles.searchInput}
                  />
                </View>
                <View accessibilityRole="radiogroup" accessibilityLabel="Partners">
                  {shown.slice(0, PARTNERS_SHOWN).map((item) => {
                    const selected = item.id === form.partnerId;
                    return (
                      <TouchableOpacity
                        key={item.id}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        accessibilityLabel={`Partner: ${partnerLabel(item)}`}
                        onPress={() => update({ partnerId: item.id })}
                        style={[styles.contactPickRow, selected && styles.attachCaseRowPicked]}
                      >
                        <AppIcon name={selected ? 'radio-button-on' : 'radio-button-off'} size={20} color={selected ? COLORS.forest : COLORS.gray} />
                        <View style={{ flex: 1 }}>
                          <Text numberOfLines={1} style={styles.contactPickName}>{partnerLabel(item)}</Text>
                          <Text numberOfLines={1} style={styles.contactPickMeta}>{[item.organization ? item.name : '', item.city && item.city !== '—' ? item.city : '', item.type].filter(Boolean).join(' · ')}</Text>
                          <SampleBadge sample={partnerIsSample(item, sampleIdx)} style={styles.sampleBadgeBelow} />
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                  {!shown.length ? (
                    <Text style={styles.attachCaseHint}>{pickable.length ? 'No partner matches that. Check the spelling, or add a new partner.' : 'No partners yet. Add the first one below.'}</Text>
                  ) : shown.length > PARTNERS_SHOWN ? (
                    <Text style={styles.attachCaseHint}>Showing {PARTNERS_SHOWN} of {shown.length}. Search to find the one you want.</Text>
                  ) : null}
                </View>
                {sampleCase ? null : (
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel="New partner: add one to your network, then pick it here" onPress={openNewPartnerForCaseReferral} style={[styles.sheetSecondaryButton, { marginBottom: 18 }]}>
                    <Text style={styles.sheetSecondaryButtonText}>New partner</Text>
                  </TouchableOpacity>
                )}
              </>
            )}

            {lock ? (
              <>
                <Text style={styles.fieldLabel}>REFERRAL</Text>
                <Text style={styles.touchLogTitle}>{caseReferralDirectionLabel(editing!.direction)} {partnerLabel(partner)}</Text>
                <Text style={[styles.touchLogNote, { marginBottom: 10 }]}>{shortDate(editing!.date)} · {editing!.outcome}</Text>
                <Text style={styles.privacyHint}>{lock}</Text>
              </>
            ) : (
              <>
                <Text style={styles.fieldLabel}>THIS PARTNER</Text>
                {directionLock ? (
                  <>
                    <Text style={styles.contactPickName}>{caseReferralChoiceLabel(editing!.direction)}</Text>
                    <Text style={[styles.attachCaseHint, { marginBottom: 6 }]}>{directionLock}</Text>
                  </>
                ) : (
                <View accessibilityRole="radiogroup" accessibilityLabel="Referred by or referred to">
                  {(['Inbound', 'Outbound'] as ReferralDirection[]).map((direction) => {
                    const selected = form.direction === direction;
                    return (
                      <TouchableOpacity
                        key={direction}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        accessibilityLabel={`${caseReferralChoiceLabel(direction)}. ${caseReferralChoiceHint(direction)}`}
                        onPress={() => chooseCaseReferralDirection(direction)}
                        style={[styles.contactPickRow, selected && styles.attachCaseRowPicked]}
                      >
                        <AppIcon name={selected ? 'radio-button-on' : 'radio-button-off'} size={20} color={selected ? COLORS.forest : COLORS.gray} />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.contactPickName}>{caseReferralChoiceLabel(direction)}</Text>
                          <Text style={styles.contactPickMeta}>{caseReferralChoiceHint(direction)}</Text>
                        </View>
                        <AppIcon name={direction === 'Inbound' ? 'arrow-down' : 'arrow-up'} size={16} color={selected ? COLORS.forest : COLORS.gray} />
                      </TouchableOpacity>
                    );
                  })}
                </View>
                )}
                {sourceNote ? <Text style={styles.attachCaseHint}>{sourceNote}</Text> : null}

                <View style={{ height: 12 }} />
                <FormField label="DATE" value={form.date} onChangeText={(date) => update({ date })} placeholder="YYYY-MM-DD" />
                <View style={[styles.wrapPills, { marginTop: -8, marginBottom: 16 }]}>
                  <Pill label="Today" active={form.date === today} onPress={() => update({ date: today })} />
                  {opened && opened !== today ? <Pill label={`Case opened (${shortDate(opened)})`} active={form.date === opened} onPress={() => update({ date: opened })} /> : null}
                </View>

                <Text style={styles.fieldLabel}>OUTCOME</Text>
                <View style={[styles.wrapPills, { marginBottom: 16 }]}>
                  {CASE_REFERRAL_OUTCOMES.map((outcome) => (
                    <Pill key={outcome} label={outcome} active={form.outcome === outcome} onPress={() => update({ outcome, outcomeChosen: true })} />
                  ))}
                </View>
              </>
            )}

            <FormField label="NOTE (OPTIONAL)" value={form.note} onChangeText={(note) => update({ note })} placeholder="About the relationship, not the family's health" multiline />
            <Text style={styles.privacyHint}><AppIcon name="lock-closed" size={13} color={COLORS.gray} /> Keep it de-identified: no names, clinical details or protected health information.</Text>

            <TouchableOpacity accessibilityRole="button" style={styles.primaryButton} onPress={() => saveCaseReferral(record)}>
              <Text style={styles.primaryButtonText}>{editing ? 'Save changes' : 'Add referral partner'}</Text>
            </TouchableOpacity>
            {editing && !lock && removeLock ? <Text style={[styles.privacyHint, { marginTop: 12 }]}>{removeLock}</Text> : null}
            {editing && !lock && !removeLock ? (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={`Remove ${caseReferralDirectionLabel(editing.direction)} ${partnerLabel(partner)} from this case`}
                onPress={() => confirmRemoveCaseReferral(record, editing)}
                style={styles.sheetSecondaryButton}
              >
                <Text style={[styles.sheetSecondaryButtonText, { color: COLORS.coral }]}>Remove from this case</Text>
              </TouchableOpacity>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}
