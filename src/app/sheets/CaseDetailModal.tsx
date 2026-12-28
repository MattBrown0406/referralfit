import { InterventionDesk } from '../components/InterventionDesk';
import { FamilyStarter } from '../components/FamilyStarter';
import { CaseNextActions } from '../components/CaseNextActions';
import { ProgramUpdates } from '../../lib/planner/kipu';
import { Documentation } from '../../lib/planner/documentation';
import { CasePlan } from '../../lib/planner/care';
import { effectiveDue, stepOrder } from '../../lib/referral-work';
import { Alert, KeyboardAvoidingView, Modal, Platform, SafeAreaView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { formatMoney, shortDate } from '../../data';
import { caseTarget, describeDue, OUTREACH_INTERVAL_HOURS, outreachTimeline } from '../../lib/outreach';
import { memberDisplayName } from '../../lib/org';
import { admitCheckTitle } from '../../lib/today';
import PracticeCasePanel from '../../lib/PracticeCasePanel';
import CaseIntegrationPanel from '../../lib/CaseIntegrationPanel';
import { planLabel, subscriberRelationshipLabel, vobStatusLabel } from '../../lib/insurance';
import { DEFAULT_STAY_DAYS } from '../../lib/family-cost';
import FamilyCostPanel from '../../lib/FamilyCostPanel';
import LevelOfCareCard from '../../lib/LevelOfCareCard';
import ProgramReferralCard from '../../lib/ProgramReferralCard';
import DischargeCard from '../../lib/DischargeCard';
import { withoutCheckInsAfterHandoff } from '../../lib/discharge-rules';
import SampleBadge from '../../lib/SampleBadge';
import SampleGuardNotice, { blockedForSample } from '../../lib/SampleGuardNotice';
import { caseIsSample, partnersForMatch, sampleSendBlock } from '../../lib/sample-data';
import { CaseEventKind } from '../../lib/cases';
import { CASE_STATUS_COLORS, CASE_STATUSES, PAYMENT_STATUSES } from '../constants';
import { makeEmptyCaseContactForm } from '../helpers/forms';
import { relativeActivity, localDayOf } from '../helpers/dates';
import { makeId } from '../helpers/async';
import { styles } from '../styles';
import { COLORS } from '../theme';
import { AppIcon } from '../components/AppIcon';
import { RememberedScrollView } from '../components/RememberedScrollView';
import { caseEventIcon, documentIcon } from '../helpers/icons';
import { EditCaseModal } from './EditCaseModal';
import { CaseBusinessDetailsModal } from './CaseBusinessDetailsModal';
import { AddCasePaymentModal } from './AddCasePaymentModal';
import { CaseNextStepModal } from './CaseNextStepModal';
import { CaseContactModal } from './CaseContactModal';
import { QuickNoteModal } from './QuickNoteModal';
import { DocViewModal } from './DocViewModal';
import { CaseBenefitsModal } from './CaseBenefitsModal';
import { VobRequestModal } from './VobRequestModal';
import { VobAnswerModal } from './VobAnswerModal';
import { LevelOfCareModal } from './LevelOfCareModal';
import { FamilyAssessmentModal } from './FamilyAssessmentModal';
import { renderSavedCopyNotice } from '../screens/chrome';
import { OutreachSheetView } from './OutreachSheetView';
import { CasePlacementSection } from './CasePlacementSection';
import { CaseReleasesSection } from './CaseReleasesSection';
import { CaseTeamSection, CaseTimelineWithTeam } from './CaseTeamSection';
import { reloadCaseTeam } from '../../lib/case-team';
import { CaseReferralSheet } from './CaseReferralSheet';
import { CaseReferralPartnersCard } from './CaseReferralPartnersCard';
import type { AppModel } from '../useAppModel';

// ─── Case file modals ────────────────────────────────────────────────────

// The file itself: header (status + payment), the placement work (Find
// programs, the saved match, program answers, referrals), contacts with
// one-tap actions, the timeline, and documents.
export function CaseDetailModal({ app }: { app: AppModel }) {
  const {
    partners, referralMatches, followUps, handoffReferralIds, setHandoffReferralIds, pendingCaseFieldsRef, caseFileScrollRef, outreach, caseContacts, caseEvents, caseDocuments,
    benefitsByCase, vobsByCase, benefitsLoadedFor, benefitsForm, vobForm, vobAnswerForm, costDaysByCase, setCostDaysByCase, benefitCostsAvailable,
    caseFileSource, caseContactForm, setCaseContactForm, caseEditForm, setCaseEditForm, caseBusinessForm, setCaseBusinessForm, casePaymentForm,
    setCasePaymentForm, timelineDraft, setTimelineDraft, timelineKind, setTimelineKind, quickNoteContact, docLabel, setDocLabel, docUploading,
    docView, caseNextStepCaseId, members, businessData, assessmentCaseId, setAssessmentCaseId, familyAssessmentCaseId, setFamilyAssessmentCaseId,
    setLevelOfCareSeed, activeUserId, refreshBusiness, refreshAfterServerChange, caseAssessments, activeCase,
    notePendingCaseField, flushPendingCaseFields, caseFieldResets, closeCase,
    openBenefitsEditor, openVobRequest, openVobAnswer, changeCaseStatus, selectCasePaymentStatus, removeCaseContact, openOutreachForCase,
    contactAction, addTimelineEntry, pickCaseDocument, viewCaseDocument, removeCaseDocument, findProgramsForCase, teamWorkspace, pickCaseAssignee,
    pickFollowUpAssignee, followUpAssigneeLabel, timelineMetaLine, openCaseNextStep, sampleIdx, partnerById, realPartners,
  } = app;
  const { canSeeMoney } = app;
  if (!activeCase) return null;
  // iOS cannot reliably present a second sibling React Native <Modal> while
  // the case pageSheet is already on screen. Keep one native modal mounted
  // and swap its contents for every case-specific editor/sheet.
  if (caseEditForm) return EditCaseModal({ app });
  if (caseBusinessForm) return CaseBusinessDetailsModal({ app });
  if (casePaymentForm && canSeeMoney) return AddCasePaymentModal({ app });
  if (caseNextStepCaseId === activeCase.id) return CaseNextStepModal(app, activeCase);
  if (caseContactForm) return CaseContactModal({ app });
  if (quickNoteContact) return QuickNoteModal({ app });
  if (docView) return DocViewModal({ app });
  if (benefitsForm) return CaseBenefitsModal(app, activeCase);
  if (vobForm) return VobRequestModal(app, activeCase);
  if (vobAnswerForm) return VobAnswerModal(app, activeCase);
  if (assessmentCaseId === activeCase.id) return LevelOfCareModal(app, activeCase);
  if (familyAssessmentCaseId === activeCase.id) return FamilyAssessmentModal(app, activeCase);
  if (app.caseReferralForm?.caseId === activeCase.id) return CaseReferralSheet(app, activeCase);
  const record = activeCase;
  // Sample workspace: a fictional case. It is marked, and nothing is sent or
  // kept for it (family assessment, files, contract and payment links).
  const sampleCase = caseIsSample(record, sampleIdx);
  const colors = CASE_STATUS_COLORS[record.status];
  // A placement's check-ins are not offered once the program sent the discharge (B-4).
  const linkedFollowUps = withoutCheckInsAfterHandoff(followUps, handoffReferralIds)
    .filter((item) => item.caseId === record.id && item.status === 'open')
    .sort(stepOrder);
  const pastOutreach = outreachTimeline(caseTarget(record), [], caseEvents, [], 3)
    .filter((entry): entry is Extract<typeof entry, { kind: 'past' }> => entry.kind === 'past');
  // A payment entry is money: never shown to a role that does not see it,
  // even from a case file saved on the device before a role change (audit C2).
  const timeline = caseEvents.filter((event) => canSeeMoney || event.kind !== 'payment').sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={closeCase}>
      <SafeAreaView style={styles.modalPage}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalHandle} />
          <View style={styles.modalHeader}>
            <TouchableOpacity accessibilityLabel="Close case file" onPress={closeCase} style={styles.closeButton}><AppIcon name="close" size={22} /></TouchableOpacity>
            <Text style={styles.modalHeaderTitle}>Case file</Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Edit case name and summary"
              style={styles.modalHeaderAction}
              onPress={() => {
                const typed = pendingCaseFieldsRef.current?.caseId === record.id ? pendingCaseFieldsRef.current.summary : undefined;
                flushPendingCaseFields();
                setCaseEditForm({ title: record.title, summary: typed ?? record.summary });
              }}
            >
              <Text style={styles.saveText}>Edit</Text>
            </TouchableOpacity>
          </View>
          {/* The forms opened from here (insurance plan, benefits check, a contact...) replace this sheet's contents, each with its own
              scroll view. This one remembers its place, so closing a form comes back to the card it was opened from. */}
          <RememberedScrollView key={`case-file:${record.id}`} memory={caseFileScrollRef} memoryKey={record.id} contentContainerStyle={styles.modalContent} keyboardShouldPersistTaps="handled">

            {/* Header: title, status picker chip, payment row, summary */}
            <View style={styles.profileHero}>
              <Text style={styles.profileOrg}>{record.title}</Text>
              <SampleBadge sample={sampleCase} style={styles.sampleBadgeCentered} />
              <View style={styles.profileMeta}>
                <TouchableOpacity
                  accessibilityLabel={`Status: ${record.status}. Tap to change.`}
                  onPress={() => Alert.alert('Case status', 'Every change is written to the timeline.', [...CASE_STATUSES.map((status): { text: string; onPress: () => void } => ({ text: status, onPress: () => changeCaseStatus(record, status) })), { text: 'Cancel', style: 'cancel' }])}
                  style={[styles.caseChip, styles.caseChipLarge, { backgroundColor: colors.bg }]}
                >
                  <Text style={[styles.caseChipText, styles.caseChipLargeText, { color: colors.fg }]}>{record.status}</Text>
                  <AppIcon name="chevron-down" size={12} color={colors.fg} />
                </TouchableOpacity>
                {teamWorkspace ? (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`Assigned to ${record.assignedTo ? memberDisplayName(members, record.assignedTo) : 'nobody'}. Tap to change.`}
                    onPress={() => pickCaseAssignee(record)}
                    style={[styles.caseChip, styles.caseChipLarge, { backgroundColor: COLORS.mintPale }]}
                  >
                    <AppIcon name="person-outline" size={12} color={COLORS.forest} />
                    <Text style={[styles.caseChipText, styles.caseChipLargeText, { color: COLORS.forest }]}>{record.assignedTo ? (record.assignedTo === activeUserId.toLowerCase() ? 'Yours' : memberDisplayName(members, record.assignedTo)) : 'Unassigned'}</Text>
                    <AppIcon name="chevron-down" size={12} color={COLORS.forest} />
                  </TouchableOpacity>
                ) : null}
              </View>
              <Text style={styles.profileName}>Opened {shortDate(localDayOf(record.createdAt))} · active {relativeActivity(record.updatedAt)}</Text>
            </View>
            {renderSavedCopyNotice(caseFileSource, 'case file')}

            {!sampleCase && !['closed', 'lost'].includes(record.status) && (
              <>
              <CaseNextActions key={activeUserId + ':' + record.id} app={app} record={record} />
              <InterventionDesk id={record.id} key={activeUserId+record.id} />
              </>
            )}

            {/* Referred by a treatment program: the practice's switch for sharing progress */}
            <ProgramReferralCard
              key={record.id}
              caseId={record.id}
              onLedgerChanged={refreshAfterServerChange}
            />

            <View style={styles.infoCard}>
              <View style={styles.caseSectionHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.infoTitle}>Follow-up schedule</Text>
                  <Text style={styles.caseSectionHint}>Scheduled here also appears on Today when it is due. Outreach schedules a check-in {OUTREACH_INTERVAL_HOURS} hours later.</Text>
                </View>
                <View style={styles.caseSectionActions}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`Draft a follow-up for ${record.title}`}
                    onPress={() => openOutreachForCase(record, 'case')}
                    style={styles.caseSectionAction}
                  >
                    <AppIcon name="sparkles" size={15} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>Follow up</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`Schedule a next step for ${record.title}`}
                    onPress={() => openCaseNextStep(record)}
                    style={styles.caseSectionAction}
                  >
                    <AppIcon name="calendar-outline" size={15} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>Schedule</Text>
                  </TouchableOpacity>
                </View>
              </View>
              {linkedFollowUps.length ? linkedFollowUps.map((followUp, index) => (
                <View key={followUp.id} style={[styles.caseNextStepRow,index===0 && {backgroundColor:COLORS.mintPale,borderRadius:12,padding:10}]}>
                  <View style={[styles.followUpIcon, { width: 30, height: 30 }]}><AppIcon name="arrow-forward-circle-outline" size={15} color={COLORS.coral} /></View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.touchLogTitle}>{admitCheckTitle(followUp.title, followUp.referralId && followUp.partnerId ? partnerById.get(followUp.partnerId)?.organization : undefined)}</Text>
                    <Text style={styles.touchLogNote}>Due {describeDue(effectiveDue(followUp), followUp.dueTime, new Date())}{followUp.waitingOn ? ` · Waiting on ${followUp.waitingOn}` : ''}</Text>
                  </View>
                  {teamWorkspace ? (
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Assigned to: ${followUpAssigneeLabel(followUp, record)}. Tap to change.`} onPress={() => pickFollowUpAssignee(followUp)} style={[styles.caseChip, { backgroundColor: COLORS.mintPale }]}>
                      <Text style={[styles.caseChipText, { color: COLORS.forest }]}>{followUpAssigneeLabel(followUp, record)}</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              )) : <Text style={styles.caseEmptyNote}>{record.status==='closed'||record.status==='lost'?'No outstanding actions.':'Choose Schedule to set a date or Follow up to contact the family.'}</Text>}
              {pastOutreach.length?<Text style={styles.caseSectionHint}>Recent contact</Text>:null}
              {pastOutreach.map((entry) => (
                <View key={entry.id} style={styles.caseNextStepRow}>
                  <View style={[styles.followUpIcon, { width: 30, height: 30 }]}><AppIcon name={entry.channel === 'call' ? 'call-outline' : entry.channel === 'text' ? 'chatbubble-outline' : 'mail-outline'} size={14} color={COLORS.forest} /></View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.touchLogTitle} numberOfLines={1}>{entry.label}</Text>
                    <Text style={styles.touchLogNote}>{relativeActivity(entry.at) || shortDate(localDayOf(entry.at))}</Text>
                  </View>
                </View>
              ))}
            </View>

            {/* Placement: Find programs, the saved match, program answers, referrals and packets — in one place */}
            {CasePlacementSection(app, record)}
            {!sampleCase && <ProgramUpdates key={'program:' + record.id} id={record.id} />}
            {!sampleCase && <Documentation key={'drafts:' + record.id} id={record.id} />}
            {!sampleCase && <CasePlan key={'care:' + record.id} id={record.id} />}
            {!sampleCase && <PracticeCasePanel key={`practice:${app.activeUserId}${record.id}${canSeeMoney ? ':money' : ''}`} caseId={record.id} canSeeMoney={canSeeMoney} program={app.partnerById.get(app.casePlacements.get(record.id)?.referral?.partnerId || app.casePlacements.get(record.id)?.match?.assignedPartnerId || '')?.organization || ''}/>}

            {/* Discharge and aftercare from the program the client was placed with (docs/DISCHARGE_HANDOFFS.md). Never for a sample case. */}
            {!sampleCase && (
              <DischargeCard
                key={'discharge:' + activeUserId + record.id}
                caseId={record.id}
                nameFor={(userId) => (userId && userId === activeUserId.toLowerCase() ? 'you' : memberDisplayName(members, userId))}
                onHandoffs={(referralIds) => setHandoffReferralIds((current) => (referralIds.every((id) => current.has(id)) ? current : new Set([...current, ...referralIds])))}
                onUnreceivedHandoff={refreshAfterServerChange}
              />
            )}

            {/* Releases of information: who may receive what, until when; revocation is one way (docs/RELEASES.md). Not kept for a sample case. */}
            {!sampleCase && (
              <CaseReleasesSection
                key={'releases:' + activeUserId + record.id}
                caseId={record.id}
                contacts={caseContacts}
                partners={realPartners.map((partner) => ({ id: partner.id, label: partner.organization || partner.name }))}
                documents={caseDocuments}
                onViewDocument={(documentId) => {
                  const document = caseDocuments.find((item) => item.id === documentId);
                  if (document) void viewCaseDocument(document);
                  else Alert.alert('Signed copy not here', 'The document is not on this case anymore. Pull to refresh.');
                }}
                onChanged={() => { refreshAfterServerChange(); reloadCaseTeam(record.id); }}
                nameFor={(userId) => (userId && userId === activeUserId.toLowerCase() ? 'you' : memberDisplayName(members, userId))}
              />
            )}

            {/* Case team: other practices on ReferralFit working this family, while the client's release covers it (docs/CASE_TEAMS.md). */}
            {!sampleCase && (
              <CaseTeamSection key={'case-team:' + activeUserId + record.id} caseId={record.id} contacts={caseContacts} onChanged={refreshAfterServerChange} />
            )}
            {/* Referral partners: who referred this family, and who they were referred to (docs/CASE_REFERRALS.md) */}
            {CaseReferralPartnersCard(app, record)}

            <View style={styles.infoCard}>
              <View style={styles.caseSectionHeader}>
                <Text style={styles.infoTitle}>Attribution</Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={() => {
                    const opened = { leadSource: record.leadSource, leadSourceDetail: record.leadSourceDetail, lostReason: record.lostReason };
                    setCaseBusinessForm({ ...opened, opened });
                  }}
                  style={styles.caseSectionAction}
                >
                  <AppIcon name="create-outline" size={14} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>Edit</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.businessDetailRow}>
                <View style={styles.businessDetailMetric}>
                  <Text style={styles.infoLabel}>LEAD SOURCE</Text>
                  <Text style={styles.businessDetailValue}>{record.leadSource || 'Unspecified'}</Text>
                </View>
                <View style={styles.businessDetailMetric}>
                  <Text style={styles.infoLabel}>SOURCE DETAIL</Text>
                  <Text style={styles.businessDetailValue}>{record.leadSourceDetail || '—'}</Text>
                </View>
              </View>
              {record.lostReason ? <Text style={styles.businessLostReason}>Lost reason: {record.lostReason}</Text> : null}
            </View>

            <View style={styles.infoCard}>
              <View style={styles.caseSectionHeader}>
                <Text style={styles.infoTitle}>{canSeeMoney ? 'Payments' : 'Fee quote'}</Text>
                {canSeeMoney ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Add another payment"
                  onPress={() => { flushPendingCaseFields(); setCasePaymentForm({ eventId: makeId('evt'), amount: '', note: '' }); }}
                  style={styles.caseSectionAction}
                >
                  <AppIcon name="add" size={15} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>Add payment</Text>
                </TouchableOpacity>
                ) : null}
              </View>
              <View style={styles.casePaymentRow}>
                {canSeeMoney ? (
                <View style={{ flex: 1 }}>
                  <Text style={styles.infoLabel}>Status</Text>
                  <TouchableOpacity
                    onPress={() => Alert.alert('Payment status', undefined, [...PAYMENT_STATUSES.map((status): { text: string; onPress: () => void } => ({ text: status, onPress: () => selectCasePaymentStatus(record, status) })), { text: 'Cancel', style: 'cancel' }])}
                    style={styles.casePaymentPicker}
                  >
                    <Text style={styles.casePaymentPickerText}>{record.paymentStatus}</Text>
                    <AppIcon name="chevron-down" size={14} color={COLORS.gray} />
                  </TouchableOpacity>
                </View>
                ) : null}
                <View style={{ flex: 1 }}>
                  <Text style={styles.infoLabel}>Quoted</Text>
                  <TextInput
                    key={`quoted-${record.quotedAmount ?? 'none'}-${caseFieldResets[`${record.id}:quoted`] ?? 0}`}
                    defaultValue={record.quotedAmount != null ? String(record.quotedAmount) : ''}
                    onChangeText={(text) => notePendingCaseField(record.id, 'quoted', text)}
                    onBlur={() => flushPendingCaseFields()}
                    onEndEditing={() => flushPendingCaseFields()}
                    keyboardType="number-pad"
                    placeholder="$0"
                    placeholderTextColor="#99A6A1"
                    style={styles.caseAmountInput}
                  />
                </View>
                {canSeeMoney ? (
                <View style={{ flex: 1 }}>
                  <Text style={styles.infoLabel}>Paid</Text>
                  <TextInput
                    key={`paid-${record.paidAmount}-${caseFieldResets[`${record.id}:paid`] ?? 0}`}
                    defaultValue={record.paidAmount ? String(record.paidAmount) : ''}
                    onChangeText={(text) => notePendingCaseField(record.id, 'paid', text)}
                    onBlur={() => flushPendingCaseFields()}
                    onEndEditing={() => flushPendingCaseFields()}
                    keyboardType="number-pad"
                    placeholder="$0"
                    placeholderTextColor="#99A6A1"
                    style={styles.caseAmountInput}
                  />
                </View>
                ) : null}
              </View>
              {canSeeMoney ? (
              <>
              <TouchableOpacity
                accessibilityRole="button"
                style={styles.caseAddPaymentButton}
                onPress={() => { flushPendingCaseFields(); setCasePaymentForm({ eventId: makeId('evt'), amount: '', note: '' }); }}
              >
                <AppIcon name="card" size={17} color={COLORS.white} />
                <Text style={styles.caseAddPaymentButtonText}>Record another payment</Text>
              </TouchableOpacity>
              <Text style={styles.casePaymentHint}>Enter a quote to mark the case quoted automatically. Use “Record another payment” for each coaching session or installment. Every change lands on the timeline.</Text>
              </>
              ) : (
                <Text style={styles.casePaymentHint}>The fee quoted to this family. Payments are kept by the owner and admins.</Text>
              )}
            </View>

            {/* Level of care: the current assessment, chosen level, and "Find programs" at it */}
            <LevelOfCareCard
              entry={caseAssessments.entryFor(record.id)}
              nameFor={(userId) => (userId && userId === activeUserId.toLowerCase() ? 'you' : memberDisplayName(members, userId))}
              onStart={() => { flushPendingCaseFields(); setLevelOfCareSeed(null); setAssessmentCaseId(record.id); }}
              onFindPlacement={(level) => void findProgramsForCase(record, level)}
            />

            {/* Family assessment: a private, branded intake link for the family (src/lib/FamilyAssessmentSheet.tsx) */}
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Family assessment: send the family a private intake link, or read their answers"
              onPress={() => {
                // No assessment link goes out for a sample case.
                if (blockedForSample('family_assessment', { case: record }, sampleIdx)) return;
                flushPendingCaseFields();
                setFamilyAssessmentCaseId(record.id);
              }}
              style={styles.infoCard}
            >
              <View style={styles.caseSectionHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.infoTitle}>Family assessment</Text>
                  <Text style={styles.caseSectionHint}>A private link for the family: a full intake in your practice’s name, with one consent to share with other ethical providers. Their answers come back here.</Text>
                </View>
                <AppIcon name="chevron-forward" size={16} color={COLORS.gray} />
              </View>
            </TouchableOpacity>

            {!sampleCase && !['closed','lost'].includes(record.status) &&
              <FamilyStarter userId={activeUserId} key={'starter:' + activeUserId + ':' + record.id} caseId={record.id} />}

            {/* Benefits: the family's plan and the VOB requests */}
            {(() => {
              const plan = benefitsByCase[record.id] ?? null;
              const requests = (vobsByCase[record.id] || []).slice().sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
              const loaded = benefitsLoadedFor[record.id];
              const linkedMatch = referralMatches.find((item) => item.id === record.matchProfileId) || referralMatches.find((item) => item.caseId === record.id);
              return (
                <View style={styles.infoCard}>
                  <View style={styles.caseSectionHeader}>
                    <View>
                      <Text style={styles.infoTitle}>Benefits</Text>
                      <Text style={styles.caseSectionHint}>Carrier, plan, the last four of the member id{benefitCostsAvailable ? ', and the plan’s cost sharing' : ''}. Nothing more is kept.</Text>
                    </View>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={plan ? 'Edit the insurance plan' : 'Add the insurance plan'}
                      onPress={() => openBenefitsEditor(record)}
                      style={styles.caseSectionAction}
                    >
                      <AppIcon name={plan ? 'create-outline' : 'add'} size={14} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>{plan ? 'Edit' : 'Add plan'}</Text>
                    </TouchableOpacity>
                  </View>
                  {loaded === 'unavailable' ? (
                    <Text style={styles.caseEmptyNote}>Benefits need a connection. Pull to refresh once you are back online.</Text>
                  ) : !loaded ? (
                    <Text style={styles.caseEmptyNote}>Benefits are still loading.</Text>
                  ) : null}
                  {plan && (plan.carrier || plan.planName || plan.memberIdLast4) ? (
                    <View style={styles.businessDetailRow}>
                      <View style={styles.businessDetailMetric}>
                        <Text style={styles.infoLabel}>PLAN</Text>
                        <Text style={styles.businessDetailValue}>{planLabel(plan) || 'Not set'}</Text>
                      </View>
                      <View style={styles.businessDetailMetric}>
                        <Text style={styles.infoLabel}>MEMBER ID</Text>
                        <Text style={styles.businessDetailValue}>{plan.memberIdLast4 ? `ending ${plan.memberIdLast4}` : '—'}</Text>
                      </View>
                      <View style={styles.businessDetailMetric}>
                        <Text style={styles.infoLabel}>SUBSCRIBER</Text>
                        <Text style={styles.businessDetailValue}>{subscriberRelationshipLabel(plan.subscriberRelationship)}</Text>
                      </View>
                    </View>
                  ) : loaded === 'remote' ? (
                    <Text style={styles.caseEmptyNote}>No plan on file yet. Add the carrier and plan so VOB requests go out with the right details.</Text>
                  ) : null}
                  <View style={[styles.caseSectionHeader, { marginTop: 12 }]}>
                    <Text style={styles.infoLabel}>VOB REQUESTS</Text>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`Request a verification of benefits for ${record.title}`}
                      onPress={() => openVobRequest(record)}
                      style={styles.caseSectionAction}
                    >
                      <AppIcon name="shield-checkmark-outline" size={14} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>Request VOB</Text>
                    </TouchableOpacity>
                  </View>
                  {requests.length ? requests.map((request) => {
                    const tone = request.status === 'in_network' ? { bg: COLORS.mintPale, fg: COLORS.forest }
                      : request.status === 'out_of_network' ? { bg: '#FFF3E8', fg: COLORS.coral }
                        : request.status === 'not_accepted' ? { bg: '#F3F3EF', fg: COLORS.inkSoft }
                          : { bg: '#EEF3FB', fg: COLORS.blue };
                    const meta = [
                      `asked ${shortDate(localDayOf(request.requestedAt))}`,
                      request.answeredAt ? `answered ${shortDate(localDayOf(request.answeredAt))}${request.answeredBy ? ` by ${request.answeredBy}` : ''}` : '',
                      request.quotedOutOfPocket != null ? `about ${formatMoney(request.quotedOutOfPocket)} out of pocket` : '',
                    ].filter(Boolean).join(' · ');
                    return (
                      <TouchableOpacity key={request.id} accessibilityRole="button" accessibilityLabel={`${request.programName}: ${vobStatusLabel(request.status)}. Tap to record the answer.`} onPress={() => openVobAnswer(request)} style={styles.caseNextStepRow}>
                        <View style={[styles.followUpIcon, { width: 30, height: 30 }]}><AppIcon name="shield-checkmark-outline" size={15} color={tone.fg} /></View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.touchLogTitle}>{request.programName}</Text>
                          <Text style={styles.touchLogNote}>{meta}</Text>
                          {request.note ? <Text numberOfLines={2} style={styles.touchLogNote}>{request.note}</Text> : null}
                        </View>
                        <View style={[styles.caseChip, { backgroundColor: tone.bg }]}><Text style={[styles.caseChipText, { color: tone.fg }]}>{vobStatusLabel(request.status)}</Text></View>
                      </TouchableOpacity>
                    );
                  }) : loaded === 'remote' ? (
                    <Text style={styles.caseEmptyNote}>No verification for the current plan. One tap asks a program and puts a reminder on Today for the next business day.</Text>
                  ) : null}
                  {(app.allVobsByCase[record.id] ?? []).filter((v) => !requests.includes(v)).map((v) => (
                    <TouchableOpacity key={v.id} accessibilityRole="button" onPress={() => openVobAnswer(v)} style={styles.caseNextStepRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.touchLogTitle}>History · {v.programName}</Text>
                        <Text style={styles.touchLogNote}>Previous or unknown policy · {shortDate(localDayOf(v.requestedAt))} · {vobStatusLabel(v.status)}. Verify separately for the current plan.</Text>
                      </View>
                    </TouchableOpacity>
                  ))}
                  {loaded === 'remote' ? (
                    <FamilyCostPanel
                      plan={plan}
                      requests={requests}
                      partners={partnersForMatch(partners, sampleCase)}
                      insurance={linkedMatch?.insurance || plan?.carrier || ''}
                      assignedPartnerId={linkedMatch?.assignedPartnerId}
                      days={costDaysByCase[record.id] ?? DEFAULT_STAY_DAYS}
                      onDaysChange={(days) => setCostDaysByCase((current) => ({ ...current, [record.id]: days }))}
                      costsAvailable={benefitCostsAvailable}
                    />
                  ) : null}
                  <Text style={styles.casePaymentHint}>Network status on partners and match results is what each program reports about itself. An answer recorded here is what the carrier said for this family only; it never changes the partner's listing.</Text>
                </View>
              );
            })()}

            {/* Contract and payment links: never for a sample case (the reason shows in their place). */}
            {!canSeeMoney ? null : sampleCase
              ? <SampleGuardNotice message={sampleSendBlock('contract', { case: record }, sampleIdx)} style={styles.sampleNotice} />
              : <CaseIntegrationPanel record={record} integrations={businessData.integrations} onChanged={refreshBusiness} />}

            <View style={[styles.infoCard, { marginTop: 12 }]}>
              <Text style={styles.infoTitle}>Summary</Text>
              {/* Saved when the field is left. Blur as well as end-editing: a browser never sends onEndEditing, so on the web nothing
                  saved it until the file closed. On iOS both arrive; the second finds nothing left to save. The same for Quoted and Paid. */}
              <TextInput
                key={`${record.id}:${record.summary}`}
                defaultValue={record.summary}
                onChangeText={(text) => notePendingCaseField(record.id, 'summary', text)}
                onBlur={() => flushPendingCaseFields()}
                onEndEditing={() => flushPendingCaseFields()}
                placeholder="The situation in a few lines — who, what, where things stand."
                placeholderTextColor="#99A6A1"
                multiline
                style={[styles.formInput, styles.multilineInput, { minHeight: 70 }]}
              />
            </View>

            {/* Contacts */}
            <View style={styles.caseSectionHeader}>
              <View>
                <Text style={styles.infoTitleStandalone}>Contacts</Text>
                <Text style={styles.caseSectionHint}>Tap a contact or Edit to change name, phone, or email.</Text>
              </View>
              <TouchableOpacity onPress={() => setCaseContactForm(makeEmptyCaseContactForm())} style={styles.caseSectionAction}>
                <AppIcon name="add" size={15} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>Add</Text>
              </TouchableOpacity>
            </View>
            {caseContacts.length ? (
              <View style={styles.followUpCard}>
                {caseContacts.map((contact, index) => (
                  <View key={contact.id} style={[styles.caseContactRow, index === caseContacts.length - 1 && { borderBottomWidth: 0 }]}>
                    <View style={{ flex: 1 }}>
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={`Edit contact information for ${contact.name}`}
                        onPress={() => setCaseContactForm({ id: contact.id, name: contact.name, relationship: contact.relationship, phone: contact.phone, email: contact.email, note: contact.note, isPrimary: contact.isPrimary })}
                        style={styles.caseContactEditTarget}
                      >
                        <View style={styles.caseContactNameLine}>
                          <Text style={styles.caseContactName}>{contact.name}</Text>
                          {contact.isPrimary ? <View style={[styles.caseChip, { backgroundColor: COLORS.mint }]}><Text style={[styles.caseChipText, { color: COLORS.forest }]}>primary</Text></View> : null}
                          <AppIcon name="create-outline" size={15} color={COLORS.gray} />
                        </View>
                        <Text style={styles.caseContactMeta}>{[contact.relationship, contact.phone, contact.email].filter(Boolean).join(' · ') || 'No details yet'}</Text>
                      </TouchableOpacity>
                      {contact.isPrimary && !!record.callbackPreference && <Text style={styles.caseContactName}>Callback instructions: {record.callbackPreference}</Text>}
                      {!record.firstReachedAt && <TouchableOpacity accessibilityRole="button" onPress={()=>Alert.alert('Confirm a reply', 'Did '+contact.name+' reply to your message?', [{text:'Cancel',style:'cancel'},{text:'Yes, log reply',onPress:()=>void app.confirmReply(contact)}])}><Text style={styles.saveText}>Log a reply from {contact.name}</Text></TouchableOpacity>}
                      <View style={styles.caseContactActions}>
                        <TouchableOpacity accessibilityLabel={`Call ${contact.name}`} onPress={() => contactAction(contact, 'call')} style={styles.caseContactAction}><AppIcon name="call" size={15} color={COLORS.forest} /><Text style={styles.caseContactActionText}>Call</Text></TouchableOpacity>
                        <TouchableOpacity accessibilityLabel={`Text ${contact.name}`} onPress={() => contactAction(contact, 'text')} style={styles.caseContactAction}><AppIcon name="chatbubble" size={14} color={COLORS.forest} /><Text style={styles.caseContactActionText}>Text</Text></TouchableOpacity>
                        <TouchableOpacity accessibilityLabel={`Email ${contact.name}`} onPress={() => contactAction(contact, 'email')} style={styles.caseContactAction}><AppIcon name="mail" size={15} color={COLORS.forest} /><Text style={styles.caseContactActionText}>Email</Text></TouchableOpacity>
                        <TouchableOpacity accessibilityLabel={`Draft a follow-up to ${contact.name}`} onPress={() => openOutreachForCase(record, 'case', undefined, contact.id)} style={styles.caseContactAction}><AppIcon name="sparkles" size={14} color={COLORS.forest} /><Text style={styles.caseContactActionText}>Follow up</Text></TouchableOpacity>
                        <TouchableOpacity accessibilityLabel={`Edit ${contact.name}`} onPress={() => setCaseContactForm({ id: contact.id, name: contact.name, relationship: contact.relationship, phone: contact.phone, email: contact.email, note: contact.note, isPrimary: contact.isPrimary })} style={styles.caseContactAction}><AppIcon name="create" size={14} color={COLORS.gray} /><Text style={[styles.caseContactActionText, { color: COLORS.gray }]}>Edit</Text></TouchableOpacity>
                        <TouchableOpacity accessibilityLabel={`Remove ${contact.name}`} onPress={() => removeCaseContact(contact)} style={styles.caseContactAction}><AppIcon name="trash" size={14} color={COLORS.coral} /></TouchableOpacity>
                      </View>
                    </View>
                  </View>
                ))}
              </View>
            ) : <Text style={styles.caseEmptyNote}>No contacts yet — add the mother, the stepdad, the referent. Calls, texts, and emails from here log straight to the timeline.</Text>}

            {/* Timeline */}
            <Text style={styles.infoTitleStandalone}>Timeline</Text>
            <View style={styles.caseComposer}>
              <View style={styles.caseComposerKinds}>
                {(['note', 'call', 'text', 'email', 'meeting'] as CaseEventKind[]).map((kind) => (
                  <TouchableOpacity key={kind} accessibilityRole="button" accessibilityState={{ selected: timelineKind === kind }} onPress={() => setTimelineKind(kind)} style={[styles.caseKindPill, timelineKind === kind && styles.caseKindPillActive]}>
                    <AppIcon name={caseEventIcon(kind)} size={12} color={timelineKind === kind ? COLORS.white : COLORS.inkSoft} />
                    <Text style={[styles.caseKindPillText, timelineKind === kind && styles.caseKindPillTextActive]}>{kind}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.caseComposerRow}>
                <TextInput
                  value={timelineDraft}
                  onChangeText={setTimelineDraft}
                  placeholder="Quick note about this case…"
                  placeholderTextColor="#99A6A1"
                  style={[styles.formInput, { flex: 1, minHeight: 44 }]}
                />
                <TouchableOpacity accessibilityLabel="Add timeline entry" onPress={addTimelineEntry} style={[styles.caseComposerSend, !timelineDraft.trim() && { opacity: 0.45 }]} disabled={!timelineDraft.trim()}>
                  <AppIcon name="arrow-up" size={18} color={COLORS.white} />
                </TouchableOpacity>
              </View>
            </View>
            {/* The case's own entries and the case team posts (marked with the practice), newest first. */}
            <CaseTimelineWithTeam
              key={`timeline-${activeUserId}${record.id}`}
              caseId={sampleCase ? '' : record.id}
              events={timeline}
              emptyText="Nothing on the timeline yet — notes, calls, status changes, payments, documents, and referrals all land here automatically."
              renderEvent={(event, last) => {
                const contact = event.contactId ? caseContacts.find((item) => item.id === event.contactId) : undefined;
                return (
                  <View style={[styles.followUpRow, last && { borderBottomWidth: 0 }]}>
                    <View style={styles.touchLogIcon}><AppIcon name={caseEventIcon(event.kind)} size={14} color={COLORS.forest} /></View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.touchLogTitle}>{event.body || event.kind.replace('_', ' ')}</Text>
                      <Text style={styles.touchLogNote}>{timelineMetaLine(event, contact?.name)}</Text>
                    </View>
                  </View>
                );
              }}
            />

            {/* Documents */}
            <View style={styles.caseSectionHeader}>
              <Text style={styles.infoTitleStandalone}>Documents</Text>
            </View>
            {/* No file is kept on a sample case (the add button says why too). */}
            <SampleGuardNotice message={sampleSendBlock('document', { case: record }, sampleIdx)} style={styles.sampleNotice} />
            <View style={styles.caseDocAddRow}>
              <TextInput
                value={docLabel}
                onChangeText={setDocLabel}
                placeholder="Label (e.g. Insurance card front)"
                placeholderTextColor="#99A6A1"
                style={[styles.formInput, { flex: 1, minHeight: 44 }]}
              />
              <TouchableOpacity accessibilityLabel="Add document from photos" onPress={pickCaseDocument} disabled={docUploading} style={[styles.caseComposerSend, docUploading && { opacity: 0.45 }]}>
                <AppIcon name={docUploading ? 'hourglass' : 'image'} size={17} color={COLORS.white} />
              </TouchableOpacity>
            </View>
            <Text style={styles.casePaymentHint}>Photos only in v1 — stored in the private case-documents bucket, viewed through 60-second signed links. Never a public URL.</Text>
            {caseDocuments.length ? (
              <View style={styles.caseDocGrid}>
                {caseDocuments.map((document) => (
                  <View key={document.id} style={styles.caseDocTile}>
                    <TouchableOpacity onPress={() => viewCaseDocument(document)} style={styles.caseDocTileBody}>
                      <AppIcon name={documentIcon(document.mimeType)} size={22} color={COLORS.forest} />
                      <Text numberOfLines={2} style={styles.caseDocLabel}>{document.label}</Text>
                      {document.sizeBytes ? <Text style={styles.caseDocSize}>{Math.max(1, Math.round(document.sizeBytes / 1024))} KB</Text> : null}
                    </TouchableOpacity>
                    <TouchableOpacity accessibilityLabel={`Delete ${document.label}`} onPress={() => removeCaseDocument(document)} style={styles.caseDocDelete}>
                      <AppIcon name="trash" size={13} color={COLORS.coral} />
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            ) : <Text style={styles.caseEmptyNote}>No documents yet — a photo of the insurance card is usually the first one.</Text>}

          </RememberedScrollView>
        </KeyboardAvoidingView>
        {outreach?.origin === 'case' ? OutreachSheetView({ app }) : null}
      </SafeAreaView>
    </Modal>
  );
}
