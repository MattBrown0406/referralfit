import { SafetyMenu } from '../ContentSafety';
import { useState, useEffect, useRef } from 'react';
import { Alert, Text, View } from 'react-native';
import { captureInteractionScope } from '../interaction-scope';
import { getAnthropicKey } from '../outreach-api';
import { invokeAssist, AssistUnavailableError } from '../ai-assist-api';
import { newUuid } from '../cases';
import { Btn, Field, s, usePlanner } from './core';
type Draft = { id: string; kind: string; quote: string; text: string; saved?: boolean };
export function Documentation({ id, initial = '' }: { id: string; initial?: string }) {
  const p = usePlanner(),
    record = p.app.caseById.get(id);
  const [open, show] = useState(false),
    [source, write] = useState(initial),
    [agreed, consent] = useState(false);
  const [drafts, set] = useState<Draft[]>([]),
    [busy, working] = useState(false),
    [error, fail] = useState('');
  const alive = useRef(true),
    lock = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  if (!record || record.isSample) return null;
  async function generate() {
    if (!agreed || lock.current) return;
    const current = captureInteractionScope(p.app);
    lock.current = true;
    working(true);
    fail('');
    try {
      const key = await getAnthropicKey(p.app.activeUserId);
      if (!current() || !alive.current) return;
      if (!key) {
        fail('Connect your Anthropic key in Settings to draft documents.');
        return;
      }
      const reply = (await invokeAssist('documentation', { source }, key)) as { drafts: Draft[] };
      if (current() && alive.current) set(reply.drafts.map((d) => ({ ...d, id: newUuid(), saved: false })));
    } catch (e) {
      if (current() && alive.current)
        fail(e instanceof AssistUnavailableError ? e.message : 'Could not draft documents. Try again.');
    } finally {
      lock.current = false;
      if (alive.current) working(false);
    }
  }
  function patch(d: Draft, v: Partial<Draft>) {
    set((list) => list.map((x) => (x.id === d.id ? { ...x, ...v } : x)));
  }
  async function approve(d: Draft) {
    const current = captureInteractionScope(p.app);
    if (
      (await p.execute(() =>
        p.rpc('approve_case_draft', { p_case: id, p_id: d.id, p_kind: d.kind, p_text: d.text.trim() }),
      )) &&
      current()
    ) {
      patch(d, { saved: true });
      p.app.readBackCaseAfterServerChange(id);
    }
  }
  return (
    <View style={s.card}>
      <View style={s.row}>
        <Text style={[s.title, { flex: 1 }]}>Case documentation</Text>
        <Btn label={open ? 'Collapse drafts' : 'Draft documents'} on={() => show(!open)} />
      </View>
      {open && (
        <>
          <Text style={s.title}>{record.title}</Text>
          <Text style={s.hint}>
            Use one conversation about this case. The excerpt below goes to Anthropic on your key. Remove
            unrelated details. Unapproved drafts disappear on leaving.
          </Text>
          {!!initial && (
            <Text style={s.hint}>
              These notes save separately from Day review. Skip a duplicate in the original review.
            </Text>
          )}
          {drafts.length > 0 && <SafetyMenu target={{ kind: 'ai' }} initialFeature="other" />}
          {drafts.length === 0 ? (
            <>
              {busy ? (
                <Text style={s.body}>Preparing drafts…</Text>
              ) : (
                <>
                  <Field
                    label="Conversation excerpt"
                    value={source}
                    set={(v) => {
                      write(v);
                      consent(false);
                    }}
                    multi
                    limit={24000}
                    hint="Paste or edit notes from one conversation"
                  />
                  <Text style={s.hint}>{source.length} / 24,000 characters · 15 minimum</Text>
                  <Btn
                    active={agreed}
                    label="I have permission to process this excerpt with AI"
                    on={() => consent(!agreed)}
                  />
                  <Btn
                    active
                    disabled={!agreed || source.trim().length < 15 || source.length > 24000}
                    label="Generate drafts"
                    on={generate}
                  />
                  {!!error && <Text style={s.warn}>{error}</Text>}
                </>
              )}
            </>
          ) : (
            <>
              <Text style={s.warn}>
                Verify each draft against the conversation. Approving saves a note to the practice’s case
                timeline. It sends nothing and leaves tasks and goals unchanged.
              </Text>
              {drafts.map((d) => (
                <View key={d.id} style={s.inset}>
                  <Text style={s.title}>{d.kind}</Text>
                  {d.saved ? (
                    <Text style={s.body}>Saved to the case timeline</Text>
                  ) : (
                    <>
                      <Text selectable style={s.hint}>
                        Source · “{d.quote}”
                      </Text>
                      <Field
                        label={'Edit ' + d.kind.toLowerCase()}
                        value={d.text}
                        multi
                        limit={4000}
                        set={(text) => patch(d, { text })}
                      />
                      <Btn
                        active
                        disabled={!d.text.trim()}
                        label={'Approve and save ' + d.kind.toLowerCase()}
                        on={() => approve(d)}
                      />
                      <Btn
                        label={'Discard ' + d.kind.toLowerCase()}
                        on={() => set((list) => list.filter((x) => x.id !== d.id))}
                      />
                    </>
                  )}
                </View>
              ))}
              <Text selectable style={s.body}>
                {source}
              </Text>
              <Btn
                label="Start another conversation"
                on={() =>
                  Alert.alert('Clear remaining drafts?', 'Saved case notes stay in the timeline.', [
                    { text: 'Cancel' },
                    {
                      text: 'Clear drafts',
                      onPress: () => {
                        set([]);
                        write('');
                        consent(false);
                      },
                    },
                  ])
                }
              />
            </>
          )}
        </>
      )}
    </View>
  );
}
