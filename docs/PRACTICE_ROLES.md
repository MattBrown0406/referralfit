# Practice roles (Owner, Admin, Staff)

Approved by Matt on 2026-12-08. Built on `feat/1.7-roles` for build 1.7.

Every practice workspace has three roles:

| | Owner | Admin | Staff |
| --- | --- | --- | --- |
| Leads, cases, partners, follow-ups, timeline | yes | yes | yes |
| See the quoted fee, enter or change a fee quote | yes | yes | yes |
| Record payments, see payments, paid revenue, balances, the Business dashboard, Square and PandaDoc records | yes | yes | no |
| Invite and remove people, change roles | yes | yes (never the owner, never makes an owner) | no |
| Practice name, directory profile, intake link, lead response target | yes | yes (Matt 2026-12-08) | no |
| Billing, transfer ownership, delete the practice, the per-person view switch | yes | no | no |

Matt: "Staff should see the quoted fee so any communication stays
consistent. Staff should also be able to input fee quotes as well. Just not
record payments. Owners should have the options to toggle on or off a
per person view depending on how they want to run their practice."

| | |
| --- | --- |
| Migration | `supabase/migrations/20261208100000_practice_roles.sql` |
| Database tests | `supabase/tests/practice_roles_test.sql` (109 checks) |
| Role rules (app) | `src/lib/roles.ts` |
| App tests | `scripts/roles-test.mjs` (in `npm test`) |
| Team screen | `src/lib/WorkspaceScreen.tsx` (Members, Per-person view, Work by person, Invite) |

## Roles

* Staff is stored as `member`, the value older builds already know. Every
  existing non-owner member is Staff after the migration. New people join
  as Staff (an invite always adds `member`).
* `admin` is new. Older builds show an admin as "Member".
* Exactly one owner per workspace (unique index `org_members_one_owner`).
  The owner's role changes only through `transfer_org_ownership`.

## Money is enforced in the database

Every rule is in the database, not only in the app:

* **`case_payments`** (new, one row per case): `payment_status`,
  `paid_amount`. Row level security: the owner and admins of the workspace
  read and write; Staff read nothing. Never in the realtime publication.
* **Timeline**: `case_events` of kind `payment` (they carry amounts) are
  visible and writable to the owner and admins only. Every other entry is
  shared as before.
* **Square and PandaDoc** (`case_integrations`), **balance decisions**
  (`case_balance_decisions`) and **receipt assignments**
  (`case_receipt_assignments`): owner and admins only.
* **`practice_receipts()`** returns rows only to the owner and admins.
  **`practice_coaching_due()`** (Home: "Paid coaching, next appointment
  needed") stays for everyone: a piece of work, with no amount.
* **The quote** (`cases.quoted_amount`) stays on `cases`, where everyone
  reads and writes it.

### The cases mirror (old builds)

Builds 1.5.0 and 1.6.0 read `paid_amount` and `payment_status` straight from
`cases` (`select *`). Those columns stay, as a mirror of `case_payments`:

* A workspace with **no Staff** (solo, or owner and admins only): the mirror
  holds the real values. Nothing changes for these practices.
* A workspace with **any Staff**: the mirror is blank: paid 0, status
  `quoted` with a quote and `none` without.
* The mirror is rewritten on every join, leave, removal, role change,
  transfer and deleted account (trigger on `org_members`), and when a
  workspace's rows move (`org_move_workspace_rows`).

A direct write to the money columns of `cases` (`paid_amount`,
`payment_status`):

* Workspace with **no Staff**: applied to `case_payments` when the writer is
  the owner, an admin or the server itself (no signed-in user), as before.
* Workspace **with Staff**: refused with `42501`. The owner or an admin gets
  "Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff." (the mirror there shows 0, so an older build would overwrite the
  real total); Staff get "Only the owner or an admin can record payments".
* A save that leaves both columns as they are goes through, in every
  workspace. The server itself (no signed-in user) is never refused.

A new case's money values from Staff are dropped (a new case overwrites
nothing, so an owner's or admin's are kept, also when the row is sent
without `org_id`: the trigger resolves the workspace itself, as
`cases_set_org` does after it). A change of quote re-derives the payment
status as it always has.

### Payment RPCs

* `record_case_payment(p_case_id, p_event_id, p_amount, p_note)` (signature
  unchanged): owner and admins only; Staff get `42501 Only the owner or an
  admin can record payments`. It adds to the total, so older builds may
  keep using it everywhere.
* `save_case_payment(p_case_id, p_event_id, p_patch)` (new, the 1.7 app's
  path; same return shape as the old RPC):
  * Staff may change the quote only: `quoted_amount`, with a
    `payment_status` of `quoted` or `none` at most. Anything with
    `paid_amount` or another status is refused (`42501`). Staff get paid 0
    and the quote's status back.
  * A change that only touches the quote is now a `system` timeline entry,
    "Fee quote: $5,000" (or "Fee quote cleared"), so Staff see it too. Any
    change to payments stays a `payment` entry. So does a quote-only save
    by the owner or an admin that changes the payment record (a refund set
    back to none, a partial balance paid off by a lower quote): it reads
    "Payment updated - Status: paid - Quoted: $2,000" and Staff never see it.

