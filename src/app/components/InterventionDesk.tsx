import { useEffect, useRef, useState } from 'react';
import { AppState, Text, TouchableOpacity, View, StyleSheet, Share, Platform } from 'react-native';
import { supabase } from '../../lib/supabase';
import {
  readiness,
  profile,
  values,
  options,
  accountability,
  outcomes,
  intervals,
  type Facts,
} from '../../lib/intervention';
import { localDateStamp, localDayOf } from '../helpers/dates';
import type { AppModel } from '../useAppModel';
import { COLORS } from '../theme';
type EventKey = keyof typeof outcomes;
type Checks = Record<string, string>;
type Log = {
  summary: Record<string, number[]>;
  latest: Record<string, { result: string; at: string }>;
  repeat: string[];
};
type Event = { id: string; event: EventKey; at: string; tasks: Checks; checks: Checks };
type Desk = {
  checks: Checks;
  version: number;
  due?: string;
  started: string;
  facts: Facts;
  submitted?: string;
  people?: number;
  history: Event[];
  programs: { id: string; name: string; partner: string; admission?: string; date: string; log: Log }[];
};
type Brief = {
  converted: boolean;
  id: string;
  facts: Facts;
  submitted?: string;
  open: boolean;
  event?: EventKey;
  tasks?: Checks;
  checks?: Checks;
  first?: string;
  firstChecks?: Checks;
  due?: string;
  declined?: string;
  admitted?: string;
  recovery?: string;
  decision?: string;
};
const criteria: Checks = {
  population: 'Age and gender eligibility',
  specialty: 'Primary condition and exclusions',
  acuity: 'Level of care and medical limitations',
  insurance: 'Insurance network',
  availability: 'Availability',
};
const status: Checks = {
  confirmed: 'Confirmed',
  pending: 'Needs verification',
  conflict: 'Discrepancy',
  requested: 'Requested',
};
const css = StyleSheet.create({
  box: {
    padding: 13,
    gap: 10,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 15,
    backgroundColor: COLORS.white,
  },
  title: { fontWeight: '800', fontSize: 16, color: COLORS.forest },
  body: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  note: { fontSize: 13, lineHeight: 19, color: COLORS.inkSoft },
  warn: { fontSize: 14, color: '#903712', fontWeight: '700' },
  row: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  button: {
    minHeight: 43,
    borderRadius: 10,
    justifyContent: 'center',
    backgroundColor: COLORS.mintPale,
    padding: 9,
  },
});
const day = (v: string) => new Date(v).toLocaleDateString();
function Btn({
  label,
  go,
  active = false,
  disabled = false,
}: {
  label: string;
  go: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={go}
      style={[css.button, active && { backgroundColor: COLORS.forest }, disabled && { opacity: 0.5 }]}
    >
      <Text style={[css.body, { fontWeight: '600' }, active && { color: COLORS.white }]}>{label}</Text>
    </TouchableOpacity>
  );
}
function Choices({
  items,
  value,
  pick,
  disabled,
}: {
  items: Checks;
  value?: string;
  pick: (v: string) => void;
  disabled: boolean;
}) {
  return (
    <View style={css.row}>
      {Object.entries(items).map(([k, label]) => (
        <Btn key={k} label={label} active={value === k} disabled={disabled || value === k} go={() => pick(k)} />
      ))}
    </View>
  );
}
function useDesk<T>(id?: string) {
  const [data, set] = useState<T>(),
    [busy, wait] = useState(false),
    [msg, say] = useState('');
  const lock = useRef(false),
    version = useRef(0);
  async function run(action: string, input: Facts = {}) {
    if (lock.current) return;
    const n = ++version.current;
    lock.current = true;
    wait(true);
    say('');
    try {
      const r = await supabase.rpc('intervention_desk', { p_action: action, p_case: id ?? null,
        // Follow-up days are counted from this device's calendar day, not the server's UTC day.
        p_input: { ...input, today: localDateStamp() } });
      if (r.error || !r.data) throw Error();
      if (version.current === n) set(r.data);
      if (action === 'verify') verificationListeners.forEach((refresh) => refresh());
    } catch {
      if (version.current === n) {
        set(undefined);
        say('Unable to confirm. Refresh before retrying. Check access or changes from another device.');
      }
    } finally {
      if (version.current === n) {
        lock.current = false;
        wait(false);
      }
    }
  }
  function clear() {
    version.current++;
    lock.current = false;
    wait(false);
    set(undefined);
    say('');
  }
  useEffect(
    () => () => {
      version.current++;
    },
    [id],
  );
  return {
    data,
    busy,
    run,
    clear,
    feedback: msg ? <Text style={css.warn}>{msg}</Text> : busy ? <Text style={css.note}>Checking…</Text> : null,
  };
}
function Tracker({
  data,
  busy,
  save,
}: {
  data: Desk;
  busy: boolean;
  save: (a: string, k: string, v: string, other?: Facts) => void;
}) {
  const [candidate, choose] = useState<EventKey>(),
    [program, pick] = useState(''),
    [criterion, change] = useState('');
  const ev = data.history[0],
    p = data.programs.find((x) => x.id === program);
  const recent = profile(data.facts);
  return (
    <>
      {data.submitted ? (
        <>
          <Text style={css.title}>Family support · {day(data.submitted)}</Text>
          <Text style={css.note}>
            {recent.answered} of 11 frequency questions answered. One respondent’s observations in the prior 30
            days. Missing answers are unknown.
          </Text>
          <Text style={recent.safety || recent.credibility || recent.divided ? css.warn : css.body}>
            {recent.safety
              ? 'Review safety and immediate support privately before preparing a joint meeting.'
              : recent.credibility
                ? 'Prioritize professional facilitation. Ask each participant what happened the last two times a limit was challenged and rehearse a response they can maintain.'
                : recent.advice}
          </Text>
          {recent.concerns.map(([k, , name, prompt]) => (
            <View key={k}>
              <Text style={css.title}>
                {name} · {options[values.indexOf(String(data.facts[k]))]}
              </Text>
              <Text style={css.body}>{prompt}</Text>
            </View>
          ))}
          {recent.safety && recent.credibility && (
            <Text style={css.warn}>
              Also review credibility with a professional before any family-led intervention.
            </Text>
          )}
        </>
      ) : (
        <Text style={css.note}>
          No returned assessment. Check safety and follow-through privately before making a plan.
        </Text>
      )}
      <Text style={css.title}>
        Preparation · {Object.values(data.checks).filter((v) => v === 'confirmed').length} confirmed
      </Text>
      <Text style={css.note}>
        Confirm with the people involved. {data.people ? data.people + ' potential participants listed. ' : ''}A
        completed list does not establish safety or clinical readiness.
      </Text>
      {Object.entries(readiness).map(([k, label]) => (
        <View key={k}>
          <Text style={css.body}>{label}</Text>
          <Choices
            disabled={busy}
            items={{ review: 'Review', confirmed: 'Confirmed', na: 'N/A' }}
            value={data.checks[k] ?? 'review'}
            pick={(v) => save('check', k, v)}
          />
        </View>
      ))}
      <Text style={css.title}>Record an outcome</Text>
      <Text style={css.note}>
        Choose an event that happened. This creates a checklist and a next-day follow-up in the briefing. It does
        not contact anyone or change admission records.
      </Text>
      <Choices
        disabled={busy}
        items={Object.fromEntries(Object.entries(outcomes).map(([k, v]) => [k, v[0]]))}
        value={candidate}
        pick={(k) => choose(k as EventKey)}
      />
      {candidate && (
        <>
          <Text style={css.body}>{outcomes[candidate].slice(1).join(' · ')}</Text>
          <Btn
            disabled={busy}
            label={'Confirm · ' + outcomes[candidate][0]}
            go={() => {
              save('event', '', candidate);
              choose(undefined);
            }}
          />
          <Btn label="Cancel" go={() => choose(undefined)} />
        </>
      )}
      {ev && (
        <>
          <Text style={css.title}>
            {outcomes[ev.event][0]} · {day(ev.at)}
          </Text>
          {outcomes[ev.event].slice(1).map((line, i) => (
            <Btn
              label={(ev.tasks[i] === 'done' ? '✓ ' : '○ ') + line}
              active={ev.tasks[i] === 'done'}
              key={i}
              disabled={busy}
              go={() => save('task', String(i), ev.tasks[i] === 'done' ? 'open' : 'done', { eventId: ev.id })}
            />
          ))}
          {data.history.slice(1).map((item) => (
            <Text key={item.id} style={css.note}>
              {day(item.at)} · {outcomes[item.event][0]} ·{' '}
              {Object.values(item.tasks).filter((v) => v === 'done').length}/3 steps
            </Text>
          ))}
        </>
      )}
      <Text style={css.title}>Follow up · {data.due ?? 'Unscheduled'}</Text>
      <Choices
        items={{
          0: 'Today',
          1: 'Tomorrow',
          3: '3 days',
          7: '1 week',
          30: '30 days',
          90: '90 days',
          180: '180 days',
          365: '1 year',
          clear: 'Clear',
        }}
        disabled={busy}
        pick={(v) => save('due', '', v)}
      />
      <Text style={css.title}>Program follow-through</Text>
      {!data.programs.length && (
        <Text style={css.note}>Record an outbound referral to track program responses.</Text>
      )}
      {data.programs.map((x) => (
        <Btn
          key={x.id}
          label={x.name + ' · ' + x.date}
          active={x.id === program}
          go={() => {
            pick(x.id);
            change('');
          }}
        />
      ))}
      {p && (
        <>
          <Text style={css.note}>
            Use verified observations only. Unknowns are excluded. Ratings never change matching order.
          </Text>
          {Object.entries({
            ...Object.fromEntries(accountability.map((v, i) => [String(i), v])),
            decline: 'Admission declined · reason',
            ...(p.admission && elapsed(p.admission, new Date().toISOString()) >= 365
              ? { year: 'One year of continuous recovery documented' }
              : {}),
          }).map(([k, label]) => {
            const row = p.log.latest[k];
            return (
              <View key={k}>
                <Btn
                  label={
                    label +
                    ' · ' +
                    (row ? (criteria[row.result] ?? row.result) + ' · ' + day(row.at) : 'Unrecorded')
                  }
                  go={() => change(criterion === k ? '' : k)}
                />
                {criterion === k && (
                  <Choices
                    value={row?.result}
                    items={
                      k === 'decline'
                        ? { ...criteria, other: 'Other', clear: 'No decline' }
                        : { yes: 'Yes', no: 'No', unknown: 'Unknown', na: 'N/A' }
                    }
                    disabled={busy}
                    pick={(v) => save('track', k, v, { referral: p.id })}
                  />
                )}
              </View>
            );
          })}
          <ProgramCheck key={p.partner} id={p.partner} />
        </>
      )}
    </>
  );
}
export function InterventionDesk({ id }: { id: string }) {
  const { run, data, busy, clear, feedback } = useDesk<Desk>(id);
  return (
    <View style={css.box}>
      <Btn
        label={data ? 'Close readiness and outcomes' : 'Intervention readiness & outcomes'}
        disabled={busy}
        go={() => (data ? clear() : run('read'))}
      />
      {feedback}
      {data && (
        <Tracker
          data={data}
          busy={busy}
          save={(a, key, value, extras) => void run(a, { key, value, version: data.version, ...extras })}
        />
      )}
    </View>
  );
}
const verificationListeners = new Set<() => void>();
// Checked again when `trigger` changes (another tab), keeping the last answer
// for this account and workspace meanwhile: a disputed program must not come
// back to the list while the check runs, or because it failed.
export function useDisputedPrograms(scope: string, trigger = '') {
  const [revision, change] = useState(0);
  useEffect(() => {
    const refresh = () => change((n) => n + 1);
    verificationListeners.add(refresh);
    const sub = AppState.addEventListener('change', (v) => {
      if (v === 'active') refresh();
    });
    return () => {
      verificationListeners.delete(refresh);
      sub.remove();
    };
  }, []);
  const [result, set] = useState<{ scope: string; alerts: Record<string, string[]> }>();
  useEffect(() => {
    if (!scope) return;
    let alive = true;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('intervention_desk', { p_action: 'alerts' });
        if (alive && data && !error) set({ scope, alerts: data });
      } catch {
        /* Missing verification is displayed as unknown. */
      }
    })();
    return () => {
      alive = false;
    };
  }, [scope, revision, trigger]);
  return result?.scope === scope ? result.alerts : undefined;
}
export function ProgramCheck({ id }: { id: string }) {
  const { data, run, busy, feedback, clear } = useDesk<Log>();
  const [info, msg] = useState('');
  async function request(k: string) {
    const message =
      'Please confirm your current admission criteria for ' +
      criteria[k].toLowerCase() +
      ', any exclusions and the effective date. No client information is needed.';
    try {
      if (Platform.OS === 'web') await navigator.clipboard.writeText(message);
      else await Share.share({ message });
      msg('Mark requested only after sending. No program data has changed.');
    } catch {
      msg('Unable to share. Contact admissions directly.');
    }
  }
  return (
    <View style={css.box}>
      <Btn
        label={data ? 'Close eligibility review' : 'Check program eligibility & feedback'}
        disabled={busy}
        go={() => (data ? clear() : run('criteria', { partner: id }))}
      />
      {feedback}
      {data && (
        <>
          <Text style={css.note}>
            Practice verification log. Confirm each criterion with admissions. Missing or disputed details require
            review before recommending. Availability needs daily confirmation, other criteria every 90 days.
          </Text>
          {Object.entries(data.summary).map(([k, n]) => (
            <Text key={k} style={css.body}>
              {accountability[Number(k)]} · {n[0]}/{n[1]} known referrals
            </Text>
          ))}
          {data.repeat.map((k) => (
            <Text key={k} style={css.warn}>
              Repeated decline in 90 days · {criteria[k] ?? k}. Review the listing before another referral.
            </Text>
          ))}
          {Object.entries(criteria).map(([key, label]) => {
            const item = data.latest[key];
            const expired =
              !item || Date.now() - Date.parse(item.at) > (key === 'availability' ? 1 : 90) * 86400000;
            return (
              <View key={key} style={{ gap: 5 }}>
                <Text style={expired || item.result !== 'confirmed' ? css.warn : css.title}>
                  {label} ·{' '}
                  {item ? status[item.result] + ' ' + day(item.at) + (expired ? ' · refresh' : '') : 'Unverified'}
                </Text>
                {item?.result === 'conflict' && (
                  <Text style={css.note}>Only the practice owner can change a discrepancy.</Text>
                )}
                <Choices
                  items={status}
                  disabled={busy}
                  value={expired ? undefined : item?.result}
                  pick={(value) => run('verify', { partner: id, key, value })}
                />
                <Btn
                  label={Platform.OS === 'web' ? 'Copy verification request' : 'Share verification request'}
                  go={() => void request(key)}
                />
              </View>
            );
          })}
          {!!info && <Text style={css.note}>{info}</Text>}
        </>
      )}
    </View>
  );
}

