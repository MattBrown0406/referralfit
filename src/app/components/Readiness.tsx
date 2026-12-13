import React, { createContext, useContext, useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { Partner } from '../../data';
import { bedAvailable, bedForFromPopulation, bedsAreStale } from '../../lib/beds';
import { readAdmission, type Admission } from '../../lib/practice-work';
import { buildPlacementPayload } from '../../lib/placement-requests';
import { readiness } from '../../lib/referral-work';
import { sendEmailMessage, releaseComposeOverlay } from '../../lib/outreach-api';
import { localDayOf } from '../helpers/dates';
import { COLORS as C } from '../theme';
import type { AppModel } from '../useAppModel';
import { AppIcon } from './AppIcon';

const Plan = createContext<Admission | null>(null);
export function AdmissionContext({ app, children }: { app: AppModel; children: React.ReactNode }) {
  const [plan, setPlan] = useState<Admission | null>(null);
  const id = app.matchFormIsSample ? null : app.matchCaseId;
  useEffect(() => {
    let live = true;
    setPlan(null);
    if (id)
      readAdmission(id)
        .then((data) => {
          if (live) setPlan(data);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, app.credentialsNonce]);
  return <Plan.Provider value={plan?.case_id === id ? plan : null}>{children}</Plan.Provider>;
}

const s = StyleSheet.create({
  frame: {
    marginHorizontal: 12,
    marginBottom: 10,
    backgroundColor: '#F1F5F2',
    borderRadius: 12,
    padding: 12,
    gap: 9,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  name: { fontSize: 13, color: C.ink, fontWeight: '700', flex: 1 },
  note: { fontSize: 13, color: C.inkSoft, lineHeight: 18 },
  link: { color: C.forest, fontSize: 14, fontWeight: '700', paddingVertical: 6 },
});

export function Readiness({ app, partner }: { app: AppModel; partner: Partner }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(false);
  const [notice, setNotice] = useState('');
  const admission = useContext(Plan);
  const { matchCaseId, draftMatchProfile: profile, placement, matchInsurance } = app;
  if (!matchCaseId || app.matchFormIsSample || partner.isSample) return null;
  const plan =
    partner.organization.trim() &&
    admission?.program.trim().toLowerCase() === partner.organization.trim().toLowerCase()
      ? admission
      : null;
  const cash = matchInsurance === 'Cash pay';
  const insurance = app.benefitsByCase[matchCaseId];
  const vob =
    insurance && insurance.carrier.trim().toLowerCase() === matchInsurance.trim().toLowerCase()
      ? app.matchCaseVobs
          .filter(
            (v) => v.partnerId === partner.id && Date.parse(v.requestedAt) >= Date.parse(insurance.updatedAt),
          )
          .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))[0]
      : undefined;
  const beds = app.listingBeds[partner.globalPartnerId || ''];
  const available =
    beds && !beds.bedsStale && !bedsAreStale({ ...beds, bedsStale: null })
      ? bedAvailable(beds, app.bedFilterOn ? app.bedFor : bedForFromPopulation(profile.population))
      : null;
  const latest = placement.state.requests
    .filter(
      (v) =>
        v.request.matchProfileId === profile.id &&
        v.request.caseId === matchCaseId &&
        v.recipients.some((r) => r.partnerId === partner.id),
    )
    .sort((a, b) => Date.parse(b.request.createdAt) - Date.parse(a.request.createdAt))[0];
  const expected =
    latest &&
    buildPlacementPayload(profile, latest.request.payload.admit_window, latest.request.payload.note || '');
  const matches =
    expected &&
    (Object.keys(expected) as (keyof typeof expected)[]).every(
      (k) => JSON.stringify(expected[k]) === JSON.stringify(latest.request.payload[k]),
    );
  const answer =
    matches && latest.request.status !== 'cancelled' && !app.matchFormEdited
      ? latest.recipients.find((r) => r.partnerId === partner.id)
      : undefined;
  const checks = readiness(answer, vob, cash, available, plan, Date.now(), app.todayStamp, insurance?.oonBenefits);
  const pending = checks.filter((r) => !r.ok);
  const questions = pending.flatMap((r) => (r.question ? [r.question] : []));
  const message = [
    'Hello, could you help us confirm the following?',
    ...questions.map((q) => '• ' + q),
    'Thank you.',
  ].join('\n');
  const validEmail = /^[A-Za-z0-9_.+%-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}$/.test(partner.email);
  return (
    <View style={s.frame}>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={s.row}
      >
        <AppIcon name="list-outline" color={C.forest} size={17} />
        <Text style={s.name}>
          Readiness · {pending.length ? pending.length + ' to check' : 'All items reviewed'}
        </Text>
        <AppIcon name={open ? 'chevron-up' : 'chevron-down'} size={16} />
      </TouchableOpacity>
      {!open && pending.length ? <Text style={s.note}>{pending.map((r) => r.label).join(' · ')}</Text> : null}
      {open ? (
        <>
          {checks.map((r) => (
            <View key={r.label} style={s.row}>
              <AppIcon
                name={r.ok ? 'checkmark-circle' : 'alert-circle-outline'}
                size={16}
                color={r.ok ? C.forest : '#963F28'}
              />
              <Text style={s.name}>{r.label}</Text>
              <Text style={[s.note, { maxWidth: '60%', textAlign: 'right' }]}>{r.value}</Text>
            </View>
          ))}
          <Text style={s.note}>
            {[
              answer?.respondedAt ? 'Answer ' + localDayOf(answer.respondedAt) : '',
              beds?.bedsUpdatedAt ? 'Beds ' + localDayOf(beds.bedsUpdatedAt) : '',
              vob?.answeredAt ? 'Benefits ' + localDayOf(vob.answeredAt) : '',
              plan ? 'Plan ' + localDayOf(plan.confirmed_at) : '',
            ]
              .filter(Boolean)
              .join(' · ') || 'No current confirmations on file.'}
          </Text>
          <Text style={s.note}>
            Recheck answers after 48 hours, listing beds after 7 days and benefits after 30 days. Confirm admission
            directly. These checks do not change rank.
          </Text>
          {latest ? (
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => app.openPlacementCompare(latest.request.id)}
            >
              <Text style={s.link}>Review program answers</Text>
            </TouchableOpacity>
          ) : null}
          {questions.length ? (
            <TouchableOpacity accessibilityRole="button" onPress={() => setDraft(!draft)}>
              <Text style={s.link}>{draft ? 'Close draft' : 'Ask about missing items'}</Text>
            </TouchableOpacity>
          ) : null}
          {draft && questions.length ? (
            <>
              <Text style={s.note}>{message}</Text>
              {validEmail ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={async () => {
                    const result = await sendEmailMessage(partner.email, 'Admissions questions', message);
                    releaseComposeOverlay();
                    setNotice(
                      result === 'failed'
                        ? 'Could not open email. Contact admissions directly.'
                        : result === 'cancelled'
                          ? 'Draft cancelled.'
                          : 'Record any reply under program answers or the admission plan.',
                    );
                  }}
                >
                  <Text style={s.link}>Open email to {partner.email}</Text>
                </TouchableOpacity>
              ) : (
                <Text style={s.note}>Add an email to this partner or use these questions on a call.</Text>
              )}
              {notice ? <Text style={s.note}>{notice}</Text> : null}
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
