import { useEffect, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { money } from '../practice-work';
import { captureInteractionScope } from '../interaction-scope';
import { supabase } from '../supabase';
import { Btn, Choices, Field, type Item, Remove, s, usePlanner } from './core';
type Totals = { cases: number; consults: number; engagements: number };
export function Results({ event, rows }: { event: Item; rows: Item[] }) {
  const p = usePlanner(),
    [period, change] = useState('6 months'),
    [totals, set] = useState<Totals | null>(),
    [attempt, retry] = useState(0);
  const [cost, amount] = useState(''),
    [title, name] = useState(''),
    [day, date] = useState(p.today);
  const expenses = p.items.filter((i) => i.kind === 'expense' && i.details.conference === event.id);
  const spent = expenses.reduce((a, i) => a + Number(i.details.amount), 0);
  const met = rows.filter((i) => i.done && i.details.type === 'Meeting' && i.day <= p.today);
  const distinct = (i: Item) => i.partner_id || i.title.toLowerCase().trim();
  const count = new Set(met.map(distinct)).size;
  const partners = new Set(met.map((i) => i.partner_id).filter(Boolean)).size;
  const added = new Set(met.filter((i) => i.details.newContact === 'yes').map(distinct)).size;
  const tasks = rows.filter((i) => i.details.next),
    pending = tasks.filter((i) => !i.details.kept);
  useEffect(() => {
    let live = true;
    const current = captureInteractionScope(p.app);
    set(undefined);
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('conference_results', {
          p_event: event.id,
          p_months: parseInt(period, 10),
          p_day: p.today,
        });
        if (live && current()) set(error ? null : data);
      } catch {
        if (live && current()) set(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [period, event.id, p.items, attempt, p.today]);
  async function save() {
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(cost) || +cost <= 0 || +cost > 1000000 || day > p.today)
      return Alert.alert('Check the expense amount and date.');
    if (
      await p.save({
        kind: 'expense',
        day,
        title,
        details: { amount: String(Math.round(Number(cost) * 100)), conference: event.id },
      })
    ) {
      amount('');
      name('');
    }
  }
  return (
    <View style={s.card}>
      <Text style={s.title}>Conference results</Text>
      <Text style={s.body}>
        {count} people met · {added} new relationships · {partners} linked partners
      </Text>
      <Text style={s.body}>
        {tasks.length - pending.length} of {tasks.length} follow-ups completed
      </Text>
      {pending.map((i) => (
        <View style={s.inset} key={i.id}>
          <Text style={s.body}>
            {i.title} · {i.details.next}
          </Text>
          <Text style={i.details.due < p.today ? s.warn : s.hint}>Due {i.details.due}</Text>
          <Btn
            label="Complete follow-up"
            on={() => p.save({ ...i, details: { ...i.details, kept: 'yes' } })}
          />
        </View>
      ))}
      <Text style={s.label}>AFTER THE CONFERENCE</Text>
      <Choices value={period} set={change} options={['3 months', '6 months', '12 months']} />
      {totals ? (
        <View style={s.inset}>
          <Text style={s.title}>{totals.cases} referred cases</Text>
          <Text style={s.body}>
            {totals.consults} first consultations · {totals.engagements} new engagements
          </Text>
        </View>
      ) : totals === null ? (
        <Btn label="Results unavailable · retry" on={() => retry(attempt + 1)} />
      ) : (
        <Text style={s.hint}>Checking referrals…</Text>
      )}
      <Text style={s.hint}>
        Counts distinct cases referred by linked partners from the first attended meeting through the selected
        period after the event, up to today. The same partner may attend several events. These numbers show
        associations and do not affect matching.
      </Text>
      {p.app.canSeeMoney && p.app.entitlements.entitlements.pro && (
        <>
          <View style={s.line} />
          <Text style={s.title}>Conference expenses · {money(spent)}</Text>
          <Text style={s.hint}>Included in Business by payment date. Enter each cost once.</Text>
          {expenses.map((e) => (
            <View style={s.row} key={e.id}>
              <Text style={s.body}>
                {e.day} · {e.title} · {money(+e.details.amount)}
              </Text>
              <Remove item={e} />
            </View>
          ))}
          <Field label="Conference cost" value={title} set={name} hint="Registration, travel or lodging" />
          <Field label="Cost in USD" value={cost} set={amount} />
          <Field label="Paid on" value={day} set={date} />
          <Btn active label="Add conference expense" on={save} />
        </>
      )}
    </View>
  );
}
