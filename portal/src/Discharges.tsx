import { useCallback, useEffect, useState } from 'react';

import {
  DISCHARGE_TYPE_CHOICES,
  MAX_APPOINTMENTS,
  dayText,
  dischargeTypeLabel,
  emptyHandoffForm,
  isMissingDischargeSchema,
  localDay,
  nextCareLine,
  placementsFromRows,
  receivedLine,
  splitPlacements,
  validateHandoff,
  validatePlannedDate,
  type HandoffForm,
  type ProgramPlacement,
} from './discharge-rules';
import { newId } from './credential-rules';
import { supabase } from './supabase';

// "Discharges" (docs/DISCHARGE_HANDOFFS.md): clients a ReferralFit practice
// placed with this program. Only placements the practice recorded show here
// (a referral to this listing, marked admitted); nothing is matched by name.
// Directors and Admissions can set a planned discharge date and send the
// discharge and aftercare handoff once, after confirming the client signed a
// release. A sent handoff cannot be changed; corrections go in a note. The
// program sees when the practice marks it received. Hidden on a server
// without the feature.

type Props = {
  onNotice: (message: string) => void;
  onError: (message: string) => void;
};

type DirectoryHit = { id: string; name: string; city: string | null; state: string | null };

export default function Discharges({ onNotice, onError }: Props) {
  const [rows, setRows] = useState<ProgramPlacement[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);
  const [mode, setMode] = useState<'view' | 'send'>('view');
  const [planned, setPlanned] = useState('');
  const [form, setForm] = useState<HandoffForm>(() => emptyHandoffForm(localDay()));
  const [sendId, setSendId] = useState(() => newId());
  const [note, setNote] = useState('');
  const [noteId, setNoteId] = useState(() => newId());
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [hits, setHits] = useState<DirectoryHit[]>([]);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('list_program_placements');
    if (error) {
      if (isMissingDischargeSchema(error.code)) { setAvailable(false); return; }
      onError(error.message);
      return;
    }
    setAvailable(true);
    setRows(placementsFromRows(data));
  }, [onError]);

  useEffect(() => { void load(); }, [load]);

  if (!available || rows === null) return null;
  const today = localDay();
  const open = openId ? rows.find((row) => row.referralId === openId) || null : null;

  function openRow(row: ProgramPlacement) {
    setOpenId(row.referralId);
    setMode('view');
    setPlanned(row.plannedOn || '');
    setForm(emptyHandoffForm(today));
    setSendId(newId());
    setNote('');
    setNoteId(newId());
    setProblem('');
    setSearch('');
    setHits([]);
  }

  function close() {
    setOpenId(null);
    setProblem('');
    void load();
  }

  async function savePlanned(event: { preventDefault(): void }, clear = false) {
    event.preventDefault();
    if (!open || busy) return;
    const checked = validatePlannedDate(clear ? '' : planned, today);
    if ('problem' in checked) { setProblem(checked.problem); return; }
    setBusy(true);
    setProblem('');
    try {
      const { error } = await supabase.rpc('set_planned_discharge', { p_referral_id: open.referralId, p_planned_on: checked.plannedOn });
      if (error) throw error;
      onNotice(checked.plannedOn
        ? `${open.practiceName} sees the planned discharge date, ${dayText(checked.plannedOn)}.`
        : `The planned discharge date is removed. ${open.practiceName} sees that.`);
      setMode('view');
      await load();
    } catch (saveError) {
      setProblem((saveError as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendHandoff(event: React.FormEvent) {
    event.preventDefault();
    if (!open || busy) return;
    const checked = validateHandoff(form, today, sendId);
    if ('problem' in checked) { setProblem(checked.problem); return; }
    setBusy(true);
    setProblem('');
    try {
      const { error } = await supabase.rpc('send_discharge_handoff', { p_referral_id: open.referralId, p_handoff: checked.payload });
      if (error) throw error;
      onNotice(`Sent. ${open.practiceName} has the discharge and aftercare plan now.`);
      setMode('view');
      await load();
    } catch (sendError) {
      setProblem((sendError as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addNote(event: React.FormEvent) {
    event.preventDefault();
    if (!open?.handoff || busy) return;
    const body = note.trim();
    if (!body) { setProblem('Write the note first'); return; }
    if (body.length > 2000) { setProblem('Keep the note under 2,000 characters'); return; }
    setBusy(true);
    setProblem('');
    try {
      const { error } = await supabase.rpc('add_discharge_handoff_note', { p_handoff_id: open.handoff.id, p_body: body, p_id: noteId });
      if (error) throw error;
      onNotice(`Note sent to ${open.practiceName}.`);
      setNote('');
      setNoteId(newId());
      await load();
    } catch (noteError) {
      setProblem((noteError as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function findListing(event: { preventDefault(): void }) {
    event.preventDefault();
    const query = search.trim();
    if (query.length < 2) { setHits([]); return; }
    const { data, error } = await supabase.rpc('search_global_partners', { p_query: query, p_limit: 8 });
    if (error) { setProblem(error.message); return; }
    setHits((Array.isArray(data) ? data : []).map((row: Record<string, unknown>) => ({
      id: String(row.id),
      name: String(row.name || ''),
      city: typeof row.city === 'string' ? row.city : null,
      state: typeof row.state === 'string' ? row.state : null,
    })));
  }

  function setAppointment(index: number, field: 'on' | 'with', value: string) {
    setForm({ ...form, appointments: form.appointments.map((row, at) => (at === index ? { ...row, [field]: value } : row)) });
  }

  if (open) {
    const handoff = open.handoff;
    return (
      <div className="card placement discharges">
        <button type="button" className="ghost small" onClick={close}>Back to discharges</button>
        <h2>{open.clientLabel}</h2>
        <div className="status-row">
          <span className="stat">Placed by <b>{open.practiceName}</b></span>
          {open.admittedOn ? <span className="stat">Admitted <b>{dayText(open.admittedOn)}</b></span> : null}
          {handoff
            ? <span className={`badge ${handoff.receivedAt ? 'active' : 'pending'}`}>{handoff.receivedAt ? 'Received' : 'Sent'}</span>
            : open.plannedOn ? <span className="badge pending">Planned {dayText(open.plannedOn)}</span> : null}
        </div>

        {handoff ? (
          <>
            <p className="footnote">{receivedLine(open.practiceName, handoff)}</p>
            <dl className="summary">
              <div><dt>Discharged</dt><dd>{dischargeTypeLabel(handoff.dischargeType)} · {dayText(handoff.dischargedOn)}</dd></div>
              {nextCareLine(handoff) ? <div><dt>Next</dt><dd>{nextCareLine(handoff)}</dd></div> : null}
              <div><dt>Aftercare plan</dt><dd className="prewrap">{handoff.aftercarePlan}</dd></div>
              {handoff.appointments.length ? (
                <div><dt>Follow-up</dt><dd>{handoff.appointments.map((item, index) => <span key={`${item.on}-${index}`} className="line">{dayText(item.on)} · {item.with}</span>)}</dd></div>
              ) : null}
              {handoff.familyRecommendations ? <div><dt>For the family</dt><dd className="prewrap">{handoff.familyRecommendations}</dd></div> : null}
              <div><dt>Questions</dt><dd>{handoff.contactName} · {handoff.contactPhone}</dd></div>
              <div><dt>Sent</dt><dd>{dayText(handoff.sentAt)}</dd></div>
            </dl>
            {handoff.notes.length ? (
              <>
                <h3>Notes</h3>
                <ul className="history">
                  {handoff.notes.map((item) => <li key={item.id}><b>{dayText(item.createdAt)}</b> <span className="prewrap">{item.body}</span></li>)}
                </ul>
              </>
            ) : null}
            <form onSubmit={addNote}>
              <label>Add a note</label>
              <p className="help">A sent handoff cannot be changed. To correct or add to it, send a note. The practice sees it on the case.</p>
              <textarea value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
              {problem ? <div className="error">{problem}</div> : null}
              <div className="actions">
                <button type="submit" disabled={busy || !note.trim()}>{busy ? 'Sending' : 'Send note'}</button>
              </div>
            </form>
          </>
        ) : mode === 'send' ? (
          <form onSubmit={sendHandoff}>
            <p className="help">
              This goes to {open.practiceName}, the practice that placed the client with you. Once sent it cannot be
              changed; you can add notes after.
            </p>
            <label>Discharge date</label>
            <input type="date" value={form.dischargedOn} max={today} onChange={(e) => setForm({ ...form, dischargedOn: e.target.value })} />
            <label>Type of discharge</label>
            <select value={form.dischargeType} onChange={(e) => setForm({ ...form, dischargeType: e.target.value as HandoffForm['dischargeType'] })}>
              <option value="">Choose one</option>
              {DISCHARGE_TYPE_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
            </select>
            <label>Next level of care (optional)</label>
            <input value={form.nextLevelOfCare} maxLength={120} placeholder="For example: IOP, sober living, outpatient therapy" onChange={(e) => setForm({ ...form, nextLevelOfCare: e.target.value })} />
            <label>Where (optional)</label>
            <input value={form.nextProvider} maxLength={200} placeholder="Program or provider name" onChange={(e) => setForm({ ...form, nextProvider: e.target.value })} />
            {form.nextListingId ? (
              <p className="footnote">
                Directory listing: <b>{form.nextListingName}</b>{' '}
                <button type="button" className="ghost small" onClick={() => setForm({ ...form, nextListingId: '', nextListingName: '' })}>Remove</button>
              </p>
            ) : (
              <div className="discharge-search">
                <input value={search} placeholder="Find it in the Directory (optional)" onChange={(e) => setSearch(e.target.value)} />
                <button type="button" className="ghost small" onClick={(e) => { void findListing(e); }}>Search</button>
              </div>
            )}
            {!form.nextListingId && hits.length ? (
              <ul className="requests">
                {hits.map((hit) => (
                  <li key={hit.id}>
                    <button
                      type="button"
                      className="request"
                      onClick={() => {
                        setForm({ ...form, nextListingId: hit.id, nextListingName: hit.name, nextProvider: form.nextProvider || hit.name });
                        setHits([]);
                      }}
                    >
                      <span className="request-main"><b>{hit.name}</b><small>{[hit.city, hit.state].filter(Boolean).join(', ')}</small></span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <label>Aftercare plan</label>
            <textarea value={form.aftercarePlan} maxLength={4000} rows={6} onChange={(e) => setForm({ ...form, aftercarePlan: e.target.value })} />
            <label>Follow-up appointments (optional)</label>
            {form.appointments.map((row, index) => (
              <div key={index} className="discharge-appointment">
                <input type="date" aria-label={`Appointment ${index + 1} date`} value={row.on} onChange={(e) => setAppointment(index, 'on', e.target.value)} />
                <input aria-label={`Appointment ${index + 1} with`} value={row.with} maxLength={200} placeholder="With whom" onChange={(e) => setAppointment(index, 'with', e.target.value)} />
                {form.appointments.length > 1 ? (
                  <button type="button" className="ghost small" onClick={() => setForm({ ...form, appointments: form.appointments.filter((_, at) => at !== index) })}>Remove</button>
                ) : null}
              </div>
            ))}
            {form.appointments.length < MAX_APPOINTMENTS ? (
              <button type="button" className="ghost small" onClick={() => setForm({ ...form, appointments: [...form.appointments, { on: '', with: '' }] })}>Add an appointment</button>
            ) : null}
            <label>Recommendations for the family (optional)</label>
            <textarea value={form.familyRecommendations} maxLength={4000} onChange={(e) => setForm({ ...form, familyRecommendations: e.target.value })} />
            <label>Who the practice can call with questions</label>
            <input value={form.contactName} maxLength={120} placeholder="Name" onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
            <input type="tel" value={form.contactPhone} maxLength={40} placeholder="Phone" onChange={(e) => setForm({ ...form, contactPhone: e.target.value })} />
            <label className="check discharge-release">
              <input type="checkbox" checked={form.releaseAttested} onChange={(e) => setForm({ ...form, releaseAttested: e.target.checked })} />
              The client signed a release that lets us share this with {open.practiceName}.
            </label>
            {problem ? <div className="error">{problem}</div> : null}
            <div className="actions">
              <button type="submit" disabled={busy}>{busy ? 'Sending' : 'Send handoff'}</button>
              <button type="button" className="ghost" onClick={() => { setMode('view'); setProblem(''); }}>Cancel</button>
            </div>
          </form>
        ) : (
          <>
            <form onSubmit={(e) => { void savePlanned(e); }}>
              <label>Planned discharge date</label>
              <p className="help">The practice sees it on the case, and on its Today list in the last week.</p>
              <input type="date" value={planned} min={today} onChange={(e) => setPlanned(e.target.value)} />
              {problem ? <div className="error">{problem}</div> : null}
              <div className="actions">
                <button type="submit" disabled={busy || !planned || planned === open.plannedOn}>{busy ? 'Saving' : 'Save date'}</button>
                {open.plannedOn ? <button type="button" className="ghost" disabled={busy} onClick={(e) => { void savePlanned(e, true); }}>Remove date</button> : null}
              </div>
            </form>
            <div className="actions">
              <button type="button" onClick={() => { setMode('send'); setProblem(''); }}>Send discharge handoff</button>
            </div>
          </>
        )}
      </div>
    );
  }

  const { inCare, discharged } = splitPlacements(rows);
  return (
    <div className="card placement discharges">
      <h2>Discharges</h2>
      <p className="help">
        Clients a ReferralFit practice placed with you. When a client leaves, send the discharge and aftercare
        plan back to that practice. Only clients the practice recorded as admitted show here.
      </p>
      {rows.length ? (
        <>
          {inCare.length ? (
            <>
              <h3>In care</h3>
              <ul className="requests">
                {inCare.map((row) => (
                  <li key={row.referralId}>
                    <button type="button" className="request" onClick={() => openRow(row)}>
                      <span className="request-main">
                        <b>{row.clientLabel}</b>
                        <span>{row.practiceName}</span>
                        {row.admittedOn ? <small>Admitted {dayText(row.admittedOn)}</small> : null}
                      </span>
                      <span className="request-side">
                        {row.plannedOn ? <span className="badge pending">Planned {dayText(row.plannedOn)}</span> : <small>No planned date</small>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {discharged.length ? (
            <>
              <h3>Discharged</h3>
              <ul className="requests">
                {discharged.map((row) => (
                  <li key={row.referralId}>
                    <button type="button" className="request" onClick={() => openRow(row)}>
                      <span className="request-main">
                        <b>{row.clientLabel}</b>
                        <span>{row.practiceName}</span>
                        <small>Discharged {dayText(row.handoff?.dischargedOn)}</small>
                      </span>
                      <span className="request-side">
                        <span className={`badge ${row.handoff?.receivedAt ? 'active' : 'pending'}`}>
                          {row.handoff?.receivedAt ? `Received by ${row.practiceName}` : 'Sent'}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : (
        <p className="footnote">No placed clients yet. When a practice records that it placed a client with you, the client shows up here.</p>
      )}
    </div>
  );
}
