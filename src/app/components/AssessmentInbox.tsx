import { useEffect, useState } from 'react';
import { AppState, Text, TouchableOpacity, View } from 'react-native';
import { supabase } from '../../lib/supabase';
import { COLORS } from '../theme';
import type { AppModel } from '../useAppModel';

type Notice = { assessment_id: string; case_id: string; urgent: boolean; submitted_at: string };
export function AssessmentInbox({ app }: { app: AppModel }) {
  const [rows, show] = useState<Notice[]>([]);
  const [expanded, expand] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!app.activeUserId || app.familyAssessmentCaseId) return;
    let generation = 0;
    async function refresh() {
      const n = ++generation;
      try {
        const { data, error } = await supabase.rpc('unread_assessments');
        if (generation !== n) return;
        // Older standalone servers may not have the optional inbox RPC yet.
        if (error && ['PGRST202', '42883'].includes(error.code)) {
          show([]);
          setFailed(false);
          return;
        }
        if (error || !Array.isArray(data)) throw Error();
        show(data);
        setFailed(false);
      } catch {
        if (generation === n) {
          show([]);
          setFailed(true);
        }
      }
    }
    void refresh();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
      else {
        generation++;
        show([]);
      }
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refresh();
    }, 45000);
    return () => {
      generation++;
      clearInterval(timer);
      sub.remove();
    };
  }, [app.activeUserId, app.familyAssessmentCaseId, attempt]);
  if (failed)
    return (
      <TouchableOpacity
        accessibilityRole="button"
        style={{ padding: 14 }}
        onPress={() => {
          setFailed(false);
          retry(attempt + 1);
        }}
      >
        <Text style={{ color: COLORS.forest }}>Couldn’t check unread assessments. Tap to retry.</Text>
      </TouchableOpacity>
    );
  if (!rows.length) return null;
  return (
    <View style={{ padding: 14, backgroundColor: '#edf7f4', borderRadius: 12, gap: 8 }}>
      <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => expand(!expanded)}>
        <Text style={{ fontWeight: '700', color: COLORS.forest }}>
          Unread assessments · {rows.length} {expanded ? '−' : '+'}
        </Text>
        {rows.some((r) => r.urgent) && <Text style={{ color: '#922d23' }}>Priority review requested</Text>}
      </TouchableOpacity>
      {expanded &&
        rows.map((row) => (
          <TouchableOpacity
            accessibilityRole="button"
            key={row.assessment_id}
            style={{ paddingVertical: 8 }}
            onPress={() =>
              app.setPendingNav({
                target: 'assessment',
                caseId: row.case_id,
                assessmentId: row.assessment_id,
                at: Date.now(),
              })
            }
          >
            <Text>
              {row.urgent ? 'Priority · ' : ''}
              {app.cases.find((c) => c.id === row.case_id)?.title || 'Open case'}
            </Text>
            <Text>{new Date(row.submitted_at).toLocaleString()} · Review</Text>
          </TouchableOpacity>
        ))}
    </View>
  );
}
