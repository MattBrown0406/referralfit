# Case intake and optional AI review

## Use ReferralFit on its own

Open an active, non-sample case. The **Next step** card appears under the case title. It suggests actions using existing records. Opening a case does not invite anyone, change case status, or invoke AI.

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

## Review a returned assessment with AI

1. Configure an Anthropic key in Workspace and settings under AI drafts. Without a key the new AI option stays hidden.
2. Open **Clinical placement suggestions** or the returned assessment. Choose **Review assessment with AI**.
3. Preview the structured answers, confirm permission and run the review. The app excludes free text, demographics, contacts, card images and insurance fields. A written safety concern is represented by a flag only. The remaining data can still be sensitive.
4. Check each intervention preparation prompt and placement question against its cited answer and the complete assessment. The reference check confirms an answer exists. A professional must verify accuracy and make the final decision. The review cannot rate the case, assign a program, verify benefits or create tasks.
5. Discard the review or leave the assessment to clear it. A successful review increments the existing AI usage count. The review shares the documentation quota. A failed request leaves manual tools available.

## Release and verification

Deploy the updated ReferralFit `ai-assist` Edge Function and build the updated client. There are no database migrations or new secrets.

Run `npm run quality` and `deno test --node-modules-dir=none supabase/functions/ai-assist`. With fictional information check new, waiting, returned and rated cases with and without a key. Verify no AI call occurs until the professional confirms. Try an offline request, retry and discard. Verify a new user cannot see the previous user's review.
