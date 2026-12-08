# Releases of information on a case

**Status: built 2026-12-08 on branch `feat/1.7-releases`. Not merged, not
deployed, not in a build yet.**

A practice records, per case, which professionals or programs the client
(the person with the substance use problem) or a family member has
authorized it to share information with, what may be shared, until when,
and any revocation. Until now the app had only one-time consent checkboxes
(a program's `consent_attested_at` on a referral, the family assessment's
consent, the "verified through" date on a program referral). Those are
unchanged.

**ReferralFit tracks releases. The signed document is the legal record.**
Nothing in the app says a release is valid or compliant; the copy says so on
the section itself.

- Migration: `supabase/migrations/20261208120000_case_releases.sql`
- pgTAP: `supabase/tests/case_releases_test.sql`
- Node test: `scripts/case-release-test.mjs` (in `npm test`)
- App: `src/app/sheets/CaseReleasesSection.tsx` (the case file section),
  `src/lib/case-releases.ts` (RPC calls), `src/lib/case-release-rules.ts`
  (status, form, rows; plain logic, no imports)

## What a release records

The fields cover what a written 42 CFR Part 2 / HIPAA consent names: the
patient (the case), who may disclose (the practice), the recipient, the
purpose, what information, the signature and its date, the expiration, and
the right to revoke (revocation is recorded).

| Field | Notes |
| --- | --- |
| Who signed | A case contact (linked) or a name typed in, with relationship. The name and relationship are kept as signed, so the record reads right if the contact is edited or removed. |
| The client signed | Yes or no. Picking a contact whose relationship is self / client / subject / patient / loved one turns it on. The client's own release is what permits sharing the client's treatment information. |
| Who may receive it | One of: a partner in the practice's network; a live Directory listing; another ReferralFit practice (a Directory listing claimed by a practice workspace, stored as kind `practice` with its workspace id); or a name typed in. A partner's Directory listing, and a listing's practice workspace, are filled in when known. |
| What may be shared | Attendance and participation, Progress, Assessment and diagnosis, Treatment plan and recommendations, Discharge and aftercare plan, and Other (text). At least one. |
| Purpose | Short text, required. |
| Signed on | A date, not in the future (one day of slack for time zones). |
| Expires | A date, an event or condition ("Discharge from treatment"), or both ("whichever is first"). At least one. |
| How it was signed | On paper or e-signature. |
| Signed copy | An existing document on the case (the private `case-documents` bucket, 60-second signed links). No new upload system: add the photo under Documents, then pick it. Deleting the document clears the link. |
| Note | Optional. |
| Revoked | When, by which member, and an optional note ("Called Dec 8 and asked us to stop"). |

## Status

Derived, never stored (`case_release_status` on the server,
`releaseStatus` in the app; the node test checks they agree):

| Status | When |
| --- | --- |
| Revoked | Revoked, whatever the dates say |
| Expired | The expiry date has passed (a release is valid through its last day) |
| Expiring (chip: "Expires in N days", "Expires tomorrow", "Expires today") | The expiry date is within 30 days, today included |
| Active | Otherwise, including a release that ends on an event only: it has no date to pass, so it stays active until a date is entered or it is revoked |

The list RPC returns the server's status (UTC day); the app derives it again
from the member's own day.

## On the case file

A **Releases** card under the Placement card (and the practice panel): each
release with its recipient, the status chip, who signed and when, how,
until when, what may be shared, the purpose, the signed copy (tap to open),
and for a revoked one who revoked it and why. In force first (soonest expiry
first), then expired, then revoked.

- **Add** opens the form in place (the case file is one native modal on iOS,
  so nothing is stacked on it). **Edit** on a release in force (not on an
  expired one: the server refuses a new expiry on an expired release, "This
  release has expired. Record a new release instead.", 42501, hint
  `expired`, audit round 2 T-4); **Revoke**
  asks for an optional note, then "This cannot be undone: to share again,
  add a new release."
- A release signed by a family member says: "Signed by a family member, not
  the client. The client's own release is needed to share the client's
  treatment information."
- A client-signed release in force shows the federal redisclosure reminder:
  "If this covers substance use treatment records under 42 CFR Part 2, send
  the required redisclosure notice with anything you share."
- The card ends with "ReferralFit keeps track of releases. The signed
  document is the legal record."
- Not shown for a sample case (the server refuses one too), nor on a server
  without the migration, nor offline (it says it could not load, tap to
  retry). Online only, never cached, like program referrals.

