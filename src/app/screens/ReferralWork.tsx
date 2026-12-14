import { PartnerContext } from '../../lib/planner/conferences';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { channelAvailable, partnerRecipient } from '../../lib/outreach';
import { captureInteractionScope } from '../../lib/interaction-scope';
import { releaseComposeOverlay, sendEmailMessage } from '../../lib/outreach-api';
import {
  effectiveDue,
  notes,
  pipeline,
  quarterStart,
  relationships,
  stages,
  type Work,
  type Update,
} from '../../lib/referral-work';
import { withoutCheckInsAfterHandoff } from '../../lib/discharge-rules';
import { supabase } from '../../lib/supabase';
import { addDays, isDay, REDISCLOSURE_REMINDER } from '../../lib/case-release-rules';
import { localDayOf } from '../helpers/dates';
import { COLORS as C } from '../theme';
import { AppIcon } from '../components/AppIcon';
import type { AppModel } from '../useAppModel';

type Mode = 'Pipeline' | 'Updates' | 'Partners' | 'Ledger';
type Panel = { app: AppModel; work: Work | null; query: string; limit: number; more: () => void };
type Write = (
  args: Record<string, unknown>,
  action?: 'review' | 'cancel' | 'sent' | 'skip',
  update?: Update,
) => Promise<boolean>;
const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  card: { padding: 16, gap: 10, backgroundColor: C.white, borderRadius: 18, borderColor: C.line, borderWidth: 1 },
  title: { fontSize: 18, lineHeight: 23, color: C.ink, fontWeight: '800' },
  body: { color: C.inkSoft, fontSize: 14, lineHeight: 20 },
  small: { color: C.inkSoft, fontSize: 13, lineHeight: 18 },
  label: { fontSize: 11, letterSpacing: 1.1, fontWeight: '800', color: C.forest },
  warning: { color: '#963F28', fontWeight: '700', fontSize: 13, lineHeight: 19 },
  input: {
    fontSize: 15,
    color: C.ink,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: C.line,
    paddingHorizontal: 13,
    paddingVertical: 12,
    backgroundColor: C.white,
  },
  button: {
    paddingHorizontal: 13,
    minHeight: 40,
    justifyContent: 'center',
    backgroundColor: C.mintPale,
    borderRadius: 12,
  },
  buttonText: { fontSize: 13, fontWeight: '700', color: C.forest, textAlign: 'center' },
  tabs: { flexDirection: 'row', padding: 4, backgroundColor: '#E5EBE5', borderRadius: 14, marginVertical: 12 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 11, minHeight: 42 },
  box: { backgroundColor: C.mintPale, borderRadius: 12, padding: 12, gap: 5 },
  stack: { gap: 12 },
  line: { height: 1, backgroundColor: C.line },
});
function Button({
  label,
  on,
  active = false,
  disabled = false,
}: {
  label: string;
  on: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="button"
      disabled={disabled}
      onPress={on}
      style={[s.button, active && { backgroundColor: C.forest }, disabled && { opacity: 0.5 }]}
    >
      <Text style={[s.buttonText, active && { color: C.white }]}>{label}</Text>
    </TouchableOpacity>
  );
}
function Empty({ title, body }: { title: string; body: string }) {
  return (
    <View style={s.card}>
      <Text style={s.title}>{title}</Text>
      <Text style={s.body}>{body}</Text>
    </View>
  );
}
function includes(query: string, ...parts: (string | undefined)[]) {
  return parts.join(' ').toLowerCase().includes(query.trim().toLowerCase());
}
function More({ left, on }: { left: number; on: () => void }) {
  return left > 0 ? <Button label={'Show more · ' + left + ' remaining'} on={on} /> : null;
}

