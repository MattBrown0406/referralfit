# Matching integrity: requirements hide, fit orders, counts never rank

Roadmap item "matching integrity" (Matt Brown, 2026-10-01). A family only
ever sees programs that meet every hard requirement, the order among those is
a plain fit score, and nothing about referral traffic or money between the
practice and a program can move a program up or down.

Nothing in this document is applied automatically. Matt applies the migration
by hand (see "Apply" below).

**Where matching lives in the app (2026-11-28):** Match is a screen opened
from a case file ("Find programs") or from Quick match on Home; it is no
longer a tab, and a match is always saved to a case. The ranking below is
unchanged. See `CASE_HUB.md`.

**The client label (2026-11-28):** a match started from a case is labelled
with initials from the case's title ("Marlow family — daughter Quinn, 27"
starts as "M.F."), never the title itself: the label is printed in both
copies of the packet. The practitioner can change it, the ranking never
reads it, and the packet composer warns when it still carries a name from
the case. See `CASE_HUB.md`, Rules.

## The rule

All of it lives in `src/lib/matching.ts` (pure functions, no React, no
Supabase) and runs in `scripts/matching-test.mjs` under `npm test`. The app's
match list, the Match Packet's "why this fits", and the placement record all
read the same `scoreProgram` result.

### Step 1: hard requirements (hide, never demote)

A program that fails any one of these is not shown. It is never shown lower.

