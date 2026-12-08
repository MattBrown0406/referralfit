import { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import OutcomesByProgramSheet from '../../lib/OutcomesByProgramSheet';
import { styles } from '../styles';
import { COLORS } from '../theme';
import { AppIcon } from './AppIcon';

// The Referrals entry to "Outcomes by program" (docs/OUTCOME_REPORTS.md).
// Its own component so the sheet keeps its state (the screens are plain
// render functions).
export function OutcomesByProgramButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Outcomes by program: where the people you referred ended up"
        style={styles.globalDirectoryBanner}
        onPress={() => setOpen(true)}
      >
        <AppIcon name="bar-chart-outline" size={20} color={COLORS.blue} />
        <View style={styles.globalDirectoryCopy}>
          <Text style={styles.globalDirectoryTitle}>Outcomes by program</Text>
          <Text style={styles.globalDirectorySubtitle}>Sent, admitted, completed or left early, for each program you refer to</Text>
        </View>
        <AppIcon name="chevron-forward" size={18} color={COLORS.gray} />
      </TouchableOpacity>
      <OutcomesByProgramSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
}
