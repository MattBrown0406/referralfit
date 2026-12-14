import { Readiness } from './readiness';
import { useEffect, useState } from 'react';
import { beginOverlay } from '../overlay';
import { Modal, SafeAreaView, ScrollView, Text, View } from 'react-native';
import { localDayOf, clockTime } from '../../app/helpers/dates';
import { addDays } from '../case-release-rules';
import { Btn, Retry, s, usePlanner } from './core';
import { Conferences, PartnerContext } from './conferences';
import { Schedule } from './schedule';
import { COLORS } from '../../app/theme';
export function PlannerHome() {
  const p = usePlanner(),
    { app, items, today, visits } = p;
  const [mode, set] = useState(''),
    [event, select] = useState(''),
    [all, expand] = useState(false);
  useEffect(() => mode ? beginOverlay() : undefined, [mode]);
  function open(tab: string, id = '') {
    select(id);
    set(tab);
    void p.reload();
  }
  const lines: { day: string; title: string; on: () => void }[] = [];
  const mine = app.teamWorkspace && app.todayScope === 'mine';
  function caseTask(id: string, day: string, label: string) {
    const c = app.caseById.get(id);
    if (!c || c.status === 'closed' || c.status === 'lost' || day > today || (mine && c.assignedTo && c.assignedTo !== app.activeUserId)) return;
    lines.push({ day, title: c.title + ' · ' + label, on: () => app.openCaseById(id) });
  }
  for (const i of items) {
    if (i.kind === 'care' && !i.done) {
      for (const d of (i.details.days || '').split(',').filter(Boolean))
        if (!i.details['check' + d]) caseTask(i.case_id!, addDays(i.day, +d), 'Day ' + d + ' check-in');
      for (const child of items.filter((x) => x.parent_id === i.id && !x.done))
        caseTask(i.case_id!, child.day, child.title);
    }
    if (
      i.kind === 'conference' &&
      p.attending.has(i.id) &&
      i.day <= addDays(today, 30) &&
      i.details.end >= today
    )
      lines.push({ day: i.day, title: i.title + ' · Plan meetings', on: () => open('Conferences', i.id) });
    if (i.kind === 'agenda') {
      if (
        !i.done &&
        i.day === today &&
        (!mine || i.author === app.activeUserId || p.attending.has(i.parent_id!))
      )
        lines.push({
          day: i.day,
          title: i.details.at + ' ' + i.title,
          on: () => open('Conferences', i.parent_id),
        });
      if (
        (!mine || i.author === app.activeUserId) &&
        i.details.next &&
        !i.details.kept &&
        i.details.due <= today
      )
        lines.push({
          day: i.details.due,
          title: i.title + ' · ' + i.details.next,
          on: () => open('Conferences', i.parent_id),
        });
    }
    if (i.kind === 'relationship' && (!mine || i.author === app.activeUserId) && !i.done && i.day <= today) {
      const partner = app.partnerById.get(i.partner_id!);
      if (partner)
        lines.push({
          day: i.day,
          title: (partner.organization || partner.name) + ' · ' + (i.details.next || 'Ask about ' + i.title),
          on: () => open('Conversations', partner.id),
        });
    }
  }
  for (const v of visits)
    if (
      (!mine || v.practitioner === app.activeUserId) &&
      ['Scheduled', 'Confirmed', 'Offered'].includes(v.state) &&
      (v.state !== 'Offered' || Date.parse(v.starts) > Date.now()) &&
      localDayOf(v.starts) === today
    )
      lines.push({
        day: today,
        title:
          clockTime(v.starts) + ' · ' + v.state + ' · ' + (app.caseById.get(v.case_id)?.title || v.service),
        on: () => open('Appointments'),
      });
  for (const e of p.services)
    if (!e.finished && e.purchased > 0 && e.purchased - e.used <= 1)
      caseTask(e.case_id, today, e.kind + ' · ' + (e.purchased - e.used) + ' left · Review renewal');
  lines.sort((a, b) => a.day.localeCompare(b.day));
  return (
    <View style={[s.card, { marginVertical: 10 }]}>
      <Text style={s.label}>PRACTICE MANAGEMENT</Text>
      <View style={s.row}>
        <Btn label="Case readiness" on={() => open('Case readiness')} />
        <Btn label="Appointments" on={() => open('Appointments')} />
        <Btn label="Conferences" on={() => open('Conferences')} />
        {app.canSeeMoney && app.entitlements.entitlements.pro && (
          <Btn
            label="Business"
            on={() => {
              app.setShowBusinessDashboard(true);
              void app.refreshBusiness();
            }}
          />
        )}
      </View>
      {p.ready ? (
        lines
          .slice(0, all ? undefined : 4)
          .map((l, k) => <Btn key={k} label={l.day + ' · ' + l.title} on={l.on} />)
      ) : p.error ? (
        <Retry />
      ) : null}
      {lines.length > 4 && (
        <Btn label={all ? 'Show fewer' : 'Show all ' + lines.length} on={() => expand(!all)} />
      )}
      {!!mode && (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => set('')}>
          <SafeAreaView style={{ flex: 1, backgroundColor: COLORS.cream }}>
            <View style={[s.row, { padding: 14 }]}>
              <Text style={[s.header, { flexGrow: 1, flexBasis: 140 }]}>{mode}</Text>
              <Btn label="Refresh" on={p.reload} />
              <Btn label="Close planner" on={() => set('')} />
            </View>
            <ScrollView
              automaticallyAdjustKeyboardInsets
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{
                alignSelf: 'center',
                width: '100%',
                maxWidth: 760,
                padding: 16,
                paddingBottom: 96,
              }}
            >
              {!p.ready ? (
                <Retry />
              ) : mode === 'Case readiness' ? (
                <Readiness
                  open={(id) => {
                    set('');
                    app.afterSheetCloses(() => app.openCaseById(id));
                  }}
                />
              ) : mode === 'Appointments' ? (
                <Schedule />
              ) : mode === 'Conversations' ? (
                <PartnerContext id={event} />
              ) : (
                <Conferences initial={event} />
              )}
            </ScrollView>
          </SafeAreaView>
        </Modal>
      )}
    </View>
  );
}
