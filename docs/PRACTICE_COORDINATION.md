# Practice coordination

The signed-in web app and iPhone app use the same records and screens. These tools require a connection.

## Case readiness

Open **Today → Practice management → Case readiness**. Review Open, Overdue or Reviewed. A team can switch between personal and practice queues. Each item defaults to the case assignee or practice owner. **Review item** changes the responsible member and deadline. Correct the source record in **Open case**. For a temporary exception, enter a reason and a review date up to one year ahead. The item returns then if still outstanding. The review is recorded on the timeline.

The queue checks active, real cases. It covers service agreements, releases for outbound referrals and upcoming expirations, unacknowledged referral handoffs, unknown admissions, overdue family tasks, discharge and aftercare, and due goals and check-ins on enabled plans. Pausing a plan suppresses its checks. Use Refresh after a colleague makes a change. The app recognizes common document labels such as “Signed service agreement” and “Discharge plan”. Verify the actual documents, signatures, scopes, event conditions and dates. Reviews do not authorize disclosure or mark the underlying work done.

## Conference results

Open a conference agenda and select **View results**. Link partners when planning meetings. Mark **New relationship** when appropriate and mark meetings attended. Meetings count distinct linked partners or, for unlinked meetings, distinct typed titles. Expenses logged here are included once in Business on their payment dates. Enter each expense in one place only.

The 3, 6 and 12 month views start with the first attended meeting for each linked partner and end at the selected number of months after the event, capped at today. They count unique cases referred into the practice in that interval. First consults and first engagements or interventions must fall on or after the referral date and inside the window. A case may be associated with more than one conference. These figures never affect referral ranking.

## Documentation

Choose **Draft documents** on a case or on a matched, confirmed case note in Day review. When the evidence matches just one Plaud or Fieldy recording, that recording pre-fills the editable excerpt. Otherwise a verified quote can be used. Check the excerpt for unrelated conversations and confirm permission before sending it to Anthropic with your own key. Each request uses one excerpt of 15–24,000 characters. The model can omit unsupported drafts. Exact excerpts and a check for new numbers help with verification, but a professional must check the wording and interpretation.

Edit, discard or approve each note independently. Approval saves the displayed text in the practice case timeline. It does not message a family or partner, mark recordings reviewed, change goals or create tasks. Day review retains its own approval process. Avoid approving the same case note twice. Unapproved text is temporary.

## Treatment center updates

On a case with an outbound referral, **Kipu updates** shows the ReferralFit handoff status separately from information obtained from Kipu. An episode in Kipu alone does not establish receipt of a referral. Use Referrals → Handoffs for acknowledgments. Confirm authorization, select **Check Kipu**, compare the preview against the case and approve to record a timeline note. Approval reads the program again. A changed update requires another review. The same consecutive update saves only once. Confirm actual admissions and aftercare through the existing case workflow.

The connector reads Kipu v4 Treatment Episodes. It requests low detail, verifies the casefile and location, and extracts available pre-admission status, admission date, anticipated and recorded discharge dates, next level of care and next care date. Where configured it also checks completion of specific assessment and discharge templates. It does not download discharge files into ReferralFit, search by name, send ReferralFit records to Kipu or change Kipu records. Continue using the existing discharge handoff for the full aftercare plan.

### Deployment and onboarding

1. Apply the practice coordination migration and deploy the updated ai-assist and new kipu functions before releasing the signed-in web and native clients. See [Deployment](DEPLOY.md).
2. Work with a participating center under its [Kipu API access process](https://kipuhealth.zendesk.com/hc/en-us/articles/28081319653531-API-Requests). Check that its connection supports [v4 Treatment Episodes](https://api-hq.kipuworks.com/docs/) and the [OAuth gateway](https://kipuhealth.zendesk.com/hc/en-us/articles/53988461477019-Kipu-API-Gateway-Migration-Guide). Use a center-approved test environment first. Confirm the actual low-detail fields, casefile identifier, location and evaluation template IDs.
3. Configure the server secret `KIPU_CONNECTIONS` as a JSON object. Each key joins the practice UUID, local partner UUID and numeric Kipu location ID with colons. The value holds `clientId` and `clientSecret`. Optional positive integer fields `assessmentTemplate` and `dischargeTemplate` enable the associated completion checks. Keep credentials in server secrets only.
4. For each program-authorized referral, an authorized backend operator provisions one `kipu_links` record. Verify `practice_id`, `partner_id`, `case_id` and `referral_id` against the outbound referral and obtain the exact `location_id`, `episode_id`, patient master UUID (`master_id`) and `approved_through` date from the center. Never link by name. Set `disabled_at` immediately on withdrawal. A practice transfer removes the connection. Reauthorize before linking again.
5. The requesting professional must be the owner, an admin or the case assignee. A current, dated client release for the recipient must cover attendance, discharge and treatment planning. Assessment checks additionally require assessment permission. Verify any earlier event expiration and the program’s authorization to send updates. The tracked practice release alone does not establish the program’s permission.
6. Test preview, changed data, consent withdrawal, repeat save and access loss with synthetic data. Browser tests simulate provider responses. Live verification requires an approved center connection. No connector credentials are bundled.

Run the [planner journey](PRACTICE_PLANNER.md) at both widths, the full SQL suite and the Edge Function tests before release.
