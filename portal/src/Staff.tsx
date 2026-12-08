import { useCallback, useEffect, useState } from 'react';

import {
  ROLE_HELP,
  ROLE_LABELS,
  STAFF_ROLES,
  expiresText,
  isStaffRole,
  staffInviteLink,
  staffInviteMessage,
  type StaffRole,
} from './staff-rules';
import { supabase } from './supabase';

// "Staff" (Directors only): who works on this program's listing in
// ReferralFit, their roles, and one-time invitations: emailed by ReferralFit
// or a link the Director sends (migrations 20261208110000_program_staff_roles.sql
// and 20261208180000_audit_round2_fixes.sql). The database checks every call
// and the email limits; a program always keeps at least one Director.

type Props = {
  listingName: string;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  // After a Director changes their own role or leaves.
  onOwnAccessChanged: () => void;
};

type StaffRow = { user_id: string; email: string; role: StaffRole; joined_at: string; is_me: boolean };
type InviteRow = {
  invite_id: string;
  role: StaffRole;
  label: string;
  expires_at: string;
  created_by_email: string;
  // Emailed invitations only (absent before migration 20261208180000).
  email?: string | null;
  email_failure?: string | null;
};
type NewLink = { role: StaffRole; link: string };

export default function Staff({ listingName, onNotice, onError, onOwnAccessChanged }: Props) {
  const [staff, setStaff] = useState<StaffRow[] | null>(null);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [role, setRole] = useState<StaffRole>('admissions');
  const [label, setLabel] = useState('');
  const [email, setEmail] = useState('');
  const [newLink, setNewLink] = useState<NewLink | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [people, open] = await Promise.all([
      supabase.rpc('list_center_staff'),
      supabase.rpc('list_center_staff_invites'),
    ]);
    const failure = people.error || open.error;
    if (failure) {
      // Not a Director any more (another Director changed it): hide.
      if (failure.code === '42501' || failure.code === 'PGRST202' || failure.code === '42883') { setStaff(null); return; }
      onError(failure.message);
      return;
    }
    const rows = (Array.isArray(people.data) ? people.data : []) as Record<string, unknown>[];
    setStaff(rows.filter((row) => isStaffRole(row.role)).map((row) => ({
      user_id: String(row.user_id),
      email: String(row.email || ''),
      role: row.role as StaffRole,
      joined_at: String(row.joined_at || ''),
      is_me: row.is_me === true,
    })));
    setInvites(((Array.isArray(open.data) ? open.data : []) as InviteRow[]).filter((row) => isStaffRole(row.role)));
  }, [onError]);

  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<{ error: { message: string } | null }>, done: string, ownChange = false) {
    setBusy(true);
    onError('');
    try {
      const { error } = await action();
      if (error) throw error;
      onNotice(done);
      if (ownChange) { onOwnAccessChanged(); return; }
      await load();
    } catch (failure) {
      onError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function changeRole(row: StaffRow, next: StaffRole) {
    if (next === row.role) return;
    if (row.is_me && !window.confirm(`Change your own role to ${ROLE_LABELS[next]}? You will no longer manage staff.`)) return;
    await run(
      async () => supabase.rpc('set_center_staff_role', { p_user_id: row.user_id, p_role: next }),
      `${row.is_me ? 'Your' : `${row.email || 'Their'}`} role is now ${ROLE_LABELS[next]}.`,
      row.is_me,
    );
  }

  async function remove(row: StaffRow) {
    const question = row.is_me
      ? 'Leave this program in ReferralFit? You will lose access to it.'
      : `Remove ${row.email || 'this person'}? They lose access to this program at once.`;
    if (!window.confirm(question)) return;
    await run(
      async () => supabase.rpc('remove_center_staff', { p_user_id: row.user_id }),
      row.is_me ? 'You left the program.' : 'Removed.',
      row.is_me,
    );
  }

  async function createInvite(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    onError('');
    setNewLink(null);
    const address = email.trim();
    try {
      if (address) {
        const { error } = await supabase.rpc('create_center_staff_invite_email', { p_role: role, p_label: label.trim(), p_email: address });
        if (error) throw error;
        onNotice(`Invitation sent to ${address}`);
        setLabel('');
        setEmail('');
        await load();
        return;
      }
      const { data, error } = await supabase.rpc('create_center_staff_invite', { p_role: role, p_label: label.trim() });
      if (error) throw error;
      const row = (Array.isArray(data) ? data[0] : data) as { token?: string } | null;
      if (!row?.token) throw new Error('The invitation was not created. Try again.');
      setNewLink({ role, link: staffInviteLink(window.location.origin, row.token) });
      setLabel('');
      await load();
    } catch (failure) {
      onError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendAgain(row: InviteRow) {
    setBusy(true);
    onError('');
    try {
      const { data, error } = await supabase.rpc('resend_center_staff_invite', { p_invite_id: row.invite_id });
      if (error) throw error;
      onNotice(data === false ? `The invitation to ${row.email} is already on its way.` : `Invitation sent to ${row.email}`);
      await load();
    } catch (failure) {
      onError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      onNotice('Copied.');
    } catch {
      onError('Copy did not work in this browser. Select the text and copy it.');
    }
  }

  if (!staff) return null;
  const directors = staff.filter((row) => row.role === 'director').length;

  return (
    <div className="card staff" id="staff">
      <h2>Staff</h2>
      <p className="help">
        People who work on {listingName} in ReferralFit. Admissions sees placement requests, referrals and
        beds, with client and family details. Marketing edits the listing, confirms beds and sees referral
        counts, never client or family details. Directors can do everything. There is always at least one Director.
      </p>
      <ul className="staff-list">
        {staff.map((row) => {
          const lastDirector = row.role === 'director' && directors === 1;
          return (
            <li key={row.user_id}>
              <span className="request-main">
                <b>{row.email || 'Account'}{row.is_me ? ' (you)' : ''}</b>
                <small>{ROLE_HELP[row.role]}</small>
              </span>
              <span className="staff-actions">
                <select
                  aria-label={`Role for ${row.email || 'this person'}`}
                  value={row.role}
                  disabled={busy || lastDirector}
                  onChange={(e) => void changeRole(row, e.target.value as StaffRole)}
                >
                  {STAFF_ROLES.map((option) => <option key={option} value={option}>{ROLE_LABELS[option]}</option>)}
                </select>
                <button type="button" className="ghost small" disabled={busy || lastDirector} onClick={() => void remove(row)}>
                  {row.is_me ? 'Leave' : 'Remove'}
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      {directors === 1 ? <p className="footnote">To change the only Director, make someone else a Director first.</p> : null}

      <form className="claim-request-form" onSubmit={createInvite}>
        <h3>Invite someone</h3>
        <p className="help">
          Enter their email and ReferralFit emails them the link. Or leave it empty to get a link to send
          yourself, by text or email. It works once, for 7 days. They sign in or create an account, and join
          with the role you chose.
        </p>
        <label>Role</label>
        <select value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
          {STAFF_ROLES.map((option) => <option key={option} value={option}>{ROLE_LABELS[option]}: {ROLE_HELP[option]}</option>)}
        </select>
        <label>Who it is for (optional, only you see it)</label>
        <input value={label} maxLength={80} placeholder="For example: Ana, admissions" onChange={(e) => setLabel(e.target.value)} />
        <label>Their email (optional)</label>
        <input type="email" value={email} maxLength={254} placeholder="name@program.com" autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
        <div className="actions">
          <button type="submit" disabled={busy}>{busy ? 'Working' : email.trim() ? 'Email the invitation' : 'Make invitation link'}</button>
        </div>
      </form>

      {newLink ? (
        <div className="invite staff-link">
          <strong>Invitation link for {ROLE_LABELS[newLink.role]}</strong>
          <p className="footnote">Send it only to the person who should join. Anyone with the link can use it once. It is shown only now.</p>
          <input readOnly value={newLink.link} onFocus={(e) => e.currentTarget.select()} />
          <div className="actions">
            <button type="button" className="ghost" onClick={() => void copy(newLink.link)}>Copy link</button>
            <button type="button" className="ghost" onClick={() => void copy(staffInviteMessage(listingName, newLink.role, newLink.link))}>Copy message</button>
          </div>
        </div>
      ) : null}

      {invites.length ? (
        <>
          <label>Open invitations</label>
          <ul className="staff-list">
            {invites.map((row) => (
              <li key={row.invite_id}>
                <span className="request-main">
                  <b>{ROLE_LABELS[row.role]}{row.label ? `: ${row.label}` : ''}</b>
                  <small>{[
                    row.email ? `emailed to ${row.email}` : '',
                    row.email && row.email_failure ? 'the email did not arrive' : '',
                    expiresText(row.expires_at),
                    row.created_by_email ? `made by ${row.created_by_email}` : '',
                  ].filter(Boolean).join(' · ')}</small>
                </span>
                <span className="staff-actions">
                  {row.email ? (
                    <button type="button" className="ghost small" disabled={busy} onClick={() => void sendAgain(row)}>
                      Send again
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ghost small"
                    disabled={busy}
                    onClick={() => void run(async () => supabase.rpc('revoke_center_staff_invite', { p_invite_id: row.invite_id }), 'Invitation cancelled.')}
                  >
                    Cancel
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
