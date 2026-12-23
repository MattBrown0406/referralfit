import React, { createContext, useContext, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { sendSafetyAction, type Concern, type Feature, type Target } from './content-safety';
import { openTermsOfUse, openDeletionHelp, openPrivacyPolicy } from './privacy';

const Account = createContext('');
const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#F5F8F6' },
  page: { flexGrow: 1, justifyContent: 'center', maxWidth: 540, width: '100%', alignSelf: 'center', padding: 24, paddingBottom: 64 },
  title: { fontSize: 24, fontWeight: '700', color: '#143C35', marginBottom: 12 },
  body: { color: '#304D48', fontSize: 15, lineHeight: 22, marginVertical: 5 },
  link: { color: '#185589', fontWeight: '600', fontSize: 15 },
  button: { minHeight: 44, justifyContent: 'center', paddingVertical: 6 },
  primary: { backgroundColor: '#155B48', borderRadius: 12, paddingHorizontal: 16, marginVertical: 12, alignItems: 'center' },
  panel: { backgroundColor: '#F1F6F5', borderRadius: 10, padding: 12 },
});
function Action({ label, onPress, disabled, primary }: { label: string; onPress: () => void; disabled?: boolean; primary?: boolean }) {
  return <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: !!disabled }}
    disabled={disabled} onPress={onPress} style={[styles.button, primary && styles.primary, disabled && { opacity: 0.55 }]}>
    <Text style={[styles.link, primary && { color: 'white' }]}>{label}</Text>
  </TouchableOpacity>;
}

// Keyed by signed-in user. Recovery, public bookings and the support link stay accessible.
// Reconfirm on a fresh launch rather than persisting a device-wide yes.
export function SharingRules({ user, signOut, children }: React.PropsWithChildren<{ user: string; signOut: () => void }>) {
  const [accepted, setAccepted] = useState('');
  if (user && accepted === user) return <Account.Provider value={user}>{children}</Account.Provider>;
  return <SafeAreaView style={styles.wrap}><ScrollView contentContainerStyle={styles.page}>
    <Text style={styles.title} accessibilityRole="header">Before you share</Text>
    <Text style={styles.body}>Share only accurate information you have permission to disclose. Keep client and family details out of Directory listings. Share case updates only within a valid release.</Text>
    <Text style={styles.body}>No threats, harassment, hate, sexual or exploitative material, impersonation, spam, scams or unsafe advice. Violations may lead to removal or restricted access.</Text>
    <Text style={styles.body}>Use Report on a case team post or Directory listing. Report AI output in Settings. For emergencies, contact local emergency services.</Text>
    <Text style={styles.body}>Consult a qualified healthcare professional for medical advice, diagnosis or treatment. Verify suggestions before acting on them.</Text>
    <Action label="Terms of use" onPress={openTermsOfUse} />
    <Action label="Privacy policy" onPress={openPrivacyPolicy} />
    <Action label="I agree to the sharing rules" primary disabled={!user} onPress={() => setAccepted(user)} />
    <Action label="Sign out" onPress={signOut} />
    <Action label="Request account deletion" onPress={openDeletionHelp} />
  </ScrollView></SafeAreaView>;
}

const reasons: [Concern, string][] = [['content','Report content'],['user','Report user'],['privacy','Report a privacy concern'],
  ['danger','Report harmful or unsafe material'],['inaccurate','Report inaccurate information']];
const features: [Feature, string][] = [['draft','Draft message'],['assessment','Assessment'],['planning','Planning or recommendations'],['other','Other AI output']];

export function SafetyMenu({ target, blocked, onBlock, initialFeature, postOnly }: { initialFeature?: Feature; postOnly?: boolean; target: Target; blocked?: boolean; onBlock?: (next: boolean) => void }) {
  const user = useContext(Account);
  const [open, setOpen] = useState(false);
  const [feature, setFeature] = useState<Feature | undefined>(initialFeature);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const ai = target.kind === 'ai';
  async function submit(reason?: Concern) {
    if (!user || pending.current || (ai && !feature)) return;
    pending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const ticket = await sendSafetyAction(user, target, reason ? { action: 'report', concern: reason, feature }
        : { action: blocked ? 'unblock' : 'block' });
      if (reason) setNotice('Report received for review. Reference ' + ticket);
      else { setOpen(false); onBlock?.(!blocked); }
    } catch {
      setNotice('Could not confirm. Retry online or contact support. Leave out client details.');
    } finally { pending.current = false; setBusy(false); }
  }
  const subject = target.kind === 'post' ? postOnly ? 'post' : 'user' : 'listing';
  return <View>
    <Action label={open ? 'Close report options' : ai ? 'Report AI output' : onBlock ? 'Report or block' : 'Report'} disabled={busy}
      onPress={() => { setOpen(!open); setNotice(''); setFeature(initialFeature); }} />
    {open && <View style={styles.panel}>
      <Text style={styles.body}>{ai ? 'Choose the feature and concern. No prompt or generated text is sent.'
        : 'Choose a concern to send a report. We include your account and a record reference without copying the text.'}</Text>
      {target.kind === 'listing' && <Text style={styles.body}>Report user asks staff to review who contributed to this listing.</Text>}
      {ai && !feature && features.map(([id,label]) => <Action key={id} label={label} onPress={() => setFeature(id)} />)}
      {ai && feature && <Action label={features.find(([id]) => id === feature)?.[1] + ' · Change'} disabled={busy} onPress={() => setFeature(undefined)} />}
      {(!ai || feature) && reasons.filter(([id]) => !ai || id !== 'user').map(([id,label]) =>
        <Action key={id} label={label} onPress={() => void submit(id)} disabled={busy} />)}
      {!!notice && <Text accessibilityLiveRegion="polite" selectable style={styles.body}>{notice}</Text>}
      {onBlock && <>
        <Text style={styles.body}>{postOnly ? 'This post has no linked author. Only this post will be hidden.' : target.kind === 'post' ? 'Blocking hides this person’s case team posts across cases. The care record stays intact. Check with your team about updates you may miss.' : 'Blocking hides this shared listing. Existing private copies stay in your practice.'}</Text>
        <Action label={(blocked ? 'Unblock ' : 'Block ') + subject} disabled={busy} onPress={() => void submit()} />
      </>}
    </View>}
  </View>;
}
