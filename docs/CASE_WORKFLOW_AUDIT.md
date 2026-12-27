# ReferralFit case workflow audit

December 27, 2026 · [Reviewed revision d255222](https://github.com/MattBrown0406/referralfit/commit/d255222640e4f0d11581eac837f3aaae26b2ab96)

**Local retest on December 27 — All nine original issues passed targeted regression checks. Deployment remains on hold.** The original findings below describe the reviewed revision before the fixes.

## Retest results

| Finding | Verified change |
| --- | --- |
| RF1 | The main shortcut requests the full latest assessment. A replacement assessment or a case switch stops the original action. Unsaved criteria prompt a choice. |
| RF2 and RF3 | A Placed referral with unknown admission stays at the admission check. Both outcomes use the existing record function with or without a reminder. |
| RF4 and RF7 | The card distinguishes unanswered, expired, canceled and answered requests. Aftercare follow-up stays available when the intake read fails. |
| RF5 and RF6 | Previous programs no longer automatically imply a relapse preference. The last substance survives the long-list fixture. Oversize submissions are blocked visibly. |
| RF8 and RF9 | New confirmations are scoped to the plan revision. Late answers remain historical. Two attempts with different IDs for the same open verification produce one reminder, one request and one event. |

The local candidate passed ReferralFit quality checks, all 37 AI function tests, and the manual transfer simulation with distinct project identifiers. FamilyBridge passed type checking and 2,307 tests, with 11 skipped. Both clients produced local web, iOS and Android bundles. These are bundler checks, without signing or app store distribution.

The transfer test uses both real handoff components with simulated React Native controls and both transfer functions with a local PostgreSQL database. It checks the no-key path, permission reset after changing topics, transfer code reuse, invalid inputs, draft retrieval, manual selection and clearing. Only selected topic identifiers, a code and a format version travel between projects. Staff still need to confirm the receiving family. The test ends at the editable task draft, before assignment.

**Before release** — Run the full database suite with the new migration and test with separate nonproduction Supabase projects and real mobile clients. The local tests use synthetic authentication, simulated requests and no paid model calls. No release was scheduled. See [case workflow notes](CASE_NEXT_STEPS.md) for upgrade implications.

## Original audit

The scope covered intake, matching, optional AI review, insurance, referrals and follow-up in standalone ReferralFit. Some findings come from existing tools that the new card opens. No application behavior, production data or deployment settings were changed by the audit.

## High priority

### RF1 · Find programs can skip the family's answers

Return an assessment with age 16, Aetna and an EMDR preference. Save a level of care on a case with no prior match, saved plan or insurer in the summary. Tap **Find programs** on the top card. The button passes only the case and level to the generic matcher. The form can start with any age group, cash pay and no EMDR preference. The assessment mapper produces Adolescent, Aetna and EMDR for the same answers.

**Workaround** — Choose **Review assessment and matches → See matches from these answers**. Verify the filters before sharing a shortlist.

**Acceptance test** — Both entry points should use the same returned answers after review. Preserve the selected level, explicit plan and manual edits. If full answers cannot load, explain that before using generic defaults.

Evidence — [Card action](../src/app/components/CaseNextActions.tsx#L81) · [Two matching paths](../src/app/model/match.ts#L877) · [Assessment button](../src/lib/FamilyAssessmentSheet.tsx#L508)

### RF8 · Old coverage appears confirmed after a plan change

Record an in-network answer for program A under Aetna. Replace the plan with Cigna on the same case. The top card still says in-network. The program row can still say “confirmed by VOB” even with unknown directory status for Cigna. Verification of benefits (VOB) currently follows the case and program without identifying which plan was verified.

**Acceptance test** — When the policy changes, retain past answers under the prior plan, show the current plan as unverified and allow a fresh request. An old request answered after the switch must stay with the old plan. Editing an unrelated note should preserve current verification.

Evidence — [Plan edit](../src/app/model/benefits.ts#L248) · [Confirmation logic](../src/lib/insurance.ts#L291) · [Program list](../src/app/sheets/VobRequestModal.tsx#L54) · [Top card](../src/app/components/CaseNextActions.tsx#L156)

### RF6 · AI review silently drops part of a long substance history

Enter 16 distinct structured substance rows, with fentanyl selected last. The review formatter joins the rows, then cuts the resulting line to 1,000 characters. In the fixture, fentanyl disappears from the preview and the facts prepared for AI. The underlying assessment remains intact. No live model was called.

**Acceptance test** — Split long lists into separately referenced facts. Check the last row survives in both preview and outgoing facts. If any limit is reached, disclose the omission and require review of the complete assessment. Continue excluding free text and personal identifiers.

Evidence — [Structured review formatter](../src/lib/assessment-review.ts#L15) · [Review validation](../supabase/functions/ai-assist/assessment_review.ts)

### RF5 · Two blank treatment rows add a “Chronic relapse” preference

Answer yes to prior treatment and add two empty program rows. The matching logic counts both objects as previous programs and adds “Chronic relapse” to the preferences that can influence ranking. This is a matching tag. The test did not establish a change in any particular program's rank.

**Acceptance test** — Ignore empty rows. Ask the professional to confirm this preference before using it. Two prior programs alone do not tell the app whether a relapse was reported.

Evidence — [Treatment history mapping](../src/lib/assessment-match.ts#L200) · [Family intake form](../portal/src/FamilyAssessment.tsx#L797)

### RF2 · A referral can skip the admission check

On an engaged case, manually record an outbound referral marked Placed with no admission answer. The case summary still says it is waiting for an answer. The top card recommends discharge planning.

**Acceptance test** — With admission unknown, show the admission check. A confirmed admission should advance to discharge planning. A declined admission should return to placement options. Test an explicitly placed case separately from a referral label.

Evidence — [Referral form](../src/app/model/caseReferrals.ts#L150) · [Card decision](../src/app/components/CaseNextActions.tsx#L64) · [Case summary](../src/lib/case-hub.ts#L190)

### RF3 · Confirm admission can lead to a notes-only screen

Open a pending outbound referral linked to a program match and a sent packet. Choose **Review referral** under **Confirm admission**. The referral editor only permits a note. The professional cannot record an admission answer there.

**Acceptance test** — Route to the existing admission action used by Today, retain the referral edit restrictions and verify that recording either outcome updates the card for the correct case.

Evidence — [Action](../src/app/components/CaseNextActions.tsx#L137) · [Referral restrictions](../src/lib/case-referrals.ts#L128) · [Today](../src/app/model/today.ts#L150)

## Medium priority

| ID | Reproduction and result | Acceptance test |
| --- | --- | --- |
| RF4 | Cancel a program request with one recipient and zero replies. The [card](../src/app/components/CaseNextActions.tsx#L62) suggests comparing responses because a [request exists](../src/lib/placement-requests.ts#L882). | Distinguish pending, canceled and expired requests. Offer comparison only when responses are available. |
| RF7 | Simulate a failed intake read on an aftercare case. The [intake error](../src/app/components/CaseNextActions.tsx#L94) replaces the scheduling and family contact shortcuts. The tools still exist elsewhere. | Show retry alongside the actions supported by the known case stage. |
| RF9 | Select a program labeled “VOB already open” in the [request form](../src/app/sheets/VobRequestModal.tsx#L54) and submit again. A new ID can duplicate the request, reminder and timeline entry. | Reuse an open request for the same case, policy and program. Handle concurrent submissions on the server. Allow a deliberate new verification after closure or policy change. |

For RF9 the [request function](../supabase/migrations/20261024120000_directory_membership_hardening.sql#L1107) created one request, one follow-up and one event when the same ID was replayed. Repeating the same case and partner with a fresh ID produced two of each. The test measured internal records only. It did not send or measure external messages.

## Original verification record

- The standard quality suite, including TypeScript, passed. All 36 AI function tests passed. [Pull request checks](https://github.com/MattBrown0406/referralfit/actions/runs/52153842685) passed before merge.
- Synthetic controls passed for initial intake, safety flags, benefits navigation and the simulated AI request flow, including missing key, quota and answer references.
- The targeted scripts below found eight component or logic failures and one database failure. The component checks now run in the regular quality suite. The isolated database scripts remain separate. Exit code 1 means an expected behavior failed. Exit code 2 indicates a harness error.
- The component harness uses real application logic with simulated rendering, callbacks and query results. RF1 combines a routing assertion with an independent assessment mapping check and source inspection. RF8 simulates replacing the saved plan. RF9 runs the repository's request function and table in disposable PostgreSQL with stub dependencies.
- No real client records, live AI calls, production writes or physical-device walkthroughs were used. These tests do not measure the frequency of issues in production, model accuracy or the reliability of a cross-app transfer.

### Replay locally from the repository root

With the repository dependencies installed, run the first script directly. The database and transfer scripts use a temporary dependency outside the project. The transfer test expects a sibling FamilyBridge checkout at revision 914c9f5c or compatible.

```sh
node scripts/audit-case-workflow.cjs
```

```sh
audit_dir="$(mktemp -d)"
npm install --prefix "$audit_dir" --no-save --ignore-scripts @electric-sql/pglite@0.6.4
NODE_PATH="$audit_dir/node_modules" node scripts/audit-open-vob.cjs
NODE_PATH="$audit_dir/node_modules" node scripts/audit-handoff.mjs
```
