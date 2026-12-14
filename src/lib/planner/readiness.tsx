import { useState, useEffect } from 'react';
import { Alert, Text, View } from 'react-native';
import { DropdownField } from '../../app/components/DropdownField';
import { captureInteractionScope } from '../interaction-scope';
import { supabase } from '../supabase';
import { fetchAllPages } from '../paging';
import { addDays, isDay } from '../case-release-rules';
import { Btn, Choices, Field, s, usePlanner } from './core';

type Check = {
  case_id: string;
  issue: string;
  title: string;
  action: string;
  due: string;
  assignee: string;
  version: number;
  review_until: string | null;
  resolution: string;
};
export function Readiness({ open }: { open: (id: string) => void }) {
  const p = usePlanner(),
    { today, app } = p;
  const [scope, choose] = useState('Open'),
    [rows, set] = useState<Check[]>(),
    [error, fail] = useState(false),
    [reload, refresh] = useState(0);
  const [mine, only] = useState(app.teamWorkspace && app.todayScope === 'mine');
  useEffect(() => {
    let live = true;
    const current = captureInteractionScope(app);
    fail(false);
    void fetchAllPages<Check>((a, b) =>
      supabase
        .rpc('practice_readiness', { p_day: today })
        .order('due')
        .order('case_id')
        .order('issue')
        .range(a, b),
    )
      .then((r) => {
        if (live && current()) set(r);
      })
      .catch(() => {
        if (live && current()) fail(true);
      });
    return () => {
      live = false;
    };
  }, [today, reload, p.items]);
  if (error) return <Btn label="Unable to load checks · retry" on={() => refresh(reload + 1)} />;
  if (!rows) return <Text style={s.hint}>Checking active cases…</Text>;
  const filtered = rows.filter((r) => !mine || r.assignee === app.activeUserId);
  const closed = (r: Check) => !!r.review_until && r.review_until > today;
  const active = filtered.filter((r) => !closed(r)),
    late = active.filter((r) => r.due < today);
  const list = scope === 'Reviewed' ? filtered.filter(closed) : scope === 'Overdue' ? late : active;
  return (
    <View style={s.stack}>
      <View style={s.inset}>
        <Text style={s.header}>
          {active.length} open · {late.length} overdue
        </Text>
        <Text style={s.body}>{new Set(active.map((r) => r.case_id)).size} cases need review</Text>
        <Text style={s.hint}>
          Based on saved records and document labels. Check signed documents and permissions before sharing. A
          review never grants access.
        </Text>
      </View>
      {app.teamWorkspace && (
        <Choices
          value={mine ? 'Mine' : 'Practice'}
          options={['Mine', 'Practice']}
          set={(v) => only(v === 'Mine')}
        />
      )}
      <Choices options={['Open', 'Overdue', 'Reviewed']} value={scope} set={choose} />
      {!list.length && <Text style={s.hint}>No items in this view.</Text>}
      {list.map((r) => (
        <CheckCard key={r.case_id + r.issue + r.version} row={r} open={open} />
      ))}
    </View>
  );
}
function CheckCard({ row: r, open }: { row: Check; open: (id: string) => void }) {
  const p = usePlanner(),
    { app, today } = p;
  const [edit, show] = useState(false),
    [owner, assign] = useState(r.assignee),
    [due, date] = useState(r.due),
    [until, when] = useState(addDays(today, 30)),
    [note, describe] = useState('');
  const members = app.members.map((m) => ({ label: m.displayName || 'Team member', value: m.userId }));
  const reviewed = r.review_until && r.review_until > today;
  async function save(close: boolean) {
    if (
      !isDay(due) ||
      (close && (!isDay(until) || until <= today || until > addDays(today, 365) || !note.trim()))
    )
      return Alert.alert('Enter a valid deadline, a resolution and a review date within the next year.');
    if (
      await p.execute(() =>
        p.rpc('review_readiness', {
          p_case: r.case_id,
          p_issue: r.issue,
          p_day: today,
          p_assignee: owner,
          p_due: due,
          p_until: close ? until : null,
          p_note: note.trim(),
          p_version: r.version,
        }),
      )
    )
      show(false);
  }
  return (
    <View style={s.card}>
      <Text style={s.label}>{app.caseById.get(r.case_id)?.title || 'Case'}</Text>
      <Text style={s.title}>{r.title}</Text>
      <Text style={s.body}>{r.action}</Text>
      <Text style={!reviewed && r.due < today ? s.warn : s.hint}>
        {members.find((m) => m.value === r.assignee)?.label ||
          (r.assignee === app.activeUserId ? 'You' : 'Practice owner')}{' '}
        · {reviewed ? 'Review again ' + r.review_until : 'Due ' + r.due}
      </Text>
      {!!r.resolution && <Text style={s.hint}>{r.resolution}</Text>}
      <View style={s.row}>
        <Btn label="Open case" on={() => open(r.case_id)} />
        <Btn active={!edit} label={edit ? 'Cancel review' : 'Review item'} on={() => show(!edit)} />
      </View>
      {edit && (
        <>
          {members.length > 1 && (
            <DropdownField
              label="Responsible professional"
              icon="people-outline"
              options={members}
              value={owner}
              onChange={assign}
            />
          )}
          <Field label="Deadline" value={due} set={date} />
          <Field label="Review note" value={note} set={describe} multi limit={500} />
          <Btn label={reviewed ? 'Reopen item' : 'Save assignment and deadline'} on={() => save(false)} />
          <View style={s.line} />
          <Text style={s.hint}>
            Correct the record in the case file to clear the alert. For exceptions, explain the decision
            above. The alert returns on the date below if still unresolved.
          </Text>
          <Field label="Review again on" value={until} set={when} />
          <Btn active label="Mark reviewed until this date" on={() => save(true)} />
        </>
      )}
    </View>
  );
}
