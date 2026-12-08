// "Discharge" on the case file (docs/DISCHARGE_HANDOFFS.md): a program the
// client was placed with set a planned discharge date, or sent the discharge
// and aftercare handoff. Every member of the practice reads it and can mark
// it received (the program then sees "Received by <practice>"). Renders
// nothing for a case with neither, offline, or on a server without the
// feature. Online only, never cached.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { OfflineError } from './errors';
import {
  acknowledgeDischargeHandoff,
  dischargeDay,
  fetchCaseDischarges,
  handoffHeadline,
  handoffsIn,
  localDay,
  nextCareLine,
  plannedWhen,
  type CaseDischarge,
} from './discharge-handoffs';
import { openCallOrText } from './phone-actions';

const COLORS = {
  ink: '#16352E',
  forest: '#1F5A49',
  mintPale: '#EDF4EF',
  white: '#FFFFFF',
  gray: '#73827D',
  line: '#DDE4DF',
  warnBg: '#F6EBD2',
  warnFg: '#8A6415',
};

type Props = {
  caseId: string;
  /** "you" for the signed-in member, else the teammate's name. */
  nameFor: (userId: string | null) => string;
  /** The referrals with a handoff, each time the card reads them. */
  onHandoffs?: (referralIds: string[]) => void;
  /**
   * A handoff not marked received yet, seen once while the card is up: the
   * handoff changed the case, the referral and its steps on the server, so
   * the app reads them again (audit round 3, B-4).
   */
  onUnreceivedHandoff?: () => void;
};

function failureText(error: unknown): string {
  return error instanceof OfflineError ? 'You are offline. Try again when you have a connection.' : (error as Error).message;
}

