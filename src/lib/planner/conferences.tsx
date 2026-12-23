import { SafetyMenu } from '../ContentSafety';
import { Results } from './results';
import { newUuid } from '../cases';
import { localDayOf } from '../../app/helpers/dates';
import { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Text, View } from 'react-native';
import { DropdownField } from '../../app/components/DropdownField';
import { invokeAssist, AssistUnavailableError } from '../ai-assist-api';
import { getAnthropicKey } from '../outreach-api';
import { addDays, isDay } from '../case-release-rules';
import { captureInteractionScope } from '../interaction-scope';
import { Btn, Choices, Field, type Item, Remove, s, usePlanner } from './core';
import { dedupe, events, type EventIdea } from './events';

function Source({ url }: { url?: string }) {
  return url && /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\//i.test(url) ? (
    <Btn
      label={'Check ' + url.split('/')[2]}
      on={() => Linking.openURL(url).catch(() => Alert.alert('Could not open organizer site.'))}
    />
  ) : null;
}
const winter = events[0];
function Attendance({ event, idea }: { event?: Item; idea?: EventIdea }) {
  const p = usePlanner(),
    chosen = !!event && p.attending.has(event.id);
  return (
    <Btn
      label={chosen ? 'Remove from my shortlist' : 'I’m attending'}
      active={!chosen}
      on={() =>
        p.execute(async () => {
          const data = event
            ? { id: event.id }
            : {
                kind: 'conference',
                title: idea!.title,
                day: idea!.start,
                details: { url: idea!.url, end: idea!.end, place: idea!.place, idea: idea!.idea },
              };
          await p.rpc('conference_choice', { p_event: data, p_attend: !chosen });
        })
      }
    />
  );
}
export function Conferences({ initial = '' }: { initial?: string }) {
  const p = usePlanner(),
    [selected, select] = useState(initial),
    [mode, change] = useState('My shortlist');
  const [year, choose] = useState(p.today < '2028' ? '2027' : p.today.slice(0, 4));
  const plans = p.items.filter((x) => x.kind === 'conference');
  const current = plans.find((i) => i.id === selected);
  const shortlist = plans.filter((i) => p.attending.has(i.id) && i.day.startsWith(year + '-'));
  const first = plans.find((i) => i.details.url === winter.url && i.day === winter.start);
  const years = [...new Set(['2027', '2028', year, ...plans.map((i) => i.day.slice(0, 4))])].sort();
  const personal = mode === 'My shortlist';
  if (current)
    return (
      <View style={s.stack}>
        <Btn
          label="All conferences"
          on={() => {
            select('');
            choose(current.day.slice(0, 4));
            change('My shortlist');
          }}
        />
        <Agenda event={current} />
      </View>
    );
  return (
    <View style={s.stack}>
      <Choices
        options={['My shortlist', 'Discover', 'Practice plans', 'Add event']}
        value={mode}
        set={change}
      />
      {mode === 'Discover' ? (
        <Discover open={select} />
      ) : mode === 'Add event' ? (
        <EventForm open={select} />
      ) : (
        <>
          {personal && (
            <>
              <Choices options={years} value={year} set={choose} />
              <Text style={s.header}>
                {year} · {shortlist.length} {shortlist.length === 1 ? 'conference' : 'conferences'}
              </Text>
              <Text style={s.hint}>
                Only you see your shortlist. Adding an event creates a shared practice agenda. Removing it
                here keeps everyone’s notes and meetings.
              </Text>
              {year === '2027' && (!first || !p.attending.has(first.id)) && p.today <= winter.end && (
                <View style={s.card}>
                  <Text style={s.label}>WINTER SYMPOSIUM · JAN 31 – FEB 3, 2027</Text>
                  <Text style={s.title}>{winter.title}</Text>
                  <Text style={s.body}>{winter.place}</Text>
                  <Text style={s.hint}>
                    On the program · professional ethics, AI, ASAM criteria, trauma and family relationships.
                  </Text>
                  <View style={s.row}>
                    <Attendance event={first} idea={winter} />
                    <Source url={winter.url} />
                  </View>
                </View>
              )}
              {!shortlist.length && <Btn label="Explore conferences" on={() => change('Discover')} />}
            </>
          )}
          {!personal && !plans.length && (
            <Text style={s.body}>Add a conference or choose one in Discover to start an agenda.</Text>
          )}
          {(personal ? shortlist : plans).map((i) => {
            const agenda = p.items.filter((a) => a.parent_id === i.id);
            return (
              <View key={i.id} style={s.card}>
                <Text style={s.label}>
                  {i.day} — {i.details.end}
                </Text>
                <Text style={s.title}>{i.title}</Text>
                <Text style={s.hint}>
                  {i.details.place} · {agenda.filter((a) => a.details.type === 'Meeting').length} meetings ·{' '}
                  {agenda.filter((a) => a.details.type === 'Speaker').length} speakers ·{' '}
                  {agenda.filter((a) => !a.done).length} open
                </Text>
                <View style={s.row}>
                  <Btn label="Open agenda" active on={() => select(i.id)} />
                  <Attendance event={i} />
                </View>
              </View>
            );
          })}
        </>
      )}
    </View>
  );
}
function Discover({ open }: { open: (id: string) => void }) {
  const p = usePlanner(),
    [list, set] = useState<EventIdea[]>([]),
    [focus, choose] = useState('Addiction and mental health'),
    [year, yearSet] = useState('2027');
  const [status, say] = useState(''),
    [busy, working] = useState(false),
    [hasKey, keyState] = useState(false),
    [filter, filterBy] = useState('All year');
  const live = useRef(true),
    running = useRef(false);
  useEffect(() => {
    live.current = true;
    void getAnthropicKey(p.app.activeUserId)
      .then((k) => {
        if (live.current) keyState(!!k);
      })
      .catch(() => {});
    return () => {
      live.current = false;
    };
  }, []);
  async function search() {
    if (running.current) return;
    running.current = true;
    working(true);
    set([]);
    const current = captureInteractionScope(p.app);
    try {
      const key = await getAnthropicKey(p.app.activeUserId);
      if (!key) throw Error();
      const missed: string[] = [];
      let n = 0;
      for (const quarter of [1, 2, 3, 4]) {
        if (!live.current || !current()) return;
        say('Searching Q' + quarter + ' of ' + year + ' · ' + n + ' leads so far');
        try {
          const result = (await invokeAssist('conferences', { quarter, year: Number(year), focus }, key)) as {
            events: EventIdea[];
          };
          if (!live.current || !current()) return;
          if (!result.events.length) missed.push('Q' + quarter);
          n += result.events.length;
          set((prev) => dedupe([...prev, ...result.events]));
        } catch (e) {
          if (e instanceof AssistUnavailableError && ['key', 'limit', 'offline'].includes(e.reason)) throw e;
          missed.push('Q' + quarter);
        }
      }
      say(
        n +
          ' AI leads before duplicate removal.' +
          (missed.length
            ? ' No results or search unavailable for ' + missed.join(', ') + '.'
            : ' All four quarters searched.'),
      );
    } catch (e) {
      say(e instanceof AssistUnavailableError ? e.message : 'Check your AI key in Settings.');
    } finally {
      running.current = false;
      if (live.current) working(false);
    }
  }
  const base = year === '2027' ? events : [];
  const results = dedupe([...base, ...list]).filter(
    (e) => filter === 'All year' || 'Q' + Math.ceil(+e.start.slice(5, 7) / 3) === filter,
  );
  return (
    <View style={s.stack}>
      <View style={s.card}>
        <Text style={s.title}>Addiction & mental health</Text>
        <Text style={s.body}>
          North America · {base.length} organizer listings for {year}. Check dates, locations and registration
          with each organizer. AI suggestions may be inaccurate.
        </Text>
        {hasKey ? (
          <>
            <Text style={s.hint}>
              Search all four quarters using your Anthropic key. Up to 4 requests and 12 web searches may be
              billed. Only the year, quarter and focus are sent. Stay here until the search finishes.
            </Text>
            {!busy && (
              <>
                <Choices
                  options={['2027', '2028', '2029']}
                  value={year}
                  set={(v) => {
                    set([]);
                    say('');
                    yearSet(v);
                  }}
                />
                <DropdownField
                  label="Networking focus"
                  icon="people-outline"
                  value={focus}
                  options={[
                    'Addiction and mental health',
                    'Family recovery',
                    'Adolescent care',
                    'Co-occurring disorders',
                    'Private practice',
                  ].map((value) => ({ label: value, value }))}
                  onChange={(v) => {
                    choose(v);
                    set([]);
                    say('');
                  }}
                />
              </>
            )}
            <Btn active label={'Search all of ' + year + ' with AI'} disabled={busy} on={search} />
            {list.length > 0 && <SafetyMenu target={{ kind: 'ai' }} initialFeature="planning" />}
            <Text style={s.hint}>{status}</Text>
          </>
        ) : (
          <Text style={s.hint}>
            Connect your Anthropic key in Settings to search for more events across all four quarters.
          </Text>
        )}
        <Choices options={['All year', 'Q1', 'Q2', 'Q3', 'Q4']} value={filter} set={filterBy} />
      </View>
      {results.map((e) => {
        const saved = p.items.find(
          (i) =>
            i.kind === 'conference' && i.day === e.start && (i.title === e.title || i.details.url === e.url),
        );
        return (
          <View key={e.start + e.url} style={s.card}>
            <Text style={s.label}>
              {e.start} — {e.end}
              {base.includes(e) ? '' : ' · AI LEAD'}
            </Text>
            <Text style={s.title}>{e.title}</Text>
            <Text style={s.hint}>{e.place}</Text>
            <Text style={s.body}>{e.idea}</Text>
            <View style={s.row}>
              <Attendance event={saved} idea={e} />
              <Source url={e.url} />
              <Btn
                active
                label={saved ? 'View plan' : 'Plan this conference'}
                disabled={busy}
                on={async () => {
                  if (saved) {
                    open(saved.id);
                    return;
                  }
                  let id = '';
                  if (
                    await p.execute(async () => {
                      id = await p.rpc('save_practice_item', {
                        p_item: {
                          id: newUuid(),
                          kind: 'conference',
                          title: e.title,
                          day: e.start,
                          details: { end: e.end, place: e.place, idea: e.idea, url: e.url },
                        },
                      });
                    })
                  )
                    open(id);
                }}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}
function EventForm({ item, open }: { item?: Item; open: (id: string) => void }) {
  const p = usePlanner(),
    [title, set] = useState(item?.title || ''),
    [start, begin] = useState(item?.day || ''),
    [end, finish] = useState(item?.details.end || ''),
    [place, where] = useState(item?.details.place || '');
  return (
    <View style={s.card}>
      <Field label="Conference name" value={title} set={set} />
      <Field label="First day" value={start} set={begin} hint="YYYY-MM-DD" />
      <Field label="Last day" value={end} set={finish} hint="YYYY-MM-DD" />
      <Field label="Conference location" value={place} set={where} />
      <Btn
        label="Save conference"
        active
        on={async () => {
          if (!isDay(end) || end < start || !place.trim())
            return Alert.alert('Check the location and dates.');
          const id = item?.id || newUuid();
          if (
            await p.save({
              ...item,
              id,
              kind: 'conference',
              title,
              day: start,
              details: { ...item?.details, end, place },
            })
          )
            open(id);
        }}
      />
    </View>
  );
}
function Agenda({ event }: { event: Item }) {
  const { items, save, attending } = usePlanner(),
    [results, report] = useState(false),
    [edit, editing] = useState(false),
    [add, set] = useState<Item | null | undefined>(undefined);
  const rows = items
    .filter((i) => i.parent_id === event.id)
    .sort((a, b) => (a.day + a.details.at).localeCompare(b.day + b.details.at));
  return (
    <View style={s.stack}>
      <View style={s.card}>
        <Text style={s.header}>{event.title}</Text>
        <Text style={s.body}>
          {event.day} — {event.details.end} · {event.details.place}
        </Text>
        {!!event.details.idea && <Text style={s.hint}>{event.details.idea}</Text>}
        <View style={s.row}>
          <Attendance event={event} />
          <Source url={event.details.url} />
          <Btn label={edit ? 'Cancel edit' : 'Edit event'} on={() => editing(!edit)} />
          <Btn label={results ? 'Hide results' : 'View results'} on={() => report(!results)} />
          {!rows.length &&
            !attending.has(event.id) &&
            !items.some((i) => i.kind === 'expense' && i.details.conference === event.id) && (
              <Remove item={event} />
            )}
        </View>
      </View>
      {results && <Results event={event} rows={rows} />}
      {edit && <EventForm item={event} open={() => editing(false)} />}
      {event.details.url === winter.url && (
        <View style={s.inset}>
          <Text style={s.title}>Winter Symposium · Hotel Polaris</Text>
          <Text style={s.body}>
            Look for sessions on ethics, AI in behavioral health, trauma, ASAM criteria and Medicaid. Confirm
            individual speakers and times with the organizer.
          </Text>
        </View>
      )}
      <Text style={s.label}>AGENDA · VENUE LOCAL TIME</Text>
      {add === undefined ? (
        <Btn label="Add meeting, speaker or topic" active on={() => set(null)} />
      ) : (
        <AgendaForm event={event} item={add} close={() => set(undefined)} />
      )}
      {rows.map((i) => (
        <View key={i.id} style={s.card}>
          <Text style={s.label}>
            {i.day} · {i.details.at || 'Flexible'} · {i.details.type}
            {i.done ? ' · Done' : ''}
          </Text>
          <Text style={s.title}>{i.title}</Text>
          {['location', 'topic', 'notes'].map((k) =>
            i.details[k] ? (
              <Text key={k} style={s.body}>
                {i.details[k]}
              </Text>
            ) : null,
          )}
          {!!i.details.next && (
            <Text style={s.hint}>
              Follow up {i.details.due} · {i.details.next}
            </Text>
          )}
          <View style={s.row}>
            <Btn
              label={i.done ? 'Reopen' : 'Mark attended / discussed'}
              on={() => save({ ...i, done: !i.done })}
            />
            <Btn label="Edit agenda item" disabled={add !== undefined} on={() => set(i)} />
            {!!i.details.next && (
              <Btn
                label={i.details.kept ? 'Reopen follow-up' : 'Finish follow-up'}
                on={() => save({ ...i, details: { ...i.details, kept: i.details.kept ? '' : 'yes' } })}
              />
            )}
            <Remove item={i} />
          </View>
        </View>
      ))}
    </View>
  );
}
function AgendaForm({ event, item, close }: { event: Item; item: Item | null; close: () => void }) {
  const { app, save, items } = usePlanner();
  const [type, change] = useState(item?.details.type || 'Meeting'),
    [title, name] = useState(item?.title || ''),
    [newContact, markNew] = useState(item?.details.newContact === 'yes'),
    [partner, link] = useState(item?.partner_id || '');
  const [day, date] = useState(item?.day || event.day),
    [at, time] = useState(item?.details.at || ''),
    [location, where] = useState(item?.details.location || '');
  const [topic, discuss] = useState(item?.details.topic || ''),
    [notes, note] = useState(item?.details.notes || ''),
    [next, action] = useState(item?.details.next || ''),
    [due, when] = useState(item?.details.due || addDays(event.details.end, 2));
  const interests = items.find((i) => i.partner_id === partner && i.kind === 'relationship');
  return (
    <View style={s.card}>
      <Choices options={['Meeting', 'Speaker', 'Discussion']} value={type} set={change} />
      {!item && (
        <DropdownField
          label="Link a partner"
          icon="people-outline"
          options={[
            { value: '', label: 'No linked partner' },
            ...app.realPartners.map((x) => ({
              value: x.id,
              label: [x.name, x.organization].filter(Boolean).join(' · '),
            })),
          ]}
          value={partner}
          onChange={(v) => {
            link(v);
            const x = app.partnerById.get(v);
            name(x ? [x.name, x.organization].filter(Boolean).join(' · ') : '');
          }}
        />
      )}
      {!!interests && (
        <Text style={s.hint}>
          Interests · {interests.title} {interests.details.next}
        </Text>
      )}
      <Field
        label={
          type === 'Meeting' ? 'Who to meet' : type === 'Speaker' ? 'Speaker and session' : 'Discussion title'
        }
        value={title}
        set={name}
      />
      {type === 'Meeting' && (
        <Btn label="New relationship" active={newContact} on={() => markNew(!newContact)} />
      )}
      <Field label="Agenda date" value={day} set={date} />
      <Field label="Time at venue" value={at} set={time} hint="HH:MM or leave flexible" />
      <Field label="Meeting spot or room" value={location} set={where} />
      <Text style={s.hint}>Keep names and details of clients out of conference notes.</Text>
      <View style={s.row}>
        {['Referrals', 'Improve our relationship', 'Follow-up process'].map((label, n) => (
          <Btn
            key={label}
            label={label}
            on={() =>
              discuss(
                [
                  topic,
                  [
                    'Which referrals are a good fit and where are the gaps?',
                    'What could we do differently to work better together?',
                    'Who should confirm receipt, and how quickly?',
                  ][n],
                ]
                  .filter(Boolean)
                  .join('\n'),
              )
            }
          />
        ))}
      </View>
      <Field label="Talking points" value={topic} set={discuss} multi />
      <Field label="Meeting notes" value={notes} set={note} multi />
      <Field label="Agreed follow-up" value={next} set={action} hint="Optional · appears on Today" />
      {!!next.trim() && <Field label="Follow up on" value={due} set={when} />}
      <View style={s.row}>
        <Btn
          label="Save to agenda"
          active
          on={async () => {
            if (
              day < event.day ||
              day > event.details.end ||
              (at && !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) ||
              (next.trim() && !isDay(due))
            )
              return Alert.alert('Use a date during the event, a 24-hour time and a valid follow-up date.');
            if (
              await save({
                ...item,
                kind: 'agenda',
                day,
                title,
                parent_id: event.id,
                partner_id: partner || undefined,
                details: {
                  type,
                  newContact: type === 'Meeting' && newContact ? 'yes' : '',
                  location,
                  at,
                  topic,
                  notes,
                  next: next.trim(),
                  due,
                  kept: next === item?.details.next ? item?.details.kept || '' : '',
                },
              })
            )
              close();
          }}
        />
        <Btn label="Cancel" on={close} />
      </View>
    </View>
  );
}
export function PartnerContext({ id }: { id: string }) {
  const p = usePlanner(),
    r = p.items.find((i) => i.kind === 'relationship' && i.partner_id === id);
  const [edit, set] = useState(false),
    [interests, interested] = useState(''),
    [next, reason] = useState(''),
    [date, when] = useState('');
  if (!p.ready) return null;
  const meetings = p.items.filter((i) => i.kind === 'agenda' && i.partner_id === id);
  const conversation = p.app.touches
    .filter(
      (t) =>
        t.partnerId === id && (t.kind === 'meeting' || (t.kind === 'call' && t.note.endsWith(' — talked'))),
    )
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))[0];
  const upcoming = meetings.find((m) => !m.done && m.day >= p.today);
  const last = conversation ? localDayOf(conversation.occurredAt) : '';
  const reasonToCall =
    meetings.find((m) => !m.details.kept && m.details.next && m.details.due <= p.today)?.details.next ||
    (upcoming
      ? 'Confirm your ' + upcoming.day + ' meeting and compare priorities.'
      : r && !r.done
        ? r.details.next || 'Ask about ' + r.title
        : 'Ask what would make your next handoff easier.');
  const refs = p.app.handoffReferrals.filter((i) => !i.isSample && i.partnerId === id);
  return (
    <View style={s.inset}>
      <Text style={s.label}>RELATIONSHIP NOTES</Text>
      <Text style={s.body}>
        {last
          ? 'Last meeting or connected call · ' +
            last +
            ' · ' +
            Math.max(0, Math.round((Date.parse(p.today) - Date.parse(last)) / 86400000)) +
            ' days ago'
          : 'No meeting or connected call logged yet'}
      </Text>
      <Text style={s.body}>Conversation starter · {reasonToCall}</Text>
      <Text style={s.hint}>
        {refs.filter((i) => i.direction === 'Inbound').length} received ·{' '}
        {refs.filter((i) => i.direction === 'Outbound').length} referred ·{' '}
        {refs.filter((i) => i.direction === 'Outbound' && (i.admitted ?? i.outcome === 'Placed')).length}{' '}
        placed
      </Text>
      {meetings.map((i) => (
        <Text key={i.id} style={s.body}>
          {i.day} · {p.items.find((e) => e.id === i.parent_id)?.title} · {i.details.topic || i.title}
          {i.details.next && !i.details.kept ? ' · ' + i.details.due + ' ' + i.details.next : ''}
        </Text>
      ))}
      {edit ? (
        <>
          <Field label="Personal and professional interests" value={interests} set={interested} />
          <Field label="Reason to reconnect or planned visit" value={next} set={reason} />
          <Field label="Reconnect on" value={date} set={when} />
          <Btn
            label="Save relationship"
            active
            on={async () => {
              if (
                await p.save({
                  ...r,
                  kind: 'relationship',
                  partner_id: id,
                  done: false,
                  title: interests,
                  day: date,
                  details: { next },
                })
              )
                set(false);
            }}
          />
          <Btn label="Cancel" on={() => set(false)} />
        </>
      ) : (
        <>
          {r && (
            <>
              <Text style={s.body}>{r.title}</Text>
              <Text style={s.hint}>
                {r.day} · {r.details.next || 'Check in about ' + r.title}
                {r.done ? ' · Done' : ''}
              </Text>
              <Btn
                label={r.done ? 'Reopen reminder' : 'Complete reminder'}
                on={() => p.save({ ...r, done: !r.done })}
              />
            </>
          )}
          <Btn
            label="Plan a conversation"
            active
            on={() => {
              interested(r?.title || '');
              reason(r?.details.next || '');
              when(r?.day || addDays(p.today, 14));
              set(true);
            }}
          />
        </>
      )}
    </View>
  );
}
