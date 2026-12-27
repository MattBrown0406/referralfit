import { useRef, useState } from 'react';
import { supabase } from './supabase';

export type Reply = {
  revision: number;
  clinical: string | null;
  benefits: string | null;
  availability: string | null;
  estimate: number | null;
  request: string | null;
  submitted: string;
};
const decisions = {
  reviewing: 'In review',
  accepted: 'Clinically accepted',
  declined: 'Not a clinical fit',
  info: 'More information needed',
};
const benefits = {
  checking: 'Verification in progress',
  in_network: 'Verified in network',
  out_network: 'Verified out of network',
  not_covered: 'Not covered',
  info: 'More information needed',
};
const beds = { unknown: 'To be confirmed', open: 'Available now', waitlist: 'Waitlist', full: 'No availability' };
function Choice({
  label,
  choices,
  value,
  change,
}: {
  label: string;
  choices: Record<string, string>;
  value: string;
  change: (v: string) => void;
}) {
  return (
    <div className="fa-field">
      <label>
        {label}
        <select required value={value} onChange={(e) => change(e.target.value)}>
          <option value="" disabled>
            Select an answer
          </option>
          {Object.entries(choices).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
export function ProgramReply({
  delivery,
  done,
}: {
  delivery: { id: string; purpose: 'both' | 'clinical' | 'insurance'; reply: Reply | null; practice: string };
  done: () => void;
}) {
  const { reply, purpose } = delivery;
  const [clinical, decide] = useState(reply?.clinical ?? ''),
    [coverage, verify] = useState(reply?.benefits ?? ''),
    [availability, update] = useState(reply?.availability ?? 'unknown'),
    [amount, price] = useState(reply?.estimate?.toString() ?? ''),
    [question, ask] = useState(reply?.request ?? ''),
    [busy, wait] = useState(false),
    [error, fail] = useState('');
  const lock = useRef(false);
  const clinicalAllowed = purpose !== 'insurance',
    insuranceAllowed = purpose !== 'clinical';
  const estimateAllowed = insuranceAllowed && ['in_network', 'out_network', 'not_covered'].includes(coverage);
  const info = clinical === 'info' || coverage === 'info';
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (lock.current) return;
    if (info && !question.trim()) {
      fail('Describe the missing information.');
      return;
    }
    lock.current = true;
    wait(true);
    fail('');
    try {
      const { data, error } = await supabase.rpc('reply_to_assessment', {
        p_delivery: delivery.id,
        p_revision: reply?.revision ?? 0,
        p_clinical: clinicalAllowed ? clinical : null,
        p_benefits: insuranceAllowed ? coverage : null,
        p_availability: clinicalAllowed ? availability : null,
        p_estimate: estimateAllowed && amount !== '' ? Number(amount) : null,
        p_request: info ? question.trim() : null,
      });
      if (error?.code === 'PT409') {
        fail('Someone updated this response. Reopen the assessment to review their changes before replying.');
        return;
      }
      if (error?.code === '42501') {
        fail('Access has ended. Close this assessment and refresh the inbox.');
        return;
      }
      if (error || !data) throw Error();
      done();
    } catch {
      fail('Reply unconfirmed. Reopen this assessment to check access and the latest response before retrying.');
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  return (
    <form onSubmit={send} className="fa-copy-section">
      <h3>Reply to {delivery.practice}</h3>
      {reply && (
        <p>
          Last sent {new Date(reply.submitted).toLocaleString()}. An update replaces the current response and preserves
          the previous version.
        </p>
      )}
      <fieldset disabled={busy} className="fa-field">
        <div className="fa-grid">
          {clinicalAllowed && (
            <>
              <Choice label="Clinical decision" choices={decisions} value={clinical} change={decide} />
              <Choice label="Availability" choices={beds} value={availability} change={update} />
            </>
          )}
          {insuranceAllowed && (
            <Choice
              label="Benefits"
              choices={benefits}
              value={coverage}
              change={(v) => {
                verify(v);
                price('');
              }}
            />
          )}
          {estimateAllowed && (
            <div className="fa-field">
              <label>
                Estimated patient cost for this stay (USD)
                <input
                  type="number"
                  min="0"
                  max="99999999.99"
                  step=".01"
                  value={amount}
                  onChange={(e) => price(e.target.value)}
                  placeholder="Leave blank if unknown"
                />
              </label>
            </div>
          )}
        </div>
        {info && (
          <div className="fa-field">
            <label>
              What else do you need?
              <textarea
                required
                maxLength={500}
                value={question}
                onChange={(e) => ask(e.target.value)}
                placeholder="Request only missing items for this review. Omit names, diagnoses and policy numbers."
              />
            </label>
          </div>
        )}
        <p>
          Confirm the answers above. This sends a response to the referring practice. It does not reserve a bed or
          guarantee payment.
        </p>
        {error && <p role="alert">{error}</p>}
        <button type="submit">{busy ? 'Sending…' : reply ? 'Send updated reply' : 'Send reply'}</button>
      </fieldset>
    </form>
  );
}
