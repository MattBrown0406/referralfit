import { SafetyMenu } from '../../lib/ContentSafety';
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
      {open && <Progress caseId={props.assessment.caseId} />}
    </View>
  );
}

function Draft({ assessment, userId, hasKey }: Props) {
  const reasons = suggestedTopics(assessment.answers);
  const candidates = Object.keys(reasons);
  const [chosen, select] = useState<Topic[]>([]);
  const [steps, rank] = useState<{ topic: Topic; coaching: string }[]>([]);
  const priorities = steps.map((s) => s.topic);
  const ordered = [...priorities, ...(Object.keys(templates) as Topic[]).filter((t) => !priorities.includes(t))];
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
        const result = (await invokeAssist('family_starter', { candidates }, key)) as {
          steps: { topic: Topic; coaching: string }[];
        };
        if (
          !Array.isArray(result.steps) ||
          !validTopics(
            result.steps.map((s) => s.topic),
            candidates,
          ) ||
          result.steps.some((s) => !s.coaching?.trim())
        )
          throw Error();
        countUse('ai_draft');
        rank(result.steps);
        confirm(false);
        say(
          'Draft plan ready. Coaching prompts stay here. Select only the tasks you approve, in the order you want them reviewed.',
        );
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
      {hasKey && candidates.length > 0 && (
        <>
          <Text style={s.body}>
            Optional AI review sends the identified topic names to Anthropic using your key. Use only with permission.
          </Text>
          <TouchableOpacity accessibilityRole="button" disabled={busy} style={s.button} onPress={() => void run(false)}>
            <Text style={s.bold}>Draft family recovery plan with AI</Text>
          </TouchableOpacity>
        </>
      )}
      {!!steps.length && (
        <>
          <Text style={s.bold}>Proposed family recovery plan · professional review</Text>
          <SafetyMenu target={{ kind: 'ai' }} initialFeature="assessment" />
          <TouchableOpacity
            accessibilityRole="button"
            style={s.button}
            disabled={busy}
            onPress={() => {
              rank([]);
              say('');
              confirm(false);
            }}
          >
            <Text>Discard AI suggestions</Text>
          </TouchableOpacity>
        </>
      )}
      {ordered.map((k) => {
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
              {picked ? '✓ ' + (chosen.indexOf(k) + 1) + '. ' : '+ '}
              {templates[k]}
            </Text>
            {priorities.includes(k) && (
              <Text style={s.caution}>Professional only · {steps.find((s) => s.topic === k)?.coaching}</Text>
            )}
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

type Counts = {
  connected: boolean;
  asOf?: string;
  expires?: string;
  total?: number;
  completed?: number;
  overdue?: number;
};
function Progress({ caseId }: { caseId: string }) {
  const [open, toggle] = useState(false),
    [summary, show] = useState<Counts>(),
    [code, type] = useState(''),
    [ok, approve] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(false);
  const lock = useRef(false);
  async function update(progress: 'read' | 'pair' | 'stop') {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    fail(false);
    show(undefined);
    try {
      const { data, error } = await supabase.functions.invoke('family-starter', {
        body: { progress, caseId, ...(progress === 'pair' ? { code, authorized: ok } : {}) },
        timeout: 20000,
      });
      if (error || typeof data?.connected !== 'boolean') throw Error();
      show(data);
      type('');
      approve(false);
    } catch {
      fail(true);
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  return (
    <View style={s.panel}>
      <TouchableOpacity
        accessibilityRole="button"
        style={s.button}
        disabled={busy}
        onPress={() => {
          toggle(!open);
          type('');
          approve(false);
          show(undefined);
          if (!open) void update('read');
        }}
      >
        <Text style={s.bold}>{open ? 'Hide progress' : 'Review FamilyBridge progress'}</Text>
      </TouchableOpacity>
      {open && (
        <>
          <Text style={s.body}>
            Separate permission is required. Counts cover tasks created by the connected FamilyBridge professional for
            this family since permission was enabled. No task text or member identities are returned.
          </Text>
          {summary?.connected && (
            <>
              <Text style={s.bold}>Connected through {new Date(summary.expires!).toLocaleDateString()}</Text>
              {summary.asOf ? (
                <Text style={s.body}>
                  {summary.completed} of {summary.total} completed · {summary.overdue} overdue · Checked{' '}
                  {new Date(summary.asOf).toLocaleString()}
                </Text>
              ) : (
                <Text>Refresh to request current counts.</Text>
              )}
              <TouchableOpacity
                accessibilityRole="button"
                style={s.button}
                disabled={busy}
                onPress={() => void update('stop')}
              >
                <Text>Disconnect progress</Text>
              </TouchableOpacity>
            </>
          )}
          {summary && !summary.connected && (
            <>
              <Text>
                In FamilyBridge Tasks, open the ReferralFit draft and enable progress sharing. Use the separate progress
                code within 10 minutes.
              </Text>
              <TextInput
                style={s.option}
                accessibilityLabel="Progress code"
                editable={!busy}
                value={code}
                placeholder="Progress code"
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={(v) => {
                  type(v.trim().toLowerCase());
                  approve(false);
                }}
              />
              <TouchableOpacity
                accessibilityRole="checkbox"
                accessibilityState={{ checked: ok }}
                disabled={busy}
                style={s.option}
                onPress={() => approve(!ok)}
              >
                <Text>
                  {ok ? '✓ ' : '□ '}I verified this case and have documented permission to receive progress for 30 days.
                </Text>
              </TouchableOpacity>
              {ok && /^[a-f0-9]{32}$/.test(code) && (
                <TouchableOpacity
                  accessibilityRole="button"
                  style={s.send}
                  disabled={busy}
                  onPress={() => void update('pair')}
                >
                  <Text style={s.white}>Connect progress</Text>
                </TouchableOpacity>
              )}
            </>
          )}
          {error && (
            <Text accessibilityRole="alert">
              Progress unavailable. Refresh to verify the connection or stop sharing in FamilyBridge.
            </Text>
          )}
          <TouchableOpacity
            accessibilityRole="button"
            style={s.button}
            disabled={busy}
            onPress={() => void update('read')}
          >
            <Text>{busy ? 'Checking…' : 'Refresh progress'}</Text>
          </TouchableOpacity>
        </>
      )}
    </View>
  );
}