Every add, edit (only when something changed) and revocation writes a
`system` entry on the case timeline in the same transaction:
"Release on file: Jordan (client) authorized sharing with Cedar House,
through Jun 1, 2027", "Release for Cedar House updated, now through ...",
"Release for Cedar House revoked: Called Dec 8 ...".

## The reminder before a release expires

The `follow_ups` machinery, unchanged: saving a release with an expiry date
makes an ordinary follow-up of kind `follow_up` on the case, titled "Release
for Cedar House expires Jun 1, 2027", due 14 days before the expiry (or
today when that is later), note "Ask about renewing the release before it
expires." It shows on Today and in the case's follow-up timeline in every
app build, has no assignee of its own (so it belongs to whoever the case is
assigned to, `docs/TEAM_BASICS.md`), and Done -> next works on it as on any
step.

- Editing the expiry moves the open reminder (title and due date).
- Revoking, removing the date, or a date already past skips the open
  reminder (status `skipped`).
- A reminder that was done, skipped or deleted is not made again for the
  same expiry; a new expiry date makes a new one.
- Renewing (a new release for the same recipient) does not close the old
  release's reminder: mark it done.

## Who can do what

Every member of the practice workspace (owner or not, so staff too) reads,
adds, edits and revokes. `case_releases` has RLS on with a read policy for
the workspace and no client write grants: writes go only through
`save_case_release` and `revoke_case_release` (SECURITY DEFINER, search_path
pinned), which check the case, contact, document and partner belong to the
caller's workspace. Another workspace sees nothing and changes nothing.

**Revocation is one way.** A trigger (`case_releases_guard`) refuses any
change to a revoked release, by anyone, including the service role and the
database owner: no un-revoke, no edit. The only changes let through are
the database's own: a workspace move (`org_id`, via the case) and a link
cleared because the contact, document, partner, listing, practice workspace,
reminder or account it named was deleted. A release is never deleted on its
own: it goes only with its case. A release entered by mistake is revoked
with a note ("Entered in error").

When a practice joins another, its releases follow their cases (the
`(case_id, org_id)` foreign key is `ON UPDATE CASCADE`, like
`case_engagements`); `org_move_workspace_rows` is not changed.

## RPCs

| RPC | Who | What |
| --- | --- | --- |
| `list_case_releases(p_case_id uuid)` | practice member | The case's releases with `status`, `document_label`, and the recipient's listing and practice workspace as they are now. A case outside the workspace returns nothing. |
| `save_case_release(p_release jsonb) RETURNS uuid` | practice member | Add or edit. Fields by column name plus `recipient_kind` (`partner`, `listing`, `other`; `practice` is accepted as `listing`), `recipient_partner_id`, `recipient_listing_id`, `recipient_name`. The client makes the id, so a retry does not add a second release; an id already saved edits it; an edit that changes nothing writes nothing. Errors 22023 with the message to show, P0002 not found, 42501 hint `revoked`. |
| `revoke_case_release(p_release_id uuid, p_note text DEFAULT '') RETURNS timestamptz` | practice member | Revoke. Again on a revoked release: nothing changes, returns the first revocation's time. |
| `case_release_status(p_revoked_at, p_expires_on, p_today DEFAULT current_date)` | anyone signed in | The status rule above. |
| `case_release_active(p_case_id, p_recipient_org, p_recipient_listing, p_scope)` | see below | The gate for later features. |

## The gate: `case_release_active`

```sql
public.case_release_active(
  p_case_id uuid,
  p_recipient_org uuid DEFAULT NULL,
  p_recipient_listing uuid DEFAULT NULL,
  p_scope text DEFAULT NULL
) RETURNS boolean  -- STABLE SECURITY DEFINER
```

For the shared case team and the discharge / aftercare handoff: call it
before sharing anything from a case with another practice or program. It is
true only when **one** release on the case is all of:

1. **Client-signed** (`client_signed`). A family member's release never
   opens the gate: the client's own release is what permits sharing the
   client's treatment information. (A later feature that shares only a
   family member's own information would need its own rule; ask Matt.)
2. **In force**: not revoked, `signed_on <= current_date`, and `expires_on`
   null or `>= current_date` (valid through its last day; an event-only
   expiry counts until a date is entered or it is revoked). The day is the
   server's (UTC).
