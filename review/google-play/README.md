# ReferralFit · first Android submission review

**Current status, December 22, 2026.** Android 1.9.0 (3) is a US production draft. The release is on hold. The default app uses production. The phone profile creates a production-connected internal APK. The build source matches the 273 inputs in [the release manifest](build-3.sha256). Update the explicit .easignore allowlist when adding runtime files. Keep credentials, workspaces, review material and generated artifacts outside the archive.

- Play accepted the bundle. The last preview showed one missing deobfuscation file warning. Complete Data safety and verify the service before submission. No Play approval is implied.
- The new clients require [moderation](../../supabase/migrations/20261221170000_content_safety.sql) for shared content. It is in the automatic migration chain, so merging it to main deploys it after Quality passes. Publishing a client before the endpoints exist prevents shared reads. Keep the current production clients in place. Test restricted reviewer access, scoped blocks, triage and actual remedies in an isolated environment first. Use the [metadata check](moderation/verify-safety.sql) and [empty rollback](moderation/rollback-empty.sql) only as appropriate. Never discard existing reports.
- [Rehearsal with real Auth and PostgREST](rehearsal/rehearse.mjs) covers moderation and a small [deletion-request inbox](../../supabase/migrations/20261224120000_account_erasure_requests.sql). The larger erasure workflow under deletion/ stays undeployed. It runs on pull requests against a disposable stack and refuses any other address.
- Local rehearsal on a Mac with Xcode and Homebrew PostgreSQL 16 uses `/usr/bin/python3 -IBS review/google-play/moderation/run-db.py`. Auth and Storage are stubs. Real user access, stored files, processors, backup handling, and hosted migration compatibility require independent evidence. [Deletion](deletion/README.md) remains a proposal. Email requests are available.
- Coordinate the policy release with the service. The current website source is in referralfit-web. Older planning notes and draft diffs below are historical and do not establish current behavior.

**Account deletion proposal** — Workspace and settings on iOS, Android and web uses a two-step request and a separate status check. The app does not erase workspace files on submission. Read the [review, deployment and rollback plan](deletion/README.md) before using this change. The original RPCs remain in the released migration history. The local proposal is intentionally excluded from automatic migrations.

The standalone center portal has no equivalent settings action. Center staff can use the practice app or request help through the public support page. Verify that routing and program membership rules before rollout.

## Historical preparation notes

- [Android test and capture plan](android-test-plan.md) and [Play reviewer access](reviewer-access.md)
- [Play copy, reviewer access, artwork inventory and captures](listing.md)
- [Health declaration and Data safety evidence](data-safety.md)
- [Account deletion, retention choices, deployment scope and tests](deletion/README.md)

