# Practice management

The iPhone app and signed-in web app share the planner. It requires a connection. Use **Refresh** after a teammate makes a change.

## Conferences

Open **Today → Practice management → Conferences**. The 2027 shortlist includes a shortcut for the [Winter Symposium](https://addictionandmentalhealth.org/) at Hotel Polaris, Colorado Springs, January 31 through February 3. Choose **I’m attending** to add it. Each practice member has their own shortlist, grouped by the year the event starts. This action does not register anyone with an organizer.

- **Discover** includes 11 organizer listings for 2027. **Add event** accepts other dates and locations. Confirm the dates with the organizer before booking travel.
- **Search all of 2027 with AI** appears when the practitioner connects an Anthropic key. Each run can incur charges for four requests and up to twelve web searches. The search uses the year, quarter and a preset focus. It omits case details, contacts and notes. The server checks dates and matches links to returned web results. Check each suggestion with the organizer. Save interesting events before leaving Discover.
- Choosing an event creates a **shared practice agenda** if necessary. Teammates can see and edit the agenda. They can also create one without choosing to attend. Removing a personal selection preserves the agenda and follow-ups.
- Add meetings, speakers and discussion topics in venue time. Link a referral partner when creating the entry. Record agreed follow-ups with a due date. Mark the meeting and the follow-up complete separately. Keep client information out of shared conference notes.
- Under **Referrals → Partners**, save interests and the next reason to reconnect. Linked agenda entries appear with the partner. Today surfaces outstanding commitments.

## Appointments

Use **Appointments** to schedule or reserve a time. Weekly and biweekly series allow up to 26 appointments. Travel blocks time before the visit. Checking conflicts covers the practitioner's ReferralFit visits. Record completion against a linked session package, a cancellation or a no-show individually.

A booking link holds one specific time. Send it privately. Anyone with the link can see the time and duration and accept it once without signing in. Cancel the visit to invalidate the offer. Communicate cancellations separately.

Appointment emails are off by default. Select an existing case contact, confirm permission for the displayed address and use a verified practitioner account. Resend delivers a generic confirmation and, when confirmation was sent at least 25 hours ahead, a reminder approximately one day before the appointment. Times in email are GMT. Replies go to the practitioner. Use **Stop email** on each affected appointment if permission changes. An address change prevents sending to the original address.

**Calendar sync** provides a private one-way subscription for Apple or Google Calendar. Anyone with the URL can read reserved times, including travel. Entries show Busy and request an alert 15 minutes before the block. The calendar app controls refresh timing and alert support. Revoking access stops future updates. It cannot erase previously downloaded data. External changes and conflicts do not flow into ReferralFit.

## Case management and business

On a real case, choose **Case management → Set up plan**. Choose check-ins at 7, 14, 30, 60, 90, 180 or 365 days after the start date or add individual dates. Track separate individual and family goals, enter cumulative progress, and explicitly mark goals met. Pausing keeps the history and suspends reminders. Reminders appear in Today and do not contact the family.

Use the case time log for work outside appointments. **Business → Practice performance** includes completed visits and their travel automatically. The dashboard uses dated USD receipts after refunds and logged expenses. Potential collections are estimates for active service cases. Review open consults, overdue invoices and packages near renewal separately. Access follows the existing Business permissions.

## Release and verification

Apply the practice planner migration before deploying ai-assist, practice-calendar and email-dispatch. Check the existing [deployment process](DEPLOY.md) and [Resend configuration](EMAIL.md). Publish the signed-in web app before distributing iPhone builds that generate booking links.

Run the app quality suite, database suite and function tests. For the browser journey use a disposable local Supabase project on port 57421, with the migrations applied, and Chrome installed. Run both commands from the app checkout with TEST_PROJECT set to the disposable project directory.

```sh
REFERRALFIT_TEST_WORKDIR="$TEST_PROJECT" node scripts/planner-journey.mjs
REFERRALFIT_TEST_WORKDIR="$TEST_PROJECT" REFERRALFIT_TEST_LAYOUT=phone node scripts/planner-journey.mjs
```

The browser tests simulate AI responses. Check physical iPhone navigation, a live organizer search with an authorized test key, calendar subscription and revocation, and mail delivery to a controlled inbox separately.
