import { Text, TouchableOpacity, View } from 'react-native';
import { shortDate } from '../../data';
import type { CaseRecord } from '../../lib/cases';
import { caseReferralDirectionLabel, caseReferralLock, caseReferralsFor, partnerLabel } from '../../lib/case-referrals';
import SampleBadge from '../../lib/SampleBadge';
import { referralIsSample } from '../../lib/sample-data';
import { styles } from '../styles';
import { COLORS } from '../theme';
import { AppIcon } from '../components/AppIcon';
import type { AppModel } from '../useAppModel';

// The case file's "Referral partners" card (docs/CASE_REFERRALS.md): every
// referral linked to this lead or case, who referred the family to the
// practice ("Referred by") and where the practice referred them ("Referred
// to"). Add attaches a partner by hand; tapping a row edits it or removes it.
// Every role sees and uses it (no money on it).
export function CaseReferralPartnersCard(app: AppModel, record: CaseRecord) {
  const { referrals, partnerById, followUps, sampleIdx, openAddCaseReferral, openEditCaseReferral, flushPendingCaseFields } = app;
  const linked = caseReferralsFor(referrals, record.id);
  return (
    <View style={styles.infoCard}>
      <View style={styles.caseSectionHeader}>
        <View style={{ flex: 1 }}>
          <Text style={styles.infoTitle}>Referral partners</Text>
          <Text style={styles.caseSectionHint}>Who referred this family to you, and who you referred them to. Each one is in your Referrals too.</Text>
        </View>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`Add a referral partner to ${record.title}`}
          onPress={() => { flushPendingCaseFields(); openAddCaseReferral(record); }}
          style={styles.caseSectionAction}
        >
          <AppIcon name="add" size={15} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>Add</Text>
        </TouchableOpacity>
      </View>
      {linked.length ? linked.map((referral, index) => {
        const label = caseReferralDirectionLabel(referral.direction);
        const name = partnerLabel(partnerById.get(referral.partnerId));
        const locked = caseReferralLock(referral, followUps) !== null;
        const inbound = referral.direction === 'Inbound';
        return (
          <TouchableOpacity
            key={referral.id}
            accessibilityRole="button"
            accessibilityLabel={`${label} ${name}, ${shortDate(referral.date)}, ${referral.outcome}. Tap to ${locked ? 'see or add a note' : 'edit or remove'}.`}
            onPress={() => { flushPendingCaseFields(); openEditCaseReferral(record, referral); }}
            style={[styles.caseNextStepRow, index === linked.length - 1 && { borderBottomWidth: 0 }]}
          >
            <View style={[styles.followUpIcon, { width: 30, height: 30, backgroundColor: inbound ? COLORS.mintPale : '#EEF3FB' }]}>
              <AppIcon name={inbound ? 'arrow-down' : 'arrow-up'} size={14} color={inbound ? COLORS.forest : COLORS.blue} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.touchLogTitle} numberOfLines={2}>{label} {name}</Text>
              <Text style={styles.touchLogNote}>{shortDate(referral.date)} · {referral.outcome}{locked ? ' · from the placement' : ''}</Text>
              {referral.note ? <Text style={styles.touchLogNote} numberOfLines={2}>{referral.note}</Text> : null}
              <SampleBadge sample={referralIsSample(referral, sampleIdx)} style={styles.sampleBadgeBelow} />
            </View>
            <AppIcon name="chevron-forward" size={15} color={COLORS.gray} />
          </TouchableOpacity>
        );
      }) : (
        <Text style={styles.caseEmptyNote}>No referral partner yet. Add who referred this family, or who you referred them to.</Text>
      )}
    </View>
  );
}
