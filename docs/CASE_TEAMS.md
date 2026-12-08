# Shared case teams

**Status: built 2026-12-08 on branch `feat/1.7-caseteam` (on top of
`feat/build-1.7`: practice roles and releases). Not merged, not deployed,
not in a build yet. Not tried on a device.**

Several ReferralFit practices, each in its own practice workspace (an
interventionist, a family coach, a therapist), work one family together.
The case stays owned by its **home practice**. The home practice invites
other practices onto the **case team**. The team shares a display title,
the list of practices and people, and a thread of posts. **It shares only
while the client's release covers it.**

- Migration: `supabase/migrations/20261208130000_case_teams.sql` (after
  `20261208120000_case_releases.sql`)
- pgTAP: `supabase/tests/case_teams_test.sql` (88 tests; cross-practice
  isolation is the heart of it)
- Node test: `scripts/case-team-test.mjs` (in `npm test`)
- App:
  - `src/lib/case-team-rules.ts`: plain logic, no imports except the
    release rules
  - `src/lib/case-team.ts`: RPC calls, plus one shared load per case
  - `src/app/sheets/CaseTeamSection.tsx`: the home practice's card, and the
    team posts in its timeline
  - `src/app/sheets/SharedCaseSheet.tsx`: the team practice's view and the
    "Shared with me" list

## The release decides everything

A practice is covered when a release on the case meets all of these:

- signed by the client
- in force: not revoked, signed on or before today, and not past its
  expiry date
- names that practice, either through its claimed Directory listing, a
  partner linked to that listing, or the practice workspace itself

This is exactly the rule of `case_release_active` in `docs/RELEASES.md`.

The rule now lives in internal helpers that the gate and every team RPC
share. There is one rule, not two copies:

- `case_releases_in_force(case, org, listing)`
- `case_release_scope_ok(release, scope)`
- `case_release_covers(case, org, listing, scope)`

`case_release_active` was rewritten on top of them. Its signature, callers
and answers are unchanged, and the releases pgTAP still passes unchanged.

Every read is checked at the moment it happens. Nothing is copied or
cached on the server, so revoking or expiring a release cuts access on the
next request. There is no cleanup job.

## The home practice (the case file)

A **Case team** card under Releases. It is not shown for a sample case, on
a server without the migration, or offline (it says it could not load; tap
to retry).

**The name the team sees.**
- Defaults to the client's first name and last initial ("Jordan K."), from
  the client's contact.
- The home practice can change it (1 to 80 characters). The full internal
  case title is shared only if someone types it in.
- It is required with the first invite.

**The team.**
- Each practice is listed with a chip: Invited, On the team, Paused (on
  the team but no release in force), Declined, Removed or Left.
- Each one shows its release state: "Client release through Mar 5, 2027.
  They may read and post: Attendance, Progress." or "No client release in
  force for this practice: they see nothing until there is one."
- There is **Remove** for a practice on the team, and **Cancel invitation**
  for an invited one.

**Invite a practice.**
- Lists only the practices that a release in force names (from
  `case_team_candidates`), with the kinds of update each one covers.
- When there are none: "Only practices on ReferralFit that a release
  signed by the client names can join. Add the release under Releases
  first, to the practice's Directory listing."

**Post to the team.** The home practice may post in any scope. See
"Decisions" below.

**The timeline.**
- Team posts are merged into the case timeline, marked with the other
  practice's name: "From Cedar Counseling · Progress".
- The home practice's own posts show there too, marked "To the case team ·
  Attendance".
- They are merged in the app and are not stored as `case_events`. They show
  online only.

These are written to the case timeline as `system` events:
- "Invited X to the case team"
- "Cancelled the case team invitation to X"
- "Removed from the case team: X"

Any member of the home practice can invite, rename, remove and post. That
includes Staff.

## A team practice

**Shared with me.** A section on the Cases screen, shown only when there is
something in it. Each row shows the shared title, "From <home practice>",
and one of: "Invited to the case team", "last post 2h ago", or "Access
paused: no release in force."

**The shared case sheet** has three states:

