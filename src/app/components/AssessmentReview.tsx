import { useRef, useState } from 'react';
import { Text, TouchableOpacity, View, StyleSheet } from 'react-native';
import { SafetyMenu } from '../../lib/ContentSafety';
import { reviewFacts } from '../../lib/assessment-review';
import { AssistUnavailableError, invokeAssist } from '../../lib/ai-assist-api';
import { getAnthropicKey } from '../../lib/outreach-api';
import type { FamilyAssessment } from '../../lib/family-assessment';
import { countUse } from '../../lib/usage';
import { COLORS } from '../theme';

type Point = { source: number; point: string };
type Review = { preparation: Point[]; placement: Point[] };

export function AssessmentReview({ assessment, userId }: { assessment: FamilyAssessment; userId: string }) {
  const [preview, show] = useState(false);
  const [expanded, expand] = useState(false);
  const [busy, wait] = useState(false);
  const [error, report] = useState('');
  const [result, set] = useState<Review>();
  const lock = useRef(false);
  const facts = preview || result ? reviewFacts(assessment.answers) : [];
  const tooLong = facts.length > 120 || facts.some((f) => f.length > 1000) || facts.join('').length > 30000;
  async function review() {
    if (lock.current || tooLong || !facts.length) return;
    lock.current = true;
    expand(false);
    wait(true);
    report('');
    try {
      const key = await getAnthropicKey(userId);
      if (!key) {
        report('Your AI key is unavailable. Check Workspace settings.');
        return;
      }
      const r = (await invokeAssist('assessment_review', { facts }, key)) as Review;
      for (const group of [r.preparation, r.placement]) {
        if (
          !Array.isArray(group) ||
          !group.length ||
          group.length > 4 ||
          group.some(
            (p) =>
              !Number.isInteger(p?.source) || !facts[p.source - 1] || typeof p.point !== 'string' || !p.point.trim(),
          )
        )
          throw Error();
      }
      countUse('ai_draft');
      set(r);
      show(false);
    } catch (e) {
      report(e instanceof AssistUnavailableError ? e.message : 'No usable feedback returned. Please try again.');
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  const button = (title: string, onPress: () => void) => (
    <TouchableOpacity accessibilityRole="button" disabled={busy} style={s.button} onPress={onPress}>
      <Text style={s.bold}>{title}</Text>
    </TouchableOpacity>
  );
  return (
    <View style={s.card}>
      <Text style={s.head}>Intervention prep and treatment placement</Text>
      {result ? (
        <>
          <Text style={s.note}>
            AI draft for professional review. Check every point against the full assessment. No changes have been saved
            or shared.
          </Text>
          {(['preparation', 'placement'] as const).map((group) => (
            <View key={group} style={{ gap: 8 }}>
              <Text style={s.bold}>
                {group === 'preparation' ? 'Prepare for the family meeting' : 'Questions for the treatment team'}
              </Text>
              {result[group].map((p, i) => (
                <View key={i} style={s.point}>
                  <Text selectable style={s.text}>
                    {p.point}
                  </Text>
                  <Text style={s.note}>Reported · {facts[p.source - 1]}</Text>
                </View>
              ))}
            </View>
          ))}
          <SafetyMenu target={{ kind: 'ai' }} initialFeature="assessment" />
          {button('Discard review', () => set(undefined))}
        </>
      ) : preview ? (
        <>
          <Text style={s.note}>
            This sends selected answers to Anthropic using your key. Written responses, contact information, card photos
            and insurance details are excluded. Review the full form separately for safety concerns. This draft
            disappears when you leave.
          </Text>
          {!!facts.length &&
            button(expanded ? 'Hide answers' : `Preview ${facts.length} answers`, () => expand(!expanded))}
          {expanded &&
            facts.map((f, i) => (
              <Text key={i} style={s.text}>
                {f}
              </Text>
            ))}
          {!facts.length && <Text style={s.note}>No structured answers available to review.</Text>}
          {!!error && (
            <Text accessibilityRole="alert" style={s.text}>
              {error}
            </Text>
          )}
          {tooLong && <Text accessibilityRole="alert" style={s.text}>These answers exceed the AI review limit. Nothing was sent. Review the complete assessment manually.</Text>}
          {!!facts.length && !tooLong &&
            button(busy ? 'Reviewing assessment…' : 'I have permission · Run AI review', () => void review())}
          {button('Cancel', () => {
            expand(false);
            show(false);
            report('');
          })}
        </>
      ) : (
        button('Review assessment with AI', () => show(true))
      )}
    </View>
  );
}
const s = StyleSheet.create({
  card: { backgroundColor: COLORS.white, borderRadius: 16, padding: 16, gap: 12 },
  head: { fontSize: 18, fontWeight: '700', color: COLORS.ink },
  button: {
    minHeight: 46,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.mintPale,
    borderRadius: 12,
  },
  bold: { fontWeight: '700', fontSize: 15, color: COLORS.forest },
  point: { borderLeftWidth: 3, borderColor: COLORS.sage, paddingLeft: 12, gap: 5 },
  text: { fontSize: 15, lineHeight: 21, color: COLORS.ink },
  note: { fontSize: 13, lineHeight: 19, color: COLORS.inkSoft },
});
