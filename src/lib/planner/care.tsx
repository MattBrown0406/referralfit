import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { addDays, isDay } from '../case-release-rules';
import { Btn, Choices, Field, type Item, Remove, Retry, s, usePlanner } from './core';
import { COLORS } from '../../app/theme';

const examples = {
  Individual: [
    'Recovery support meetings',
    'Aftercare visits attended',
    'Days following a chosen routine',
    'Peer support check-ins',
    'Work or school days',
  ],
  Family: [
    'Family support meetings',
    'Agreed boundaries practiced',
    'Family check-ins completed',
    'Caregiver self-care days',
    'Communication exercises',
  ],
};
const intervals = [7, 14, 30, 60, 90, 180, 365];
export function CasePlan({ id }: { id: string }) {
  const p = usePlanner();
  const items = p.items.filter((i) => i.case_id === id);
  const plan = items.find((i) => i.kind === 'care');
  const [open, show] = useState(false),
    [start, setStart] = useState(p.today),
    [days, setDays] = useState(intervals);
  const [mode, pick] = useState('Progress'),
    [team, setTeam] = useState('Individual');
  const [title, name] = useState(''),
    [target, aim] = useState('4'),
    [unit, measure] = useState('times'),
    [due, setDue] = useState(addDays(plan && plan.day>p.today ? plan.day : p.today, 30));
  const [note, setNote] = useState(''),
    [minutes, setMinutes] = useState('30'),
    [spent, setSpent] = useState(p.today);
  const [extra, setExtra] = useState(''),
    [extraDay, setExtraDay] = useState(addDays(p.today, 7));
  if (!p.ready) return <Retry />;
  const goals = items.filter((i) => i.kind === 'goal'),
    checks = items.filter((i) => i.kind === 'checkin');
  const scheduled = plan ? (plan.details.days || '').split(',').filter(Boolean).map(Number) : [];
  const upcoming = scheduled
    .map((d) => ({ d, day: addDays(plan!.day, d) }))
    .filter((x) => !plan!.details['check' + x.d]);
  const progress = items.filter((i) => i.kind === 'progress');
  const soon = [
    ...upcoming.map((x) => x.day),
    ...checks.filter((i) => !i.done).map((i) => i.day),
    ...goals.filter((i) => !i.done).map((i) => i.day),
  ].sort()[0];
  return (
    <View style={s.card}>
      <View style={s.row}>
        <Text style={[s.title, { flex: 1 }]}>Case management</Text>
        <Btn
          label={open ? 'Collapse' : !plan ? 'Set up plan' : plan.done ? 'Paused' : 'View plan'}
          on={() => show(!open)}
        />
      </View>
      {plan && !plan.done ? (
        <Text style={s.hint}>
          {goals.filter((i) => i.done).length} of {goals.length} milestones reached
          {soon ? ' · Next review ' + soon : ''}
        </Text>
      ) : null}
      {open && !plan && (
        <>
          <Text style={s.body}>
            Optional for this case only. Choose when to check in with the individual and family. Reminders
            appear in Today. Nothing is sent automatically.
          </Text>
          <Field label="Plan start" value={start} set={setStart} hint="YYYY-MM-DD" />
          <Text style={s.label}>DAYS AFTER START</Text>
          <View style={s.row}>
            {intervals.map((d) => (
              <Btn
                key={d}
                label={String(d)}
                active={days.includes(d)}
                on={() =>
                  setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => a - b))
                }
              />
            ))}
          </View>
          <Btn
            label="Enable for this case"
            active
            on={async () => {
              if (await p.save({
                kind: 'care',
                case_id: id,
                day: start,
                title: 'Continuing care',
                details: { days: days.join(',') },
              })) {
                const base = start > p.today ? start : p.today;
                setDue(addDays(base,30));
                setExtraDay(addDays(base,7));
              }
            }}
          />
        </>
      )}
      {open && plan && (
        <>
          <Text style={s.hint}>
            Started {plan.day} · Private to the practice. Pausing hides reminders and preserves history.
          </Text>
          <Btn
            label={plan.done ? 'Resume case management' : 'Pause case management'}
            on={() => p.save({ ...plan, done: !plan.done })}
          />
          {!plan.done && (
            <>
              <Choices options={['Progress', 'Check-ins', 'Time log']} value={mode} set={pick} />
              {mode === 'Progress' && (
                <>
                  {['Individual', 'Family'].map((t) => (
                    <View key={t} style={s.stack}>
                      <Text style={s.label}>{t.toUpperCase()} MILESTONES</Text>
                      {goals
                        .filter((i) => i.details.track === t)
                        .map((i) => (
                          <Goal key={i.id} goal={i} rows={progress.filter((x) => x.parent_id === i.id)} />
                        ))}
                      {!goals.some((i) => i.details.track === t) && (
                        <Text style={s.hint}>No goals set yet.</Text>
                      )}
                    </View>
                  ))}
                  <View style={s.line} />
                  <Text style={s.title}>Add a measurable goal</Text>
                  <Choices
                    options={Object.keys(examples)}
                    value={team}
                    set={(v) => {
                      setTeam(v);
                      name('');
                    }}
                  />
                  <View style={s.row}>
                    {examples[team as keyof typeof examples].map((x) => (
                      <Btn key={x} label={x} on={() => name(x)} />
                    ))}
                  </View>
                  <Field label="Goal or milestone" value={title} set={name} />
                  <Field label="Target count" value={target} set={aim} />
                  <Field label="Unit" value={unit} set={measure} hint="sessions, days, calls" />
                  <Field label="Review by" value={due} set={setDue} hint="YYYY-MM-DD" />
                  <Btn
                    active
                    label="Add goal"
                    on={async () => {
                      if (!/^[1-9]\d{0,5}$/.test(target) || !unit.trim() || due < plan.day)
                        return Alert.alert(
                          'Enter a positive target, unit and date on or after the plan start.',
                        );
                      if (
                        await p.save({
                          kind: 'goal',
                          case_id: id,
                          parent_id: plan.id,
                          title,
                          day: due,
                          details: { target, unit, track: team },
                        })
                      )
                        name('');
                    }}
                  />
                </>
              )}
              {mode === 'Check-ins' && (
                <>
                  {scheduled.map((d) => (
                    <Check
                      key={d}
                      title={'Day ' + d}
                      day={addDays(plan.day, d)}
                      result={plan.details['check' + d]}
                      finish={(v) => p.save({ ...plan, details: { ...plan.details, ['check' + d]: v } })}
                    />
                  ))}
                  {checks.map((i) => (
                    <Check
                      key={i.id}
                      title={i.title}
                      day={i.day}
                      result={i.details.result}
                      finish={(v) => p.save({ ...i, done: !!v, details: { result: v } })}
                    />
                  ))}
                  <Field
                    label="Custom check-in"
                    hint="Confirm aftercare attendance"
                    value={extra}
                    set={setExtra}
                  />
                  <Field label="Check-in date" value={extraDay} set={setExtraDay} />
                  <Btn
                    active
                    label="Add check-in"
                    on={async () => {
                      if (extraDay < plan.day)
                        return Alert.alert('Choose a date on or after the plan start.');
                      if (
                        await p.save({
                          kind: 'checkin',
                          title: extra,
                          day: extraDay,
                          parent_id: plan.id,
                          case_id: id,
                        })
                      )
                        setExtra('');
                    }}
                  />
                </>
              )}
            </>
          )}
        </>
      )}
      {open && (
        <Btn
          label={mode === 'Time log' ? 'Hide additional time' : 'Log additional time'}
          on={() => pick(mode === 'Time log' ? 'Progress' : 'Time log')}
        />
      )}
      {open && mode === 'Time log' && (
        <>
          <Text style={s.hint}>
            Use for work outside completed appointments, such as coordinating aftercare.
          </Text>
          <Field label="Activity" value={note} set={setNote} />
          <Field label="Minutes worked" value={minutes} set={setMinutes} />
          <Field label="Work date" value={spent} set={setSpent} />
          <Btn
            label="Save time"
            active
            on={async () => {
              if (!/^\d+$/.test(minutes) || +minutes < 1 || +minutes > 1440 || spent > p.today)
                return Alert.alert('Check minutes and date.');
              if (
                await p.save({
                  kind: 'time',
                  case_id: id,
                  day: spent,
                  title: note,
                  details: { amount: minutes },
                })
              )
                setNote('');
            }}
          />
          {items
            .filter((i) => i.kind === 'time')
            .map((i) => (
              <View key={i.id} style={s.row}>
                <Text style={s.body}>
                  {i.day} · {i.title} · {i.details.amount} min
                </Text>
                <Remove item={i} />
              </View>
            ))}
        </>
      )}
    </View>
  );
}
function Check({
  title,
  day,
  result,
  finish,
}: {
  title: string;
  day: string;
  result?: string;
  finish: (v: string) => Promise<boolean>;
}) {
  const { today } = usePlanner();
  const [note, set] = useState('');
  return (
    <View style={s.inset}>
      <Text style={s.title}>
        {day} · {title}
      </Text>
      {result ? (
        <>
          <Text style={s.body}>{result}</Text>
          <Btn label="Reopen check-in" on={() => finish('')} />
        </>
      ) : (
        <>
          <Field
            label={title + ' outcome'}
            value={note}
            set={set}
            hint="Attendance, family update and next step"
            limit={280}
          />
          <Btn
            label="Complete check-in"
            active
            disabled={!note.trim()}
            on={() => finish(today + ' · ' + note.trim())}
          />
        </>
      )}
    </View>
  );
}
function Goal({ goal: g, rows }: { goal: Item; rows: Item[] }) {
  const p = usePlanner(),
    [current, set] = useState(''),
    [notes, note] = useState(''),
    [day, date] = useState(p.today),
    [show, toggle] = useState(false);
  const start = p.items.find(i => i.id === g.parent_id)?.day || '';
  const last = rows[rows.length - 1],
    value = Number(last?.details.value || 0),
    target = Number(g.details.target);
  return (
    <View style={s.inset}>
      <Text style={s.title}>{g.title}</Text>
      <Text style={s.body}>
        {last ? value : '—'} / {target} {g.details.unit} ·{' '}
        {g.done ? 'Reached ' + g.details.met : 'Due ' + g.day}
      </Text>
      <View style={{ height: 7, borderRadius: 6, backgroundColor: COLORS.line }}>
        <View
          style={{
            backgroundColor: COLORS.forest,
            borderRadius: 6,
            height: 7,
            width: `${Math.min(100, (100 * value) / target)}%`,
          }}
        />
      </View>
      {last && (
        <Text style={s.hint}>
          {last.day} · {last.title}
        </Text>
      )}
      <View style={s.row}>
        <Btn label={show ? 'Hide progress' : 'Record progress'} on={() => toggle(!show)} />
        <Btn
          label={g.done ? 'Reopen goal' : 'Mark reached'}
          on={() => p.save({ ...g, done: !g.done, details: { ...g.details, met: g.done ? '' : p.today } })}
        />
      </View>
      {show && (
        <>
          {rows.map((r) => (
            <View key={r.id} style={s.row}>
              <Text style={s.body}>
                {r.day} · {r.details.value} · {r.title}
              </Text>
              <Remove item={r} />
            </View>
          ))}
          {!g.done && (
            <>
              <Field label="Current total" value={current} set={set} />
              <Field label="Measurement date" value={day} set={date} />
              <Field label="Progress note" value={notes} set={note} hint="Optional" />
              <Btn
                active
                label="Save progress"
                on={async () => {
                  if (!/^\d{1,6}$/.test(current) || !isDay(day) || day > p.today || day < start)
                    return Alert.alert('Use a whole number and a date from the plan start through today.');
                  if (
                    await p.save({
                      kind: 'progress',
                      parent_id: g.id,
                      case_id: g.case_id,
                      title: notes.trim() || 'Progress recorded',
                      day,
                      details: { value: current },
                    })
                  ) {
                    set('');
                    note('');
                    toggle(false);
                  }
                }}
              />
            </>
          )}
          {!rows.length && <Remove item={g} />}
        </>
      )}
    </View>
  );
}
