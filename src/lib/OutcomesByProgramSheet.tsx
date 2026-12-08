// "Outcomes by program" (docs/OUTCOME_REPORTS.md), opened from Referrals.
// For each program the practice refers to: referrals sent in the period (by
// referral date), admitted, and where each admitted client is now. Counts
// only; percentages once there are five or more to count from. Every member
// of the practice sees it. A program's own results can be shared with it as
// plain text (counts only, no client names or labels).

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  SafeAreaView,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';

import { OfflineError } from './errors';
import {
  anyBelowFloor,
  countWithPercent,
  fetchOutcomeReport,
  OUTCOME_BUCKETS,
  OUTCOME_PERIODS,
  OUTCOME_SORTS,
  outcomeShareText,
  outcomeSourceLine,
  PERCENT_FLOOR_NOTE,
  periodLine,
  rowsForPeriod,
  sortOutcomeRows,
  totalOutcomes,
  type OutcomesFor,
  type OutcomePeriod,
  type OutcomeSort,
  type ProgramOutcomeRow,
} from './outcome-reports';
import { WEB_PAGE } from './web-layout';

export const OUTCOME_COLORS = {
  ink: '#16352E',
  forest: '#1F5A49',
  mint: '#E9EFE6',
  white: '#FFFFFF',
  gray: '#73827D',
  line: '#DDE4DF',
  cream: '#F6F4EE',
};

export function outcomeLoadFailure(error: unknown): string {
  return error instanceof OfflineError ? 'You are offline. Outcomes load when you have a connection.' : (error as Error).message;
}

/** Opens the share sheet (a copy on a browser without one) with the program's counts. */
export async function shareProgramOutcomes(row: ProgramOutcomeRow, period: OutcomePeriod): Promise<void> {
  try {
    await Share.share({ title: `Placement outcomes: ${row.partnerName}`, message: outcomeShareText(row, period) });
  } catch {
    Alert.alert('Could not share', 'Try again in a moment.');
  }
}

