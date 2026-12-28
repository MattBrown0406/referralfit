# Case intake, optional AI review and FamilyBridge

## Use ReferralFit on its own

Open an active, non-sample case. The **Next step** card appears under the case title. It suggests actions using existing records. Opening a case does not invite anyone, change case status, invoke AI or contact FamilyBridge.

| Case state | What appears at the top |
| --- | --- |
| New case | Send family assessment or rate level of care manually |
| Link outstanding | Progress, follow-up and link options, including failed delivery and expired links |
| Assessment returned | Clinical placement suggestions and insurance actions. Review any safety or medical flags first. |
| Rating saved | Find programs, review the assessment and track benefits requests |
| Match or program replies available | Review the shortlist or compare responses, then record a referral |
| Referral sent | Check admission or revisit options if declined |
| Placed or in aftercare | Schedule follow-up or contact the family |

An existing referral, admission or aftercare stage takes priority over intake. A newly returned assessment supersedes an older rating during matching. Benefits checks can run alongside clinical placement. The insurance actions open the existing plan and benefits verification tools. Coverage still needs confirmation from the program or payer. No automatic payer inquiry occurs.

The card checks the latest assessment on opening, on foregrounding, on Refresh and every 45 seconds while an invitation is pending in the foreground. Full answers load when you open the assessment. If the check fails, the card offers access to the assessment and Refresh. Existing case tools and scheduled follow-ups remain available.

### Matching and verification

**Find programs** opens the current submitted answers with the chosen level of care. If loading fails, the professional can retry or explicitly choose manual matching. When editing an existing match, review the changes before saving. Prior treatment count alone does not select a relapse preference.

**Record admission outcome** uses the same outcome screen as Today. A referral label alone cannot confirm arrival. An existing admission reminder closes with the outcome. Opening a manually entered referral with no reminder does not create a fictitious one.

Verification records are tied to the policy revision at request time. Changing carrier, plan name, member suffix or subscriber relationship creates a new revision. Existing historical and unversioned answers remain accessible in Benefits and are excluded from current status and estimates. Requests made before a plan was added remain separate. Review the saved plan amounts when replacing coverage. New requests reuse the open request for the same case, plan and partner, or the same typed program name. After an answer is recorded, a fresh request is possible.

## Review a returned assessment with AI

1. Configure an Anthropic key in Workspace and settings under AI drafts. Without a key the new AI option stays hidden.
2. Open **Clinical placement suggestions** or the returned assessment. Choose **Review assessment with AI**.
3. Preview the structured answers, confirm permission and run the review. The app excludes free text, demographics, contacts, card images and insurance fields. A written safety concern is represented by a flag only. The remaining data can still be sensitive. Each structured list entry is separately referenced. If the complete set exceeds the review limit, AI submission is disabled and manual review remains available.
4. Check each intervention preparation prompt and placement question against its cited answer and the complete assessment. The reference check confirms an answer exists. A professional must verify accuracy and make the final decision. The review cannot rate the case, assign a program, verify benefits or create tasks.
5. Discard the review or leave the assessment to clear it. A successful review increments the existing AI usage count. The new actions share the documentation quota. A failed request leaves manual tools available.

See [program sharing](PROGRAM_SHARING.md) for separate family permission, release verification and the program portal.

## Enable in stages

These are release dependencies for an approved release. Local builds and tests require no deployment.

1. The updated ReferralFit client uses the `20261227120000_policy_verification.sql` migration and updated `ai-assist` function. The program and progress features add `20261227140000_program_consent.sql`, `20261227150000_progress_connections.sql` and `20261227160000_provider_mailbox.sql` in that order. The verification email uses the existing server-only Resend configuration. Confirm the sender domain, `RESEND_API_KEY` and `EMAIL_FROM` before a hosted test. Standalone guidance and assessment review work independently of FamilyBridge. Apply the verification migration before updating clients. Older clients lack the policy filter, so include an upgrade plan for staff who use benefits tools.
2. For optional transfers, first apply FamilyBridge's `20270101000000_referralfit_starter.sql`, `20270101010000_plan_progress.sql` and `20270101020000_verified_provider.sql` migrations and deploy its `referralfit-starter` function. Use the same dedicated, randomly generated `STARTER_TRANSFER_SECRET` on both servers. Use at least 32 random bytes encoded as hex. Never use a project key or ship this secret to clients.
3. On the ReferralFit server only, set `FAMILYBRIDGE_STARTER_URL` to `https://<familybridge-project-ref>.supabase.co/functions/v1/referralfit-starter`. Deploy `family-starter` with the repository configuration. Build the FamilyBridge client. Missing server configuration disables transfers.
4. Test with fictional information in isolated environments before enabling real use. Confirm the organization has reviewed permissions, data handling and the AI provider arrangement. Removing the transfer secret stops new transfers. Clear outstanding codes or drafts in FamilyBridge.

## Connect your professional accounts

Use the same individual sign-in email for both apps. In the latest submitted assessment open **Open FamilyBridge handoff**. Use **Email me a verification code** and enter the eight digits in ReferralFit. No verification email is sent until you request it. The code expires after ten minutes or five incorrect attempts, whichever comes first. You can request a new code once per minute, up to three times per hour.

The first successful handoff or progress pairing links the accounts. FamilyBridge verifies a matching confirmed address, active staff membership, the organization's active Provider plan (including the existing three-day grace period) and the family's permission. The account link is one-to-one. Use **Unlink my ReferralFit account** in FamilyBridge Tasks to clear pending codes, drafts and progress connections for your account across all families. Previously assigned tasks are kept. A change of sign-in email requires the addresses to match again and the new ReferralFit address to be verified.

