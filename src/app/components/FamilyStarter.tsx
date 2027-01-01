import { CareWorkspace, type KeptDrafts } from './CareWorkspace';
import { SafetyMenu } from '../../lib/ContentSafety';
import { countUse } from '../../lib/usage';
import { useEffect, useRef, useState } from 'react';
import { Platform, Share, Text, TextInput, TouchableOpacity, View, StyleSheet } from 'react-native';
import { invokeAssist } from '../../lib/ai-assist-api';
import { getAnthropicKey } from '../../lib/outreach-api';
import { assessmentAlerts, type FamilyAssessment } from '../../lib/family-assessment';
import {
  careSteps,
  type CareStage,
  suggestedTopics,
  templates,
  validTopics,
  type Topic,
} from '../../lib/family-starter';
import { supabase } from '../../lib/supabase';
import { COLORS } from '../theme';

type Props = { hasKey: boolean; assessment: FamilyAssessment; userId: string };

export function FamilyStarter(props: Props | { caseId: string; userId: string }) {
  const assessment = 'assessment' in props ? props.assessment : undefined;
  const [open, toggle] = useState(false);
  const [attached, setAttached] = useState(false);
  const [revision, refresh] = useState(0);
  const caseId = 'caseId' in props ? props.caseId : props.assessment.caseId;
  const [verified, setVerified] = useState(false);
  const drafts = useRef<KeptDrafts>({});
  return (
    <View style={s.panel}>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          setVerified(false);
          setAttached(false);
          drafts.current = {};
          toggle(!open);
        }}
        style={s.button}
      >
        <Text style={s.bold}>{open ? 'Close FamilyBridge handoff' : 'Open FamilyBridge handoff'}</Text>
      </TouchableOpacity>
      {open && (
        <Text style={s.body}>
          You can start before the intervention. Use your active FamilyBridge Provider account with the same verified
          email in both apps. Starting a group links the accounts. You can unlink them in FamilyBridge Tasks.
        </Text>
      )}
      {open && !verified && <VerifyMailbox onVerified={() => setVerified(true)} />}
      {open && verified && (
        <CareWorkspace key={String(revision)} caseId={caseId} userId={props.userId}
          assessment={assessment} onAttached={setAttached} revision={revision} drafts={drafts} />
      )}
      {open && verified && !attached && <FamilyInvite caseId={caseId} assessment={assessment} changed={()=>refresh(n=>n+1)} />}
      {open && !attached && 'assessment' in props && <Draft {...props} verified={verified} />}
      {open && <Progress key={String(verified)} caseId={caseId} verified={verified} changed={()=>refresh(n=>n+1)} />}
    </View>
  );
}

