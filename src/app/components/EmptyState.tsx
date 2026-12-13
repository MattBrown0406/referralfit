import { Text, TouchableOpacity, View } from 'react-native';
import { type IconName, COLORS } from '../theme';
import { styles } from '../styles';
import { AppIcon } from './AppIcon';

export function EmptyState({ icon, title, body, action }: { action?: {label:string; onPress:()=>void}; icon: IconName; title: string; body: string }) {
  return (
    <View style={styles.emptyState}>
      <View style={styles.emptyIcon}><AppIcon name={icon} size={25} color={COLORS.forest} /></View>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyBody}>{body}</Text>
      {action?<TouchableOpacity accessibilityRole="button" style={styles.caseSectionAction} onPress={action.onPress}><Text style={styles.caseSectionActionText}>{action.label}</Text></TouchableOpacity>:null}
    </View>
  );
}
