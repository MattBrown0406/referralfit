import { useEffect, useRef, useState } from 'react';
import { Alert, Text, View, SafeAreaView, Platform } from 'react-native';
import { DropdownField } from '../../app/components/DropdownField';
import { addDays, isDay } from '../case-release-rules';
import { parseWall, dated } from '../practice-work';
import { supabase, SUPABASE_URL } from '../supabase';
import { copyForSure } from '../web-share';
import { captureInteractionScope } from '../interaction-scope';
import { Btn, Field, Choices, type Visit, s, usePlanner } from './core';
import { localDayOf } from '../../app/helpers/dates';

// The booking token stays in a URL fragment, outside HTTP request logs.
const token =
  Platform.OS === 'web' && typeof window !== 'undefined'
    ? /^#appointment=([a-f0-9]{64})$/.exec(window.location.hash)?.[1]
    : undefined;
export const booking = !!token;
export function Booking() {
  const [slot, show] = useState<{ starts: string; minutes: number }>(),
    [state, set] = useState('Checking appointment…');
  async function load(book = false) {
    set(book ? 'Booking…' : 'Checking appointment…');
    try {
      const { data, error } = await supabase.rpc('visit_offer', { p_token: token, p_book: book });
      if (error) throw error;
      show(data);
      set(
        !data
          ? 'This time is no longer available. Contact your practitioner.'
          : book
            ? 'Appointment confirmed'
            : 'A time has been held for you',
      );
    } catch {
      set('Check your connection and try again.');
    }
  }
  useEffect(() => {
    void load();
  }, []);
  return (
    <SafeAreaView style={{ flex: 1, justifyContent: 'center', padding: 20, backgroundColor: '#EDF4EF' }}>
      <View style={[s.card, { alignSelf: 'center', maxWidth: 500, width: '100%' }]}>
        <Text style={s.label}>PRIVATE APPOINTMENT</Text>
        <Text style={s.header}>{state}</Text>
        {slot && (
          <Text style={s.body}>
            {localDayOf(slot.starts)} · {dated(slot.starts)} · {slot.minutes} min · your time zone
          </Text>
        )}
        {state.startsWith('A time') && <Btn label="Book this time" active on={() => load(true)} />}
        {state.startsWith('Check your') && <Btn label="Retry" on={() => load()} />}
        <Text style={s.hint}>Contact your practitioner directly to change this time.</Text>
      </View>
    </SafeAreaView>
  );
}
export function Schedule() {
  const p = usePlanner(),
    [mode, choose] = useState('Upcoming'),
    [caseId, pick] = useState(''),
    [scope, scopeSet] = useState('Mine');
  const [url, display] = useState('');
  async function calendar(enable: boolean) {
    const current = captureInteractionScope(p.app);
    await p.execute(async () => {
      const code = await p.rpc('calendar_access', { p_enable: enable });
      if (current()) display(enable ? SUPABASE_URL + '/functions/v1/practice-calendar/' + code + '.ics' : '');
    });
  }
  const visits = p.visits.filter(
    (v) => (scope === 'Team' || v.practitioner === p.app.activeUserId) && (!caseId || caseId === v.case_id),
  );
  const history = (v: Visit) => ['Completed', 'Cancelled', 'No-show'].includes(v.state) ||
    (v.state === 'Offered' && Date.parse(v.starts) <= Date.now());
  const list = mode === 'History' ? visits.filter(history).reverse() : visits.filter((v) => !history(v));
  const [limit, more] = useState(20);
  // The Today clock re-renders every 30 seconds. Keep one refresh timer
  // running across those renders so a booking made elsewhere appears here.
  const refresh = useRef(p.reload);
  useEffect(() => { refresh.current = p.reload; }, [p.reload]);
  useEffect(() => {
    const timer = setInterval(() => void refresh.current(), 60000);
    return () => clearInterval(timer);
  }, []);
  return (
    <View style={s.stack}>
      <Choices
        options={['Upcoming', 'New appointment', 'History', 'Calendar sync']}
        value={mode}
        set={choose}
      />
      {mode === 'Calendar sync' ? (
        <View style={s.card}>
          <Text style={s.title}>Apple Calendar & Google Calendar</Text>
          <Text style={s.body}>
            Subscribe by URL to your private busy times. Includes travel before each visit and a 15-minute
            alert where supported. External edits and conflicts do not sync back.
          </Text>
          <Text style={s.hint}>
            Anyone with the URL can see times. No client names, notes or service details. Revoking it stops
            future updates. Calendar apps control refresh timing.
          </Text>
          <Btn label="Get my subscription URL" active on={() => calendar(true)} />
          {!!url && (
            <>
              <Text selectable style={s.hint}>
                {url}
              </Text>
              <Btn
                label="Copy subscription URL"
                on={() =>
                  copyForSure(url).then((ok) => Alert.alert(ok ? 'Copied' : 'Select the link to copy it.'))
                }
              />
              <Text style={s.hint}>
                In Apple Calendar, add a subscription calendar. In Google Calendar on desktop, choose Other
                calendars → From URL.
              </Text>
            </>
          )}
          <Btn
            label="Revoke calendar access"
            remove
            on={() =>
              Alert.alert('Stop calendar sync?', 'Your existing calendar link will stop updating.', [
                { text: 'Cancel' },
                {
                  text: 'Revoke',
                  onPress: () => {
                    void calendar(false);
                  },
                },
              ])
            }
          />
        </View>
      ) : (
        <>
          <DropdownField
            icon="folder-outline"
            label="Appointment case"
            value={caseId}
            options={[
              { value: '', label: mode === 'New appointment' ? 'Select a case' : 'All cases' },
              ...p.app.realCases.map((x) => ({ label: x.title, value: x.id })),
            ]}
            onChange={pick}
          />
          {mode === 'New appointment' ? (
            caseId ? (
              <Form
                key={caseId}
                id={caseId}
                done={() => {
                  scopeSet('Mine');
                  choose('Upcoming');
                }}
              />
            ) : (
              <Text style={s.body}>Choose a case to schedule or offer a private booking time.</Text>
            )
          ) : (
            <>
              {p.app.teamWorkspace && <Choices options={['Mine', 'Team']} value={scope} set={scopeSet} />}
              {!list.length && <Text style={s.body}>No appointments in this view.</Text>}
              {list.slice(0, limit).map((v) => (
                <VisitCard key={v.id} visit={v} />
              ))}
              {list.length > limit && <Btn label="More appointments" on={() => more(limit + 20)} />}
            </>
          )}
        </>
      )}
    </View>
  );
}
function Form({ id, done }: { id: string; done: () => void }) {
  const p = usePlanner(),
    [service, choose] = useState('Consultation'),
    [day, date] = useState(addDays(p.today, 1)),
    [time, at] = useState('10:00');
  const [minutes, length] = useState('60'),
    [count, times] = useState('1'),
    [interval, repeat] = useState('Once');
  const [travel, setTravel] = useState('0'),
    [miles, setMiles] = useState('0'),
    [offer, method] = useState('Schedule'),
    [packageId, link] = useState('');
  const [contactId, contact] = useState(''),
    [consent, consented] = useState('');
  const contacts = p.app.allCaseContacts.filter((c) => c.caseId === id && c.email);
  const recipient = contacts.find((c) => c.id === contactId);
  const packages = p.services.filter(
    (e) => e.case_id === id && !e.finished && e.kind === service,
  );
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  async function create() {
    if (
      await p.execute(async () => {
        const n = interval === 'Once' ? 1 : Number(count);
        if (
          !isDay(day) ||
          !Number.isInteger(n) ||
          n < 1 ||
          n > 26 ||
          !/^\d+$/.test(minutes) ||
          +minutes < 5 ||
          +minutes > 720 ||
          !/^\d+$/.test(travel) ||
          +travel > 720 ||
          !/^\d+(\.\d)?$/.test(miles) ||
          +miles > 5000
        )
          throw Error('Check date, sessions (1–26), minutes (5–720), travel and mileage.');
        const dates = Array.from({ length: n }, (_, k) =>
          parseWall(addDays(day, k * (interval === 'Weekly' ? 7 : 14)) + ' ' + time, zone),
        );
        if (contactId && (!recipient || consent !== recipient.id + recipient.email))
          throw Error('Confirm permission for the selected address or turn off email.');
        await p.rpc('plan_visits', {
          p_case: id,
          p_times: dates,
          p_service: service,
          p_minutes: +minutes,
          p_travel: +travel,
          p_miles: +miles,
          p_offer: offer !== 'Schedule',
          p_package: packageId || null,
          p_contact: recipient?.id || null,
          p_email: recipient?.email || null,
        });
      })
    )
      done();
  }
  return (
    <View style={s.card}>
      <Choices options={['Schedule', 'Offer booking link']} value={offer} set={method} />
      {offer !== 'Schedule' && (
        <Text style={s.hint}>
          Each time is reserved separately for this case. Share its one-use link privately. Cancel unused
          offers to release the times.
        </Text>
      )}
      <Choices
        options={['Consultation', 'Coaching', 'Counseling', 'Intervention', 'Case management', 'Other']}
        value={service}
        set={(v) => {
          choose(v);
          link('');
        }}
      />
      {!!packages.length && (
        <DropdownField
          label="Deduct on completion"
          icon="receipt-outline"
          value={packageId}
          options={[
            { value: '', label: 'No session package' },
            ...packages.map((e) => ({
              label: e.goal + ' · ' + (e.purchased ? (e.purchased - e.used) + ' left' : 'Open-ended'),
              value: e.id,
            })),
          ]}
          onChange={link}
        />
      )}
      <Field label="Appointment date" hint="YYYY-MM-DD" value={day} set={date} />
      <Field label="Start time" value={time} set={at} hint="HH:MM" />
      <Text style={s.hint}>24-hour time · {zone}</Text>
      <Field label="Duration in minutes" value={minutes} set={length} />
      <Choices options={['Once', 'Weekly', 'Every two weeks']} value={interval} set={repeat} />
      {interval !== 'Once' && <Field label="Total sessions" value={count} set={times} />}
      <Field label="Travel minutes before each visit" value={travel} set={setTravel} />
      <Field label="Miles per visit" value={miles} set={setMiles} />
      <DropdownField
        label="Confirmation and reminder emails"
        icon="mail-outline"
        value={contactId}
        onChange={(v) => {
          contact(v);
          consented('');
        }}
        options={[
          { label: 'Off', value: '' },
          ...contacts.map((c) => ({ label: c.name + ' · ' + c.email, value: c.id })),
        ]}
      />
      {recipient && (
        <>
          <Text style={s.hint}>
            One confirmation per booked visit and a reminder about 24 hours before when booked over 25 hours
            ahead. Generic times only, from ReferralFit. Requires a verified practitioner email.
          </Text>
          <Text style={s.body}>{recipient.email}</Text>
          <Btn
            label="Recipient agreed to these emails"
            active={consent === recipient.id + recipient.email}
            on={() => consented(consent ? '' : recipient.id + recipient.email)}
          />
        </>
      )}
      <Btn active label="Save appointments" on={create} />
    </View>
  );
}
function VisitCard({ visit: v }: { visit: Visit }) {
  const p = usePlanner(),
    [link, set] = useState('');
  const future = Date.parse(v.starts) > Date.now(),
    offer = v.state === 'Offered',
    active = ['Scheduled', 'Confirmed', 'Offered'].includes(v.state);
  const practitioner = p.app.members.find(m => m.userId === v.practitioner);
  function change(state: string) {
    const current = captureInteractionScope(p.app);
    return p.execute(async () => {
      const code = await p.rpc('change_visit', { p_id: v.id, p_version: v.version, p_state: state });
      if (!current()) return;
      if (state === 'Link')
        set(
          (Platform.OS === 'web' ? window.location.origin : 'https://app.referralfit.com') +
            '/#appointment=' +
            code,
        );
      if (state === 'Stop email') Alert.alert('Future email reminders stopped for this visit.');
    });
  }
  return (
    <View style={s.card}>
      <Text style={s.label}>
        {localDayOf(v.starts)} · {offer && !future ? 'Offer expired' : v.state}
        {p.app.teamWorkspace ? ' · ' + (practitioner?.displayName || 'Former team member') : ''}
      </Text>
      <Text style={s.title}>
        {p.app.caseById.get(v.case_id)?.title || 'Case'} · {v.service}
      </Text>
      <Text style={s.body}>
        {dated(v.starts)} · {v.minutes} min
      </Text>
      <Text style={s.hint}>
        {v.travel} min travel · {v.miles} mi{v.engagement_id ? ' · Linked package' : ''}
      </Text>
      {active && (
        <>
          <View style={s.row}>
            {offer && future && <Btn label="Get booking link" active on={() => change('Link')} />}
            {future && v.state !== 'Confirmed' && <Btn label="Confirm" on={() => change('Confirmed')} />}
            {!future && !offer && (
              <>
                <Btn label="Completed" active on={() => change('Completed')} />
                <Btn label="No-show" on={() => change('No-show')} />
              </>
            )}
            <Btn label="Stop email" on={() => change('Stop email')} />
            <Btn
              label="Cancel visit"
              remove
              on={() =>
                Alert.alert(
                  'Cancel this appointment?',
                  'Future reminders stop. Tell the recipient about the change directly.',
                  [
                    { text: 'Keep' },
                    {
                      text: 'Cancel visit',
                      onPress: () => {
                        void change('Cancelled');
                      },
                    },
                  ],
                )
              }
            />
          </View>
          {offer && future && !!link && (
            <>
              <Text selectable style={s.body}>
                {link}
              </Text>
              <Btn
                label="Copy private link"
                on={() =>
                  copyForSure(link).then((ok) => Alert.alert(ok ? 'Copied' : 'Select the link to copy it.'))
                }
              />
            </>
          )}
        </>
      )}
    </View>
  );
}
