import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { supabase } from '../../lib/supabase';
import {
  groupResponses,
  canReview,
  type Comparison,
  questions,
  clinicalLabels,
  availabilityLabels,
  benefitLabels,
  type ResponseRow,
} from '../../lib/placement-comparison';
import { COLORS } from '../theme';

const stamp = (row?: ResponseRow) =>
  row?.reply ? new Date(row.reply.submitted).toLocaleString() : row ? 'Awaiting response' : 'Not requested';
export function PlacementComparison({
  assessment,
  refer,
  review,
}: {
  assessment: string;
  refer?: (listing: string, program: string) => void;
  review: () => void;
}) {
  const [rows, show] = useState<ResponseRow[]>(),
    [open, toggle] = useState(false),
    [failed, fail] = useState(false);
  const generation = useRef(0);
  const reviewing = useRef(false);
  const [changed, setChanged] = useState(false);
  const [clock, tick] = useState(Date.now);
  useEffect(() => {
    const expiry = Math.min(
      ...(rows ?? [])
        .filter((row) => row.active)
        .map((row) => Date.parse(row.ends))
        .filter((end) => end > clock),
    );
    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => tick(Date.now()), Math.max(1, expiry - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [clock, rows]);
  const load = useCallback(async () => {
    const n = ++generation.current;
    try {
      const { data, error } = await supabase.rpc('placement_comparison', { p_assessment: assessment });
      if (n !== generation.current) return;
      if (error || !Array.isArray(data)) throw Error();
      show(data);
      fail(false);
      return data as ResponseRow[];
    } catch {
      if (n === generation.current) {
        show(undefined);
        fail(true);
      }
    }
  }, [assessment]);
  useEffect(() => {
    void load();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void load();
      else {
        generation.current++;
        show(undefined);
        toggle(false);
      }
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void load();
    }, 45000);
    return () => {
      generation.current++;
      listener.remove();
      clearInterval(timer);
    };
  }, [load]);
  async function reviewCurrent(item: Comparison) {
    if (reviewing.current || !refer) return;
    reviewing.current = true;
    try {
      const fresh = await load();
      if (!fresh) return;
      const current = groupResponses(fresh, Date.now()).find((row) => row.listing === item.listing);
      const valid = canReview(item, current);
      setChanged(!valid);
      if (valid) refer(item.listing, item.program);
    } finally {
      reviewing.current = false;
    }
  }
  if (failed)
    return (
      <TouchableOpacity accessibilityRole="button" onPress={() => void load()} style={s.button}>
        <Text style={s.link}>Program replies unavailable · Retry</Text>
      </TouchableOpacity>
    );
  if (!rows?.length) return null;
  const items = groupResponses(rows, Date.now());
  const needed = items.filter((x) => questions(x).length).length;
  const replied = items.filter((x) => x.clinical?.reply || x.insurance?.reply).length;
  return (
    <View style={s.box}>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          generation.current++;
          setChanged(false);
          toggle(!open);
          if (!open) void load();
        }}
        style={s.button}
      >
        <Text style={s.link}>
          {open ? 'Hide comparison' : 'Compare program replies'} · {replied} of {items.length} responded
        </Text>
        {!!needed && (
          <Text style={s.alert}>
            Information requested by {needed} {needed === 1 ? 'program' : 'programs'}
          </Text>
        )}
      </TouchableOpacity>
      {open && (
        <>
          <Text>
            Only current shares for this assessment are compared. Confirm cost, benefits and bed availability directly
            before placement.
          </Text>
          {changed && (
            <Text style={s.alert}>
              The program response or sharing permission changed. Review the updated comparison.
            </Text>
          )}
          <ScrollView horizontal contentContainerStyle={{ gap: 10 }} showsHorizontalScrollIndicator>
            {items.map((item) => {
              const c = item.clinical?.reply,
                b = item.insurance?.reply;
              return (
                <View key={item.listing} style={s.column}>
                  <Text accessibilityRole="header" style={s.heading}>
                    {item.program}
                  </Text>
                  <Text style={s.label}>Clinical fit</Text>
                  <Text>{c?.clinical ? clinicalLabels[c.clinical] : stamp(item.clinical)}</Text>
                  <Text>Bed · {c?.availability ? availabilityLabels[c.availability] : 'Unconfirmed'}</Text>
                  {c && <Text style={s.date}>{stamp(item.clinical)}</Text>}
                  <Text style={s.label}>Program-reported benefits</Text>
                  <Text>{b?.benefits ? benefitLabels[b.benefits] : stamp(item.insurance)}</Text>
                  <Text>Estimated cost · {b?.estimate == null ? 'Unknown' : '$' + Number(b.estimate).toFixed(2)}</Text>
                  {b && <Text style={s.date}>{stamp(item.insurance)}</Text>}
                  {questions(item).map((q) => (
                    <Text key={q} style={s.alert}>
                      Requested · {q}
                    </Text>
                  ))}
                  {refer && c?.clinical === 'accepted' && (
                    <TouchableOpacity
                      accessibilityRole="button"
                      style={s.button}
                      onPress={() => void reviewCurrent(item)}
                    >
                      <Text style={s.link}>Review referral</Text>
                    </TouchableOpacity>
                  )}
                </View>
              );
            })}
          </ScrollView>
          {!items.length && <Text>No active shares. Review sharing history in the assessment.</Text>}
          <TouchableOpacity accessibilityRole="button" style={s.button} onPress={review}>
            <Text style={s.link}>Open assessment and sharing history</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" style={s.button} onPress={() => void load()}>
            <Text style={s.link}>Refresh responses</Text>
          </TouchableOpacity>
        </>
      )}
    </View>
  );
}
const s = StyleSheet.create({
  box: { borderRadius: 12, padding: 10, gap: 8, backgroundColor: COLORS.white },
  button: { minHeight: 44, justifyContent: 'center', gap: 4 },
  column: { width: 244, borderColor: COLORS.mint, borderWidth: 1, padding: 12, borderRadius: 12, gap: 5 },
  heading: { fontSize: 17, color: COLORS.ink, fontWeight: '700', minHeight: 42 },
  label: { fontSize: 14, color: COLORS.forest, fontWeight: '700', marginTop: 6 },
  link: { fontSize: 15, fontWeight: '700', color: COLORS.forest },
  alert: { color: '#884315', fontWeight: '600' },
  date: { color: COLORS.inkSoft, fontSize: 12 },
});