* `update_case_payment_with_event(p_case_id, p_event_id, p_patch)`
  (signature unchanged, older builds only): `save_case_payment`, except for
  the owner or an admin in a workspace with Staff, where an older build
  shows the blank mirror. There it refuses (`42501`, "Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff."):
  * any `paid_amount`;
  * any `payment_status` other than `quoted` / `none`;
  * `quoted` / `none` unless the case has no payment on record (paid 0, no
    deposit/paid/partial/refunded status) and the status is what the quote
    gives anyway.
  A quote change alone still goes through. Staff calls are
  `save_case_payment` unchanged.

The 1.7 app calls `save_case_payment`, and `update_case_payment_with_event`
only when the server has no `save_case_payment` yet (`PGRST202`, before the
migration). Old builds show the refusal as text: they display the server
message (with "(code 42501)") and roll the change back.

All three stay SECURITY INVOKER (as before), so row level security applies
to every read and write inside them. `current_org_has_staff()` (new,
SECURITY DEFINER, signed-in members) tells the old RPC whether the caller's
workspace has Staff.

## Team management

| RPC | Who | Notes |
| --- | --- | --- |
| `create_org_invite()` | owner, admin | was owner only |
| `revoke_org_invite(p_invite_id)` | owner, admin | new (20261208160000): cancels an open invite of the workspace (expires it now); `22023` for a used one, `P0002` outside the workspace |
| `remove_org_member(p_user_id)` | owner, admin | never the owner, never yourself; removing an admin expires every open invite |
| `set_org_member_role(p_user_id, p_role)` | owner, admin | `p_role` is `admin` or `member`; never the owner; making an admin Staff expires every open invite |
| `transfer_org_ownership(p_user_id)` | owner | new owner gets `owner`, the old owner becomes `admin` |
| `org_invites` read | owner, admin | was owner only |

Invite codes are credentials and admins read all of them, owner-made ones
included. So when an admin is removed or made Staff, every open invite of
the workspace stops working (`org_invite` rows expire now,
`org_expire_open_invites`): a removed admin cannot come back with a code
they saw. Removing Staff leaves invites alone (Staff never read codes). An
invite that expires at this moment is already expired for
`accept_org_invite`.

An admin can make themselves Staff (the app asks first).

Matt 2026-12-08: admins can edit the profile. The owner or an admin renames
the practice and sets the lead response target (RLS policy "orgs: owner or
admin edits" on `orgs`, replacing "orgs: owner rename"), makes a new intake
link (`rotate_intake_token`), and manages the directory profile
(`upsert_org_directory_profile`, `set_listing_coaching`). Staff are refused
with "Only the workspace owner or an admin can make a new intake link",
"Only the workspace owner or an admin can manage the directory profile" and
"Only the workspace owner or an admin can change this profile" (42501). The
workspace logo stays owner only. Migration 20261208180000.

Audit round 2 (20261208180000):
* `prepare_account_deletion` locks the caller's membership, then (for an
  owner) the workspace, and clears its open invites before running
  `account_deletion_check`, so a join cannot slip in between the check and
  the app deleting the account's files (G-1).
* An admin who leaves by joining another practice (`accept_org_invite`) or
  deletes their account (`delete_own_account`) expires the old workspace's
  open invites, like removing an admin (G-5).

In the app (Workspace, Members): each person shows their role and what it
means. The owner and admins get a Change button with the actions the server
allows (`memberActions` in `src/lib/roles.ts`). "Make owner" asks first and
explains that the owner becomes an admin. The account-deletion message for
an owner with a team now says to make someone else owner (it used to say to
contact ReferralFit), on the server too: `prepare_account_deletion`,
`delete_own_account` and `accept_org_invite` say "Make one of them the
owner (Transfer ownership, in Team settings) or remove them".

Both account-deletion RPCs make their refusals through one internal check,
`account_deletion_check(p_user)` (20261208160000): the only Director of a
program with other staff, then an owner with other members. It locks the
caller's own `org_members` row first, the row `transfer_org_ownership`
locks, so a transfer of ownership to an account and that account's
deletion run one after the other and never leave a workspace without an
owner.

## Per-person view