3. **For this recipient**: the release's practice workspace equals
   `p_recipient_org`, or its Directory listing equals
   `p_recipient_listing`. Both are read live: a partner's current Directory
   listing, and a listing's current practice workspace (`owner_org_id`),
   count, so a release to a partner whose listing is later claimed by a
   practice opens the gate for that practice. A release that names a
   listing names whoever owns it now: the practice stored when the release
   was saved (`recipient_org_id`) counts only when no listing is left, so a
   listing that changes hands stops opening the gate for its old practice
   (audit 2026-12-08; `case_releases_in_force` in 20261208130000, which case
   teams use too). Matt 2026-12-08: a release follows its listing to the
   practice that owns it now. A release typed in by name only never matches. With both arguments null the answer is false.
4. **Covering `p_scope`** when given: one of `attendance`, `progress`,
   `assessment`, `treatment_plan`, `discharge`, `other` (any text in
   Other). Null means any scope. One scope per call: to need two, call
   twice (both must be true), which also means one release must cover each,
   not necessarily the same one. Any other value raises 22023.

Who may ask (anyone else, and a case that does not exist, get false):

- a member of the case's workspace, about any recipient;
- a member of the recipient workspace, about itself: `p_recipient_org` must
  be their own workspace, and `p_recipient_listing` is then ignored;
- the server: the service role, with no signed-in user.

EXECUTE is granted to `authenticated` and `service_role`, not `anon`.

## Deploy

Order: after `20261206100000_stay_length_price.sql`. The migration adds one
table and functions; it changes no existing table, column, function or
policy, so 1.5.0 and 1.6.0 keep working as they are. They never read the
table; they show the reminder as an ordinary follow-up (and can complete,
snooze or reschedule it) and the timeline entries as system entries.

1. Merge: CI applies the migration. Check
   `supabase migration list --linked` shows `20261208120000`.
2. The web app (app.referralfit.com) and the next iPhone build carry the
   Releases card. No Edge Function, no portal change.

Verify:

```sql
SELECT relrowsecurity FROM pg_class WHERE oid = 'public.case_releases'::regclass;      -- true
SELECT has_table_privilege('authenticated', 'public.case_releases', 'INSERT');         -- false
SELECT has_function_privilege('anon', 'public.case_release_active(uuid, uuid, uuid, text)', 'EXECUTE'); -- false
```

## Decisions to confirm with Matt

- The reminder is due **14 days** before the expiry; the chip turns
  "Expires in N days" at **30**. Both are one constant each
  (`REMINDER_DAYS_BEFORE`, `EXPIRING_WITHIN_DAYS`, and the migration).
- The gate requires the **client's** own release (see above).
- An event-only expiry counts as active until a date is entered or it is
  revoked. There is no "the event happened" button; enter the date.
- No delete: a mistaken release is revoked with a note.
- A program referral's own "verified through" date
  (`program_referrals.release_until`, `docs/PRACTICE_WORKFLOWS.md`) is not
  linked to these releases yet; a later change could fill it from a release.
- When duplicate Directory listings are merged (`merge_global_partners`), a
  release to the removed listing loses its listing link (the name and a
  partner link stay), so the gate stops matching it: it fails closed.
- Audit round 2 (T-1): when a practice's duplicate partners are merged
  (`org_merge_linked_partner_copies`), its releases move to the kept partner
  instead of losing the partner link. Editing a release whose Directory
  recipient is no longer live is accepted as long as the recipient is not
  changed (`save_case_release` keeps the stored recipient).
- Matt 2026-12-08: a release follows its listing to the practice that owns
  it now (T-7, docs/CASE_TEAMS.md).

## Not checked on a device

Built and tested with the type check, the node tests and pgTAP. The card was
not tapped through on a phone or in a signed-in browser: add a release from
a contact and a partner, from the Directory, edit the expiry and see Today's
reminder move, revoke, open the signed copy.

## Audit round 2 (2026-12-08): app side

- **Day (T-5).** Release status uses the server's day (UTC, `serverDay`), so
  the card agrees with `case_releases_in_force`. A last day of today reads
  "Ends today (UTC)". A signed date after today shows "Not yet in force".
- **Expired (T-4).** Edit is hidden on an expired or revoked release
  (`canEditRelease`); the card says "Expired. To renew it, add the new signed
  release." The server-side refusal is the DB fixer's.
- **Missing partner (T-1).** `formFromRelease` opens a partner release whose
  partner is gone but whose listing is set as a Directory release, so an
  edit no longer saves it as "Someone else". Still open: a Directory release
  whose listing is no longer active can't be edited until the server allows
  edits that keep the recipient.
