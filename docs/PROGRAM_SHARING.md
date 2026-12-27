# Sharing a submitted assessment

Local implementation for review. Before handling real cases, have privacy counsel review the wording, who can sign, permitted recipients, release requirements, retention and any notices needed under applicable state and federal law, including 42 CFR Part 2. Verify the exact practice name displayed to families. Test with fictional cases in an isolated environment.

## Family experience

The required signature submits answers and any card images to the practice. The family can leave the separate program checkbox unchecked and still submit. No program receives information on submission. The program wording begins as follows when the practice is named Freedom Interventions, LLC.

> I authorize Freedom Interventions, LLC to share the information I submitted about [client name] with treatment programs selected by Freedom Interventions, LLC only to evaluate clinical appropriateness and verify insurance benefits.

The full wording lists data categories, withdrawal instructions, the 90-day limit and additional disclosures. The server checks the signed wording, stores the decision and ties it to the practice, signature and submitted answers. Families can print a copy immediately. Older submissions have no program permission. The checkbox grants no permission for AI or FamilyBridge.

## Professional workflow

1. Review the submitted assessment and identify potential programs. Verify the signer's authority and the applicable release requirements.
2. Under **Releases**, record a current, client-signed release covering the assessment. Use a named directory program or linked partner. Choose **Selected treatment programs** only if the actual signed release and applicable rules allow that class and the stated purposes. Class choices come from the practice's linked network. The app records a release obtained separately. It does not obtain or authenticate the client's signature. Check any expiration event manually and revoke the release if the event has occurred.
3. Open **Share assessment with a treatment program** in the submitted assessment. Select one eligible program and the purpose the release permits. Check the preview and the recorded release before confirming. Under Program sharing, select the authorized purpose from the signed record. Older records and free text alone do not authorize delivery. Both purposes allows narrower disclosures. Review any event-based expiration before sending.
4. Use the narrowest suitable option. Insurance verification requires the individual’s full legal name and valid date of birth. Both are shared even for insurance-only requests, along with age and any typed carrier, policy, group, phone and Medicaid fields. Missing identifiers block insurance and combined requests. Families can still submit and professionals can still select clinical evaluation. Clinical includes identifiers, history and clinical and family responses. Both combines the two. The contact section, separate participant list, treatment budget, card images and AI output are excluded. Written answers can identify relatives or mention insurance and other sensitive information. If the preview contains excess information, cancel. There is no per-answer redaction in this flow.
5. Review history for the recipient, scope, access period and opens. Stop one delivery or record withdrawal of the family's permission for the whole assessment. Revocation blocks new reads. It cannot recall information already displayed or copied.

## Recipient access

A program needs an active listing and an authorized Director or Admissions user. Open **Shared assessments → Open inbox** in the signed-in portal. There is no email delivery, public link or direct payer inquiry. Access lasts at most seven days, capped by family permission and the recorded release date. Each open checks eligibility and records the viewer and time. The portal hides the detail after one minute or when the tab is hidden.

## Local verification

The ReferralFit changes depend on the existing case release, program staff and discharge migrations, followed by `20261227140000_program_consent.sql`. The versioned submit function and portal must be tested together. No hosted changes are required for the local tests.

Run `npm run quality` and the portal build. With `@electric-sql/pglite` 0.6.4 available to Node, run `node scripts/program-sharing-test.cjs` from the repository root. This fixture uses the submission function and candidate migration with simulated upstream identities and services. Also test real role policies, migrations, concurrent sessions and portal sign-in in an isolated Supabase environment before release.

## Program responses

Admissions and Director staff open Shared assessments and select a delivery. A clinical request accepts a decision and availability. A benefits request accepts network status and an optional estimated total patient cost in USD. A combined request covers both. A request for more information must describe the missing item. Reply revisions are retained. A stale submission requires reopening the assessment.

Use Compare program replies in the case's Next step card to see current deliveries for the latest returned assessment. A newer request supersedes older results for the same program and purpose. Each result has its own date. A program estimate never marks a separate insurance verification complete. Review referral opens an unsaved outbound referral. No acceptance, placement or reservation is recorded automatically.

Apply 20261227170000_program_replies.sql before switching clients. Review existing releases and re-share as needed. Test with synthetic cases and the program-sharing-test.cjs fixture before enabling access.
