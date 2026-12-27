import { useState, useRef, useEffect } from 'react';
import { supabase } from './supabase';
import { SECTIONS, sectionAnswerLines, type Answers } from './assessment-schema';
const labels = {
  insurance: 'Insurance benefit verification',
  clinical: 'Clinical appropriateness evaluation',
  both: 'Clinical appropriateness evaluation and insurance benefit verification',
};
type Entry = { id: string; purpose: keyof typeof labels; practice: string; ends: string; sent: string };
type Detail = Entry & { submitted: string; answers: Answers };
export default function ProgramInbox() {
  const [list, show] = useState<Entry[]>(),
    [detail, set] = useState<Detail>(),
    [error, fail] = useState(false),
    [loading, wait] = useState(false);
  const generation = useRef(0);
  function hide() {
    generation.current++;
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
    const timer = setTimeout(hide, Math.min(60000, Math.max(0, Date.parse(detail.ends) - Date.now())));
    return () => clearTimeout(timer);
  }, [detail]);
  async function read(id?: string) {
    const n = ++generation.current;
    wait(true);
    fail(false);
    set(undefined);
    try {
      const { error, data } = await supabase.rpc('program_assessments', { p_delivery: id ?? null });
      if (n !== generation.current) return;
      if (error || !data) throw Error();
      if (id) set(data);
      else show(data);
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
      {error && <p role="alert">Access could not be verified. Refresh the inbox.</p>}
      {list?.length === 0 && <p>No active assessments.</p>}
      {list?.map((item) => (
        <p key={item.id}>
          <button disabled={loading} onClick={() => void read(item.id)}>
            {item.practice} · {labels[item.purpose]} · {new Date(item.sent).toLocaleString()} · {item.id.slice(0, 6)}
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
            {new Date(detail.ends).toLocaleString()}. Reopen after one minute to recheck access.
          </p>
          {SECTIONS.map((s) => {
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
          })}
          <button onClick={hide}>Close assessment</button>
        </article>
      )}
    </section>
  );
}