- **Invited:**
  - Shows the title, "From X", the release line, and the kinds of update
    covered.
  - The owner or an admin sees **Join the case team** and **Decline**.
  - Staff see "X invited your practice. Your practice's owner or an admin
    can accept."
  - No posts are shown before the practice joins.
- **On the team:**
  - The title, the home practice, the release line ("Shared under the
    client's release, through Mar 5, 2027."), and what the practice may
    read and post.
  - The team: each practice, with "(home practice)" or "(your practice)",
    and "Posted: Ana R., Ben T." for the people who posted.
  - A post composer offering only the scopes the practice's release covers.
  - The posts it may read.
  - Owners and admins also see **Leave this case team**.
- **Paused** (on the team, but no release in force covers it):
  - Shows only "From X" and "Access paused: no release in force." No title,
    no team, no posts.
  - Owners and admins also see Leave.

**Never shared with a team practice:**
- payments, quotes, or money of any kind
- family contacts or their details
- documents
- the home practice's own timeline
- assessments
- the list of releases
- the case's real title

The only release information shared is the one line covered, and until
when.

## The thread

- **Who can post.** Any member of the home practice, or of a practice that
  is on the team. Staff included.
- **Scope.** Every post carries one release scope: attendance, progress,
  assessment, treatment_plan, discharge or other ("other" counts only when
  the release's "Other" text is filled in).
- **Who reads a post.**
  - The home practice always reads every post on its own case.
  - A team practice reads a post only while it is on the team (active) and
    a release in force covers that post's scope. This is checked in
    `list_case_team_posts` at read time.
  - A team practice reads only the home practice's posts and its own, never
    another team practice's (audit round 2, T-2; see Decisions). The same
    rule applies to the last-post line in `list_shared_cases`.
  - Narrowing a release hides the posts in the dropped scopes. Re-granting
    shows them again.
- **What a team practice may post.** Only in a scope its release covers.
  - Otherwise it gets 42501 with hint `scope`.
  - Without any release in force: "Access paused: no release in force",
    hint `paused`.
- **Edits.**
  - The author can edit their own post for 15 minutes, as long as they are
    still in that practice and still covered.
  - After that: "A post can be edited for 15 minutes. Post a correction
    instead." (hint `edit_window`).
  - A trigger, `case_team_posts_guard`, enforces the window for every role,
    including the service role.
  - The only other changes it allows are the database's own: a workspace
    move, and a deleted author or practice set to null.
- **No deletes.** A post is never deleted. The same trigger refuses a
  direct DELETE for every role. Posts go only with their case, through the
  FK cascade (`pg_trigger_depth() > 1`).
- **Retries.** The client makes the post id, so a retry does not post
  twice.
- **Saved with each post.** The author's name and practice name, so a post
  still reads right after someone leaves.

## Who can do what

| Action | Who |
| --- | --- |
| See candidates, invite, rename, remove, cancel an invitation | Any member of the home practice |
| Accept or decline an invitation | The invited practice's owner or admin |
| Leave the team | The team practice's owner or admin |
| Read and post | Every member of the home practice, and every member of an active team practice that is covered |
| Edit a post | Its author, within 15 minutes |

**A member who leaves their workspace** loses access at once:
- `current_org_id()` no longer resolves to that workspace.
- They no longer get pushes.
- Their old posts stay, with their name.

**A team workspace that is deleted** drops off the team (ON DELETE
CASCADE). Its posts keep the author and practice names, and the practice
link is set to null.

**Moving the case.** When the home practice joins another workspace, its
team rows follow the case through the `(case_id, org_id)` FK, with ON
UPDATE CASCADE. That is the same pattern as `case_releases`.

## Tables

There are no client grants on any of these tables. RLS is on with no
policies. Every read and write goes through the RPCs.

| Table | What |
| --- | --- |
| `case_teams` | One row per shared case: `share_title`, and who set it and when. |
| `case_team_practices` | One row per invited practice: `team_org_id`, `status` (invited, active, declined, removed, left), who invited, who answered, who ended it, and when. UNIQUE(case_id, team_org_id). Re-inviting reuses the row. |
| `case_team_posts` | The thread: `scope`, `body` (1 to 4000 characters), `author_id`, `author_name`, `author_org_id`, `author_org_name`, `from_home`, `created_at`, `edited_at`. |

## RPCs

All of these are SECURITY DEFINER with search_path pinned, and executable
only by `authenticated`.

| RPC | Who | Returns or does |
| --- | --- | --- |
| `case_team_candidates(p_case_id)` | home | `(org_id, name, release_until, scopes, status)`: the practices a release in force names. Returns nothing for anyone else. |
| `invite_case_team_practice(p_case_id, p_team_org_id, p_share_title DEFAULT NULL)` | home | `'invited'`, or the current status. Refuses: sample cases (22023), the caller's own practice, practices not on ReferralFit, and practices no release covers (42501, hint `no_release`). The title is required the first time. Re-invites a declined, removed or left practice. |
| `set_case_share_title(p_case_id, p_share_title)` | home | Saves the title the team sees. |
| `remove_case_team_practice(p_case_id, p_team_org_id)` | home | Status becomes `removed`. |
| `respond_case_team_invite(p_case_id, p_accept)` | team owner or admin | `'active'` or `'declined'`. Staff get 42501 "Only the owner or an admin can answer a case team invitation". |
| `leave_case_team(p_case_id)` | team owner or admin | Status becomes `left`. |
| `list_shared_cases()` | anyone | One row per case shared with the caller's practice, invited or active: `(case_id, status, home_name, access, share_title, release_until, invited_at, last_post_at)`. Without access, the title, dates and activity are null. |
| `get_case_team(p_case_id)` | home or team | jsonb. For the home practice: `{role:'home', share_title, team:[{org_id, name, status, invited_at, responded_at, ended_at, release_in_force, release_until, scopes}]}`. For a team practice: `{role:'team', status, home_name, paused, share_title, release_until, scopes, team:[{org_id, name, is_home, is_me}]}`. When paused, only `role, status, home_name, paused`. For anyone else: P0002. |
| `list_case_team_posts(p_case_id)` | home or team | `(id, scope, body, created_at, edited_at, author_name, author_org_name, from_home, own_practice, mine, can_edit)`, filtered per scope as above. The latest 500. |
| `post_case_team_message(p_post_id, p_case_id, p_scope, p_body)` | home or team | timestamptz. Idempotent on the id. Sends the push. |
| `edit_case_team_post(p_post_id, p_body)` | author | timestamptz. |

Internal helpers have no client grants:
- `case_releases_in_force`, `case_release_scope_ok`,
  `case_release_scope_valid`, `case_release_covers`
- `case_team_release_until`, `case_team_release_scopes`
- `case_team_org_label`: the claimed listing's name, else the workspace
  name, else "A practice"
- `case_team_standing(case)`: 'home', 'invited', 'active' or null
- `case_team_notify`

## Push

A new post notifies the people who can read it, never the author:
- every member of the home practice, when a team practice posted
- every member of each other active team practice that is covered for the
  post's scope, only when the home practice posted (a team practice's post
  goes to the home practice only, audit round 2 T-2)

How it is built:
- It goes through `notify_enqueue` and `notification_outbox`, unchanged
  apart from a new kind, `case_team_post`.
- The push text is generic: "Case team update" / "There is a new post on a
  shared case. Open ReferralFit to read it."
- The data is `{case_id}` only, so several posts fold into one push.
- New preference `notification_preferences.case_team_post`, on by default.
  In Settings it is labelled "A case team post".
- The app writes it only when the column exists (like `placement_response`
  and `bed_opened`).

Tapping the push:
- opens the case file when the case is the practice's own
- otherwise opens the shared case sheet on the Cases tab
- falls back to home when the payload is not a case id

## Old builds (1.5.0, 1.6.0)

- No table, column, RPC or return shape they use changes.
- The new tables are invisible to them.
- `case_release_active` answers exactly as before.
- The new preference column has a default, so their preference upsert
  still works (tested).
- A post still sends them a push, because the preference defaults to on.
  The text is generic. Tapping it on an old build opens the app at home
  (unknown kind).
- They cannot turn this push off. Only new builds show the switch.
- On an old build, the home practice simply does not see team posts in its
  timeline. Its data is unaffected.

## Decisions (please confirm, Matt)

1. **Leaving is for the owner or an admin**, the same as accepting. Staff
   at a team practice can read and post but cannot take the practice off a
   case.
2. **The home practice can post in any scope.** It owns the case, so the
   scope labels its post for the team. Each team practice still reads only
   the scopes its own release covers.
3. **A paused team view hides even the title.** The paused view shows only
   the home practice's name and "Access paused".
4. **Team-side answers** (accepted, declined, left) are not written to the
   home timeline. They show on the Case team card with their dates. A
   `case_events` row belongs to the case's own workspace and author, and a
   row authored by another practice's member would be mis-scoped.
5. **Home posts are not copied into `case_events`.** The timeline merges
   them in the app (online), so there is one copy of each post.
6. **The push is on by default**, and old builds cannot turn it off.
7. **A release signed only by a family member does not open sharing.** This
   follows the gate: client-signed only.
8. **Team practices do not read each other's posts** (audit round 2, T-2;
   safe default, please confirm). The home practice's release lets the home
   practice share with a team practice. A post written by team practice T is
   T's own disclosure; under 42 CFR Part 2 it would need the client's
   consent for T to share with U. So a team practice reads the home
   practice's posts and its own, and a team post notifies the home practice
   only. The home practice still reads every post. If Matt wants team
   practices to read each other, each team practice would need its own
   release naming the others.
