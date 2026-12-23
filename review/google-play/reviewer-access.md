# Google Play app access · English draft, blocked

The practice app requires authentication. Google asks for instructions in English and reusable access to all functionality regardless of time and location. Treat inaccessible integrations and reviewer credentials as unresolved until tested. [Play Console sign-in requirements](https://support.google.com/googleplay/android-developer/answer/15748846?hl=en)

## Draft reviewer instructions

Use these only after validating the exact submitted version and the separate isolated accounts in App access. No credentials are present in this draft.

### Practice team · Staff

> Select Sign in, enter the supplied practice email and password, then tap Sign in. If the welcome screen appears, tap Got it. Home shows follow-ups and Quick match. Open Cases and select the sample case for notes, goals and milestones. Use Directory for programs, Referrals for referral activity and Practice Management for Conferences. Use only the supplied fictional records and test destinations.

### Practice owner · separate workspace

> Sign out, then sign in with the supplied owner email and password. Open Business to review the sample practice records. Open the gear labeled Workspace and settings to see owner controls. Use only sample records. Do not send invitations, enter personal API keys or connect real accounts.

### Account deletion · dedicated test workspace

> Sign in with the separate deletion test email and password. Open Workspace and settings, then Delete account and Continue. Selecting Request deletion starts a review. Use Check deletion status for the in-app request. Only use this dedicated account for the deletion action. For the email route, Email a deletion request opens a draft. Opening it does not send the message.

Do not submit this text until the logins, exact labels, demonstration destinations and deletion path actually exist in the review environment. Add concrete instructions for all remaining restricted screens after real verification. Keep all login fields out of Git, screenshots, general listing text, tickets and this draft.

## Source trace and role limits

| Path | Evidence and review consequence |
|---|---|
| Launch | App.tsx gates on loaded, session and passwordRecovery. src/lib/LoginScreen.tsx starts on Sign in with Email and Password via Supabase signInWithPassword. Recovery opens ResetPasswordScreen. No social login or OTP step appears in this sign-in handler. Backend MFA, rate limits and regional restrictions are unverified. |
| Registration and recovery | Create account uses practice and personal names, email, password confirmation and may need email confirmation. Unconfirmed accounts can resend. Forgot password initiates a link. src/lib/auth-flows.ts uses referralfit://auth/confirmed and referralfit://auth/recovery. Test these separately on Android. Never depend on a reviewer opening our inbox. |
| Returning users | src/lib/supabase.ts uses native chunked SecureStore. src/lib/auth-session.ts handles session identity and offline fallback. Fresh device sign-in, switching users, stale sessions, data isolation and recovery still need testing. The optional lock in app-lock.ts is iOS only. |
| Navigation | src/app/sheets/WelcomeModal.tsx, src/app/model/workspace.ts, src/app/screens/chrome.tsx and src/lib/planner/Home.tsx supply the labels above. The four tabs begin with Home. Match is not a tab. |
| Privileges | src/lib/roles.ts limits Staff to practice work and quotes. Business also checks canSeeMoney and Pro entitlement. Free launch entitlement behavior must be verified on the target. Only an owner needs owner-only actions. No platform administration, billing provider access, real program staff role or deletion-operator privileges. |
| Optional surfaces | Fieldy and Plaud OAuth, AI keys, program handoffs, Kipu, linked web pages, calendar, push and third-party integrations have separate access dependencies. An existing demo session, preloaded screenshot or a free account alone does not cover them. Provide authorized sandbox access and precise instructions where applicable. Leave restricted flows blocked if unavailable. |

## Proposed synthetic setup, not provisioned

1. Use an isolated tenant boundary with enforced isolation across all reads, writes, Directory search and publication, Storage, notifications, network calls and other integrations. Seed solely invented records, including a shared-program listing, a sample recovery case, goal, follow-up, referral and conference. Use test-only destinations and inert files. Route outgoing delivery to an isolated sink. Test access across two unrelated synthetic tenants. A private workspace alone shares the global Directory.
2. Plan a dedicated preconfirmed Staff login in a fictional team, a separate sole-owner workspace for owner screens and a replaceable sole-owner workspace for deletion testing. Do not grant admin merely for convenience. If program-specific access is needed, isolate a separate minimum-role program. No master password, secret code, special reviewer branch, device trust exception or authentication bypass.
3. Existing supabase/preflight/app_review_demo_account.sql targets Apple, resets workspace data and includes time-sensitive examples. Do not run or reuse it for Play. The ordinary release points to production. There is no verified end-to-end isolated path for the submitted binary. A development-only test server cannot substitute for actual Play access.
4. Before any submission, an authorized owner must separately provision and protect reusable access, test every path on the exact signed Android build from a clean device and second location, check no challenge requires a person, and ensure synthetic fixtures remain usable across repeated reviews. Assign monitoring and recovery if an account is deleted. Provide the verified details only in the appropriate Play Console App access fields. No account, keys or service settings were created here.
