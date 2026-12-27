import { useState, useRef, useEffect } from 'react';
import { ProgramReply, type Reply } from './ProgramReply';
import { supabase } from './supabase';
import { SECTIONS, sectionAnswerLines, type Answers } from './assessment-schema';
const labels = {
  insurance: 'Insurance benefit verification',
  clinical: 'Clinical appropriateness evaluation',
  both: 'Clinical appropriateness evaluation and insurance benefit verification',
};
type Entry = {
  replied: boolean;
  id: string;
  purpose: keyof typeof labels;
  practice: string;
  ends: string;
  sent: string;
};
type Detail = Entry & { reply: Reply | null; submitted: string; answers: Answers };
export default function ProgramInbox() {
  const [list, show] = useState<Entry[]>(),
    [detail, set] = useState<Detail>(),
    [error, fail] = useState(false),
    [loading, wait] = useState(false);
  const [visible, reveal] = useState(false),
    [sent, confirm] = useState(false);
  const generation = useRef(0);
  const current = useRef('');
  function hide() {
    current.current = '';
    generation.current++;
    reveal(false);
    set(undefined);
    wait(false);
  }
  useEffect(() => {
    const close = () => {
      if (document.hidden) hide();
    };
    document.addEventListener('visibilitychange', close);
    return () => {
      generation.current++;
      document.removeEventListener('visibilitychange', close);
    };
  }, []);
  useEffect(() => {
    if (!detail) return;
    const timer = setTimeout(() => {
      reveal(false);
      set((value) => (value?.id === detail.id ? { ...value, answers: {} } : value));
    }, 60000);
    const end = setTimeout(hide, Math.max(0, Date.parse(detail.ends) - Date.now()));
    return () => {
      clearTimeout(timer);
      clearTimeout(end);
    };
  }, [detail?.id, detail?.ends]);
  async function read(id?: string) {
    const n = ++generation.current;
    current.current = '';
    wait(true);
    confirm(false);
    fail(false);
    set(undefined);
    try {
      const { error, data } = await supabase.rpc('program_inbox', { p_delivery: id ?? null });
      if (n !== generation.current) return;
      if (error || !data) throw Error();
      if (id) {
        current.current = id;
        set(data);
        reveal(true);
      } else show(data);
    } catch {
      if (n === generation.current) {
        show(undefined);
        fail(true);
      }
    } finally {
      if (n === generation.current) wait(false);
    }
  }
  return (
    <section className="card fa">
      <h2>Shared assessments</h2>
      <p>
        Use each assessment only for its stated purpose. Keep the information private. Closing this view or leaving the
        tab hides the answers.
      </p>
      <button disabled={loading} onClick={() => void read()}>
        {loading ? 'Checking access…' : list ? 'Refresh inbox' : 'Open inbox'}
      </button>
      {sent && <p role="status">Reply sent to the referring practice.</p>}
      {error && <p role="alert">Access could not be verified. Refresh the inbox.</p>}
      {list?.length === 0 && <p>No active assessments.</p>}
      {list?.map((item) => (
        <p key={item.id}>
          <button disabled={loading} onClick={() => void read(item.id)}>
            {item.replied ? 'Replied' : 'Awaiting reply'} · {item.practice} · {labels[item.purpose]} ·{' '}
            {new Date(item.sent).toLocaleString()} · {item.id.slice(0, 6)}
          </button>
        </p>
      ))}
      {detail && (
        <article>
          <button onClick={hide}>Close assessment</button>
          <h3>
            {detail.practice} · {labels[detail.purpose]}
          </h3>
          <p>
            Family report submitted {new Date(detail.submitted).toLocaleDateString()}. Access ends by{' '}
            {new Date(detail.ends).toLocaleString()}. Answers hide after one minute. You can finish your reply while
            access is active.
          </p>
          {visible ? (
            SECTIONS.map((s) => {
              const lines = sectionAnswerLines(s, detail.answers);
              return lines.length ? (
                <section key={s.id} className="fa-copy-section">
                  <h3>{s.title}</h3>
                  <dl>
                    {lines.map((l, i) => (
                      <div key={i}>
                        <dt>{l.label}</dt>
                        <dd>{l.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ) : null;
            })
          ) : (
            <p>Answers hidden. Reopening will discard any unsent edits.</p>
          )}
          <ProgramReply
            key={detail.id}
            delivery={detail}
            done={() => {
              if (document.hidden || !detail) return;
              const id = detail.id;
              if (current.current !== id) return;
              hide();
              confirm(true);
              show((items) => items?.map((x) => (x.id === id ? { ...x, replied: true } : x)));
            }}
          />
          <button onClick={hide}>Close assessment</button>
        </article>
      )}
    </section>
  );
}