export default function DischargeCard({ caseId, nameFor, onHandoffs, onUnreceivedHandoff }: Props) {
  const [rows, setRows] = useState<CaseDischarge[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const liveCase = useRef(caseId);
  liveCase.current = caseId;
  const callbacks = useRef({ onHandoffs, onUnreceivedHandoff });
  callbacks.current = { onHandoffs, onUnreceivedHandoff };
  const askedRefresh = useRef(false);

  const load = useCallback(() => {
    const forCase = caseId;
    fetchCaseDischarges(forCase)
      .then((result) => {
        if (liveCase.current !== forCase) return;
        const discharges = result.available ? result.discharges : [];
        setRows(discharges);
        const seen = handoffsIn(discharges);
        if (seen.referralIds.length) callbacks.current.onHandoffs?.(seen.referralIds);
        if (seen.unreceived && !askedRefresh.current) {
          askedRefresh.current = true;
          callbacks.current.onUnreceivedHandoff?.();
        }
      })
      .catch(() => { /* Offline or a server error: the card stays hidden. */ });
  }, [caseId]);

  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  if (!rows || !rows.length) return null;
  const today = localDay();

  async function markReceived(row: CaseDischarge) {
    const handoff = row.handoff;
    if (!handoff || busy) return;
    setBusy(handoff.id);
    try {
      const at = await acknowledgeDischargeHandoff(handoff.id);
      setRows((current) => (current || []).map((item) => (item.handoff && item.handoff.id === handoff.id
        ? { ...item, handoff: { ...item.handoff, receivedAt: item.handoff.receivedAt || at }, receivedBy: item.receivedBy || 'me' }
        : item)));
      load();
    } catch (error) {
      Alert.alert('Not marked received', failureText(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={styles.card} accessibilityLabel="Discharge">
      <Text style={styles.label}>Discharge</Text>
      {rows.map((row) => {
        const handoff = row.handoff;
        if (!handoff) {
          return (
            <View key={row.referralId} style={styles.block}>
              <Text style={styles.program}>{row.programName}</Text>
              {row.plannedOn ? (
                <View style={styles.planned}>
                  <Text style={styles.plannedText}>Planned discharge: {plannedWhen(row.plannedOn, today)}{plannedWhen(row.plannedOn, today) !== dischargeDay(row.plannedOn) ? ` (${dischargeDay(row.plannedOn)})` : ''}</Text>
                </View>
              ) : null}
              <Text style={styles.help}>The program sends the discharge and aftercare plan here when the client leaves.</Text>
            </View>
          );
        }
        const next = nextCareLine(handoff);
        const receivedName = row.receivedBy === 'me' ? 'you' : nameFor(row.receivedBy);
        return (
          <View key={row.referralId} style={styles.block}>
            <Text style={styles.program}>{handoff.programName}</Text>
            <Text style={styles.headline}>{handoffHeadline(handoff)}</Text>
            {next ? <Text style={styles.line}><Text style={styles.strong}>Next: </Text>{next}</Text> : null}
            <Text style={styles.section}>Aftercare plan</Text>
            <Text style={styles.body}>{handoff.aftercarePlan}</Text>
            {handoff.appointments.length ? (
              <>
                <Text style={styles.section}>Follow-up appointments</Text>
                {handoff.appointments.map((item, index) => (
                  <Text key={`${item.on}-${index}`} style={styles.body}>{dischargeDay(item.on)} · {item.with}</Text>
                ))}
              </>
            ) : null}
            {handoff.familyRecommendations ? (
              <>
                <Text style={styles.section}>For the family</Text>
                <Text style={styles.body}>{handoff.familyRecommendations}</Text>
              </>
            ) : null}
            <Text style={styles.section}>Questions</Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={`Call ${handoff.contactName} at ${handoff.programName}`}
              onPress={() => { void openCallOrText('call', handoff.contactPhone, handoff.contactName); }}
            >
              <Text style={styles.link}>{handoff.contactName} · {handoff.contactPhone}</Text>
            </TouchableOpacity>
            {handoff.notes.length ? (
              <>
                <Text style={styles.section}>Notes from {handoff.programName}</Text>
                {handoff.notes.map((note) => (
                  <Text key={note.id} style={styles.body}>{note.createdAt ? `${dischargeDay(note.createdAt.slice(0, 10))}: ` : ''}{note.body}</Text>
                ))}
              </>
            ) : null}
            <Text style={styles.help}>
              Sent {dischargeDay(handoff.sentAt.slice(0, 10))}. The program confirmed the client signed a release to share this with your practice.
            </Text>
            {handoff.receivedAt ? (
              <Text style={styles.received}>Received{receivedName ? ` by ${receivedName}` : ''} · {dischargeDay(handoff.receivedAt.slice(0, 10))}</Text>
            ) : (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ busy: busy === handoff.id, disabled: Boolean(busy) }}
                disabled={Boolean(busy)}
                onPress={() => { void markReceived(row); }}
                style={[styles.button, busy === handoff.id && styles.buttonBusy]}
              >
                {busy === handoff.id
                  ? <ActivityIndicator color={COLORS.forest} accessibilityLabel="Marking received" />
                  : <Text style={styles.buttonText}>Mark received</Text>}
              </TouchableOpacity>
            )}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.line,
    padding: 16,
    gap: 6,
  },
  label: { fontSize: 12, fontWeight: '700', color: COLORS.gray, textTransform: 'uppercase', letterSpacing: 0.4 },
  block: { gap: 4, paddingTop: 4 },
  program: { fontSize: 17, fontWeight: '700', color: COLORS.ink },
  headline: { fontSize: 15, fontWeight: '600', color: COLORS.forest },
  line: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  strong: { fontWeight: '700' },
  section: { fontSize: 13, fontWeight: '700', color: COLORS.gray, marginTop: 8 },
  body: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  link: { fontSize: 14, lineHeight: 20, color: COLORS.forest, fontWeight: '600' },
  help: { fontSize: 13, lineHeight: 19, color: COLORS.gray, marginTop: 6 },
  planned: { alignSelf: 'flex-start', backgroundColor: COLORS.warnBg, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  plannedText: { fontSize: 14, fontWeight: '600', color: COLORS.warnFg },
  received: { fontSize: 13, lineHeight: 19, color: COLORS.forest, fontWeight: '600', marginTop: 4 },
  button: {
    minHeight: 44,
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.forest,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonBusy: { opacity: 0.6 },
  buttonText: { fontSize: 15, fontWeight: '700', color: COLORS.forest },
});
