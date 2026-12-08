# Program staff roles

Approved by Matt, 2026-12-08. A treatment program that claimed its directory
listing can have several people in the program portal, each with a role.
Until now a listing had one program account (`center_members`, one row per
listing) with access to everything.

| Piece | File |
| --- | --- |
| Migration | `supabase/migrations/20261208110000_program_staff_roles.sql` |
| pgTAP | `supabase/tests/program_staff_roles_test.sql` (101 tests) |
| Portal | `portal/src/Staff.tsx` (the Staff page), `portal/src/staff-rules.ts`, `portal/src/App.tsx` (roles, the `/join#<token>` link), `portal/src/ProgramReferrals.tsx` (counts only for Marketing) |
| Node test | `scripts/program-staff-roles-test.mjs` (in `npm test`) |

Read with `docs/DIRECTORY_OWNERSHIP.md` (claims), `docs/PROGRAM_INVITES.md`
(claiming by email), `docs/PLACEMENT_REQUESTS.md`, `docs/BED_AVAILABILITY.md`,
`docs/PROGRAM_REFERRALS.md` and `docs/PROGRAM_INTEGRITY.md`.

## The roles

| Role | Can | Cannot |
| --- | --- | --- |
| **Director** | Everything: the listing, credentials, beds, placement requests, families the program refers, the counts, and the staff (invite, change roles, remove). | Leave the program without another Director. |
| **Admissions** | The people side: placement requests (read, open, answer), refer a family to an interventionist and follow those referrals, confirm beds (portal and the weekly email), the counts. Sees the client and family details that needs. | Edit the listing or its credentials, manage staff. |
| **Marketing** | Edit the listing (description, levels of care, prices including stay prices, insurance, website, contacts) and its credentials; confirm beds (portal and the weekly email, Matt 2026-12-08); see aggregate counts (how many practices added the listing, referrals per interventionist). | See any client or family detail: no placement request, no referred family. Manage staff. |

Least privilege: client and family details only for Director and
Admissions. Everyone on the staff can read the listing itself.

**Who is the Director.** Whoever claims the listing, by any path (a claim
code, a request ReferralFit approves, a claim proved by email at the
program's domain), is its Director: the column default. Existing rows became
Directors (production had none). Everyone else joins through a Director's
invitation.

**At least one Director.** A listing that has staff always has a Director.
The database refuses (`22023`, "A program must keep at least one Director.
Make someone else a Director first.") any change that would leave staff
without one: a role change, a removal, a direct delete, or a first row that is
not a Director. Removing every staff member at once (ReferralFit's **Remove
this manager**) is fine. Deleting the account of the only Director while
others remain is refused with a message, the same way a workspace owner with
members is (`delete_own_account`). Since 20261208160000 the app's preflight
(`prepare_account_deletion`) makes the same refusal (both go through
`account_deletion_check`), so the app never removes files for a deletion the
server then refuses.

**One program per account**, as before (`center_members.user_id` is the key).
A person who works for two programs uses two accounts.

## Capabilities (for later features)

The database decides; the portal only hides what a role cannot use.

| Capability | Roles | Gates |
| --- | --- | --- |
| `view` | all | reading the listing (RLS "center read own", unchanged) |
| `counts` | all | `center_listing_import_count`, `program_referral_stats` |
| `listing` | director, marketing | RLS "global_partners: center update own", `save_program_credential`, `delete_program_credential` (through `program_credential_writer_scope`) |
| `beds` | director, admissions, marketing (Matt 2026-12-08) | `set_listing_beds`, the weekly bed check-in email and its link (`bed_reminder_eligible`, `notify_bed_reminders`) |
| `clients` | director, admissions | `list_center_placement_requests`, `mark_placement_request_viewed`, `respond_to_placement_request`, `list_program_referrals`, `program_referral_targets`, `program_refer_family`, `program_refer_family_scoped` (through `program_referral_caller_listing`) |
| `staff` | director | the staff functions below |

Functions to call:

| Function | Returns | Use |
| --- | --- | --- |
| `center_role_can(role, capability)` | boolean | The table above. Pure; unknown roles and capabilities get `false`. |
| `center_capabilities(role)` | text[] | The capabilities of a role, in the order above. |
| `current_center_role()` | text | The caller's role, or null. |
| `center_can(capability)` | boolean | The caller may, on its own listing. |
| `center_listing_for(capability)` | uuid | The caller's listing when it may, else null. Use it where a feature used `current_center_listing_id()`. |
| `listing_caller_can(listing, capability)` | boolean | A center member of that listing who may, **or** a member of the workspace that owns it (`owner_org_id`; no roles there). Use it where a feature used `global_listing_claimed_by_caller(listing)` for something role-specific. |
| `center_staff_recipients(listing, capability)` | setof uuid | Service code only (not granted to clients). Who on a program's staff should get an email or push. **An email carrying a client's or family's details uses `'clients'`.** |
| `my_center_access()` | (listing, role, capabilities) | The portal's view of the signed-in account. |

A discharge or aftercare handoff sent by Admissions should check
`center_can('clients')` (or `listing_caller_can(listing, 'clients')`) and
email `center_staff_recipients(listing, 'clients')`. An outcome report with
only aggregate numbers can use `'counts'`; one that names or describes a
client uses `'clients'`.

Unchanged on purpose: `current_center_listing_id()` and
`global_listing_claimed_by_caller()` still mean "on the staff, any role".
They decide reading the listing, the bed history and credential notes (non-
client data), and whether an edit keeps the listing verified.

## Staff invitations

A Director, on the portal's **Staff** page, picks a role (and optionally who
it is for, which only Directors see) and either:

- enters the person's email and taps **Email the invitation** (Matt
  2026-12-08: yes, email the link). ReferralFit emails the link; the portal
  says "Invitation sent to x@y.com". The link is never shown to the
  Director. Or
