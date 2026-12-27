import { useState, useRef } from 'react';
import { Alert, Text, TouchableOpacity, View, StyleSheet } from 'react-native';
import { supabase } from '../../lib/supabase';
import { SECTIONS, sectionAnswerLines, type Answers } from '../../lib/assessment-schema';
import type { FamilyAssessment } from '../../lib/family-assessment';
import { COLORS } from '../theme';
import { permittedUse, PROGRAM_USES } from '../../lib/case-release-rules';
const purposes = {
  clinical: 'Evaluate clinical appropriateness',
  insurance: 'Verify insurance benefits',
  both: 'Clinical evaluation and insurance verification',
};
type Purpose = keyof typeof purposes;
type Destination = {
  program: string;
  listing: string;
  release_id: string;
  release_updated: string;
  purpose: string;
  program_use: Purpose;
  class_release: boolean;
  insurance_ready: boolean;
  consent_end: string;
};
type Status = {
  permission: 'approved' | 'absent' | 'withdrawn' | 'expired';
  programs: Destination[];
  history: {
    id: string;
    program: string;
    purpose: Purpose;
    active: boolean;
    ends: string;
    opens: number;
    sent: string;
  }[];
};
export function ProgramSharing({ assessment: a }: { assessment: FamilyAssessment }) {
  const [open, toggle] = useState(false),
    [status, setStatus] = useState<Status>(),
    [dest, choose] = useState<Destination>(),
    [purpose, pick] = useState<Purpose>(),
    [answers, preview] = useState<Answers>(),
    [verified, confirm] = useState(false),
    [busy, wait] = useState(false),
    [notice, say] = useState('');
  const lock = useRef(false);
  function reset() {
    choose(undefined);
    pick(undefined);
    preview(undefined);
    confirm(false);
  }
  async function run(action: 'list' | 'stop' | 'withdraw' | 'preview' | 'send', id?: string) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    say('');
    try {
      const { data, error } = await supabase.rpc('assessment_delivery', {
        p_action: action,
        p_assessment: a.id,
        p_target: id ?? dest?.listing ?? null,
        p_release: dest?.release_id ?? null,
        p_revision: dest?.release_updated ?? null,
        p_program: dest?.program ?? null,
        p_purpose: purpose ?? null,
        p_verified: verified,
      });
      if (error || !data) throw Error();
      if (action === 'preview') {
        if (!data.answers || !Object.keys(data.answers).length) throw Error();
        preview(data.answers);
        confirm(false);
      } else {
        setStatus(data);
        reset();
        if (action === 'send') say('Shared with ' + dest?.program + '. Available in its signed-in program portal.');
      }
    } catch {
      reset();
      setStatus(undefined);
      say(
        'Could not confirm the action. Refresh to check access, release details and sharing history before retrying.',
      );
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  const button = (text: string, press: () => void, key = text, active = false) => (
    <TouchableOpacity
      key={key}
      disabled={busy}
      accessibilityRole="button"
      onPress={press}
      style={[s.button, active && { backgroundColor: COLORS.forest }]}
    >
      <Text style={[s.label, active && { color: 'white' }]}>{text}</Text>
    </TouchableOpacity>
  );
  return (
    <View style={s.box}>
      {button(open ? 'Close program sharing' : 'Share assessment with a treatment program', () => {
        reset();
        toggle(!open);
        if (!open) void run('list');
        else setStatus(undefined);
      })}
      {open && (
        <>
          {busy && <Text>Checking…</Text>}
          {!!notice && <Text accessibilityRole="alert">{notice}</Text>}
          {status && (
            <>
              <Text style={s.label}>
                Program permission · {status.permission === 'absent' ? 'not granted' : status.permission}
              </Text>
              {status.permission === 'approved' ? (
                <>
                  <Text>
                    Signed by {a.consentName} on {new Date(a.consentAt).toLocaleDateString()}. Check the signed client
                    release separately.
                  </Text>
                  {!!a.programPermissionText && <Text>{a.programPermissionText}</Text>}
                  {!status.programs.length && (
                    <Text>
                      No eligible programs. Under case Releases, record the signed release and select its authorized use
                      for the program or approved class. Use a treatment program with an active Admissions or Director
                      account.
                    </Text>
                  )}
                  {!dest ? (
                    status.programs.map((d) =>
                      button(
                        d.program + ' · ' + (d.class_release ? 'Class release' : 'Named release') + ' · ' + d.purpose,
                        () => choose(d),
                        d.listing + d.release_id,
                      ),
                    )
                  ) : (
                    <>
                      <Text style={s.label}>{dest.program}</Text>
                      <Text>Recorded release · {dest.purpose}</Text>
                      <Text>Permitted use · {PROGRAM_USES[dest.program_use] || 'Review release'}</Text>
                      <Text>
                        Access lasts up to seven days, ending sooner if permission or the release ends. No card images,
                        separate contact section, budget, participant list or AI review will be shared. Check written
                        answers for identifying details.
                      </Text>
                      {!dest.insurance_ready && (
                        <Text accessibilityRole="alert">
                          Insurance verification requires the individual’s full legal name and valid date of birth.
                          Review the assessment and release before continuing.
                        </Text>
                      )}
                      {(Object.keys(purposes) as Purpose[])
                        .filter((k) => permittedUse(dest.program_use, k) && (k === 'clinical' || dest.insurance_ready))
                        .map((k) =>
                          button(
                            purposes[k],
                            () => {
                              pick(k);
                              preview(undefined);
                              confirm(false);
                            },
                            k,
                            k === purpose,
                          ),
                        )}
                      {purpose && !answers && button('Preview exactly what will be shared', () => void run('preview'))}
                      {answers && purpose && (
                        <>
                          {SECTIONS.map((section) => {
                            const lines = sectionAnswerLines(section, answers);
                            return lines.length ? (
                              <View key={section.id}>
                                <Text style={s.label}>{section.title}</Text>
                                {lines.map((l, i) => (
                                  <Text key={i}>
                                    {l.label} · {l.value}
                                  </Text>
                                ))}
                              </View>
                            ) : null;
                          })}
                          <TouchableOpacity
                            disabled={busy}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: verified }}
                            onPress={() => confirm(!verified)}
                            style={s.button}
                          >
                            <Text>
                              {verified ? '☑' : '☐'} I verified the recipient, signer authority, current release,
                              purpose and minimum information needed. No expiration event has occurred.
                            </Text>
                          </TouchableOpacity>
                          {verified && button('Share with ' + dest.program, () => void run('send'), 'send', true)}
                        </>
                      )}
                      {button('Cancel selection', reset)}
                    </>
                  )}
                  {button('Record withdrawal of permission', () =>
                    Alert.alert(
                      'Withdraw permission?',
                      'Stop all current and future program access to this assessment. This cannot undo prior disclosures.',
                      [
                        { text: 'Cancel' },
                        { text: 'Withdraw', style: 'destructive', onPress: () => void run('withdraw') },
                      ],
                    ),
                  )}
                </>
              ) : (
                <Text>
                  Sharing is unavailable for this assessment. A release alone cannot override a missing or withdrawn
                  family approval.
                </Text>
              )}
              {status.history.map((h) => (
                <View key={h.id}>
                  <Text style={s.label}>
                    {h.program} · {purposes[h.purpose]}
                  </Text>
                  <Text>
                    {new Date(h.sent).toLocaleDateString()} · {h.opens} opens ·{' '}
                    {h.active ? 'Until ' + new Date(h.ends).toLocaleString() : 'Ended'}
                  </Text>
                  {h.active && button('Stop access for ' + h.program, () => void run('stop', h.id))}
                </View>
              ))}
            </>
          )}
          {button('Refresh sharing status', () => void run('list'))}
        </>
      )}
    </View>
  );
}
const s = StyleSheet.create({
  box: { padding: 14, gap: 12, borderRadius: 16, backgroundColor: 'white' },
  button: { padding: 12, minHeight: 44, backgroundColor: COLORS.mintPale, borderRadius: 10 },
  label: { color: COLORS.forest, fontSize: 15, fontWeight: '600' },
});
