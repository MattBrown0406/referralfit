import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { localDayOf } from '../../app/helpers/dates';
import { invoiceIsOpen, revenueForCase, uniqueIntegrations, type BusinessData } from '../business';
import { type CaseRecord } from '../cases';
import { money, type Decision, type Receipt } from '../practice-work';
import { Btn, Choices, Field, Remove, s, usePlanner } from './core';

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export default function Insights({
  cases,
  data,
  receipts,
  decisions,
  open,
}: {
  cases: CaseRecord[];
  data: BusinessData;
  receipts: Receipt[];
  decisions: Decision[];
  open: (id: string) => void;
}) {
  const p = usePlanner(),
    [period, set] = useState('Month to date'),
    [detail, show] = useState(''),
    [day, date] = useState(p.today);
  const [cost, amount] = useState(''),
    [title, describe] = useState('');
  if (!p.ready || !p.app.canSeeMoney) return null;
  const real = cases.filter((c) => !c.isSample),
    ids = new Set(real.map((c) => c.id));
  const inPeriod = (day: string) =>
    day <= p.today && day.startsWith(p.today.slice(0, period === 'Month to date' ? 7 : 4));
  const counted = receipts.filter(
    (r) =>
      ids.has(r.case_id) &&
      r.currency === 'USD' &&
      r.cash_state === 'counted' &&
      inPeriod(localDayOf(r.occurred_at)),
  );
  const cash = sum(counted.map((r) => Number(r.cents)));
  const expenses = p.items.filter((i) => i.kind === 'expense' && inPeriod(i.day)),
    spent = sum(expenses.map((i) => +i.details.amount));
  const done = p.visits.filter(
    (v) => ids.has(v.case_id) && v.state === 'Completed' && inPeriod(localDayOf(v.starts)),
  );
  const time = new Map<string, number>();
  function add(id: string, m: number) {
    time.set(id, (time.get(id) || 0) + m);
  }
  for (const v of done) add(v.case_id, v.minutes + v.travel);
  for (const i of p.items)
    if (i.kind === 'time' && inPeriod(i.day) && i.case_id && ids.has(i.case_id))
      add(i.case_id, +i.details.amount);
  const minutes = sum([...time.values()]);
  const byEngagement = new Map<string, number>();
  for (const r of counted) if (r.engagement_id)
    byEngagement.set(r.engagement_id, (byEngagement.get(r.engagement_id) || 0) + Number(r.cents));
  const paid = [...byEngagement.values()].filter(cents => cents > 0);
  const consults = new Map<string, number>();
  for (const x of data.stages)
    if (ids.has(x.caseId) && x.status === 'consult' && inPeriod(localDayOf(x.enteredAt)))
      consults.set(x.caseId, Math.min(consults.get(x.caseId) ?? Infinity, Date.parse(x.enteredAt)));
  const converted = new Set(
    data.stages
      .filter(
        (x) =>
          ['engaged', 'intervention', 'placed', 'aftercare'].includes(x.status) &&
          Date.parse(x.enteredAt) >= (consults.get(x.caseId) ?? Infinity),
      )
      .map((x) => x.caseId),
  );
  const serviceMap = new Map(p.services.map((x) => [x.id, x.kind]));
  const integrations = uniqueIntegrations(data.integrations);
  const overdue = integrations.filter(
    (x) =>
      ids.has(x.caseId) &&
      x.recordType === 'invoice' &&
      invoiceIsOpen(x.status) &&
      x.dueOn &&
      x.dueOn < p.today,
  );
  const active = new Set(p.services.filter((e) => !e.finished).map((e) => e.case_id));
  const projected = sum(
    real
      .filter(
        (c) =>
          active.has(c.id) &&
          !['closed', 'lost'].includes(c.status) &&
          !integrations.some(
            (i) => i.caseId === c.id && i.recordType === 'invoice' && i.currency && i.currency !== 'USD',
          ),
      )
      .map((c) => {
        const cents = Math.round(100 * revenueForCase(c, integrations).outstanding);
        return decisions.some(
          (d) => d.case_id === c.id && Number(d.amount_cents) === cents && d.decision !== 'Collect',
        )
          ? 0
          : cents;
      }),
  );
  const renew = p.services.filter(
    (e) => ids.has(e.case_id) && !e.finished && !['closed', 'lost'].includes(p.app.caseById.get(e.case_id)?.status || '') && e.purchased > 0 && e.purchased - e.used <= 1,
  );
  const outstanding = real.filter((c) => c.status === 'consult');
  const kpi = (label: string, value: string) => (
    <View style={[s.inset, { flexGrow: 1, flexBasis: 130 }]}>
      <Text style={s.hint}>{label}</Text>
      <Text style={s.header}>{value}</Text>
    </View>
  );
  return (
    <View style={[s.card, { marginBottom: 12 }]}>
      <Text style={s.title}>Practice performance</Text>
      <Choices value={period} set={set} options={['Month to date', 'Year to date']} />
      <View style={s.row}>
        {kpi('Net receipts', money(cash))}
        {kpi('Expenses', money(spent))}
        {kpi('Estimated cash profit', money(cash - spent))}
        {kpi('Receipts per logged hour', minutes ? money(Math.round((cash * 60) / minutes)) : '—')}
        {kpi('Per paid engagement', paid.length ? money(Math.round(sum(paid) / paid.length)) : '—')}
        {kpi('Consults converted', consults.size ? converted.size + ' / ' + consults.size : '—')}
      </View>
      <Text style={s.hint}>
        USD dated receipts after refunds, less logged expenses for profit. Average uses engagements with positive net receipts. Conversion counts cases entering consult this period that reached engagement or placement.
      </Text>
      <Text style={s.body}>
        {(minutes / 60).toFixed(1)} hours including travel ·{' '}
        {sum(done.map((v) => Number(v.miles))).toFixed(1)} miles ·{' '}
        {p.visits.filter((v) => ids.has(v.case_id) && v.state === 'No-show' && inPeriod(localDayOf(v.starts))).length} no-shows
      </Text>
      <Text style={s.label}>CURRENT OUTLOOK</Text>
      <Text style={s.title}>{money(projected)} potential collections</Text>
      <Text style={s.hint}>
        Remaining quoted or synced balances across active service cases, counted once per case. This estimate
        assumes full payment. Waived balances and amounts awaiting correction are excluded.
      </Text>
      <Text style={s.body}>
        {renew.length} packages near renewal · {overdue.length} overdue invoices · {outstanding.length} open
        consults
      </Text>
      <Choices
        options={['Review actions', 'By case', 'By service', 'Expenses']}
        value={detail}
        set={(v) => show(detail === v ? '' : v)}
      />
      {detail === 'Review actions' && (
        <>
          {renew.map((e) => (
            <Btn
              key={e.id}
              label={
                (p.app.caseById.get(e.case_id)?.title || 'Case') +
                ' · ' +
                (e.purchased - e.used) +
                ' sessions left'
              }
              on={() => open(e.case_id)}
            />
          ))}
          {overdue.map((i) => {
            const days = Math.round((Date.parse(p.today) - Date.parse(i.dueOn!)) / 86400000);
            return (
              <Btn
                key={i.id}
                label={
                  (p.app.caseById.get(i.caseId)?.title || 'Case') +
                  ' · ' +
                  days +
                  ' days overdue · ' +
                  (days > 90 ? '90+' : days > 60 ? '61–90' : days > 30 ? '31–60' : '1–30')
                }
                on={() => open(i.caseId)}
              />
            );
          })}
          {outstanding.map((c) => (
            <Btn key={c.id} label={'Consult · ' + c.title} on={() => open(c.id)} />
          ))}
          {!renew.length && !overdue.length && !outstanding.length && (
            <Text style={s.hint}>No pending actions.</Text>
          )}
        </>
      )}
      {detail === 'By service' &&
        ['Coaching', 'Intervention', 'Unassigned'].map((kind) => (
          <Text style={s.body} key={kind}>
            {kind} ·{' '}
            {money(
              sum(
                counted
                  .filter((r) => (serviceMap.get(r.engagement_id || '') || 'Unassigned') === kind)
                  .map((r) => Number(r.cents)),
              ),
            )}
          </Text>
        ))}
      {detail === 'By case' && (
        <>
          {!minutes && (
            <Text style={s.hint}>Complete visits or log time in a case to see the breakdown.</Text>
          )}
          {[...time].map(([id, m]) => (
            <Btn
              key={id}
              label={
                (p.app.caseById.get(id)?.title || 'Case') +
                ' · ' +
                m +
                ' min · ' +
                money(
                  Math.round(
                    (sum(counted.filter((r) => r.case_id === id).map((r) => Number(r.cents))) * 60) / m,
                  ),
                ) +
                '/h'
              }
              on={() => open(id)}
            />
          ))}
        </>
      )}
      {detail === 'Expenses' && (
        <>
          <Field label="Expense description" value={title} set={describe} />
          <Field label="Amount in USD" value={cost} set={amount} />
          <Field label="Expense date" value={day} set={date} />
          <Btn
            active
            label="Save expense"
            on={async () => {
              if (!/^\d{1,7}(\.\d{1,2})?$/.test(cost) || +cost <= 0 || +cost > 1000000 || day > p.today)
                return Alert.alert('Check the amount and date.');
              if (
                await p.save({
                  kind: 'expense',
                  title,
                  day,
                  details: { amount: String(Math.round(Number(cost) * 100)) },
                })
              ) {
                describe('');
                amount('');
                if (!inPeriod(day)) Alert.alert('Expense saved outside the current period.');
              }
            }}
          />
          {expenses.map((e) => (
            <View key={e.id} style={s.row}>
              <Text style={s.body}>
                {e.day} · {e.title} · {money(+e.details.amount)}
              </Text>
              <Remove item={e} />
            </View>
          ))}
        </>
      )}
    </View>
  );
}