- leaves the email empty and taps **Make invitation link** (the fallback, as
  before): the link (`https://portal.referralfit.com/join#<token>`) is shown
  once, with **Copy link** and **Copy message**, and the Director sends it
  themselves.

The person opens it, sees "Join <program> on ReferralFit as <role>", creates
an account or signs in through the portal's usual sign-in, and taps **Join**.

| Rule | Value |
| --- | --- |
| Token | 256 random bits, kept only as a SHA-256 hash, in the URL fragment (never in a server log); the portal removes it from the address bar |
| Works | Once, for one account, for 7 days |
| Stops working | When used, cancelled by a Director, expired, when the Director who made it is no longer a Director of that listing, or when the listing is merged or archived |
| Open invitations | At most 10 per listing |
| New invitations | At most 20 per listing a day |
| Staff | At most 25 per listing, counting open invitations |
| An account already on a program's staff | Cannot join another ("Sign in with another account to join") |
| A waiting request to claim a listing | Ends (cancelled) when the account joins a program |

`public_center_staff_invite_open(token)` (anon) says what the link is for
and whether it is `open`, `used` or `inactive`. It changes nothing.

### Invitations by email (migration 20261208180000)

- `create_center_staff_invite_email(p_role text, p_label text, p_email text)
  RETURNS TABLE (invite_id uuid, expires_at timestamptz)`, authenticated,
  Directors only (the same checks and limits as `create_center_staff_invite`,
  which it calls). The invitation row and its email (`email_outbox`, kind
  `staff_invite`) are made in one transaction; a refusal makes neither.