// Timestamps count as this device's calendar day; plain dates stay as they are.
const calendarDay = (v: string) => (v.length > 10 ? localDayOf(v) : v);
const elapsed = (a: string, b: string) =>
  Math.round((Date.parse(calendarDay(b)) - Date.parse(calendarDay(a))) / 86400000);
function Results({ rows }: { rows: Brief[] }) {
  const cases = rows.filter((x) => x.first),
    placed = cases.filter((x) => x.admitted);
  const refused = cases.filter((x) => x.declined && elapsed(x.declined, new Date().toISOString()) >= 30);
  const year = placed.filter((x) => elapsed(x.admitted!, new Date().toISOString()) >= 365);
  const known = year.filter((x) => ['yes', 'no'].includes(x.recovery ?? ''));
  return (
    <View style={{ gap: 8 }}>
      <Text style={css.title}>Practice outcomes · all recorded decisions</Text>
      <Text style={css.body}>
        {placed.length}/{cases.length} admitted after a decision · {cases.filter((x) => x.decision).length} accepted
      </Text>
      <Text style={css.body}>
        {refused.filter((x) => x.converted).length}/{refused.length} admitted within 30 days of first refusal (full
        windows only)
      </Text>
      <Text style={css.body}>
        {known.filter((x) => x.recovery === 'yes').length}/{known.length} documented continuous recovery at one year
        · {year.length - known.length} unknown
      </Text>
      <Text style={css.title}>Preparation at first decision</Text>
      {Object.entries(readiness).map(([key, label]) => {
        const ratio = (v: string) => {
          const g = cases.filter((x) => x.firstChecks?.[key] === v);
          return g.length ? g.filter((x) => x.admitted).length + '/' + g.length : '—';
        };
        return (
          <Text key={key} style={css.body}>
            {label} · admitted when confirmed {ratio('confirmed')} · in review {ratio('review')}
          </Text>
        );
      })}
      <Text style={css.note}>
        One case per decision cohort. Engagement uses family alignment and coaching as recorded by staff. Unknown
        and N/A statuses are excluded from comparisons. Differences are descriptive and may reflect different
        circumstances.
      </Text>
    </View>
  );
}
export function MorningBrief({ app }: { app: AppModel }) {
  const { data, run, busy, feedback } = useDesk<{
      cases: Brief[];
      owner: boolean;
      conflicts: { id: string; name: string; key: string }[];
    }>(),
    [more, expand] = useState(false),
    [metrics, show] = useState(false);
  const refresh = useRef(run);
  refresh.current = run;
  useEffect(() => {
    const load = () => void refresh.current('brief');
    load();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') load();
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') load();
    }, 3600000);
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);
  const today = localDateStamp();
  const queue = (data?.cases ?? [])
    .filter((x) => x.open && app.caseById.has(x.id))
    .map((x) => {
      const p = profile(x.facts),
        next = Object.keys(readiness).find((k) => !['confirmed', 'na'].includes(x.checks?.[k] ?? '')) as
          keyof typeof readiness | undefined;
      const follow = x.event && outcomes[x.event].slice(1).find((_, i) => x.tasks?.[i] !== 'done');
      const milestone = x.first && intervals.find((n) => n === elapsed(x.first!, today));
      const actions = [
        p.safety && 'Review safety privately',
        x.due && x.due <= today && 'Follow-up due',
        p.credibility && 'Review boundary credibility',
        p.divided && 'Reconcile conflicting commitments',
        milestone && 'Day ' + milestone + ' review',
        follow,
        !x.event && next && readiness[next],
        !x.event && p.incomplete && 'Clarify missing context',
      ];
      return { id: x.id, rank: actions.findIndex(Boolean), label: actions.filter(Boolean).slice(0, 2).join(' · ') };
    })
    .filter((x) => x.rank >= 0)
    .sort((a, b) => a.rank - b.rank);
  return (
    <View style={css.box}>
      <Text style={css.title}>Morning brief · {new Date().toLocaleDateString()}</Text>
      {feedback}
      {data && (
        <>
          <Text style={css.note}>
            Practice-wide · {queue.length} cases to review. Assessment flags reflect intake, not a live risk
            assessment.
          </Text>
          {data.conflicts.map((item) => (
            <View key={item.id + item.key}>
              <Text style={css.warn}>
                {item.name} · {criteria[item.key]} disputed.{' '}
                {data.owner
                  ? 'Review and confirm with admissions, then refresh.'
                  : 'Practice owner review required.'}
              </Text>
              {data.owner && <ProgramCheck id={item.id} />}
            </View>
          ))}
          {queue.slice(0, more ? queue.length : 3).map((x) => (
            <Btn
              key={x.id}
              label={app.caseById.get(x.id)!.title + ' · ' + x.label}
              go={() => app.openCaseById(x.id)}
            />
          ))}
          {queue.length > 3 && <Btn label={more ? 'Show fewer' : 'View all'} go={() => expand(!more)} />}
          <Btn label={metrics ? 'Close practice outcomes' : 'Practice outcomes'} go={() => show(!metrics)} />
          {metrics && <Results rows={data.cases} />}
        </>
      )}
      <Btn label="Refresh brief" disabled={busy} go={() => run('brief')} />
    </View>
  );
}