export function PeriodPicker({ value, onChange, compact }: { value: OutcomePeriod; onChange: (next: OutcomePeriod) => void; compact?: boolean }) {
  return (
    <View style={[styles.periodRow, compact && styles.periodRowCompact]}>
      {OUTCOME_PERIODS.map((option) => (
        <TouchableOpacity
          key={String(option.value)}
          accessibilityRole="button"
          accessibilityLabel={option.value === 'all' ? 'All time' : `Last ${option.value} days`}
          accessibilityState={{ selected: value === option.value }}
          onPress={() => onChange(option.value)}
          style={[styles.periodButton, compact && styles.periodButtonCompact, value === option.value && styles.periodButtonActive]}
        >
          <Text style={[styles.periodText, value === option.value && styles.periodTextActive]}>{option.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

/** Sent, admitted and the five buckets for one program (or all of them). */
export function OutcomeFigures({ row }: { row: Pick<ProgramOutcomeRow, 'sent' | 'admitted' | 'stillInCare' | 'completed' | 'steppedDown' | 'leftEarly' | 'unknown'> }) {
  return (
    <View>
      <Text style={styles.headline}>
        {row.sent} sent · {countWithPercent(row.admitted, row.sent)} admitted
      </Text>
      {row.admitted ? OUTCOME_BUCKETS.map((bucket) => (
        <View key={bucket.key} style={styles.bucketRow}>
          <Text style={styles.bucketLabel}>{bucket.label}</Text>
          <Text style={styles.bucketValue}>{countWithPercent(row[bucket.key], row.admitted)}</Text>
        </View>
      )) : <Text style={styles.muted}>No one admitted yet.</Text>}
    </View>
  );
}

type Props = { visible: boolean; onClose: () => void };

export default function OutcomesByProgramSheet({ visible, onClose }: Props) {
  const [period, setPeriod] = useState<OutcomePeriod>(90);
  const [sort, setSort] = useState<OutcomeSort>('most');
  // Tied to the period they were loaded for (rowsForPeriod): a new period
  // never shows, or shares, the old one's counts.
  const [loaded, setLoaded] = useState<OutcomesFor<ProgramOutcomeRow[]> | null>(null);
  const [available, setAvailable] = useState(true);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const { width } = useWindowDimensions();
  const twoColumns = width >= 700;

  const load = useCallback((which: OutcomePeriod) => {
    const id = ++request.current;
    setLoading(true);
    setError('');
    fetchOutcomeReport(which)
      .then((result) => {
        if (request.current !== id) return;
        setAvailable(result.available);
        setLoaded({ period: which, rows: result.rows });
      })
      .catch((failure) => { if (request.current === id) setError(outcomeLoadFailure(failure)); })
      .finally(() => { if (request.current === id) setLoading(false); });
  }, []);

  useEffect(() => {
    if (visible) load(period);
  }, [visible, period, load]);

  const rows = rowsForPeriod(loaded, period);
  const sorted = rows ? sortOutcomeRows(rows, sort) : [];
  const total = totalOutcomes(sorted);

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close outcomes by program" onPress={onClose} style={styles.headerButton}>
            <Text style={styles.headerButtonText}>Close</Text>
          </TouchableOpacity>
          <View style={styles.headerCopy}>
            <Text style={styles.headerTitle}>Outcomes by program</Text>
            <Text style={styles.headerSubtitle}>Where the people you referred ended up</Text>
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Refresh outcomes"
            accessibilityState={{ disabled: loading, busy: loading }}
            disabled={loading}
            onPress={() => load(period)}
            style={styles.headerButton}
          >
            <Text style={[styles.headerButtonText, { textAlign: 'right' }]}>{loading ? 'Loading' : 'Refresh'}</Text>
          </TouchableOpacity>
        </View>

        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <PeriodPicker value={period} onChange={setPeriod} />
          <Text style={styles.sectionNote}>{periodLine(period)}. Outbound referrals only, by referral date. Counts only, no money.</Text>

          {!available ? (
            <Text style={styles.emptyText}>Outcome reports are not on this server yet.</Text>
          ) : error ? (
            <Text style={styles.emptyText}>{error}</Text>
          ) : rows == null ? (
            <ActivityIndicator color={OUTCOME_COLORS.forest} style={{ marginTop: 24 }} />
          ) : !sorted.length ? (
            <Text style={styles.emptyText}>No outbound referrals in this period. Log one from Referrals and it shows here.</Text>
          ) : (
            <>
              <Text style={styles.sectionTitle}>All programs</Text>
              <View style={styles.card}><OutcomeFigures row={total} /></View>

              <View style={styles.sortRow}>
                <Text style={styles.sortLabel}>Sort</Text>
                {OUTCOME_SORTS.map((option) => (
                  <TouchableOpacity
                    key={option.value}
                    accessibilityRole="button"
                    accessibilityState={{ selected: sort === option.value }}
                    onPress={() => setSort(option.value)}
                    style={[styles.sortChip, sort === option.value && styles.sortChipActive]}
                  >
                    <Text style={[styles.sortText, sort === option.value && styles.sortTextActive]}>{option.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              <View style={styles.grid}>
                {sorted.map((row) => (
                  <View key={row.partnerId} style={[styles.card, styles.programCard, twoColumns && styles.programCardHalf]}>
                    <View style={styles.programTop}>
                      <Text style={styles.programName} numberOfLines={2}>{row.partnerName}</Text>
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={`Share these counts with ${row.partnerName}`}
                        onPress={() => { void shareProgramOutcomes(row, period); }}
                        style={styles.shareButton}
                      >
                        <Text style={styles.shareText}>Share</Text>
                      </TouchableOpacity>
                    </View>
                    <OutcomeFigures row={row} />
                    <Text style={styles.source}>{outcomeSourceLine(row)}</Text>
                  </View>
                ))}
              </View>

              {anyBelowFloor(sorted) || anyBelowFloor([total]) ? <Text style={styles.footnote}>{PERCENT_FLOOR_NOTE}</Text> : null}
              <Text style={styles.footnote}>
                Admitted: recorded as admitted (or Placed). Each admitted client counts once: the program's discharge handoff first, then your
                latest check-in. Still in care: a check-in said so in the last 120 days, or the program has not sent the discharge yet
                (programs that can send discharges in ReferralFit, for a client on one of your cases admitted in the last 120 days).
                Not known: nothing recorded, including admissions before programs could send discharges.
              </Text>
              <Text style={styles.footnote}>Share sends the program its own counts. No client names or details.</Text>
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

export const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: OUTCOME_COLORS.cream, ...WEB_PAGE },
  header: { minHeight: 64, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: OUTCOME_COLORS.line, backgroundColor: OUTCOME_COLORS.white },
  headerCopy: { flex: 1, alignItems: 'center' },
  headerTitle: { color: OUTCOME_COLORS.ink, fontSize: 16, fontWeight: '900' },
  headerSubtitle: { color: OUTCOME_COLORS.gray, fontSize: 9, marginTop: 2 },
  headerButton: { minWidth: 58, minHeight: 44, justifyContent: 'center' },
  headerButtonText: { color: OUTCOME_COLORS.forest, fontSize: 12, fontWeight: '800' },
  content: { padding: 16, paddingBottom: 40 },
  periodRow: { flexDirection: 'row', backgroundColor: OUTCOME_COLORS.mint, borderRadius: 13, padding: 3, marginBottom: 14 },
  periodRowCompact: { marginBottom: 8, borderRadius: 11 },
  periodButton: { flex: 1, minHeight: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  periodButtonCompact: { minHeight: 32, borderRadius: 9 },
  periodButtonActive: { backgroundColor: OUTCOME_COLORS.forest },
  periodText: { color: '#38564F', fontSize: 11, fontWeight: '800' },
  periodTextActive: { color: OUTCOME_COLORS.white },
  sectionTitle: { color: OUTCOME_COLORS.ink, fontSize: 14, fontWeight: '800', marginTop: 8, marginBottom: 9 },
  sectionNote: { color: OUTCOME_COLORS.gray, fontSize: 9, lineHeight: 14, marginTop: -4, marginBottom: 9 },
  card: { backgroundColor: OUTCOME_COLORS.white, borderWidth: 1, borderColor: OUTCOME_COLORS.line, borderRadius: 15, padding: 13, marginBottom: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  programCard: { width: '100%' },
  programCardHalf: { width: '49%' },
  programTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 6 },
  programName: { flex: 1, color: OUTCOME_COLORS.ink, fontSize: 13, fontWeight: '800' },
  shareButton: { minHeight: 32, paddingHorizontal: 12, borderRadius: 9, borderWidth: 1, borderColor: OUTCOME_COLORS.line, justifyContent: 'center' },
  shareText: { color: OUTCOME_COLORS.forest, fontSize: 11, fontWeight: '800' },
  headline: { color: OUTCOME_COLORS.forest, fontSize: 13, fontWeight: '900', marginBottom: 6 },
  bucketRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 10, paddingVertical: 5, borderTopWidth: 1, borderTopColor: '#EDF0ED' },
  bucketLabel: { flex: 1, color: OUTCOME_COLORS.ink, fontSize: 11 },
  bucketValue: { color: OUTCOME_COLORS.ink, fontSize: 11, fontWeight: '800' },
  muted: { color: OUTCOME_COLORS.gray, fontSize: 10 },
  source: { color: OUTCOME_COLORS.gray, fontSize: 9, lineHeight: 13, marginTop: 6 },
  sortRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 4, marginBottom: 10 },
  sortLabel: { color: OUTCOME_COLORS.gray, fontSize: 10, fontWeight: '800', marginRight: 2 },
  sortChip: { minHeight: 32, paddingHorizontal: 11, borderRadius: 9, borderWidth: 1, borderColor: OUTCOME_COLORS.line, backgroundColor: OUTCOME_COLORS.white, justifyContent: 'center' },
  sortChipActive: { backgroundColor: OUTCOME_COLORS.forest, borderColor: OUTCOME_COLORS.forest },
  sortText: { color: '#38564F', fontSize: 11, fontWeight: '800' },
  sortTextActive: { color: OUTCOME_COLORS.white },
  emptyText: { color: OUTCOME_COLORS.gray, fontSize: 11, lineHeight: 16, paddingVertical: 15 },
  footnote: { color: OUTCOME_COLORS.gray, fontSize: 9, lineHeight: 14, marginTop: 4, marginBottom: 6 },
});
