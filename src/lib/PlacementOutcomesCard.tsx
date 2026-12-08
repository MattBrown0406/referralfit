// "Placement outcomes" on a program partner's profile (docs/OUTCOME_REPORTS.md):
// the same figures as Outcomes by program, for this one program, with the
// period picker and Share. Hidden offline, on a server without the feature,
// or when the load fails. Online only, never cached.

import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { anyBelowFloor, fetchOutcomeReport, outcomeSourceLine, PERCENT_FLOOR_NOTE, rowsForPeriod, type OutcomesFor, type OutcomePeriod, type ProgramOutcomeRow } from './outcome-reports';
import { OUTCOME_COLORS, OutcomeFigures, PeriodPicker, shareProgramOutcomes } from './OutcomesByProgramSheet';

export default function PlacementOutcomesCard({ partnerId }: { partnerId: string }) {
  const [period, setPeriod] = useState<OutcomePeriod>('all');
  // undefined: loading the first time; null: nothing to show (no server
  // support, or failed). Otherwise the answer with the period it was loaded
  // for (rowsForPeriod): a new period never shows, or shares, the old counts.
  const [loaded, setLoaded] = useState<OutcomesFor<ProgramOutcomeRow | 'none'> | null | undefined>(undefined);
  const request = useRef(0);

  useEffect(() => {
    const id = ++request.current;
    fetchOutcomeReport(period, partnerId)
      .then((result) => {
        if (request.current !== id) return;
        setLoaded(!result.available ? null : { period, rows: result.rows.find((item) => item.partnerId === partnerId) ?? 'none' });
      })
      .catch(() => { if (request.current === id) setLoaded(null); });
  }, [partnerId, period]);

  // Hidden until the first answer, and for good on a server without the
  // feature or when the load failed.
  if (loaded === undefined || loaded === null) return null;
  // All time and nothing sent: this is not a program the practice refers to.
  if (loaded.rows === 'none' && loaded.period === 'all') return null;
  // null while the period just picked loads.
  const row = rowsForPeriod(loaded, period);

  return (
    <View style={styles.card} accessibilityLabel="Placement outcomes">
      <View style={styles.top}>
        <Text style={styles.title}>Placement outcomes</Text>
        {row && row !== 'none' ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Share these counts with ${row.partnerName}`}
            onPress={() => { void shareProgramOutcomes(row, period); }}
            style={styles.share}
          >
            <Text style={styles.shareText}>Share</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <PeriodPicker value={period} onChange={setPeriod} compact />
      {row === null ? (
        <Text style={styles.note}>Loading…</Text>
      ) : row === 'none' ? (
        <Text style={styles.note}>No referrals to this program in this period.</Text>
      ) : (
        <>
          <OutcomeFigures row={row} />
          {anyBelowFloor([row]) ? <Text style={styles.note}>{PERCENT_FLOOR_NOTE}</Text> : null}
          <Text style={styles.note}>{outcomeSourceLine(row)}</Text>
          <Text style={styles.note}>Your outbound referrals, by referral date. Share sends the program these counts only, no client names.</Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: OUTCOME_COLORS.white, borderWidth: 1, borderColor: OUTCOME_COLORS.line, borderRadius: 16, padding: 14, marginTop: 12 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  title: { color: OUTCOME_COLORS.ink, fontSize: 14, fontWeight: '800' },
  share: { minHeight: 32, paddingHorizontal: 12, borderRadius: 9, borderWidth: 1, borderColor: OUTCOME_COLORS.line, justifyContent: 'center' },
  shareText: { color: OUTCOME_COLORS.forest, fontSize: 11, fontWeight: '800' },
  note: { color: OUTCOME_COLORS.gray, fontSize: 9, lineHeight: 13, marginTop: 6 },
});