export function ReferralWork({ app, children }: { app: AppModel; children: React.ReactNode }) {
  const [mode, setMode] = useState<Mode>(app.referralLanding);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(24);
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [snapshot, setSnapshot] = useState<{ org: string | null; quarter: string; data: Work } | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const org = app.activeOrgIdRef.current;
  const quarter = quarterStart(app.todayStamp, offset);
  const work = snapshot?.quarter === quarter && snapshot.org === org ? snapshot.data : null;
  const refresh = () => setReload((n) => n + 1);
  useEffect(() => {
    if (mode === 'Ledger') return;
    let live = true;
    const current = captureInteractionScope(app);
    supabase.rpc('referral_workspace', { p_org: org, p_quarter: quarter }).then(({ data, error }) => {
      if (!live || !current()) return;
      if (error || !data) {
        setSnapshot(null);
        setError(
          'Live records unavailable. Check your connection and refresh. Case and partner lists may use saved data.',
        );
      } else {
        setSnapshot({ data: data as Work, quarter, org });
        setError('');
      }
    });
    return () => {
      live = false;
    };
  }, [org, quarter, reload, mode, app.credentialsNonce, app.handoffReferrals, app.realCases]);
  const write: Write = async (args, action, u) => {
    if (lock.current) return false;
    lock.current = true;
    setSaving(true);
    setActionError('');
    const current = captureInteractionScope(app);
    try {
      const response = u
        ? await supabase.rpc('partner_update_action', {
            p_org: org,
            p_ref: u.ref_id,
            p_partner: u.partner_id,
            p_case: u.case_id,
            p_step: u.milestone,
            p_release: u.release_id,
            p_email: u.email,
            p_version: u.version,
            p_action: action,
          })
        : await supabase.rpc('save_partner_work', { ...args, p_org: org });
      if (!current() || !mounted.current) return false;
      if (response.error) throw response.error;
      let opened = true;
      if (action === 'review' && u) {
        const result = await sendEmailMessage(u.email, 'Referral follow-up', notes[u.milestone][1]);
        releaseComposeOverlay();
        if (!current()) return false;
        if (result === 'cancelled' || result === 'failed') {
          opened = false;
          const cancelled = await supabase.rpc('partner_update_action', {
            p_org: org,
            p_ref: u.ref_id,
            p_partner: u.partner_id,
            p_case: u.case_id,
            p_step: u.milestone,
            p_release: u.release_id,
            p_email: u.email,
            p_version: u.version,
            p_action: 'cancel',
          });
          if (cancelled.error) throw cancelled.error;
          if (result === 'failed') setActionError('Could not open email. Check your mail app.');
        }
      }
      if (action === 'sent' || args.p_kind === 'review') app.refreshAfterServerChange();
      refresh();
      return opened;
    } catch {
      refresh();
      setActionError(
        'Could not complete this action. Check the recipient, release or saved changes, then refresh before trying again.',
      );
      return false;
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  const panel = { app, work, query, limit, more: () => setLimit((n) => n + 24) };
  return (
    <>
      <View style={s.tabs}>
        {(['Pipeline', 'Updates', 'Partners', 'Ledger'] as Mode[]).map((m) => (
          <TouchableOpacity
            key={m}
            accessibilityRole="tab"
            accessibilityState={{ selected: mode === m }}
            disabled={saving}
            style={[s.tab, mode === m && { backgroundColor: C.forest }]}
            onPress={() => {
              setActionError('');
              setMode(m);
              setQuery('');
              setLimit(24);
            }}
          >
            <Text style={[s.buttonText, mode === m && { color: C.white }]}>{m}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {mode === 'Ledger' ? (
        children
      ) : (
        <View style={s.stack}>
          <View style={s.row}>
            <TextInput
              accessibilityLabel={'Search ' + mode}
              value={query}
              placeholder={mode === 'Partners' ? 'Find a partner' : 'Find a case or partner'}
              placeholderTextColor={C.gray}
              style={[s.input, { flex: 1 }]}
              onChangeText={(v) => {
                setQuery(v);
                setLimit(24);
              }}
            />
            {query ? <Button label="Clear" on={() => setQuery('')} /> : null}
          </View>
          {actionError ? (
            <Text accessibilityRole="alert" style={s.warning}>
              {actionError}
            </Text>
          ) : null}
          {error ? (
            <Text accessibilityRole="alert" style={s.warning}>
              {error}
            </Text>
          ) : !work ? (
            <Text style={s.small}>Checking live records…</Text>
          ) : null}
          {mode === 'Pipeline' ? (
            <Pipeline {...panel} />
          ) : mode === 'Partners' ? (
            <Partners {...panel} {...{ quarter, offset, setOffset, write, saving }} />
          ) : work ? (
            <Updates {...panel} work={work} write={write} saving={saving} />
          ) : null}
        </View>
      )}
    </>
  );
}

function Pipeline({ app, work, query, limit, more }: Panel) {
  const [filter, setFilter] = useState(-1);
  const [mine, setMine] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const rows = useMemo(
    () =>
      pipeline(
        app.realCases,
        app.handoffReferrals,
        withoutCheckInsAfterHandoff(app.followUps, app.handoffReferralIds),
        work,
        app.todayStamp,
        now,
        app.partnerById,
      ),
    [
      app.realCases,
      app.handoffReferrals,
      app.followUps,
      app.handoffReferralIds,
      app.partnerById,
      work,
      app.todayStamp,
      now,
    ],
  );
  const name = (id?: string) =>
    app.members.find((m) => m.userId === id)?.displayName ||
    (id === app.activeUserId ? 'You' : id ? 'Team member' : 'Unassigned');
  const scope = rows.filter(
    (x) =>
      (!mine || x.owner === app.activeUserId) &&
      includes(
        query,
        x.c?.title,
        x.r?.clientLabel,
        app.partnerById.get(x.r?.partnerId || '')?.organization,
        app.partnerById.get(x.source?.partnerId || '')?.organization,
        name(x.owner),
        x.plan?.program,
      ),
  );
  const shown = scope.filter((x) => (filter === -2 ? x.reason : filter === -1 || x.stage === filter));
  return (
    <>
      <View style={s.row}>
        <Button label={'All · ' + scope.length} active={filter === -1} on={() => setFilter(-1)} />
        <Button
          label={'Needs attention · ' + scope.filter((x) => x.reason).length}
          active={filter === -2}
          on={() => setFilter(-2)}
        />
        {app.teamWorkspace ? <Button label="Mine" active={mine} on={() => setMine(!mine)} /> : null}
      </View>
      <View style={s.row}>
        {stages.map((stage, i) => (
          <TouchableOpacity
            key={stage}
            accessibilityRole="button"
            accessibilityState={{ selected: filter === i }}
            onPress={() => setFilter(filter === i ? -1 : i)}
            style={{
              flexBasis: '30%',
              flexGrow: 1,
              minWidth: 90,
              minHeight: 88,
              borderRadius: 14,
              padding: 10,
              backgroundColor: filter === i ? C.forest : C.white,
              borderWidth: 1,
              borderColor: C.line,
            }}
          >
            <Text style={[s.title, { fontSize: 22, color: filter === i ? C.white : C.forest }]}>
              {scope.filter((x) => x.stage === i).length}
            </Text>
            <Text style={[s.small, { color: filter === i ? C.white : C.inkSoft, marginTop: 5 }]}>{stage}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={s.small}>Flags handoffs after 24 hours and pending decisions after 3 days.</Text>
      {!shown.length ? (
        <Empty
          title={rows.length ? 'No matching work' : 'Your pipeline is clear'}
          body={
            rows.length
              ? 'Change the stage or clear the search.'
              : 'Create a case in Cases or add a referral in Ledger.'
          }
        />
      ) : null}
      {shown.slice(0, limit).map((x) => {
        const partner = app.partnerById.get(x.r?.partnerId || '');
        const source = app.partnerById.get(x.source?.partnerId || '');
        const last = x.last?.length === 10 ? x.last : x.last && localDayOf(x.last);
        return (
          <View key={x.id} style={s.card}>
            <View style={s.row}>
              <Text style={s.label}>{stages[x.stage].toUpperCase()}</Text>
              {x.reason ? <Text style={s.warning}>{x.reason}</Text> : null}
            </View>
            <Text style={s.title}>{x.c?.title || x.r?.clientLabel || 'Referral'}</Text>
            {source ? <Text style={s.body}>Referred by {source.organization || source.name}</Text> : null}
            {partner ? (
              <Text style={s.body}>
                {x.r?.direction === 'Inbound' ? 'From' : 'To'} {partner.organization || partner.name}
                {x.handoff ? ' · ' + x.handoff.status.replace(/_/g, ' ') : ''}
              </Text>
            ) : null}
            {x.plan ? (
              <Text style={s.small}>
                Case plan · {x.plan.program}
                {x.plan.arrival ? ' · Arrive by ' + new Date(x.plan.arrival).toLocaleString() : ''}
              </Text>
            ) : null}
            <Text style={s.small}>
              {name(x.owner)} · Last activity {last || 'unknown'}
            </Text>
            <View style={s.box}>
              <Text style={s.body}>{x.step?.title || 'Choose a next step'}</Text>
              {x.due ? (
                <Text style={s.small}>
                  {x.due} {x.step?.dueTime}
                  {x.step?.waitingOn ? ' · Waiting on ' + x.step.waitingOn : ''}
                </Text>
              ) : null}
              {x.reason ? (
                <Text style={s.warning}>
                  {x.plan?.hold && x.reason === 'Bed hold expired'
                    ? 'Reconfirm the hold or call the backup.'
                    : x.stage === 3
                      ? 'Contact admissions and review backup options.'
                      : x.step
                        ? 'Contact the owner or reschedule.'
                        : 'Schedule a callback or assign an owner.'}
                </Text>
              ) : null}
            </View>
            <View style={s.row}>
              {x.c ? <Button label="Open case" active on={() => app.openCaseById(x.c!.id)} /> : null}
              {x.c && !x.step ? (
                <Button label="Schedule next step" on={() => app.openNextStepForCase(x.c!)} />
              ) : null}
              {source ? <Button label="Referring partner" on={() => app.setSelectedPartner(source)} /> : null}
              {partner ? <Button label="Partner" on={() => app.setSelectedPartner(partner)} /> : null}
              {x.r?.direction === 'Outbound' ? (
                <Button label="Handoffs" on={() => app.setShowHandoffs(true)} />
              ) : null}
            </View>
          </View>
        );
      })}
      <More left={shown.length - limit} on={more} />
    </>
  );
}

function Updates({
  app,
  work,
  query,
  limit,
  more,
  write,
  saving,
}: Panel & { work: Work; write: Write; saving: boolean }) {
  const [filter, setFilter] = useState('Pending');
  const records = new Map(app.realCases.map((c) => [c.id, c]));
  const items = work.updates.filter((u) =>
    includes(
      query,
      records.get(u.case_id)?.title,
      app.partnerById.get(u.partner_id)?.organization,
      notes[u.milestone][0],
    ),
  );
  const group = (u: Update) =>
    u.portal
      ? 'Portal'
      : u.state === 'sent' || u.state === 'skipped'
        ? 'Handled'
        : u.state === 'review'
          ? 'In review'
          : 'Pending';
  const rows = items.filter((u) => group(u) === filter);
  return (
    <>
      <Text style={s.body}>
        Latest milestone for each case-linked inbound referral. Review the recipient and signed release before
        sharing. Drafts omit names and case details.
      </Text>
      <View style={s.row}>
        {['Pending', 'In review', 'Handled', 'Portal'].map((m) => (
          <Button
            key={m}
            disabled={saving}
            active={m === filter}
            label={m + ' · ' + items.filter((u) => group(u) === m).length}
            on={() => setFilter(m)}
          />
        ))}
      </View>
      {!rows.length ? (
        <Empty
          title={filter === 'Pending' ? 'No updates waiting' : 'No updates here'}
          body="Link a referring partner from a case file. New milestones appear as that case progresses."
        />
      ) : null}
      {rows.slice(0, limit).map((u) => {
        const partner = app.partnerById.get(u.partner_id);
        const record = records.get(u.case_id);
        const locked = u.state === 'review' && Date.now() - Date.parse(u.at) < 1800000;
        const [label, message, scope] = notes[u.milestone];
        const eligible =
          !!record &&
          !!partner &&
          !!u.release_id &&
          /^[A-Za-z0-9_.+%-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}$/.test(u.email) &&
          u.email === partner.email;
        const act = async (action: Parameters<Write>[1]) => {
          if (await write({}, action, u)) setFilter(action === 'review' ? 'In review' : 'Pending');
        };
        return (
          <View key={u.ref_id + u.milestone} style={s.card}>
            <Text style={s.label}>{label.toUpperCase()}</Text>
            <Text style={s.title}>{partner?.organization || partner?.name || 'Refresh partner records'}</Text>
            <Text style={s.small}>{record?.title || 'Refresh cases'} · Internal only</Text>
            {filter === 'Handled' ? (
              <Text style={s.body}>
                {u.state === 'sent' ? 'Sent' : 'Skipped'} · {localDayOf(u.at)}
              </Text>
            ) : u.state === 'review' && u.mine ? (
              <>
                <Text style={s.body}>
                  Did you send this update? Check your sent folder before confirming. A draft does not count.
                </Text>
                <View style={s.row}>
                  <Button label="I sent it" active disabled={saving} on={() => act('sent')} />
                  <Button label="Not sent" disabled={saving} on={() => act('cancel')} />
                </View>
              </>
            ) : locked ? (
              <Text style={s.body}>Another teammate is reviewing this update.</Text>
            ) : u.portal ? (
              <Text style={s.body}>
                Use the program sharing controls in this case to manage permitted portal updates.
              </Text>
            ) : (
              <>
                {eligible ? (
                  <>
                    <View style={s.box}>
                      <Text style={s.label}>EMAIL TO {u.email}</Text>
                      <Text style={s.body}>{message}</Text>
                    </View>
                    <Text style={s.small}>
                      {scope} release · {u.purpose}
                      {u.expires_on ? ' · Through ' + u.expires_on : ''}
                      {u.expires_event ? ' · Until ' + u.expires_event : ''}
                    </Text>
                    <Text style={s.small}>
                      Confirm the address, purpose, channel and any expiry event against the signed release.{' '}
                      {REDISCLOSURE_REMINDER}
                    </Text>
                  </>
                ) : (
                  <Text style={s.warning}>
                    {!u.release_id
                      ? 'Check the case for a client-signed ' + scope.toLowerCase() + ' release to this partner.'
                      : 'Verify the partner email and refresh.'}
                  </Text>
                )}
                <View style={s.row}>
                  {eligible ? (
                    <Button label="Approve & open email" active disabled={saving} on={() => act('review')} />
                  ) : null}
                  <Button label="Skip milestone" disabled={saving} on={() => act('skip')} />
                </View>
              </>
            )}
            {record ? <Button label="Open case" on={() => app.openCaseById(u.case_id)} /> : null}
          </View>
        );
      })}
      <More left={rows.length - limit} on={more} />
    </>
  );
}

type Relationship = ReturnType<typeof relationships>[number];
function Partners({
  app,
  work,
  query,
  limit,
  more,
  quarter,
  offset,
  setOffset,
  write,
  saving,
}: Panel & {
  quarter: string;
  offset: number;
  setOffset: (n: number) => void;
  write: Write;
  saving: boolean;
}) {
  const [filter, setFilter] = useState('All partners');
  const [expanded, setExpanded] = useState('');
  const people = useMemo(
    () =>
      relationships(
        app.realPartners,
        app.followUps,
        app.handoffReferrals,
        app.todayStamp,
        app.partnerSnoozes,
        quarter,
        app.realCases,
      ),
    [
      app.realPartners,
      app.followUps,
      app.handoffReferrals,
      app.todayStamp,
      app.partnerSnoozes,
      quarter,
      app.realCases,
    ],
  );
  const rows = people.filter(
    (x) => includes(query, x.p.organization, x.p.name, x.p.city) && (filter !== 'This week' || x.reason),
  );
  const review = filter === 'Quarterly reviews';
  return (
    <>
      <View style={s.row}>
        {['All partners', 'This week', 'Quarterly reviews'].map((f) => (
          <Button
            key={f}
            label={f}
            active={filter === f}
            on={() => {
              setFilter(f);
              setExpanded('');
            }}
          />
        ))}
      </View>
      {review ? (
        <>
          <View style={s.row}>
            <Button label="Earlier" disabled={saving} on={() => setOffset(offset - 1)} />
            <Text style={s.title}>
              Q{1 + (Number(quarter.slice(5, 7)) - 1) / 3} {quarter.slice(0, 4)}
            </Text>
            <Button label="Later" disabled={!offset || saving} on={() => setOffset(offset + 1)} />
          </View>
          <Text style={s.small}>
            Internal review · UTC quarters. Response patterns and placement outcomes need at least five records.
            Reviews never affect matching.
          </Text>
        </>
      ) : (
        <Text style={s.small}>
          Due promises first, followed by introductions, suggested check-ins and upcoming topics.
        </Text>
      )}
      {!rows.length ? (
        <Empty title="No partners here" body="Try All partners, clear your search or add someone in Directory." />
      ) : null}
      {rows.slice(0, limit).map((x) => {
        const { p } = x;
        const pref = work?.preferences[p.id];
        const opened = expanded === p.id;
        return (
          <View key={p.id} style={s.card}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={review ? undefined : 'Partner details for ' + (p.organization || p.name)}
              accessibilityState={{ expanded: opened }}
              disabled={review}
              style={s.row}
              onPress={() => setExpanded(opened ? '' : p.id)}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={s.title}>{p.organization || p.name}</Text>
                <Text style={s.small}>
                  {[
                    p.name !== p.organization ? p.name : '',
                    pref?.channel && pref.channel !== 'ask' ? 'Prefers ' + pref.channel : '',
                    pref?.hours,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Contact preferences unset'}
                </Text>
              </View>
              {!review ? <AppIcon name={opened ? 'chevron-up' : 'chevron-down'} /> : null}
            </TouchableOpacity>
            {review ? (
              <Quarter key={quarter + p.id} {...{ app, x, work, quarter, write, saving }} />
            ) : (
              <>
                <Text style={s.small}>
                  {p.contactedAt ? 'Last contact ' + p.lastContact : 'No contact logged'} · {x.promises.length}{' '}
                  open promises · {x.unanswered} pending decisions
                </Text>
                {x.reason ? (
                  <View style={s.box}>
                    <Text style={s.label}>SUGGESTED OUTREACH</Text>
                    <Text style={s.body}>{x.reason}</Text>
                  </View>
                ) : null}
                {opened ? (
                  <Preferences key={p.id + pref?.channel + pref?.hours} {...{ x, work, write, saving, app }} />
                ) : null}
              </>
            )}
            <View style={s.row}>
              <Button
                label="Reach out"
                active
                on={() =>
                  app.openOutreachForPartner(
                    p,
                    'root',
                    undefined,
                    (pref?.channel === 'email' || pref?.channel === 'text' || pref?.channel === 'call') &&
                      channelAvailable(partnerRecipient(p), pref.channel)
                      ? pref.channel
                      : undefined,
                  )
                }
              />
              <Button label="Profile" on={() => app.setSelectedPartner(p)} />
            </View>
          </View>
        );
      })}
      <More left={rows.length - limit} on={more} />
    </>
  );
}
type DetailProps = { app: AppModel; x: Relationship; work: Work | null; write: Write; saving: boolean };
function Preferences({ x, work, write, saving, app }: DetailProps) {
  const pref = work?.preferences[x.p.id];
  const [channel, setChannel] = useState(pref?.channel || 'ask');
  const [hours, setHours] = useState(pref?.hours || '');
  const [saved, setSaved] = useState(false);
  const recent = app.touches
    .filter((t) => t.partnerId === x.p.id)
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
    .slice(0, 3);
  return (
    <>
      {x.last ? (
        <Text style={s.small}>
          Latest referral · {x.last.direction} · {x.last.date} · {x.last.outcome}
        </Text>
      ) : null}
      {recent.map((t) => (
        <Text style={s.small} key={t.id} numberOfLines={2}>
          {localDayOf(t.occurredAt)} · {t.kind} · {t.note}
        </Text>
      ))}
      {x.agenda.map((f) => (
        <Text style={s.body} key={f.id}>
          {effectiveDue(f)} · {f.title}
        </Text>
      ))}
      <View style={s.line} />
      <PartnerContext key={x.p.id} id={x.p.id} />
      <Text style={s.label}>CONTACT PREFERENCE</Text>
      <View style={s.row}>
        {['ask', 'call', 'email', 'text'].map((c) => (
          <Button
            key={c}
            label={c === 'ask' ? 'No preference' : c}
            active={channel === c}
            on={() => {
              setChannel(c);
              setSaved(false);
            }}
          />
        ))}
      </View>
      <TextInput
        accessibilityLabel="Best times to reach this partner"
        style={s.input}
        placeholder="Best times, including time zone"
        placeholderTextColor={C.gray}
        value={hours}
        maxLength={100}
        onChangeText={(v) => {
          setHours(v);
          setSaved(false);
        }}
      />
      <Button
        label={saved ? 'Saved' : 'Save preference'}
        disabled={saving || !work}
        on={async () =>
          setSaved(await write({ p_kind: 'preference', p_partner: x.p.id, p_value: channel, p_hours: hours }))
        }
      />
    </>
  );
}
function Quarter({ app, x, work, quarter, write, saving }: DetailProps & { quarter: string }) {
  const id = x.p.id,
    answers = work?.answers[id],
    promises = work?.commitments[id],
    review = work?.reviews[id];
  const [action, setAction] = useState('');
  const [due, setDue] = useState(addDays(app.todayStamp, 7));
  const [editing, setEditing] = useState(false);
  return (
    <>
      <Text style={s.body}>
        {x.inbound} received · {x.outbound} referred · {x.outcomes || 'Outcomes withheld'}
      </Text>
      {work ? (
        <>
          <Text style={s.small}>
            {answers
              ? answers.answered +
                ' of ' +
                answers.asked +
                ' requests answered' +
                (answers.hours != null ? ' · ' + answers.hours + 'h average' : ' · Timing withheld')
              : 'Too few program requests to show response patterns.'}
          </Text>
          <Text style={s.small}>
            {promises
              ? promises.done + ' of ' + promises.due + ' promises completed · ' + promises.overdue + ' overdue'
              : 'No promises due this quarter'}
          </Text>
          <View style={s.box}>
            <Text style={s.label}>DISCUSSION TOPIC</Text>
            <Text style={s.body}>
              {answers?.beds
                ? answers.beds + ' capacity barriers. When should we check back about openings?'
                : answers?.declines
                  ? answers.declines + ' declines. Which criteria should we verify earlier?'
                  : promises?.overdue
                    ? 'Agree on owners and dates for outstanding promises.'
                    : answers?.hours && answers.hours > 24
                      ? 'Agree on a response window and backup contact.'
                      : 'What would make our next handoff easier for your team?'}
            </Text>
          </View>
          {review ? (
            <Text style={s.body}>
              Agreed · {review.action} · Due {review.due_on}
            </Text>
          ) : editing ? (
            <View style={s.stack}>
              <TextInput
                style={s.input}
                accessibilityLabel="Agreed partner action"
                value={action}
                onChangeText={setAction}
                placeholder="One agreed action, no client details"
                placeholderTextColor={C.gray}
                maxLength={180}
              />
              <Text style={s.small}>Due date · YYYY-MM-DD · Assigned to you</Text>
              <TextInput
                style={s.input}
                accessibilityLabel="Commitment due date"
                value={due}
                onChangeText={setDue}
              />
              <View style={s.row}>
                <Button
                  label="Save promise to Today"
                  active
                  disabled={saving || !action.trim() || !isDay(due) || due < app.todayStamp}
                  on={() =>
                    write({ p_kind: 'review', p_partner: id, p_value: action, p_quarter: quarter, p_due: due })
                  }
                />
                <Button label="Cancel" on={() => setEditing(false)} />
              </View>
            </View>
          ) : (
            <Button label="Agree on a follow-up" on={() => setEditing(true)} />
          )}
        </>
      ) : null}
    </>
  );
}