## Try a handoff

In FamilyBridge open an existing connected family's **Tasks → Open ReferralFit draft → Create transfer code**. In ReferralFit open the latest returned assessment and choose **Open FamilyBridge handoff**. Review the proposed topics. The optional AI draft sends only candidate topic IDs to Anthropic and returns a prioritized plan with professional coaching prompts. Manually choose the tasks in review order.

Select tasks, confirm the same family in both apps, paste the one-use code within ten minutes, confirm permission and send. The request contains the version, code, selected topic IDs, a pseudonymous professional identifier and a proof of the matching verified address. The receiving server checks the account link on each exchange. The code determines the destination. Do not share it outside this workflow.

Check for the draft in FamilyBridge before retrying an uncertain delivery. Choose a task, edit it, confirm the recipient and due date, then use the existing assignment control. No family is created automatically. Clinical answers and AI text stay out of the transfer.

## Optional progress

In FamilyBridge use **Check progress sharing** and confirm documented permission. In ReferralFit choose **Review FamilyBridge progress** and enter the separate ten-minute code. Verify the matching case and permission, then connect. Refresh on demand for up to 30 days. Counts include all tasks created by the approving professional for that family since permission was requested, including tasks unrelated to the draft. Only total, completed and overdue counts and timestamps return. Either app can disconnect. Stop sharing in FamilyBridge if a disconnect cannot be confirmed. No background polling occurs.

## Verification

With both repositories beside each other and `@electric-sql/pglite` 0.6.4 available, run `node scripts/audit-handoff.mjs` for a synthetic two-database test. Run `npm run quality` and `deno test --node-modules-dir=none supabase/functions/ai-assist`. Check new, waiting, returned and rated cases with and without a key. Confirm no AI calls until authorized, no automatic handoff, and no access to a prior user's review. Test an offline request and a rejected code. Confirm a repeated transfer cannot create another draft.

## Isolated Supabase test on December 27, 2026

Two temporary Supabase branches used synthetic users, real password sign-ins, HTTPS Edge Functions and database calls. Both branches were deleted after testing. Production was untouched. Both branches reported migration failures and lacked expected columns or tables. The test applied the required schema components directly, including selected statements from older migrations. Branch-only configuration read the shared transport credential from Vault through a service-only function and pinned the destination to the FamilyBridge preview. A clean migration replay, normal production secret injection and full device UI testing remain unverified.

- A fictional relative submitted a signed assessment. The receiving staff member retrieved the three selected topics. A second delivery with the same code failed. Unsigned requests, an unsubmitted assessment and another practice's access were denied.
- The optional connection returned three tasks, one completed and one overdue. After an update the counts showed two completed and none overdue. Removing the second professional through the owner's staff management operation disconnected progress, erased the ReferralFit connection on refresh and denied further access to the removed user.
- A program had no eligible destination until a fictional signed release was recorded. The admissions account saw exactly the insurance preview. Permission withdrawal ended access. Some denials returned generic 500 or 503 responses. Map these to clear access messages before release.
- The insurance-only request initially succeeded without a birth date. The subsequent local fix requires full legal name and a valid birth date on insurance and combined requests. The revised rules were verified locally with the program sharing tests after the branches were removed.

### Provider verification findings

An expired plan still allowed progress refresh in the original build. A preview change applied the existing FamilyBridge three-day grace policy through `org_plan_active`. The trial checked the staff organization in `family_starter` and `manage_rf_progress` while permitting clear and stop. It checked the link organization again in `receive_family_starter` and `exchange_rf_progress` while permitting disconnection. Codes still worked one day into renewal. Ten days after expiry, new codes and delivery were blocked and progress disconnected.

A different active professional could also use a code in the original preview. The follow-up local build adds both the plan check and the account link described above. The two-database regression test exercises the new migrations and handlers with simulated identities, network and email. Test the new flow with a real inbox in an approved test environment before deployment. Apply coordinated server and client updates. The migration discards outstanding unverified codes, drafts and progress grants. The previous message formats are rejected.

## Family invitations and treatment milestones

Open the latest completed assessment and choose **Open FamilyBridge handoff**. Verify the provider mailbox, get permission and select **Prepare FamilyBridge invitation**. Share the public practice link with the intended family. They can connect an existing family or create one in FamilyBridge. Skip this step for an already connected family. The invitation carries no assessment or case identifiers. No message is sent automatically.

For a connected family, **Treatment coordination** offers a task based on a current clinical acceptance, confirmed admission, discharge plan or aftercare. Refresh the stage following a change. Select it explicitly, review the wording and confirm the receiving family and permission. Use a one-use code from that family's Tasks. ReferralFit rechecks the milestone on send and refuses a stale selection. No program name, clinical notes, dates or coverage information travel with the task. Review task counts only after separate progress authorization.

## Candidate verification

On a disposable project, start with repository migrations in order. Run `scripts/connected-care-check.sql` after migrations and the corresponding FamilyBridge check on its test project. A successful migration ledger alone did not guarantee that the branch contained the directory functions, lead-capture fields or assessment tables. For the hosted exercise the missing original definitions were restored from repository SQL on the test projects. Do not replay the initial clean-slate migration on an existing production database.

With these repositories side by side, run `node scripts/audit-handoff.mjs` with the embedded Postgres dependency. This covers provider matching, invitation payloads, mismatched practices, stale milestones, task drafts, independent progress consent and revocation. The hosted run used a fictional assessment, password sign-ins, a local verification code and actual branch functions. It verified the unread notice, invitation, repeated connection, one-use task, aggregate counts and disconnect. An aftercare case status was set for that test. The separate discharge database test exercises the transition from admission through a program handoff.