The [live terms](https://referralfit.com/terms) checked on December 20 license only Apple devices. Local website changes include an Android license draft. Confirm applicable publisher, notice process, effective dates and relationship to [Google Play Developer Distribution Agreement section 5.3](https://play.google/intl/en_us/developer-distribution-agreement.html) with the authorized owner. Keep this distinct from accepting Play terms or certifying compliance.

## Priorities

1. **Resolve deletion and health classification first.** Directory content can contain the departing person’s details even after IDs clear. Existing seed archival can hide a listing. The local replacement queues every request for review and removes attributed content after review. Fulfillment and verification remain blockers. Validate the Organization account, medical classification, processor obligations and support process. Public Android scope and deletion disclosures remain unresolved until reviewed and published.
2. **Identity configured.** The organization console for Freedom Interventions, LLC showed no apps and reported the package available. The identity change has now been applied to app.json. Recheck availability before registering the app. EAS created the managed Android upload key. This does not register the package or enroll it in Play App Signing.
3. **Validate on an isolated Android device or emulator.** Resolve any missing offline tooling, signing and push configuration. Check release manifest, permissions, backup XML, 64-bit libraries, [16 KB page compatibility](https://developer.android.com/guide/practices/page-sizes), target, deep links and supported devices. Decide which iOS-only features to add or exclude explicitly.
4. **Verify actual flows, captures and disclosures.** Test fresh signup, login, account recovery, member/owner/director deletion, synchronization and physical device behavior with artificial records. Reconcile network and SDK audit with forms, review assets and supply reviewer access. Then plan internal testing and applicable track requirements. This plan does not authorize an upload.

The signed-in deletion card also offers a manual email draft to the published contact from all workspace states. It sends nothing automatically. Check app status only for in-app requests. Email follow-up requires a monitored mailbox and verified operator intake. Do not publish the proposed workflow as operational before deployment and end-to-end verification.

## Evidence and identity

- app.json has Expo owner mattbrown0406, slug referralfit, project 931063d5-1135-428d-adb9-572c7fe0885e. Expo version 1.9.0 and iOS com.mattbrown.referralfit build 1 are the comparison baseline. package.json 1.3.0 is project metadata. Schemes referralfit and com.mattbrown.referralfit are callbacks. Android uses com.mattbrown.referralfit with versionCode 1. The release keystore stays in EAS. No generated native project or googleServicesFile in the checkout.
- eas.json uses local versioning, no production increment, CLI 21.4.0, Node 22.22.3 and production channel. Production Android now explicitly requests app-bundle. Submission config is iOS only. EAS Update runtime follows app version. A JavaScript update cannot install native modules. No iOS config or existing version changed.
- Matt’s Expo web check for the named project found zero builds with Android selected and all other filters All. Credentials showed no Google Service Account keys. A fresh signed-in EAS CLI Android build list for this project also returned an empty array with exit 0. That check preceded the first upload. No conclusion about other projects, Play accounts or local keys.
- Google Play App Signing, the upload key, optional Play Developer API automation credentials, Firebase Android client configuration and FCM v1 credentials serve separate purposes. Verify signing continuity and protected key backup before creation. Template debug configuration and template version defaults are not release evidence. Only ignore rules were added for credential-like files. [Android signing](https://developer.android.com/studio/publish/app-signing) [Expo submissions](https://docs.expo.dev/submit/android/)
- Expo 57.0.8, React Native 0.86.0, React 19.2.3, TypeScript 6.0.3, Supabase JS ^2.110.8, AsyncStorage 2.2.0, SecureStore, file system, image/document pickers, contacts, notifications, linking, web browser, SMS/mail, updates, dev client, share intent, patched expo-speech-recognition 57.1.1 and fflate. See package.json, lockfile and patches. No Android billing SDK needed. Obsolete RevenueCat server paths and entitlements still exist. Free-launch migration 20260918230000 grants access. Verify fresh-account access against the deployed backend. No new dependency or data migration was installed.

## Target and parity

Google requires API 36 for new phone apps from August 31, 2026. [Target policy](https://support.google.com/googleplay/android-developer/answer/11926878)

The installed CNG configuration resolves to **min 24, compile 36, target 36**. The installed expo/template.tgz settings.gradle uses useExpoVersionCatalog. ExpoAutolinkingSettingsExtension.kt loads react-native/gradle/libs.versions.toml into expoLibs. ExpoRootProjectPlugin.kt uses that catalog before its fallback of 35. app/build.gradle targets rootProject.ext.targetSdkVersion. No matching local override was found. Run node scripts/android-readiness.mjs to repeat the source checks. The first cloud build independently confirmed min 24, compile 36 and target 36 in the Gradle log and signed manifest. Repeat after every relevant change.

The local Homebrew command line SDK has platform android-36 rev 2, Build Tools 36.0.0 and adb. OpenJDK 21 is present. ANDROID_HOME and JAVA_HOME unset at audit. No emulator, required NDK 27.1.12297006 or CMake in that SDK. Template wrapper 9.3.1 was absent in the observed cache (8.14.3 available). Full offline native build remains blocked. Native prebuild and signing used EAS, with no local SDK installation. The proposed CI workflow adds Android JavaScript export and Android regression checks to iOS and web checks. No remote workflow ran.

| Area | Evidence and remaining device tests |
|---|---|
| Shared | Same account, practice, case-management goals, planner, partner and referral screens, notes, matching and follow-ups. Verify data parity with the same fictional organization on iOS, Android and web. Run onboarding, invite and recovery links, offline edits and resync, PDFs and file sharing, scheduling, Android back, edge-to-edge, keyboard and large text. |
| Files | Android transcript support added using installed ExpoDocumentPicker ACTION_OPEN_DOCUMENT and temporary copies. Up to five with the existing review sheet. Guard unknown sizes using cached length before decoding. Test actual device and cloud document providers, cancellation, 1/5/6 files, captions, JSON, DOCX, large files, background interruptions, cleanup and low disk. MIME filtering can hide mislabelled exports. |
| Contact actions | On Android launch external tel, sms and mailto intents directly and catch handler failures. Package visibility may otherwise hide handlers. No new phone or SMS permissions. Test missing handlers, cancellation, return and confirmation before activity logging. |
| iOS gaps | contacts import in partner-import-api.ts is iOS only, CSV/vCard import web only. Android can enter partners manually. voice-note.ts, audio-transcribe.ts, share-receiver.ts and modules/app-lock are iOS-specific. No equivalent Android voice notes, recording transcription, inbound share extension, app lock or verified recent-app privacy cover. Explicitly review sensitive-screen exposure before launch. |
| Integrations | Fieldy/Plaud native OAuth routes in fieldy-api.ts require provider and device verification. Optional AI, Kipu center configuration, NPI, Square/PandaDoc, calendars, Resend, Supabase and Expo server availability untested. Android remote registration and its preference switch are gated off in this release pending Firebase setup and delivery verification. Local reminders remain separate. Test local reminders separately, Android 13+ permission, channels, background launch, token rotation and generic lock screen content. |

## Android permissions and recovery

The release configuration blocks five permissions. Verify functionality on delivered Android builds before distribution. A permission declaration alone does not show access to user data.

| Decision | Source and effect |
|---|---|
| READ_CONTACTS | expo-contacts plugin adds it. Device contact picker is gated to iOS. Android has no address-book read call. |
| WRITE_CONTACTS | Same plugin. No Android contact-write feature. Saved partners go to the practice database. |
| RECORD_AUDIO | Speech and image plugins can request it. Voice and audio recognition are iOS-only. Connected recorder summaries and user-selected transcripts do not record audio. |
| CAMERA | Existing cameraPermission false already excludes it. src/app/model/cases.ts and PracticeLogoCard.tsx only launch the image library. src/lib/cases.ts reads the resulting cached file. No camera capture found. |
| SYSTEM_ALERT_WINDOW | The first signed bundle inherited this optional Expo template entry. No application overlay, permission check or request was found. React Native DebugOverlayController uses it for development and both debug manifests declare it separately. Android photo and document selection use system activities. The release configuration now blocks the overlay. Verify native debugging separately if used. |
| Storage and media | No blocks added for READ_EXTERNAL_STORAGE, WRITE_EXTERNAL_STORAGE, READ_MEDIA_AUDIO, READ_MEDIA_IMAGES or READ_MEDIA_VIDEO. Android ImageLibraryContract uses AndroidX PickVisualMedia and cache. Legacy permissions through API 32 appear in Expo templates and dependencies. No direct broad media access found. Review older picker fallback, private attachment upload/view/delete, public logo replacement and release-only needs. Remove unused merged permissions before submission after validation. |
| No allowBackup override | Expo AllowBackup.js defaults true. SecureStore plugin installs secure_store_backup_rules.xml and secure_store_data_extraction_rules.xml, including shared preferences and excluding SecureStore on legacy, cloud and transfer paths. This does not establish restoration for AsyncStorage snapshots or offline queues. supabase.ts, fieldy-api.ts and outreach-api.ts store sensitive material separately. store.ts and session.ts manage cached data and rehydration. Confirm generated XML, reauthentication, cross-account isolation, logout, fresh reinstall, old-to-new device transfer and cloud restore on API 30 and 31+. Test synced and unsynced records separately. No real backup, recovery or user data touched. |

## Signed release candidate

Android com.mattbrown.referralfit 1.9.0 (1), SHA-256 e6df28ce5d46cfa3335bae328f747a9bdda37fc1273e24152492565c3f100f6e. The second build supersedes the earlier build with the same unsubmitted code. It removes the optional overlay permission. The signed AAB was inspected locally. No store validation or device run yet.

- The compiled manifest confirms min 24, compile and target 36. It has no debug or test-only flag, no camera, microphone, contacts, overlay or modern broad media permissions. Legacy external read and write declarations end at API 32. Biometric, messaging, referrer, launcher and notification declarations need runtime verification. The actual backup rules include shared preferences and exclude SecureStore across backup and transfer paths.
- The archive requests 16 KB zip alignment. All 32 64-bit libraries have ELF LOAD alignments of at least 16 KB. Eighteen 32-bit binaries have smaller alignments. Validate Play-generated APK delivery and compatibility on 16 KB devices independently.
- All 1,325 regular payload entries have JAR signature and manifest flags. The signing certificate matched the EAS production upload credential. The JDK reports a self-signed, untimestamped certificate, file attributes and a streaming reader inconsistency. The ZIP manifest is last. No duplicate paths or symbolic links were present. Preserve the original signed output and verify it in Play before accepting it for distribution.
- Both Expo builds passed all 20 project checks and Android bundling. Local Metro export and public-site ESLint exceeded their bounded runs. The full 54-script npm test, both client and site typechecks, Android checks, fictional PostgreSQL workflow and 111 website tests passed.

## Verification log

See the [deletion verification record](deletion/README.md) for current results. The new workflow supersedes the earlier client-side file cleanup and retention experiment. No Directory contribution is exempt simply because it is public.

- Android template, SDK, PNG and permission checks passed. Website and client checks are local only. No real reviewer accounts, production data, physical devices, Play Console changes or policy attestations.
- Earlier Expo introspection timed out at 35 and 50 seconds. Offline Android JS export timed out at 90 seconds. OAuth redirects, device backup and restore, attachment flows and runtime behavior remain unverified.