| Requirement | How it is read |
| --- | --- |
| Level of care | The profile's level of care is one of the partner's types. `Any type` means any treatment program: a partner whose types are all individual professionals (`Interventionist`, `Therapist`: `isIndividualProfessional`) is not ranked under it, since its fee is not a monthly program cost. It ranks when its own type is chosen. |
| Population | Gender-restricted programs require a matching Men or Women selection. Any and Adolescent do not establish that eligibility. Adolescent searches also require teen services; a boys-only or girls-only teen program is found when the Men only or Women only need is added to the Adolescent search. Adult searches exclude teen-only programs. Population and therapy tags are compared without regard to case, hyphenation or extra spaces. Conflicting restrictions exclude the listing. |
| Exclusive specialty | A program listing only sex addiction as its specialty, or explicitly restricted to it, requires the Sex addiction need. A clinician can select it directly or use the corresponding structured assessment entry. Incidental mentions in free text do not qualify. A broader treatment program offering that service in addition to other specialties remains eligible. |
| A way to pay | Cash pay: monthly cost within the budget (no budget = any cost). A monthly cost of 0 (or blank, with no legacy range) is a cost never entered: unknown, not free, so it is not hidden (the budget cannot be checked either way); it scores neutral and sorts after known costs (step 2, step 3). Insurance: in-network, or out-of-network when the clinician allowed it, using the existing `insurance_networks` logic. |
| Location | Depends on the location preference (`stateIsSearchArea`). `No preference` and `Close to family`: the Match screen's SEARCH IN state is the one state searched. A program shows only when its own state (`knownPartnerState`) is that state. A `Nationwide` region no longer brings an out-of-state program in (Dec 2026: an Oregon sober living stays in the national directory but comes up only when Oregon is searched), and a partner with no state on file is hidden; the screen says how many (`noStateHiddenCount`, counted only when nothing else hides them) so the state gets added. `All states` (`ANY`) shows everything, no-state partners included, ranked as before. `Away from home`: the field reads FAMILY'S HOME STATE; all states are searched, nothing is hidden for where it is, and the location score (step 2) puts out-of-state programs first. |
| Must-have needs | Every need the clinician marked must-have is offered. `MAT` is must-have by default when selected (`MUST_HAVE_BY_DEFAULT`). The three population needs (`Men only`, `Women only`, `Adolescent`) are always requirements. |
| A bed (optional) | Only when the clinician turns on "Has a bed for" (Men / Women / Anyone; the client's population pre-selects it). A partner whose linked directory listing confirms 0 for that requirement within the last seven days is hidden. A partner with no linked listing, a count never set, or a count older than seven days is NOT hidden: it stays, and among equal fit it sorts below a confirmed open bed (a tie-break between the score and family cost; the score itself never moves). See `BED_AVAILABILITY.md`. |

The two reviewed residential listings for Begin Again Institute and Spirit Mountain Recovery have additional restrictions keyed by directory ID in `src/lib/matching.ts`. This protects previously downloaded records tagged only as Adults. Review these limits when admissions criteria change. The matcher does not infer restrictions from names or private notes.

What `src/data.ts` has: `therapyOptions` carries `Men only`, `Women only`,
`Adolescent` and `MAT`. There is no separate "Medication-assisted" entry, so
`MAT` is the only need that defaults to must-have.

### Search in: one state, or All states (Dec 2026)

- Default when Find programs opens a case: the state the case's title or
  summary names (`stateCodeInText`, src/data.ts: "Washington family" is a
  name, not WA), else All states. Away from home searches all states.
- Saved with the match like the other criteria, in `match_profiles.state`
  (`ANY` = All states). Older builds read the same value; they still let a
  `Nationwide` program through, which is their rule, not this one.
- One state only. Searching several states at once would need a server
  change: a `search_states text[]` column on `match_profiles` (with
  `save_match_with_case` carrying it), and the placement request payload
  built from it; `state` would stay the first state so older builds keep
  working.
- New hand-added partners are saved with no regions (no `Nationwide`
  default); editing keeps the regions on file. Imports default in the
  partner-import migration (server side).
- The Directory screen's own partner list has the same STATE filter
  (`partnerInSearchState`), All states by default.
- Ask programs picks from the list on screen, so it follows the search.

### Step 2: the fit score (0 to 100)

Four parts, each a named constant in `src/lib/matching.ts`:

| Part | Weight | Constant | How it is scored |
| --- | --- | --- | --- |
| Clinical fit | 50 | `WEIGHT_CLINICAL_FIT` | Share of the client's preferred (non-must-have) needs the program offers. No preferred needs = full points. Must-haves are requirements and are not re-counted here. |
| Cost to the family | 25 | `WEIGHT_FAMILY_COST` | In-network: full. Out-of-network: `OUT_OF_NETWORK_COST_SHARE` (0.5) of the points plus a "Verify benefits" flag on the card. Cash pay with a budget: `CASH_AT_BUDGET_COST_SHARE` (0.5) at exactly the budget, rising toward full the further under budget. Cash pay without a budget: `CASH_NO_BUDGET_COST_SHARE` (0.5); cost still breaks ties. Cash pay with no cost on file (`knownMonthlyCostForPartner` is null: 0 is how a blank cost is stored): `CASH_UNKNOWN_COST_SHARE` (0.5), no more than a program priced at exactly the budget, and the packet says the cost is not on file instead of "$0 — within budget". |
| Location preference | 10 | `WEIGHT_LOCATION` | New per-client field: `No preference` (full), `Close to family` (full when the program is in the client's state; out-of-state programs are not on this list), `Away from home` (the reverse, over programs in every state: home-state programs stay on the list with none). The only location data on both sides is the state, so same state versus different state is the distance proxy. With no client state the score is half. |
| Track record | 15 | `WEIGHT_TRACK_RECORD` | From `partner_scorecard`: family-experience average, completion rate (outcomes loop) and admit rate, each blended toward the prior with `TRACK_RECORD_PRIOR_CASES` (5) prior cases, then combined per `TRACK_RECORD_BLEND`: 60% family experience, 25% completion, 15% admit rate. A program with no decided cases scores exactly its prior (`priorTrackRecordScore`): the listing's network figures when disclosed, else the workspace average; half (7.5) only when nobody has data. It used to score a flat 7.5, so in a workspace with a good record a program whose only referral was a 1-star non-admit (9.3) outranked a never-used one. |

The parts sum to the total; the maximum is `MAX_SCORE` (100). Components are
rounded to one decimal.

About the track-record prior: with k = 5 and the network average as the
prior, one 5-star review cannot outrank twenty 4.6-star reviews as long as the
network itself averages under about 4.5 stars (the test uses a network near
4.1). If a whole network really averages above 4.5, a 4.6 program is merely
average there, and a single 5-star can edge it. Raise `TRACK_RECORD_PRIOR_CASES`
to make small samples count for less.

The outcomes loop (`docs/OUTCOMES.md`) adds two things here:

- **Completion joins the blend.** `completionRate` is completed placements
  over decided placements (admitted referrals whose "completed" answer is
  known either way). It is shrunk toward the prior with the same k, weighted
  by decided placements rather than decided cases, so a program with
  admissions but no completion answers yet sits exactly on the prior. The
  weights live in `TRACK_RECORD_BLEND` (experience 0.6, completion 0.25,
  admit rate 0.15); they sum to one, so the component can never exceed 15.
- **The network as the prior.** When the directory discloses network
  figures for a program's listing (five distinct referring workspaces; see
  `fetch_global_partner_stats`), those figures replace the workspace
  averages as that program's prior, signal by signal (`priorForCard`). A
  figure the directory withheld falls back to the workspace average. The
  prior counts as `TRACK_RECORD_PRIOR_CASES` cases, so it is the whole score
  at 0 local cases, half at 5 and a fifth at 20: the network stands in while
  local history is thin and fades as it grows. (It used to switch off at
  five local cases. Switching priors broke monotonicity: with a weak network
  record in a strong workspace, five 1-star non-admits scored above no
  history at all.) The figures ride along on `PartnerScorecard.network`,
  loaded best-effort with the snapshot; without the directory plan, or
  offline, ranking simply uses local history.
- **Evidence moves the score one way.** No history scores the prior; a
  record worse than the prior on every signal scores below it, and a better
  one above. `scripts/matching-test.mjs` checks this over random priors and
  records.

### Step 3: ties

1. Lower cost to the family wins: for cash pay the monthly cost, for insurance
   in-network before out-of-network. A cash cost not on file sorts after every
   known cost (`compareFamilyCost`), however high.
2. Remaining ties rotate in an order seeded by the match profile id
   (`rotationKey`, FNV-1a over profile id + partner id). The same family
   always sees the same order; the next family sees a different one.

No reciprocity anywhere. `rankPrograms` and `scoreProgram` never read
`inbound`, `outbound`, or `financialRelationship` for ordering;
`scripts/mutation-test.mjs` greps for that, and `scripts/matching-test.mjs`
permutes the counts over random fixtures and asserts the order is identical.

## The placement record

When a program is assigned from a match (either the "Assign & refer" form or
sending a packet), the app writes one `placement_decisions` row after the
assignment succeeds:

- `match_profile_id`, `case_id` (when linked), `referral_id`
- `candidates`: the top five shown, each with rank, total, the four
  components, and whether a disclosure applied
- `chosen_partner_id`, `chosen_rank` (one past the end when the pick was not
  on the list)
- `reason` (required when the rank is above 1): family preference, bed
  availability, clinical judgment, or other with a short note
- `weights`: the constants in force at the time

The table is org-scoped with RLS and append-only: the client can insert and
read, never update or delete. The reason prompt appears in both assign flows;
saving is blocked until a reason is chosen.

## The disclosure

`partners.financial_relationship` (none, consulting fee, marketing agreement,
speaking fee, shared ownership, other) plus an optional note, edited in the
partner form. It shows as a badge on match cards and partner cards, is written
into every family and partner packet automatically, and choosing such a
program in either assign flow asks for one more confirmation tap.

It never affects ranking (tested), it is private to the workspace, and it is
never published: `partner_never_published_fields()` names the two columns and
pgTAP asserts they overlap no synced, pushed, or profile field list and that
`global_partners` has no such column.

Packet wording (needs healthcare counsel review): "Disclosure: our practice
has a financial relationship with this program (consulting fee). It played no
part in this recommendation, which is based on fit alone. You are free to
choose any program."

## Language

Referral counts stay as data (`partner_balances`, `inbound`, `outbound`).
What families and clinicians read is neutral activity: "Last referral Aug 12
· 4 received · 2 sent". No "to return", "balanced", or "tie-breaker" copy
remains; stay-in-touch cadence reminders are unchanged.

## Migration `supabase/migrations/20261001130000_matching_integrity.sql`

Adds `partners.financial_relationship` / `financial_relationship_note` with
checks, `partner_never_published_fields()`, `match_profiles.must_have_therapies`
(nullable: NULL means saved before this change), `population`,
`location_preference` with checks, the `placement_decisions` table with its
org trigger, RLS (select + insert), grants and indexes, and a
`save_match_with_case` that carries the new columns. Deletes nothing.

Transit check (comment lines removed): 0 backslashes, 0 non-ASCII characters,
29 statements, longest 2,527 characters.

### Apply

1. Paste the migration into the SQL editor and run it.
2. Record it:

```sql
INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261001130000', 'matching_integrity');
```

3. Verify:

```sql
SELECT column_name, column_default FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'partners' AND column_name LIKE 'financial%';

SELECT count(*) AS never_published_columns_in_directory FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'global_partners'
   AND column_name = ANY (public.partner_never_published_fields());

SELECT polname, polcmd FROM pg_policy WHERE polrelid = 'public.placement_decisions'::regclass ORDER BY polname;
```

Expected: two `financial_` columns (defaults `'none'` and `''`), a count of
`0`, and two policies (`r` for read, `a` for insert).

## How the state is guessed from a case (stateCodeInText, audit round 4, 2026-12-08)

`stateCodeInText` (src/data.ts) guesses the state a case's title or summary
names. It sets Find programs' SEARCH IN default and the insurance plan state
on Benefits and the family assessment (CaseBenefitsModal,
FamilyAssessmentModal; the state stays pickable in all three). Rounds 2 and 3
patched it rule by rule and each patch made new wrong guesses, so round 4
rewrote it **precision first**: a miss returns `ANY` and only widens the
search (All states, the member can pick one); a wrong state hides the
programs the family needs. When in doubt it returns `ANY`.

What counts:

- **D.C.**: "Washington D.C.", "Washington, DC", "D.C." are DC, never WA.
- **A two-letter code (capitals) after a city and a comma**: "Portland, OR",
  "Family in Kansas City, MO", "Lindqvist family, OR". The city is one to
  three capitalized words ("Salt Lake City", "St. Louis", "Winston-Salem"),
  or "<Name> family". Neither the city's words nor the word right before it
  may be on the NOT_A_CITY list: clinical words (Prior, Previous, Failed,
  Head, Chest, Hx, Dx, Detox, diagnoses...), insurance and ID words (Group,
  Subscriber, Policy, Plan, Member, Photo, Valid, Medicaid...), titles and
  family members (Dr, Mom, Dad, Grandma, Mother, Patient, Son...), and verbs
  like Through, Uses, Attends. Four or more capitalized words are a name or
  a title, not a city.
- **A city then a code before a ZIP code of that state**, with or without
  the comma: "Eugene OR 97401", "Baltimore, MD 21201". The ZIP code must be
  one of the state's (first three digits, `ZIP_PREFIXES`), so "Group ID
  48213" and "Subscriber ID 55512" are not Idaho.
- **Ambiguous codes** (TX treatment, NC no contact, SD, ND, NH, VA Veterans
  Affairs, MI, CT scan, GA Gamblers Anonymous, LA Los Angeles, ID card, OR,
  IN, ME, HI, OK, DE, CO, MD, MA, MS, PA, AL, OH, SC, CA, NE, DC) count only
  in the two forms above, and only when the phrase ends there (the end, a
  punctuation mark, a ZIP code or a capitalized word): "Portland, OR for
  surgery", "DC'd", "AL-Anon" are not places.
- **Credential-like codes** (MD MA MS PA DE CO OK ND) also need the ZIP
  code, or "in", "from" or "near" before the city: "Family in Denver, CO" is
  CO; "Jane Roe, MD", "Dr. Lee, ND", "Denver, CO" are ANY.
- **LA and ID** after a comma also need a known city of the state (New
  Orleans, Baton Rouge...; Boise, Meridian, Pocatello...) or the ZIP code
  ("in"/"from"/"near" also does for ID): "Echo Park, LA" and "Kim family,
  LA" are Los Angeles, and "Bring Medication List, ID, Insurance Card" is a
  card.
- **Plain codes** (AZ, FL, NY, WA, ...) also count right after "in", "from"
  or "near", or after "in Miami" with no comma: "Moved from NY", "from Miami
  FL". Ambiguous codes never do: "Lives in LA", "Was in OR for surgery".
- **State names** count after "in", "from" or "near", after "to" ("Moved to
  Oregon"), or after a city and a comma ("Spokane, Washington"). Never alone
  ("Florida", "Mother: Georgia"), never before "City" or "County" ("in Kansas
  City" is not Kansas, "Washington County, OR" is OR; "New York City" is
  NY), never "Georgia's". Names that are also first names or start other
  names (Virginia, West Virginia, Georgia, the Carolinas and Dakotas,
  Montana, Indiana, Florida, Nevada, Washington, Arizona, Tennessee,
  Alabama, Delaware) never count after "to" ("Spoke to Virginia"), after
  "heard / call / text / email ... from" ("Heard from Georgia"), or before a
  capitalized word ("Washington Heights", "Virginia Lopez"); "Washington
  state" is WA.
- The first state named wins; at the same spot the longer name ("West
  Virginia"). A credential never counts, so a later place wins: "Dr. Lee, MD
  (Portland, OR)" is OR, "Reyes family Prior TX at Hazelden. Family in
  Portland, Oregon" is OR.

Deliberate misses (were hits before round 4, now `ANY`): a city and an
ambiguous code with no comma or ZIP ("Boise ID", "(Boise ID)", "Idaho Falls
ID", "Portland OR", "Kim - Portland OR", "Kim - Austin TX"), a plain code
after a city with no comma and no "in/from/near" ("Seattle WA", "Salt Lake
City UT"), and "Moved from TX last year" (TX alone is also treatment).

Tests: scripts/case-hub-test.mjs holds every string from the round 2, 3 and
4 findings with its expected result, plus the traps found while rewriting.

Partner states typed as names or territories ("Oregon", "Puerto Rico") are
saved as codes (`partnerStateToSave`, reusing partner-import's `stateCode`).
`knownPartnerState` reads names too. The match screen says "no state we
recognise" for anything else.