function VerifyMailbox({ onVerified }: { onVerified: () => void }) {
  const [state, update] = useState('checking');
  const [value, type] = useState('');
  const [busy, wait] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  async function check(mailbox: 'status' | 'request' | 'verify') {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    try {
      const { data, error } = await supabase.functions.invoke('family-starter', {
        body: { mailbox, ...(mailbox === 'verify' ? { verificationCode: value } : {}) },
        timeout: 15000,
      });
      if (!alive.current) return;
      if (error || !data?.status) throw Error();
      if (data.status === 'verified') {
        onVerified();
        return;
      }
      update(data.status);
      if (mailbox !== 'status') type('');
    } catch {
      if (alive.current) update('error');
    } finally {
      lock.current = false;
      if (alive.current) wait(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    void check('status');
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <View style={s.option}>
      <Text style={s.bold}>Verify your ReferralFit email before connecting</Text>
      <Text style={s.body}>
        Request an eight-digit code at your sign-in address. It expires in 10 minutes. This code is separate from the
        FamilyBridge transfer code.
      </Text>
      {state === 'checking' || state === 'error' ? (
        <TouchableOpacity
          accessibilityRole="button"
          style={s.button}
          disabled={busy}
          onPress={() => void check('status')}
        >
          <Text>{busy ? 'Checking…' : 'Check email verification'}</Text>
        </TouchableOpacity>
      ) : (
        <>
          {state === 'sent' && <Text accessibilityRole="alert">Check your email for the verification code.</Text>}
          {state === 'limited' && (
            <Text accessibilityRole="alert">
              Please wait before requesting another code. You can request up to three per hour.
            </Text>
          )}
          {state === 'invalid' && (
            <Text accessibilityRole="alert">Code invalid or expired. Try again or request a new one.</Text>
          )}
          <TouchableOpacity
            accessibilityRole="button"
            style={s.button}
            disabled={busy}
            onPress={() => void check('request')}
          >
            <Text>Email me a verification code</Text>
          </TouchableOpacity>
          <TextInput
            accessibilityLabel="Email verification code"
            style={s.option}
            value={value}
            editable={!busy}
            keyboardType="number-pad"
            maxLength={8}
            placeholder="8-digit email code"
            placeholderTextColor={COLORS.inkSoft}
            onChangeText={(v) => type(v.replace(/[^0-9]/g, ''))}
          />
          <TouchableOpacity
            accessibilityRole="button"
            style={s.button}
            disabled={busy || value.length !== 8}
            onPress={() => void check('verify')}
          >
            <Text>Verify email</Text>
          </TouchableOpacity>
        </>
      )}
      {state === 'error' && (
        <Text accessibilityRole="alert">
          Unable to verify your address. Check your sign-in and connection, then retry.
        </Text>
      )}
    </View>
  );
}

function FamilyInvite({ caseId, assessment, changed }: { caseId: string; assessment?: FamilyAssessment; changed:()=>void }) {
  const [group, created] = useState('');
  const [consent, authorize] = useState(false);
  const [custom, customize] = useState(false);
  const [selected, choose] = useState<Topic[]>(['preparation']);
  const [code, setCode] = useState('');
  const [practice, enter] = useState('');
  const [message, say] = useState('');
  const [busy, wait] = useState(false);
  const pending = useRef(false);
  const link = code ? 'https://familybridgeapp.com/connect/' + code : '';
  async function prepare() {
    if (pending.current || !consent || !selected.length) return;
    pending.current = true;
    wait(true);
    say('');
    setCode('');
    try {
      const { data, error } = await supabase.functions.invoke('family-starter', {
        body: {
          group: true,
          topics: selected,
          authorized: true,
          caseId,
          assessmentId: assessment?.id,
          practice: practice || null,
        },
        timeout: 20000,
      });
      if (error || !data?.reference || !/^[A-F0-9]{8}$/.test(data.reference)) throw Error();
      created('Group ' + data.reference + ' is in your FamilyBridge Inbox until ' + new Date(data.expires).toLocaleDateString() +
        '. ' + (data.unchanged ? 'Your earlier topics were kept. ' : '') +
        'For a connected family open Tasks → Open ReferralFit draft. Match this reference before attaching.' +
        (data.code ? '' : ' No new invitation is available at current practice capacity.'));
      setCode(data.code || '');
      changed();
    } catch {
      say(
        'Unable to verify one available practice. Check your active Provider plan, matching verified email and family capacity. If you use multiple practices, enter the family connect code.',
      );
    } finally {
      pending.current = false;
      wait(false);
    }
  }
  async function share() {
    if (!link || pending.current) return;
    pending.current = true;
    wait(true);
    say('');
    const message =
      'Connect with my practice in FamilyBridge. Sign in to your existing family or create a new one, then choose what to share. ' +
      link;
    try {
      if (Platform.OS === 'web') {
        if (navigator.share) await navigator.share({ text: message });
        else {
          await navigator.clipboard.writeText(message);
          say('Invitation copied. Check the recipient before sending.');
        }
      } else await Share.share({ message });
    } catch {
      say('Invitation not confirmed. You can copy the link above.');
    } finally {
      pending.current = false;
      wait(false);
    }
  }
  return (
    <View style={s.option}>
      <Text style={s.bold}>Start an intervention group</Text>
      <Text style={s.body}>
        Prepare a private group for seven days. Only selected topic labels go to your FamilyBridge Provider inbox.
        No names, assessment answers or contact details are sent. The family chooses whether to connect. Sharing an
        invitation is a separate step.
      </Text>
      {!group && <>
        {assessment && <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded: custom}} style={s.button}
          disabled={busy} onPress={() => customize(!custom)}>
          <Text style={s.bold}>{custom ? 'Hide topics' : 'Choose group topics'}</Text>
        </TouchableOpacity>}
        {assessment && custom ? (Object.keys(templates) as Topic[]).map(topic => (
          <TouchableOpacity key={topic} accessibilityRole="checkbox" accessibilityState={{ checked: selected.includes(topic) }}
            disabled={busy} onPress={() => { authorize(false); choose(old => old.includes(topic) ? old.filter(t => t !== topic) : [...old, topic]); }}
            style={s.button}>
            <Text style={s.body}>{selected.includes(topic) ? '☑ ' : '☐ '}{templates[topic]}</Text>
          </TouchableOpacity>
        )) : <Text style={s.body}>{selected.map(topic => templates[topic]).join(' ')}</Text>}
        <TouchableOpacity accessibilityRole="checkbox" accessibilityState={{ checked: consent }} disabled={busy}
          style={s.button} onPress={() => authorize(!consent)}>
          <Text style={s.bold}>{consent ? '☑ ' : '☐ '}I have permission to prepare this group and share these topics with my FamilyBridge account.</Text>
        </TouchableOpacity>
      </>}
      {!!group && <Text selectable style={s.bold}>{group}</Text>}
      {!group && !!message && (
        <TextInput
          accessibilityLabel="Practice family connect code"
          editable={!busy}
          placeholder="Family connect code (optional)"
          value={practice}
          maxLength={8}
          style={s.option}
          onChangeText={(v) => { authorize(false); enter(v.toUpperCase().replace(/[^A-Z0-9]/g, '')); }}
        />
      )}
      {code ? (
        <>
          <Text selectable>{link}</Text>
          <TouchableOpacity accessibilityRole="button" style={s.button} disabled={busy} onPress={() => void share()}>
            <Text style={s.bold}>Share invitation</Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            style={s.button}
            disabled={busy}
            onPress={() => {
              if (pending.current) return;
              setCode('');
              created('');
              authorize(false);
              say('');
              enter('');
            }}
          >
            <Text>Hide invitation</Text>
          </TouchableOpacity>
          <Text style={s.body}>
            This invitation includes only your practice code. You can discard the private group in FamilyBridge Inbox.
          </Text>
        </>
      ) : (
        !group && <TouchableOpacity accessibilityRole="button" style={s.button} disabled={busy || !consent || !selected.length} onPress={() => void prepare()}>
          <Text style={s.bold}>{busy ? 'Checking provider…' : 'Create or find FamilyBridge group'}</Text>
        </TouchableOpacity>
      )}
      {!!message && <Text accessibilityRole="alert">{message}</Text>}
    </View>
  );
}

