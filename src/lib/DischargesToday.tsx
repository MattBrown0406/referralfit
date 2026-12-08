// Today: clients a program plans to discharge within seven days, with no
// handoff yet (docs/DISCHARGE_HANDOFFS.md). A row opens the case. Hidden
// offline and on a server without the feature.

import React, { useEffect, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';

import type { AppModel } from '../app/useAppModel';
import { styles } from '../app/styles';
import { COLORS } from '../app/theme';
import { AppIcon } from '../app/components/AppIcon';
import { dischargeDay, fetchUpcomingDischarges, localDay, plannedWhen, upcomingForToday, type UpcomingDischarge } from './discharge-handoffs';

export default function DischargesToday({ app }: { app: AppModel }) {
  const [rows, setRows] = useState<UpcomingDischarge[]>([]);

  // Read again when the account changes or a case file opens or closes, not
  // on every sync of the case list.
  useEffect(() => {
    let live = true;
    fetchUpcomingDischarges()
      .then((result) => { if (live) setRows(result.upcoming); })
      .catch(() => { /* Offline or a server error: nothing shows. */ });
    return () => { live = false; };
  }, [app.activeUserId, app.activeCaseId]);

  const today = localDay();
  const mine = app.teamWorkspace && app.todayScope === 'mine' ? app.activeUserId : null;
  const titles = new Map(app.cases.map((item) => [item.id, item.title]));
  const shown = upcomingForToday(rows, today, mine).filter((row) => titles.has(row.caseId));
  if (!shown.length) return null;

  return (
    <View style={styles.todaySection}>
      <Text style={styles.todaySectionHeader}>🗓️ PLANNED DISCHARGES</Text>
      <View style={styles.credentialWatchCard}>
        {shown.map((row, index) => {
          const when = plannedWhen(row.plannedOn, today);
          return (
            <TouchableOpacity
              key={row.referralId}
              accessibilityRole="button"
              accessibilityLabel={`${titles.get(row.caseId)}. ${row.programName} plans to discharge ${when.toLowerCase()}. Open the case.`}
              onPress={() => app.openCaseById(row.caseId)}
              style={[styles.credentialWatchRow, index === 0 && styles.placementTodayFirstRow]}
            >
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={styles.credentialWatchName}>{titles.get(row.caseId)}</Text>
                <Text numberOfLines={1} style={styles.credentialWatchLine}>
                  {row.programName} · {when === dischargeDay(row.plannedOn) ? when : `${when}, ${dischargeDay(row.plannedOn)}`}
                </Text>
              </View>
              <AppIcon name="chevron-forward" size={16} color={COLORS.gray} />
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}