Off by default (`orgs.per_person_view`). Only the owner turns it on or off
(`set_per_person_view(p_on)`), in Workspace, once the workspace has more
than one member. While it is on, the owner and admins see "Work by person"
for the last 7, 30 or 90 days (`team_work_by_person(p_days, p_today)`,
1 to 366 days; `p_today` is the device's own date, since follow-ups are due
on the member's local day; missing, or more than a day from the server's
date, the server's date is used):

| Column | Meaning |
| --- | --- |
| `open_cases` | open cases assigned to the member now |
| `leads_taken` | leads captured in the period now assigned to the member |
| `follow_ups_done` | follow-ups the member marked done in the period |
| `follow_ups_overdue` | open follow-ups past due today: the member's own, or with no assignee on a case assigned to the member |
| `placements` | cases assigned to the member that reached Placed in the period |

No money. Sample rows are left out. Errors: `42501` when the caller is
Staff or the view is off (HINT `per_person_view_off`), `22023` for a period
outside 1 to 366.

## What the 1.7 app does

* `myRole` and `canSeeMoney` come from the session's member list
  (`src/app/model/session.ts`). Until the list loads (cold launch, offline,
  a failed read) the role is the one last seen for this account in this
  workspace on this device (`src/lib/saved-role.ts`, key
  `referralfit-role-v1:<user>`, wiped with the saved copies), and Staff
  when none was ever seen; a saved solo workspace means owner. The launch
  asks for the member list beside the saved copy and before the server's
  cases, and a saved case list is shown without paid amounts unless the
  saved role sees money (audit C2).
* A role change of the signed-in member in the same workspace (realtime,
  "Make owner", "Make me staff") never runs the account reset: the role
  takes effect on screen at once (`applyOwnRoleChange`) and the data is
  read again in place, so drafts, case edits, open sheets and a save in
  flight stay. The case money panel is re-keyed on the role. Giving
  ownership away reads once, not twice (audit C1). Joining another
  practice still reloads the workspace.
* Stepping down to Staff drops the paid amounts and payment entries on
  screen at once; the timeline never shows a payment entry without money,
  even from a case file saved before; a Business sheet or payment form left
  open closes (audit C3).
* Workspace: each open invite code has Cancel (`revoke_org_invite`; a
  server without it gets a short message). The per-person view sends the
  device's date (`team_work_by_person(p_days, p_today)`, retried without
  `p_today` on a server that lacks it) so overdue matches the member's day
  (audit A1, C4).
* Cases list: Staff see "$5,000 quoted" (or "no quote") instead of the paid
  chip; no Business button, no revenue card.
* Case file: Staff see a "Fee quote" card with the quote only. No payment
  status, paid field, Add payment, Square / PandaDoc panel or receipts. The
  services and admission day stay.
* Business dashboard: never opens for Staff.
* Payments are read from `case_payments` (paged). When the server has no
  `case_payments` yet (`42P01` / `PGRST205`) the `cases` columns are used as
  before.

## Older builds (1.5.0, 1.6.0)

Nothing they call was dropped, renamed or changed in signature or shape.

* Workspaces with no Staff: unchanged.
* Workspaces with Staff, on an older build:
  * Everyone, the owner included, sees paid 0 and no payment entries from
    the mirror until they update to 1.7. Owner and admins can still record
    payments ("Record another payment" adds to the total); the confirmed
    total the RPC returns is the real one.
  * Owner and admins cannot change the Paid field or pick a payment status
    there: the server refuses with "Update ReferralFit to change payments. This version of the app cannot change payments in a practice with Staff." The change is rolled back. Quotes
    still work.
  * Staff: recording a payment or editing Paid is refused with a plain
    message; editing the quote works. The Business dashboard shows no
    revenue; the Square / PandaDoc panel shows nothing.
* Admins on an older build show as "Member" and have no invite button
  there (the server would allow it).

## Deploy order

1. Merge: the migration applies (CI). It backfills `case_payments` from the
   cases columns, then blanks the mirror in every workspace with Staff.
2. Web app and the 1.7 build after it. The 1.7 app also works against a
   server without the migration (it falls back to the cases columns and
   hides the per-person switch), but role changes and the per-person view
   need the migration.

## Decisions

* Matt 2026-12-08: admins can edit the profile (practice name, directory
  profile, intake link, lead response target).

## Open questions for Matt

* (Answered 2026-12-08: admins get the directory profile, practice name,
  intake link and lead response target.)
* Square and PandaDoc records are hidden from Staff entirely, including
  "contract sent / signed" status. Should Staff see contract status without
  amounts?
* The per-person metrics above are a first set. Change them before turning
  the view on for a real practice if they do not match how you run cases.

## Audit round 2 (2026-12-08): app side

- **Admins edit the practice (Matt, 2026-12-08).** Owner or admin
  (`canEditPractice`, src/lib/roles.ts) can rename the practice, make a new
  intake link, set the first-call target and edit the Directory profile.
  Billing, transferring ownership, deleting the practice and the logo stay
  owner-only; Staff is unchanged. The server side is 20261208180000. On an
  older server an admin's save is refused: the rename and target saves read
  back the row and show "Not saved. Only the practice owner can change this
  right now." when nothing changed; the intake link and profile show the
  server's message.
- **Role change (G-2).** A role change waits for any running refresh and
  then reads again (`ownRoleSerialRef`), so a refresh that read members
  before the change can't put money screens back.
- **Offline list (G-3).** The cached case list goes through
  `caseWithoutMoney` when the role can't see money (`casesForRole`), at
  launch and on refresh.
