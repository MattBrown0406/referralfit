import { Text, View } from 'react-native';
import {
  STAY_LENGTHS,
  type StayLength,
  stayLengthLabel,
  stayPriceMonthly,
} from '../../lib/directory-submission';
import { parseWholeDollars } from '../../lib/business';
import { styles } from '../styles';
import { Pill } from './Pill';

/**
 * "This price covers": 1 week, 2 weeks, 30, 60 or 90 days, under a program's
 * price field. A hard 90-day program enters its full price for 90 days, and
 * sober living or IOP can enter a weekly fee; families and the matcher see the
 * 30-day equivalent next to it, so no program looks dearer for a longer stay.
 */
export function StayLengthPicker({ price, value, onChange }: { price: string; value: StayLength; onChange: (days: StayLength) => void }) {
  const amount = parseWholeDollars(price);
  const monthly = amount && value !== 30 ? stayPriceMonthly(amount, value) : null;
  return (
    <View style={{ marginBottom: 8 }}>
      <Text style={styles.fieldLabel}>THIS PRICE COVERS</Text>
      <View style={styles.wrapPills}>
        {STAY_LENGTHS.map((days) => (
          <Pill key={days} label={stayLengthLabel(days)} active={value === days} onPress={() => onChange(days)} />
        ))}
      </View>
      <Text style={styles.matchFieldHint}>
        {monthly
          ? `Shown as $${amount!.toLocaleString('en-US')} for ${stayLengthLabel(value)}, about $${monthly.toLocaleString('en-US')} per 30 days. Matches compare the 30-day amount, so a longer stay never looks dearer.${value >= 60 ? ` Family cost estimates cover the whole ${value}-day stay.` : ''}`
          : 'Pick the stay your price is for. A program with a set 90-day stay can list its full price; sober living or IOP can list a weekly fee.'}
      </Text>
    </View>
  );
}
