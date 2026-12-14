import { useState, useRef, useEffect } from 'react';
import { Text, View } from 'react-native';
import { captureInteractionScope } from '../interaction-scope';
import { handoffStatusLabel, type HandoffStatus } from '../handoffs';
import { supabase } from '../supabase';
import { Btn, s, usePlanner } from './core';
const messages: Record<string, string> = {
  denied: 'Access changed. Check the assignment, program authorization and client release.',
  unlinked:
    'An authorized program link and current release are required. Verify setup with the treatment center.',
  empty: 'No dates or program updates are available at this access level.',
  unavailable: 'Unable to verify the program response. Check with the program before trying again.',
  changed: 'The program record changed. Review the new information before saving.',
  saved: 'Reviewed update saved to the case timeline.',
  preview:
    'Review this program update. Saving records a note only. Confirm placement and aftercare separately.',
};
export function ProgramUpdates({ id }: { id: string }) {
  const p = usePlanner(),
    [open, show] = useState(false);
  const refs = p.app.handoffReferrals.filter(
    (r) => r.direction === 'Outbound' && r.caseId === id && !r.isSample,
  );
  if (!refs.length) return null;
  return (
    <View style={s.card}>
      <View style={s.row}>
        <Text style={s.title}>Treatment center updates</Text>
        <Btn label={open ? 'Close updates' : 'Kipu updates'} on={() => show(!open)} />
      </View>
      {open && (
        <>
          <Text style={s.hint}>
            Available for linked Kipu programs. The center must authorize this episode. Verify both directions
            of consent, including attendance, discharge and treatment planning. Check any expiration
            conditions before each request.
          </Text>
          {refs.map((r) => (
            <Update
              key={r.id + r.partnerId}
              id={id}
              referral={r.id}
              label={
                (p.app.partnerById.get(r.partnerId)?.organization ||
                  p.app.partnerById.get(r.partnerId)?.name ||
                  'Program') +
                ' · ' +
                r.date
              }
            />
          ))}
        </>
      )}
    </View>
  );
}
function Update({ id, referral, label }: { id: string; referral: string; label: string }) {
  const p = usePlanner(),
    [permission, confirm] = useState(false),
    [note, set] = useState(''),
    [message, say] = useState(''),
    [busy, working] = useState(false);
  const lock = useRef(false);
  const [handoff, statusText] = useState('Checking handoff…');
  useEffect(() => {
    let live = true;
    const current = captureInteractionScope(p.app);
    void (async () => {
      try {
        const { data, error } = await supabase
          .from('referral_handoffs')
          .select('status')
          .eq('referral_id', referral)
          .eq('case_id', id)
          .is('revoked_at', null)
          .order('created_at', { ascending: false })
          .limit(1);
        if (error) throw error;
        if (live && current())
          statusText(
            data?.length ? handoffStatusLabel(data[0].status as HandoffStatus) : 'No active handoff',
          );
      } catch {
        if (live && current()) statusText('Handoff unavailable');
      }
    })();
    return () => {
      live = false;
    };
  }, [referral, id]);
  async function request(save: boolean) {
    if (!permission || lock.current) return;
    const current = captureInteractionScope(p.app);
    if (!current()) return;
    lock.current = true;
    working(true);
    say('');
    try {
      const { data, error } = await supabase.functions.invoke('kipu', {
        body: {
          org: p.app.activeOrgIdRef.current,
          id,
          ref: referral,
          attested: true,
          ...(save ? { approved: note } : {}),
        },
      });
      if (!current()) return;
      const status = error ? 'unavailable' : data?.status;
      set(['preview', 'changed'].includes(status) ? data.note : '');
      say(messages[status] || messages.unavailable);
      if (status === 'saved') {
        confirm(false);
        p.app.readBackCaseAfterServerChange(id);
      }
    } catch {
      set('');
      say(messages.unavailable);
    } finally {
      lock.current = false;
      working(false);
    }
  }
  return (
    <View style={s.inset}>
      <Text style={s.body}>{label}</Text>
      <Text style={s.hint}>ReferralFit handoff · {handoff}</Text>
      <Btn
        disabled={busy}
        active={permission}
        label="I verified permission for this exchange"
        on={() => {
          confirm(!permission);
          set('');
          say('');
        }}
      />
      <Btn
        disabled={busy || !permission}
        label={busy ? 'Checking…' : 'Check Kipu'}
        on={() => request(false)}
      />
      {!!message && <Text style={s.hint}>{message}</Text>}
      {!!note && (
        <>
          <Text style={s.body}>{note}</Text>
          <Btn active disabled={busy} label="Approve program update" on={() => request(true)} />
        </>
      )}
    </View>
  );
}
