import { useEffect, useRef, useState } from 'react';
import { AppState, Platform, Share, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { supabase } from '../../lib/supabase';
import { getAnthropicKey } from '../../lib/outreach-api';
import { invokeAssist } from '../../lib/ai-assist-api';
import { countUse } from '../../lib/usage';
import { SafetyMenu } from '../../lib/ContentSafety';
import { assessmentAlerts, type FamilyAssessment } from '../../lib/family-assessment';
import { suggestedTopics, templates } from '../../lib/family-starter';
import {
  type Draft,
  type Focus,
  type PlanStatus,
  type Person,
  type Report,
  manualPlan,
  familySummary,
  followUp,
  jobs,
  label,
  needs,
  obstacles,
  strengths,
  support,
  trend,
  milestones,
} from '../../lib/care-plan';
import { COLORS } from '../theme';

const s = StyleSheet.create({
  panel: {
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.white,
  },
  header: { fontSize: 17, fontWeight: '800', color: COLORS.forest },
  body: { fontSize: 14, color: COLORS.inkSoft, lineHeight: 20 },
  bold: { fontWeight: '700', color: COLORS.ink, fontSize: 14 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    minHeight: 44,
    padding: 10,
    backgroundColor: COLORS.mintPale,
  },
  selected: { backgroundColor: COLORS.forest },
  field: {
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 10,
    minHeight: 44,
    color: COLORS.ink,
  },
  note: { color: COLORS.inkSoft, fontSize: 13, lineHeight: 18 },
  warn: { color: '#8A351C', fontWeight: '600' },
});
const date = (x: string) => new Date(x).toLocaleDateString();
function Button({
  title,
  run,
  on,
  disabled,
}: {
  title: string;
  run: () => void;
  on?: boolean;
  disabled?: boolean;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ selected: !!on, disabled: !!disabled }}
      disabled={disabled}
      style={[s.button, on && s.selected, disabled && { opacity: 0.55 }]}
      onPress={run}
    >
      <Text style={[s.bold, on && { color: COLORS.white }]}>{title}</Text>
    </TouchableOpacity>
  );
}
async function send(caseId: string, care: string, fields: Record<string, unknown> = {}) {
  const { data, error } = await supabase.functions.invoke('family-starter', {
    body: { caseId, care, authorized: true, ...fields },
    timeout: 20000,
  });
  if (error || !data || data.ok === false) throw Error();
  return data;
}
type Contact = { id: string; name: string; relationship: string };
function Participants({ caseId, plan, sharing, refresh }: {
  caseId: string;
  plan: PlanStatus;
  sharing: { current: boolean };
  refresh: () => void;
}) {
  const [list, set] = useState<Contact[]>(),
    [id, pick] = useState(''),
    [job, role] = useState<keyof typeof jobs>('participant');
  const [message, say] = useState(''),
    [busy, wait] = useState(false),
    [consent, confirm] = useState(false),
    [code, ticket] = useState('');
  const lock = useRef(false);
  const [invitations, updateInvitations] = useState(plan.invitations ?? []);
  const current = invitations.find((i) => i.contact === id);
  const selected = list?.find((c) => c.id === id);
  async function run(action: string) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    say('');
    try {
      if (action === 'load') {
        const r = await supabase
          .from('case_contacts')
          .select('id,name,relationship')
          .eq('case_id', caseId)
          .order('name');
        if (r.error) throw Error();
        set(r.data ?? []);
      } else if (action === 'share') {
        const message =
          'You are invited to join a family in FamilyBridge. Choose whether to join. A family approver must accept your request. Please keep this one-time link private. https://familybridgeapp.com/join/' +
          code;
        if (Platform.OS === 'web') {
          if (navigator.share) await navigator.share({ text: message });
          else await navigator.clipboard.writeText(message);
        } else {
          // Android reports the share as done as soon as the sheet opens, so
          // the flag is lowered when the app is active again instead.
          sharing.current = Platform.OS === 'android';
          try {
            await Share.share({ message });
          } catch (error) {
            sharing.current = false;
            throw error;
          }
        }
        say('Confirm below only after you send the link to the intended person.');
      } else {
        const data = await send(caseId, action, { contact: id, job, revision: current?.revision });
        if (action === 'invite') {
          if (!/^[A-F0-9]{12}$/.test(data.code)) throw Error();
          if (!data.revision) throw Error();
          updateInvitations([
            ...invitations.filter((i) => i.contact !== id),
            {
              contact: id,
              job,
              revision: data.revision,
              state: 'prepared',
              expires: new Date(Date.now() + 7 * 86400000).toISOString(),
            },
          ]);
          ticket(data.code);
          confirm(false);
        } else {
          ticket('');
          pick('');
          confirm(false);
          refresh();
        }
      }
    } catch {
      say('Not confirmed. Check the recipient and refresh before trying again.');
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  const states = {
    prepared: 'Ready to send',
    sent: 'Sent · awaiting response',
    approval: 'Awaiting family approval',
    joined: 'Joined',
    expired: 'Expired',
  };
  return (
    <View style={s.panel}>
      <Text style={s.header}>Intervention participants</Text>
      {!plan.allowInvites ? (
        <Text style={s.body}>
          A family approver can enable individual invitations in FamilyBridge under Tasks → Personal support and
          permissions.
        </Text>
      ) : null}
      <Text style={s.note}>
        Import participants into the case first. Choose one person at a time. Support roles do not grant access.
        Names, phone numbers and emails stay here.
      </Text>
      {!list ? (
        <Button title="Review case contacts" disabled={busy} run={() => void run('load')} />
      ) : (
        <>
          {!list.length && (
            <Text style={s.body}>No contacts yet. Add or import participants in the case file.</Text>
          )}
          {list.map((c) => {
            const state = invitations.find((i) => i.contact === c.id);
            return (
              <Button
                key={c.id}
                disabled={busy}
                title={[c.name, c.relationship, state && jobs[state.job], state && states[state.state]]
                  .filter(Boolean)
                  .join(' · ')}
                on={c.id === id}
                run={() => {
                  pick(c.id);
                  role(state?.job ?? 'participant');
                  confirm(false);
                  ticket('');
                  say('');
                }}
              />
            );
          })}
          {selected && plan.allowInvites && current?.state !== 'joined' && current?.state !== 'approval' && (
            <>
              {code ? (
                <>
                  <Text style={s.bold}>For {selected.name} only · expires in seven days</Text>
                  <Text style={s.body} selectable>
                    {'https://familybridgeapp.com/join/' + code}
                  </Text>
                  <Button title="Share or copy private invitation" disabled={busy} run={() => void run('share')} />
                  <Button title="I sent this invitation" disabled={busy} run={() => void run('sent')} />
                </>
              ) : (
                <>
                  {current?.state === 'prepared' && (
                    <>
                      <Text style={s.note}>
                        If you already shared the current link with {selected.name}, confirm it here. Replacing it
                        makes the previous link unusable.
                      </Text>
                      <Button title="I sent this invitation" disabled={busy} run={() => void run('sent')} />
                    </>
                  )}
                  <Text style={s.bold}>Choose a support role</Text>
                  <View style={s.row}>
                    {(Object.keys(jobs) as (keyof typeof jobs)[]).map((k) => (
                      <Button
                        key={k}
                        title={jobs[k]}
                        on={k === job}
                        disabled={busy}
                        run={() => {
                          role(k);
                          confirm(false);
                        }}
                      />
                    ))}
                  </View>
                  <Button
                    on={consent}
                    title={
                      (consent ? '✓ ' : '') +
                      'I have permission to invite ' +
                      selected.name +
                      ' and share their invitation status.'
                    }
                    disabled={busy}
                    run={() => confirm(!consent)}
                  />
                  <Button
                    disabled={busy || !consent}
                    title={current ? 'Replace invitation and invalidate old link' : 'Prepare one-time invitation'}
                    run={() => void run('invite')}
                  />
                </>
              )}
              {(current || code) && (
                <Button disabled={busy} title="Cancel unused link" run={() => void run('cancel')} />
              )}
            </>
          )}
        </>
      )}
      {!!message && (
        <Text accessibilityRole="alert" style={s.body}>
          {message}
        </Text>
      )}
    </View>
  );
}

function ReviewPeriod({report}:{report:Report}){
  const [days,setDays]=useState(30);
  const requested=Date.parse(report.asOf)-days*86400000;
  const start=Math.max(requested,Date.parse(report.since));
  const members=report.people.map(p=>({...p,history:p.history.filter(x=>Date.parse(x.at)>=start)})).filter(p=>p.history.length);
  const priorities=Object.entries(needs).map(([key,name])=>({name,count:members.filter(p=>p.history.some(x=>x.need===key)).length})).filter(p=>p.count>=2);
  return <>
    <Text style={s.header}>Check-ins by review period</Text>
    <View style={s.row}>{[7,30,60,90,180,365].map(n=><Button key={n} title={n+' days'} on={n===days} run={()=>setDays(n)}/>)}</View>
    <Text style={s.note}>Only available check-ins from current contributors since {date(new Date(start).toISOString())}. Permission and history limits may shorten the period. Missing days are unknown.</Text>
    <Text style={s.bold}>Family system · {members.length} contributors</Text>
    <Text style={s.body}>{priorities.map(x=>x.name+' · '+x.count).join(' · ')||'No priority shared by two or more contributors in this period.'}</Text>
    <Text style={s.bold}>Individual observations</Text>
    {members.map(p=><View key={p.key}>
      <Text style={s.bold}>{p.alias} · {p.history.length} check-ins</Text>
      <Text style={s.body}>{trend(p)}</Text>
      <Text style={s.body}>{followUp(p)}</Text>
    </View>)}
  </>;
}
function FamilyReport({ report }: { report: Report }) {
  const x = familySummary(report);
  return (
    <View style={s.panel}>
      <Text style={s.header}>Family system</Text>
      <Text style={s.note}>
        Plan assignments since {date(report.since)} · checked {new Date(report.asOf).toLocaleString()}
      </Text>
      <Text style={s.bold}>
        {x.done} of {x.total} completed · {x.late} overdue · {x.total - x.done - x.late} other open
      </Text>
      <Text style={s.body}>{x.advice}</Text>
      {x.next && (
        <Text style={s.bold}>
          Earliest open commitment · {label(x.next.stage)} · {x.next.due}
        </Text>
      )}
      {report.stages.map((w) => (
        <Text key={w.stage} style={s.body}>
          {label(w.stage)} · {w.done}/{w.total} complete · {w.late} overdue
          {w.last_done ? ' · Last completion ' + date(w.last_done) : ''}
        </Text>
      ))}
      {!!x.review && <Text style={s.body}>Next review · {x.review}</Text>}
      <Text style={s.bold}>Participation</Text>
      <Text style={s.body}>
        {x.contributors} sharing personal check-ins · {x.assigned} with individual assignments · {x.withCompletion}{' '}
        with a completed step
      </Text>
      {!!x.assets.length && (
        <Text style={s.body}>Strengths reported by at least two people · {x.assets.join(', ')}</Text>
      )}
      {x.barriers.map((item) => (
        <Text key={item} style={s.body}>
          Shared barrier · {item}
        </Text>
      ))}
      <Text style={s.bold}>Shared priorities</Text>
      <Text style={s.body}>
        {x.common.length
          ? 'Reported by at least two contributors · ' + x.common.join(', ')
          : 'No repeated priority in the available check-ins. Ask the family which concern to address together.'}
      </Text>
      <Text style={s.note}>
        Only plan-linked assignments are counted. Participation is voluntary. These numbers do not establish
        wellbeing or recovery.
      </Text>
    </View>
  );
}
function Individual({ p }: { p: Person }) {
  const done = p.work.filter((w) => w.done).length;
  return (
    <View style={s.panel}>
      <Text style={s.header}>
        {p.alias} · {needs[p.need]}
      </Text>
      <Text style={s.note}>
        Self-reported {date(p.at)} · {p.confidence}/5 confidence in taking one step
      </Text>
      <Text style={s.body}>{trend(p)}</Text>
      <Text style={s.body}>
        Strength · {strengths[p.strength]}
        {'\n'}Barrier · {obstacles[p.obstacle]}
        {'\n'}Preferred support · {support[p.help]}
      </Text>
      <Text style={s.bold}>Recent check-ins</Text>
      {p.history.map((v, i) => (
        <Text key={i} style={s.body}>
          {date(v.at)} · {needs[v.need]} · {v.confidence}/5 · {obstacles[v.obstacle]} · {strengths[v.strength]}
        </Text>
      ))}
      <Text style={s.bold}>
        {done} of {p.work.length} individual assignments completed
      </Text>
      {p.work.map((w, i) => (
        <Text style={s.body} key={i}>
          {label(w.stage)} · {w.done ? 'Completed ' + date(w.done) : (w.late ? 'Overdue ' : 'Due ') + w.due}
        </Text>
      ))}
      <Text style={s.bold}>Support to discuss privately</Text>
      <Text style={s.body}>{followUp(p)}</Text>
    </View>
  );
}

const sections = {
  cycle: 'Family pattern to explore',
  clarify: 'Question for the family',
  strength: 'Strength to build on',
  roles: 'Owner and backup',
  practice: 'Rehearsal',
  backup: 'If the step is missed',
  measure: 'How to review progress',
  firstWeek: 'First week',
  individual: 'Individual adaptation',
};
// The member's own wording and its request id, kept in memory while the panel
// rechecks permission (an app switch, a new progress connection). Sending again
// with the same id cannot create a second proposal.
export type KeptDrafts = Record<string, { draft: Draft; days: number; request: string }>;
const draftKey = (stage: Focus, person?: Person) => stage + ':' + (person?.key ?? '');
type Context = { caseId: string; userId: string; assessment?: FamilyAssessment; plan: PlanStatus; report?: Report };
function Composer({
  ctx,
  stage,
  person,
  confirmedStage,
  drafts,
  close,
}: {
  ctx: Context;
  stage: Focus;
  person?: Person;
  confirmedStage: boolean;
  drafts: { current: KeptDrafts };
  /** `live` is false when the draft was hidden before the reply arrived. */
  close: (sent: boolean, live: boolean) => void;
}) {
  const id = draftKey(stage, person);
  const [kept] = useState(() => drafts.current[id]);
  const [draft, set] = useState<Draft>(() => kept?.draft ?? manualPlan(stage, person)),
    [days, due] = useState(kept?.days ?? 3),
    [ok, agree] = useState(false),
    [busy, wait] = useState(false);
  const [message, say] = useState(''),
    [consent, ai] = useState(false),
    [request] = useState(() => kept?.request ?? randomUUID());
  const lock = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    drafts.current[id] = { draft, days, request };
  }, [draft, days]);
  const indicators = ctx.assessment ? suggestedTopics(ctx.assessment.answers) : {};
  async function runPlan(useAI: boolean) {
    if (lock.current || (useAI ? !consent : !ok)) return;
    lock.current = true;
    wait(true);
    say('');
    try {
      if (useAI) {
        const key = await getAnthropicKey(ctx.userId);
        if (!key) {
          say('Add an AI key in Workspace settings or use the editable plan.');
          return;
        }
        const next = (await invokeAssist(
          'care_plan',
          {
            caseId: ctx.caseId,
            stage,
            person: person?.key,
            at: person?.at,
            consent,
            candidates: Object.keys(indicators),
            includeProgress: !!ctx.report,
          },
          key,
        )) as Draft;
        if (!alive.current) return;
        if (!next?.title || !next.detail || !next.firstWeek) throw Error();
        countUse('ai_draft');
        set(next);
        agree(false);
        say('AI suggestion. Check accuracy, consent and safety before using it.');
      } else {
        const result = await send(ctx.caseId, 'propose', {
          request,
          stage,
          confirmedStage,
          assessmentId: ctx.assessment?.id,
          person: person?.key,
          at: person?.at,
          title: draft.title.trim(),
          detail: draft.detail.trim(),
          days,
        });
        if (result.ok !== true) throw Error();
        if (drafts.current[id]?.request === request) delete drafts.current[id];
        close(true, alive.current);
      }
    } catch {
      if (alive.current)
        say(
          useAI
            ? 'AI review unavailable. Refresh permissions or use the manual plan.'
            : 'Delivery unconfirmed. Check FamilyBridge before retrying. If it arrived, close this draft and start a new one for any changes. Refresh if the stage or permission changed.',
        );
    } finally {
      lock.current = false;
      if (alive.current) wait(false);
    }
  }
  return (
    <View style={s.panel}>
      <Text style={s.header}>
        {person ? person.alias : 'Family'} · {label(stage)}
      </Text>
      <Text style={s.note}>
        Private coaching notes. Validate these ideas with the family. They disappear when you close this draft and
        stay out of the task.
      </Text>
      {ctx.assessment && assessmentAlerts(ctx.assessment).length > 0 && (
        <Text style={s.warn}>Review the assessment safety flags before planning or sharing.</Text>
      )}
      {Object.values(indicators).map((v) => (
        <Text style={s.body} key={v}>
          {v}
        </Text>
      ))}
      {ctx.plan.aiAllowed && (!person || person.ai) ? (
        <>
          <Text style={s.note}>
            Optional Anthropic review uses selected topics, structured assessment indicators and authorized progress
            including common themes from people who allow AI
            {person ? ' plus this person’s approved responses' : ''}. No names, contact information, free text or
            insurance details go to the model. Generating replaces the draft.
          </Text>
          <Button
            title={(consent ? '✓ ' : '') + 'I have permission for this AI review'}
            disabled={busy}
            on={consent}
            run={() => ai(!consent)}
          />
          <Button
            title="Generate detailed coaching plan"
            disabled={!consent || busy}
            run={() => void runPlan(true)}
          />
          <SafetyMenu target={{ kind: 'ai' }} initialFeature="assessment" />
        </>
      ) : (
        <Text style={s.note}>Manual planning only. Separate AI permission is required.</Text>
      )}
      {(Object.keys(sections) as (keyof typeof sections)[]).map((k) => (
        <View key={k}>
          <Text style={s.bold}>{sections[k]}</Text>
          <Text style={s.body}>{draft[k]}</Text>
        </View>
      ))}
      <Text style={s.header}>Proposed family task</Text>
      <Text style={s.note}>
        Only the title, guidance, topic, recipient and due interval go to the provider for approval. The family may
        see the approved assignment. Exclude sensitive details.
      </Text>
      <TextInput
        accessibilityLabel="Proposed title"
        style={s.field}
        editable={!busy}
        maxLength={100}
        value={draft.title}
        onChangeText={(title) => {
          agree(false);
          set({ ...draft, title });
        }}
      />
      <TextInput
        accessibilityLabel="Proposed guidance"
        style={s.field}
        editable={!busy}
        multiline
        maxLength={800}
        value={draft.detail}
        onChangeText={(detail) => {
          agree(false);
          set({ ...draft, detail });
        }}
      />
      <View style={s.row}>
        {[1, 3, 7, 14].map((n) => (
          <Button
            key={n}
            title={n + ' day' + (n === 1 ? '' : 's')}
            disabled={busy}
            on={days === n}
            run={() => {
              agree(false);
              due(n);
            }}
          />
        ))}
      </View>
      <Button
        title={
          (ok ? '✓ ' : '') +
          'I confirm this focus or milestone, recipient and permission to send this wording for review.'
        }
        on={ok}
        disabled={busy}
        run={() => agree(!ok)}
      />
      <Button
        title={busy ? 'Working…' : 'Send for private review in FamilyBridge'}
        disabled={busy || !ok || !draft.title.trim() || !draft.detail.trim()}
        run={() => void runPlan(false)}
      />
      <Button title="Close without sending" disabled={busy} run={() => { delete drafts.current[id]; close(false, true); }} />
      {!!message && (
        <Text style={s.warn} accessibilityRole="alert">
          {message}
        </Text>
      )}
    </View>
  );
}
type Props = {
  caseId: string;
  userId: string;
  assessment?: FamilyAssessment;
  onAttached: (attached: boolean) => void;
  revision: number;
  drafts: { current: KeptDrafts };
};
export function CareWorkspace({ caseId, userId, assessment, onAttached, revision, drafts }: Props) {
  const [plan, set] = useState<PlanStatus>(),
    [report, show] = useState<Report>(),
    [message, say] = useState(''),
    [busy, wait] = useState(false);
  const [section, open] = useState<'contacts' | 'plan' | 'report'>();
  const [selected, pick] = useState<{ stage: Focus; person?: Person; confirmed: boolean }>();
  const [stage, suggest] = useState<Focus>();
  const [sent, note] = useState('');
  const version = useRef(0);
  const sharing = useRef(false);
  function clear() {
    version.current++;
    show(undefined);
    pick(undefined);
    set(undefined);
    open(undefined);
    wait(false);
    suggest(undefined);
  }
  async function refresh(next?: typeof section) {
    const run = ++version.current;
    wait(true);
    say('');
    show(undefined);
    pick(undefined);
    open(undefined);
    suggest(undefined);
    try {
      const latest = (await send(caseId, 'status')) as PlanStatus;
      if (version.current !== run) return;
      set(latest);
      onAttached(latest.state === 'attached');
      if (latest.state !== 'attached') return;
      open(next);
      if (next === 'report') {
        const r = (await send(caseId, 'report')) as Report;
        if (version.current !== run) return;
        if (!Array.isArray(r?.people) || !Array.isArray(r?.stages) || !(Date.parse(r.expires) > Date.now()))
          throw Error();
        show(r);
      }
      if (next === 'plan' && assessment) {
        const r = await supabase.rpc('assessment_care_stage', { p_assessment: assessment.id });
        if (version.current === run && r.data && Object.hasOwn(milestones, r.data)) suggest(r.data);
      }
    } catch {
      if (version.current === run) {
        if (next !== 'report') set(undefined);
        say(
          next === 'report'
            ? 'Check separate progress permission below. Pair this case to the same family and refresh.'
            : 'Could not verify the handoff. Check your account and connection, then refresh.',
        );
      }
    } finally {
      if (version.current === run) wait(false);
    }
  }
  useEffect(() => {
    void refresh();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') sharing.current = false;
      // Android's share sheet sends the app to the background. Clearing then
      // would take away the one-time link being shared.
      if (s === 'background' && !sharing.current) {
        clear();
        say('Refresh to recheck permission.');
      }
    });
    return () => {
      version.current++;
      sub.remove();
    };
  }, [caseId, userId, revision]);
  useEffect(() => {
    if (!report) return;
    const timer = setTimeout(
      () => {
        clear();
        say('Refresh to recheck permission.');
      },
      Math.min(300000, Math.max(0, Date.parse(report.expires) - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [report]);
  async function mark() {
    const current = ++version.current;
    wait(true);
    try {
      await send(caseId, 'shared');
      if (version.current !== current) return;
      await refresh();
    } catch {
      if (version.current !== current) return;
      say('Unable to confirm. Refresh before retrying.');
      wait(false);
    }
  }
  const complete = plan?.state === 'attached';
  const priorities = [
    ...new Set([
      ...(plan?.topics ?? []),
      ...Object.keys(assessment ? suggestedTopics(assessment.answers) : {}),
      ...Object.keys(templates),
    ]),
  ] as Focus[];
  const choose = (focus: Focus, p?: Person, confirmed = false) => {
    note('');
    pick({ stage: focus, person: p, confirmed });
  };
  return (
    <View style={s.panel}>
      <Text style={s.header}>FamilyBridge status</Text>
      <Text style={s.body}>✓ Verified ReferralFit email</Text>
      {plan?.state === 'none' && (
        <Text style={s.body}>No group found. Create a group below to check Provider access.</Text>
      )}
      {plan?.state === 'expired' && <Text style={s.warn}>Preparation window ended. Start a new group below.</Text>}
      {(complete || plan?.state === 'pending') && (
        <>
          <Text style={s.body}>✓ Provider verified · Group {plan?.reference}</Text>
          <Text style={s.body}>
            {plan?.shared
              ? 'Invitation marked sent · ' + date(plan.shared)
              : complete
                ? 'Family connected'
                : 'Invitation not marked sent'}
          </Text>
          {!complete && (
            <>
              <Text style={s.body}>
                Waiting for family connection and provider matching. In FamilyBridge Tasks, open the ReferralFit
                draft and attach the matching reference by {plan?.expires && date(plan.expires)}.
              </Text>
              {!plan?.shared && (
                <Button title="I sent the practice invitation" disabled={busy} run={() => void mark()} />
              )}
            </>
          )}
          {complete && (
            <>
              <Text style={s.body}>✓ Connected and matched · {plan?.attached && date(plan.attached)}</Text>
              <Text style={s.bold}>
                {plan?.active
                  ? 'Plan active · ' + (plan.milestones?.length ? label(plan.milestones[0].stage) : 'Assigned')
                  : 'Awaiting first approved plan task'}
              </Text>
              <Text style={s.note}>
                {plan?.waiting ?? 0} awaiting review ·{' '}
                {plan?.invitations?.filter((i) => i.state === 'joined').length ?? 0} joined by personal invitation
              </Text>
              <View style={s.row}>
                {(['contacts', 'plan', 'report'] as const).map((k) => (
                  <Button
                    key={k}
                    title={{ contacts: 'Participants', plan: 'Plan & milestones', report: 'Progress report' }[k]}
                    on={section === k}
                    disabled={busy || !!selected}
                    run={() => void refresh(section === k ? undefined : k)}
                  />
                ))}
              </View>
            </>
          )}
        </>
      )}
      <Button
        title={busy ? 'Checking…' : 'Refresh handoff status'}
        disabled={busy || !!selected}
        run={() => void refresh(section)}
      />
      {!!sent && (
        <Text style={s.body}>
          Sent for private review · {sent}. In FamilyBridge, open family Tasks → Review ReferralFit plan updates. Nothing has
          been assigned yet.
        </Text>
      )}
      {!!message && (
        <Text style={s.warn} accessibilityRole="alert">
          {message}
        </Text>
      )}
      {plan && complete && section === 'contacts' && (
        <Participants caseId={caseId} plan={plan} sharing={sharing} refresh={() => void refresh('contacts')} />
      )}
      {plan && complete && selected ? (
        <Composer
          stage={selected.stage}
          person={selected.person}
          confirmedStage={selected.confirmed}
          ctx={{ caseId, userId, assessment, plan, report }}
          drafts={drafts}
          close={(did, live) => {
            const { stage, person } = selected;
            if (did) note((person ? person.alias + ' · ' : '') + label(stage));
            // A reply that arrives after the draft was hidden only reports it, and
            // closes that same draft if it was reopened: its text has been sent.
            if (!live) {
              const id = draftKey(stage, person);
              pick((now) => (now && draftKey(now.stage, now.person) === id ? undefined : now));
              return;
            }
            pick(undefined);
            if (did) void refresh(section);
          }}
        />
      ) : (
        <>
          {complete && section === 'plan' && (
            <>
              <Text style={s.header}>Private preparation</Text>
              <Text style={s.note}>Only with permission, send the latest safety, follow-through, alignment and missing-information flags, readiness checklist and latest outcome to your linked provider view. Replaces the prior snapshot. No answers, names or notes.</Text>
              <Button title="I have permission · update FamilyBridge preparation" disabled={busy} run={async()=>{
                const turn=++version.current;
                wait(true);
                try {
                  const result=await send(caseId,'prepare');
                  if(result.state!=='saved') throw Error();
                  if(turn===version.current) say('Private preparation updated. Review it under Tasks in FamilyBridge.');
                }catch{if(turn===version.current)say('Unable to confirm. Check the submitted assessment and connected plan before retrying.')}
                finally{if(turn===version.current)wait(false)}
              }}/>
              <Text style={s.header}>Family priorities</Text>
              <Text style={s.note}>
                Start with a shared need. The group’s original topics appear first. For a person’s own needs, open
                Progress report.
              </Text>
              <View style={s.row}>
                {priorities.map((k) => (
                  <Button key={k} title={label(k)} run={() => choose(k)} />
                ))}
              </View>
              {!!plan?.milestones?.length && <Text style={s.header}>Milestone history</Text>}
              {plan?.milestones?.map((item, i) => (
                <Text key={i} style={s.body}>
                  {label(item.stage)} · Approved {date(item.at)}
                </Text>
              ))}
              <Text style={s.header}>Confirm a milestone</Text>
              <Text style={s.note}>
                A confirmed milestone suggests a task. This does not change the clinical case status. Select only
                events you have verified.
              </Text>
              {stage && <Button title={'From case · ' + label(stage)} run={() => choose(stage, undefined, true)} />}
              <View style={s.row}>
                {(Object.keys(milestones) as Focus[])
                  .filter((k) => k !== stage)
                  .map((k) => (
                    <Button key={k} title={label(k)} run={() => choose(k)} />
                  ))}
              </View>
            </>
          )}
          {report && section === 'report' && (
            <>
              <Text style={Date.parse(report.expires) - Date.now() < 604800000 ? s.warn : s.note}>
                Progress permission ends {date(report.expires)}. Renew with a separate code after expiry.
              </Text>
              <FamilyReport report={report} />
              <ReviewPeriod report={report} />
              <Button title="Plan the next family step" run={() => choose(familySummary(report).focus)} />
              <Text style={s.header}>Individual support</Text>
              <Text style={s.note}>
                Each contributor chooses a nickname and what to share. Confirm the recipient in FamilyBridge before
                assigning. Missing check-ins do not indicate disengagement.
              </Text>
              {!report.people.length && (
                <Text style={s.body}>
                  No personal details shared. Family members can opt in under Tasks → Personal support and
                  permissions.
                </Text>
              )}
              {report.people.map((p) => (
                <View key={p.key} style={{ gap: 6 }}>
                  <Individual p={p} />
                  <Button title={'Plan support for ' + p.alias} run={() => choose(p.need, p)} />
                </View>
              ))}
            </>
          )}
        </>
      )}
    </View>
  );
}