- `resend_center_staff_invite(p_invite_id uuid) RETURNS boolean` ("Send
  again" on an open emailed invitation): queues it again to the same
  address within the same limits. `false` when its email is still waiting to
  go (nothing new queued; the portal says "The invitation to x is already on
  its way."). Refusals: "This invitation is no longer open. Make a new one."
  (P0002); "This invitation was a link, not an email. Make a new invitation
  to send it by email." (22023).
- New nullable columns on `center_staff_invites`: `email` (lowercased),
  `emailed_at`, `email_failure` (set when the send fails or bounces).
  `list_center_staff_invites` returns them as its last three columns; the
  portal shows "emailed to x", "the email did not arrive" and **Send again**.
- The token is never stored in the outbox. `email-dispatch` mints the link
  when it sends (it replaces the invitation's token hash), so each email
  carries a fresh link and only the newest one works. The address and link
  are stripped from the outbox row once it is sent or fails.
- Limits (refused with 22023, hint in brackets), the same shape as program
  invitations: "Enter a valid email address." (`no_email`); "ReferralFit
  cannot email this address. Make a link instead and send it yourself."
  (`cannot_email`: the address unsubscribed or bounced); "Your program has
  emailed 10 invitations today. Try again tomorrow, or make a link instead."
  (`daily_cap`, 10 per listing per 24 hours); "This address got 3
  invitations today. Try again tomorrow, or make a link instead."
  (`address_cap`); "Invitation emails are paused for today. Make a link
  instead." (`paused`, 200 a day across ReferralFit).
- The email (from `email-dispatch`, kind `staff_invite`, a program email: it
  has the stop link and replies go to ReferralFit):
  - Subject: "[Inviter name] invited you to [Program] on ReferralFit"
  - "[Inviter name] invited you to join [Program] on ReferralFit as
    [Director/Admissions/Marketing]." A button: "Open this link to accept".
    "The link works once and expires in [N] days. If you weren't expecting
    this, you can ignore this email."
  - The inviter name is the Director's display name, else the program name.
    N is the days left on the invitation when it is sent (7 for a new one).
  - The stop link turns off ReferralFit email to that address for staff
    invitations; it does not touch a practice's invitations.

### Managing staff

The Staff page lists everyone (sign-in email, role), with a role picker and
**Remove** (or **Leave** for yourself) on each row, and the open invitations
with **Cancel**. The only Director's row cannot be changed; the page says to
make someone else a Director first. A Director who changes their own role or
leaves sees the portal for their new role at once.

ReferralFit can change a role from the SQL editor (no signed-in user: the
server itself, as `approve_center_claim_request` allows; fixed in the audit
of 2026-12-08, before that it failed with `28000`), or as a platform admin:

```sql
SELECT public.set_center_staff_role('<user id>', 'director');
SELECT public.remove_center_staff('<user id>');
```

## The portal

| Section | Shown to |
| --- | --- |
| Listing header (name, status, verified, practices that added you, your role) | everyone |
| Staff | Directors |
| Placement requests | Director, Admissions |
| Refer a family, Your referrals | Director, Admissions |
| Interventionists you've referred to (counts) | everyone |
| Beds available today | Director, Admissions, Marketing (bed programs) |
| Credentials, Listing details | Director, Marketing |

A Marketing user sees the listing editor, the bed form (bed programs) and
the counts, with one line saying placement requests, referrals and
discharges are for Admissions and Directors.

## Email

No server email to program staff carries a client's or family's details
today: placement requests are answered in the portal or by the practice's
own text or email link, handoffs travel as a link the practice sends, and
program referrals land in the practice. Emails to program staff: the
weekly **bed check-in**, which goes to Directors, Admissions and Marketing
(Matt 2026-12-08; `bed_reminder_eligible`, which also decides whether a queued one still goes
out and whether its link still works). Its one-tap link works only while the
person still has the `beds` capability. A future email with client details
must pick recipients with `center_staff_recipients(listing, 'clients')`; the
comment at the top of `supabase/functions/email-dispatch/email.ts` says so.
Two more (20261208180000): the **staff invitation** above, and the
**removal notice**. When ReferralFit removes a program's manager
(`remove_program_manager`), every removed staff member, the Director
included, gets one email (kind `staff_removed`, one per address, in the same
transaction, no client data, no button). Not an account (or address) that
gets the claim decision email in the same removal (its approved claim is
declined): that email already says so (20261208190000, A-1).

- Subject: "Your ReferralFit access to [Program] has ended"
- "Your access to [Program] on ReferralFit has ended. If you think this is a
  mistake, contact your program's director."

A refused removal queues nothing. If the person is back on the listing when
the email goes out, it is not sent.

## Decisions

- **Placement requests count as client details.** The payload is
  de-identified (no name, no budget), but it describes a person's needs; the
  approved rule puts all placement requests with Admissions.
- **Credentials belong to the listing** (Director, Marketing). Their notes
  stay readable to the whole staff (not client data).
- **Bed counts**: Matt 2026-12-08: Marketing confirms beds too (no client
  data) and gets the weekly bed check-in email.
- Matt 2026-12-08: yes, email the link; removal notice approved.
- **Referral counts** per interventionist (sent, reached within 24 hours,
  consult, entered treatment) are aggregate and shown to Marketing. With one
  or two referrals to one interventionist, a count can describe what
  happened to one family without naming it. See open questions.
- **A held identity edit** (a new name, phone or website that collides with
  another listing) is shown to the staff member who saved it, as before
  (`directory_review_requests` is read by requester).
- **Handoffs** are links a practice sends to whoever it chooses; they are not
  tied to program accounts, so roles cannot apply to them.
- **A workspace that owns its listing** (an interventionist's profile) has no
  roles: every member keeps what they had.
- **ReferralFit's Remove this manager** removes every staff member of the
  listing, since the claim itself is being undone.
- **The claim race guard stays.** The old one-manager index also stopped two
  claims of one listing landing at once; `center_members_one_claimer_per_listing`
  (one row with `joined_via = 'claim'` per listing) keeps that.

## Old builds

- iPhone builds 1.5.0 and 1.6.0 never read `center_members` or call any
  function changed here except `delete_own_account` (same signature; it now
  refuses the only Director of a program with other staff, which no account
  can be until staff invitations exist).
- The old portal (if the database ships first) keeps working for the one
  account per listing, which is a Director. Nobody can be invited until the
  new portal is live.
- The new portal on a database without the migration falls back to full
  access for the one account (`my_center_access` missing: `PGRST202`).

## Deploy

1. **Database.** Merge to main; CI applies the migration. Or paste the file in
   Supabase > SQL Editor (one `BEGIN ... COMMIT`, ASCII only, no backslashes,
   safe to re-run) and record it:

   ```sql
   INSERT INTO supabase_migrations.schema_migrations (version, name)
   VALUES ('20261208110000', 'program_staff_roles')
   ON CONFLICT DO NOTHING;
   ```

   Verify:

   ```sql
   SELECT role, count(*) FROM public.center_members GROUP BY role;  -- all director
   SELECT proname FROM pg_proc WHERE proname IN ('my_center_access', 'join_center_staff', 'center_can');
   ```

2. **Portal.** Deploy `portal/` (adds the Staff page, roles and `/join`).
   `portal/vercel.json` already serves every path from `index.html`.
3. **email-dispatch**: only a comment changed; no deploy needed.

For migration 20261208180000 (staff emails): deploy `email-dispatch`
(new kinds `staff_invite`, `staff_removed`) BEFORE the migration applies.
A function that does not know a kind marks the row failed for good
(`render_failed`, no retry), so an email queued between the migration and
the function deploy would never go. Then the portal.

## Tests

- `supabase/tests/program_staff_roles_test.sql`: schema and grants, the role
  table; the invitation lifecycle (create, open signed out, join, used,
  one account only, cancelled, expired, a Director who stepped down, one
  program per account, the limits, a waiting claim request ending); per role,
  every program-side read and write (Marketing denied every placement
  request, referral and bed call; Admissions denied the listing,
  credentials and staff); the bed check-in recipients; last-Director
  protection by role change, removal, direct delete, account deletion and
  insert; ReferralFit fixing a role; Remove this manager.
- `scripts/program-staff-roles-test.mjs`: the portal's role and link rules,
  that each section is hidden by the right capability, and the migration's
  paste rules.

Not clicked through in a browser.

## Open questions for Matt

- **Small referral counts to Marketing.** Should Marketing see per-
  interventionist rows with fewer than, say, three referrals? Today they do.