const stageNames: Record<CareStage, string> = {
  acceptance: 'Clinical acceptance',
  admission: 'Admission confirmed',
  transition: 'Discharge planning',
  aftercare: 'Aftercare',
};

function Draft({ assessment, userId, hasKey, verified }: Props & { verified: boolean }) {
  const [stage, setStage] = useState<CareStage | null>(null);
  const [includeStage, include] = useState(false);
  const [stageError, setStageError] = useState(false);
  const [revision, reload] = useState(0);
  useEffect(() => {
    if (!verified) return;
    let alive = true;
    setStageError(false);
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('assessment_care_stage', { p_assessment: assessment.id });
        if (error || (data !== null && !Object.prototype.hasOwnProperty.call(careSteps, data))) throw Error();
        if (alive) setStage(data);
      } catch {
        if (alive) setStageError(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [assessment.id, verified, revision]);
  const reasons = suggestedTopics(assessment.answers);
  const candidates = Object.keys(reasons);
  const [chosen, select] = useState<Topic[]>([]);
  const total = chosen.length + (stage && includeStage ? 1 : 0);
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
      if (
        !verified ||
        !confirmed ||
        !total ||
        (chosen.length > 0 && !validTopics(chosen)) ||
        !/^[a-f0-9]{32}$/.test(code)
      )
        return;
      const { data, error } = await supabase.functions.invoke('family-starter', {
        body: {
          caseId: assessment.caseId,
          assessmentId: assessment.id,
          code,
          topics: chosen,
          ...(includeStage && stage ? { stage } : {}),
          authorized: true,
        },
        timeout: 20000,
      });
      if (error || data?.received !== true) throw Error();
      change('');
      done(true);
    } catch {
      if (send) {
        confirm(false);
        setStage(null);
        include(false);
        reload((v) => v + 1);
      }
      say(
        send
          ? 'Delivery unconfirmed. Check FamilyBridge Tasks before retrying. Verify your Provider plan, matching verified emails, code and permissions.'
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
        Choose tasks for a connected family. FamilyBridge receives selected topic codes and account verification data.
        Your assessment and insurance details stay here.
      </Text>
      {verified && (
        <View style={s.option}>
          <Text style={s.bold}>Treatment coordination</Text>
          {stage && (
            <TouchableOpacity
              accessibilityRole="checkbox"
              accessibilityState={{ checked: includeStage }}
              disabled={busy}
              style={[s.option, includeStage && s.selected]}
              onPress={() => {
                include(!includeStage);
                confirm(false);
              }}
            >
              <Text style={s.bold}>
                {includeStage ? '✓ ' : '+ '}
                {stageNames[stage]}
              </Text>
              <Text>{careSteps[stage]}</Text>
              <Text style={s.body}>
                Include this stage and task in the private provider draft. No program name, dates, notes or insurance
                details are sent.
              </Text>
            </TouchableOpacity>
          )}
          {!stage && (
            <Text>
              {stageError ? 'Care stage unavailable. Other tasks can still be sent.' : 'No confirmed stage loaded.'}
            </Text>
          )}
          <TouchableOpacity
            accessibilityRole="button"
            disabled={busy}
            style={s.button}
            onPress={() => {
              setStage(null);
              include(false);
              confirm(false);
              reload((v) => v + 1);
            }}
          >
            <Text>Refresh care stage</Text>
          </TouchableOpacity>
        </View>
      )}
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
        disabled={busy || !verified || !confirmed || !total || !/^[a-f0-9]{32}$/.test(code)}
        style={[
          s.send,
          (!verified || !confirmed || !total || !/^[a-f0-9]{32}$/.test(code)) && {
            backgroundColor: COLORS.inkSoft,
          },
        ]}
        onPress={() => void run(true)}
      >
        <Text style={s.white}>{busy ? 'Working…' : 'Send draft to FamilyBridge (' + total + ')'}</Text>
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
function Progress({ caseId, verified, changed }: { caseId: string; verified: boolean; changed:()=>void }) {
  const [confirmStop, askStop] = useState(false);
  const [stopped, markStopped] = useState(false);
  const [open, toggle] = useState(false),
    [summary, show] = useState<Counts>(),
    [code, type] = useState(''),
    [ok, approve] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(false);
  const lock = useRef(false);
  const wasConnected = useRef(false);
  useEffect(() => {
    if (!summary?.connected) return;
    // Clear stale counts while the panel is left open. Refresh requires a fresh access check.
    const remaining = summary.expires ? Date.parse(summary.expires) - Date.now() : 0;
    const timer = setTimeout(
      () => show((current) => (current === summary ? undefined : current)),
      Math.max(0, Math.min(60000, remaining)),
    );
    return () => clearTimeout(timer);
  }, [summary]);
  async function update(progress: 'read' | 'pair' | 'stop') {
    if (lock.current || (!verified && progress !== 'stop')) return;
    lock.current = true;
    askStop(false);
    markStopped(false);
    wait(true);
    fail(false);
    // A failed pairing keeps the form and its short-lived code for another try.
    if (progress !== 'pair') show(undefined);
    try {
      const { data, error } = await supabase.functions.invoke('family-starter', {
        body: { progress, caseId, ...(progress === 'pair' ? { code, authorized: ok } : {}) },
        timeout: 20000,
      });
      if (error || typeof data?.connected !== 'boolean') throw Error();
      if (progress === 'stop') {
        if (data.connected) throw Error();
        markStopped(true);
      }
      // Looking at progress that was never connected changes nothing above.
      if (progress !== 'read' || (wasConnected.current && !data.connected)) changed();
      wasConnected.current = data.connected;
      show(data);
      if (progress !== 'read' || data.connected) {
        type('');
        approve(false);
      }
    } catch {
      fail(true);
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  // Revocation remains available if the mailbox proof expires or a read fails.
  const disconnect = (
    <>
      <TouchableOpacity
        accessibilityRole="button"
        style={s.button}
        disabled={busy}
        onPress={() => (confirmStop ? void update('stop') : askStop(true))}
      >
        <Text>{confirmStop ? 'Confirm disconnect for this case' : 'Disconnect progress'}</Text>
      </TouchableOpacity>
      {confirmStop && (
        <TouchableOpacity accessibilityRole="button" style={s.button} onPress={() => askStop(false)}>
          <Text>Cancel</Text>
        </TouchableOpacity>
      )}
    </>
  );
  if (!verified)
    return (
      <View style={s.panel}>
        {error && <Text accessibilityRole="alert">Disconnect unconfirmed. Retry or stop sharing in FamilyBridge.</Text>}
        {stopped ? <Text>Progress disconnected.</Text> : disconnect}
      </View>
    );
  return (
    <View style={s.panel}>
      <TouchableOpacity
        accessibilityRole="button"
        style={s.button}
        disabled={busy}
        onPress={() => {
          askStop(false);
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
            Separate permission is required. Attached plans count only approved plan tasks since permission began.
            Older connections count this provider’s tasks for the family. Individual details require each person’s separate opt-in.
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
            </>
          )}
          {stopped && <Text>Progress disconnected.</Text>}
          {!busy && summary?.connected !== false && disconnect}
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
              Progress unavailable. If you requested a disconnect, it is unconfirmed. Refresh to retry or stop sharing
              in FamilyBridge. Otherwise check your Provider plan, verified emails and permission.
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
