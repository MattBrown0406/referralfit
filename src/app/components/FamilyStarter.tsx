import { countUse } from '../../lib/usage';
import { useRef, useState } from 'react';
import { Text, TextInput, TouchableOpacity, View, StyleSheet } from 'react-native';
import { invokeAssist } from '../../lib/ai-assist-api';
import { getAnthropicKey } from '../../lib/outreach-api';
import { assessmentAlerts, type FamilyAssessment } from '../../lib/family-assessment';
import { suggestedTopics, templates, validTopics, type Topic } from '../../lib/family-starter';
import { supabase } from '../../lib/supabase';
import { COLORS } from '../theme';

type Props = { hasKey: boolean; assessment: FamilyAssessment; userId: string };

export function FamilyStarter(props: Props) {
  const [open, toggle] = useState(false);
  return (
    <View style={s.panel}>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => toggle(!open)}
        style={s.button}
      >
        <Text style={s.bold}>{open ? 'Close FamilyBridge handoff' : 'Open FamilyBridge handoff'}</Text>
      </TouchableOpacity>
      {open && <Draft {...props} />}
    </View>
  );
}

function Draft({ assessment, userId, hasKey }: Props) {
  const reasons = suggestedTopics(assessment.answers);
  const candidates = Object.keys(reasons);
  const [chosen, select] = useState<Topic[]>([]);
  const [priorities, rank] = useState<Topic[]>([]);
  const [code, change] = useState('');
  const [confirmed, confirm] = useState(false);
  const [busy, wait] = useState(false);
  const [sent, done] = useState(false);
  const [message, say] = useState('');
  const lock = useRef(false);
  async function run(send: boolean) {
    if (lock.current || sent) return;
    lock.current = true;
    wait(true);
    say('');
    try {
      if (!send) {
        const key = await getAnthropicKey(userId);
        if (!key) {
          say('Add your AI key in Workspace settings, or choose topics yourself.');
          return;
        }
        const result = (await invokeAssist('family_starter', { candidates }, key)) as { priorities?: unknown };
        if (!validTopics(result.priorities, candidates) || result.priorities.length > 3) throw Error();
        countUse('ai_draft');
        rank(result.priorities);
        say('AI priorities are marked below. Review and select each task yourself.');
        return;
      }
      if (!confirmed || !validTopics(chosen) || !/^[a-f0-9]{32}$/.test(code)) return;
      const { data, error } = await supabase.functions.invoke('family-starter', {
        body: {
          caseId: assessment.caseId,
          assessmentId: assessment.id,
          code,
          topics: chosen,
          authorized: true,
        },
        timeout: 20000,
      });
      if (error || data?.received !== true) throw Error();
      change('');
      done(true);
    } catch {
      say(
        send
          ? 'Delivery unconfirmed. Check FamilyBridge Tasks before retrying. Verify the code, permissions and latest assessment.'
          : 'AI review unavailable. You can still select topics manually.',
      );
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  if (sent)
    return (
      <Text accessibilityRole="alert" style={s.bold}>
        Draft delivered. Review it in FamilyBridge Tasks before assigning anything.
      </Text>
    );
  return (
    <>
      <Text style={s.body}>
        Choose tasks for a connected family. Only the selected topic codes go to FamilyBridge. Your reasons, assessment
        and insurance details stay here.
      </Text>
      {!!assessmentAlerts(assessment).length && (
        <Text style={s.caution}>
          Review the assessment flags and address safety first. Check that each activity is appropriate.
        </Text>
      )}
      {hasKey && candidates.length > 1 && (
        <>
          <Text style={s.body}>
            Optional AI review sends the identified topic names to Anthropic using your key. Use only with permission.
          </Text>
          <TouchableOpacity accessibilityRole="button" disabled={busy} style={s.button} onPress={() => void run(false)}>
            <Text style={s.bold}>Prioritize topics with AI</Text>
          </TouchableOpacity>
        </>
      )}
      {(Object.keys(templates) as Topic[]).map((k) => {
        const picked = chosen.includes(k);
        return (
          <TouchableOpacity
            key={k}
            disabled={busy}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: picked }}
            style={[s.option, picked && s.selected]}
            onPress={() => {
              confirm(false);
              select(picked ? chosen.filter((t) => t !== k) : [...chosen, k]);
            }}
          >
            <Text style={s.bold}>
              {picked ? '✓ ' : '+ '}
              {templates[k]}
            </Text>
            {reasons[k] && (
              <Text style={s.body}>
                {priorities.includes(k) ? 'AI priority ' + (priorities.indexOf(k) + 1) + ' · ' : ''}
                {reasons[k]}
              </Text>
            )}
          </TouchableOpacity>
        );
      })}
      <Text style={s.body}>
        In FamilyBridge, open the matching family’s Tasks and create a transfer code. Paste it here within 10 minutes.
      </Text>
      <TextInput
        accessibilityLabel="FamilyBridge transfer code"
        editable={!busy}
        autoCapitalize="none"
        autoCorrect={false}
        value={code}
        placeholder="Transfer code"
        placeholderTextColor={COLORS.inkSoft}
        style={s.option}
        onChangeText={(v) => {
          change(v.trim().toLowerCase());
          confirm(false);
        }}
      />
      <TouchableOpacity
        disabled={busy}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: confirmed }}
        onPress={() => confirm(!confirmed)}
        style={[s.option, confirmed && s.selected]}
      >
        <Text style={s.bold}>
          {confirmed ? '✓ ' : '□ '}I verified the receiving family, reviewed these tasks and have permission to share
          them.
        </Text>
      </TouchableOpacity>
      <TouchableOpacity
        accessibilityRole="button"
        disabled={busy || !confirmed || !chosen.length || !/^[a-f0-9]{32}$/.test(code)}
        style={[
          s.send,
          (!confirmed || !chosen.length || !/^[a-f0-9]{32}$/.test(code)) && { backgroundColor: COLORS.inkSoft },
        ]}
        onPress={() => void run(true)}
      >
        <Text style={s.white}>{busy ? 'Working…' : 'Send draft to FamilyBridge (' + chosen.length + ')'}</Text>
      </TouchableOpacity>
      {!!message && (
        <Text accessibilityRole="alert" style={s.body}>
          {message}
        </Text>
      )}
    </>
  );
}
const s = StyleSheet.create({
  panel: { backgroundColor: COLORS.white, borderRadius: 16, padding: 14, gap: 10 },
  button: {
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.mintPale,
    borderRadius: 10,
    padding: 10,
  },
  bold: { fontSize: 15, fontWeight: '600', color: COLORS.forest },
  body: { fontSize: 14, lineHeight: 20, color: COLORS.inkSoft },
  caution: { fontWeight: '600', color: '#8C3523' },
  option: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.line,
    padding: 12,
    gap: 6,
    color: COLORS.ink,
    minHeight: 44,
  },
  selected: { backgroundColor: COLORS.mintPale, borderColor: COLORS.forest },
  send: { backgroundColor: COLORS.forest, borderRadius: 10, padding: 14 },
  white: { color: COLORS.white, fontSize: 15, fontWeight: '700', textAlign: 'center' },
});