9. Matt 2026-12-08: a release follows its listing to the practice that owns
   it now (T-7). When a claimed listing changes hands, an active team
   practice entry and its release scope go with the listing to the new
   owner; the old practice stops being covered (see docs/RELEASES.md, the
   gate, rule 3).

## Deploy order

1. Merge with `20261208100000_practice_roles` and
   `20261208120000_case_releases` (already on `feat/build-1.7`). CI applies
   the migration on merge to main.
2. The web app and the next iPhone build carry the UI. No Edge Function
   change, no portal change, no secrets.
3. **Merge risk:** the migration redefines `notify_enqueue`,
   `notification_copy` and the `notification_outbox` kind check. Any other
   1.7 branch that also redefines them must merge the branches of both
   (the later migration wins).

Verify after deploy (read-only):

```sql
select count(*) from pg_proc where proname in
  ('get_case_team','list_case_team_posts','post_case_team_message','list_shared_cases','invite_case_team_practice');  -- 5
select relrowsecurity from pg_class where relname in ('case_teams','case_team_practices','case_team_posts');        -- t, t, t
select column_default from information_schema.columns
 where table_name = 'notification_preferences' and column_name = 'case_team_post';                                 -- true
```

## Not done yet

- Not tried on a device or in the web app against a real server. Tested
  only by pgTAP, the node tests and typecheck.
- No offline copy: shared cases and team posts show online only.
- No read receipts or unread counts on shared cases.

## Audit round 2 (2026-12-08): app side

- **Retry (T-3).** A post keeps one id per draft (`postAttemptFor`,
  src/lib/case-team-rules.ts) until it succeeds or the text changes, so a
  retry after a timeout returns the same row instead of posting twice.
- **Push on a cold start (T-6).** A post push for a case not yet in the list
  refreshes, checks again, then asks `get_case_team`: for the home practice
  it opens the case file; otherwise the shared sheet. If the sheet still
  opens for the home practice it says "This is your practice's own case.
  Open it from Cases to see its file and the team's posts."
- T-2 (which posts a team practice sees), T-7 and T-8 are for Matt / the
  server, not the app.

## Audit round 3 (2026-12-08): app side

- **Who a team practice posts to (A-2, Matt's T-2).** A team practice sees
  only the home practice's posts and its own, and its post notifies only the
  home practice, so the shared sheet says "Post to <home practice>" with the
  hint "Other practices on this team don't see your posts." The home
  practice's case file is unchanged ("Post to the team").
- **Shared with me (C-2)** reads again after each refresh from the server
  (pull to refresh, a push tap, the app back in front), not only when a
  shared case closes.
