# Offline backend and gateway rehearsal

**Hold build and launch.** This is an account-free PostgreSQL rehearsal and an in-process gateway implementation. No Auth or PostgREST service, credentials, TLS certificate, reachable HTTPS endpoint, device network isolation or signed binary were provisioned. Production configuration is untouched. The normal preview still uses production. Keep this backend folder outside the app. The [isolated source generator](../../scripts/android-lab/prepare.mjs) does not copy it.

## Installed prerequisites observed

| Tool or dependency | Local evidence and consequence |
|---|---|
| Node 22.23.0, installed TypeScript and Python 3.9.6 | Sufficient for source-based handler tests, gateway logic and the disposable database runner. |
| PostgreSQL 16.13 | Tools in /opt/homebrew/opt/postgresql@16/bin, outside the default PATH. pgcrypto and pg_trgm available. Repo supabase/config.toml requests PostgreSQL 17. The test is not a managed schema or PG17 compatibility check. |
| pg_net, pg_cron, HTTP and Vault | No matching extension control files in this PG16 installation. The fixture rejects extra loaded extensions, cron, net and vault schemas. No scheduler or real transport was exercised. |
| Supabase CLI | Homebrew link to 2.118.0. Project local API port 55421 has TLS off. Default configuration enables services including Auth signup, Realtime, Edge Runtime, analytics and the local inbox. Do not run the ordinary Supabase stack for this test. |
| Docker 29.9.2 client and Desktop app | No socket at /var/run/docker.sock or the default per-user Docker socket. No daemon or image inventory contacted. Other contexts and cached images unknown. Starting the stack could pull images, provision credentials and expose ports. |
| Deno 2.9.7 and OpenSSL 4.1.0 | Available. No Deno dependency fetch, signing, key generation, certificate inspection or trust changes needed. Standalone GoTrue and PostgREST were not on PATH. No Caddy, nginx or HAProxy command was found. |

## Reproduce locally

From the referralfit checkout, with the installed dependencies already present, run these offline checks.

```sh
python3 -B scripts/android-lab/backend/run.py
node scripts/android-lab/test.mjs
node scripts/android-flows-test.mjs
node scripts/android-readiness.mjs
```

The [runner](../../scripts/android-lab/backend/run.py) has no target database or remote URL argument. It checks the reviewed digest of all 81 migration files before starting. If it changes, re-audit migrations, grants and workers before updating the digest. Use only the runner. Do not run its SQL in a hosted SQL editor or against an existing cluster.

* A new owner-only temporary directory under /tmp contains the cluster, log, and socket. TCP listening is disabled, host authentication rejects connections and the private Unix socket uses local trust. No inherited PG connection variables, credentials, service keys or existing database paths are used. Worker processes are disabled. PostgreSQL initializes its temporary bootstrap role. Three NOLOGIN group roles model the API. Auth and Storage are empty schema stubs. No Auth account, identity, token or session is provisioned.
* [Quarantine SQL](../../scripts/android-lab/backend/quarantine.sql) requires the disposable context. It removes API access to application schemas, tables and functions. It blocks writes with always-enabled statement triggers on 14 surfaces and inserts one invented Directory listing. This deliberately denies normal application use. It is not an installable production migration or a suitable set of grants for real authentication.
* The [SQL tests](../../scripts/android-lab/backend/negative.sql) exercise denied writes, claims and role calls. They inject configuration, grant, schema, trigger and fixture changes in subtransactions and require the check to reject each change. Drift is rolled back. The [integration tests](../../scripts/android-lab/backend/test.mjs) also change the sentinel through another database session during an in-memory operation and verify refusal before restoring it.
* The [gateway](../../scripts/android-lab/backend/gateway.mjs) never binds a port, opens an upstream or reads credentials. A test-only HTTP server listens briefly on a private filesystem socket and rejects plaintext. TLS socket details and the positive service adapter are simulated only in memory. The Android client policy is exercised through its real readiness probe and one simulated organization lookup returning JSON null. The simulated login is denied. No Auth session or backend operation is fabricated for app use.

## Gateway behavior

Only encrypted loopback traffic with both peers at 127.0.0.1, local port 54321 and the exact host is eligible. Unknown routes, duplicate headers, non-public schema requests, forwarding headers, oversized bodies, unsupported methods and malformed inputs are denied. No arbitrary proxy route, redirects or upstream headers. Require a recent server-side inspection and the same generation at the operation boundary and before returning data. The adapter must bind authorization and execution to that generation atomically. The second check cannot undo a side effect.

The readiness path is /_rf_lab/v1/ready. With no adapter the core returns 503, without the marker. The 204 marker requires a complete fresh inspection. The public key and user authorization must be validated separately. The current narrow contract admits only password and refresh exchanges, current-user lookup, local logout and the four RPCs current_org_id, current_org_role, fetch_org_entitlements and account_erasure_status. It rejects every other RPC, including deletion submission, all tables, Storage, Realtime and Edge Functions. Access to the full app is intentionally unavailable. The erasure proposal was not applied in this fixture. Status is only a proposed route. The separate [deletion tests](deletion/checks.md) cover that proposal.

The inspect, acceptsKey and execute contracts have no deployed implementation. A future trusted adapter needs independent, fresh evidence for each check. Never copy test booleans, dummy key strings or test socket metadata into a working service. The database check only validates the fixture and listed controls. It cannot establish egress denial or provenance of an arbitrary database.

## Outbound checks and actual results

| Surface | Local verification |
|---|---|
| Email and booking reminders | Database email_dispatch_tick returned false. Direct email_outbox writes and email_outbox_claim failed. The separate practice planner claim_visit_mail update on visit_access failed too. The email Edge handler returned 401 with empty configuration, and its Resend bounce branch returned 503. No Resend or SMTP endpoint contacted. |
| Push | push_dispatch_tick returned false. notification_outbox writes and push_outbox_claim failed. Device-token and receipt surfaces were restricted. The unconfigured push handler returned 401. No Expo or FCM request. |
| Webhooks | The gateway rejected all 12 repo Edge Function paths. The unconfigured Square, PandaDoc and legacy RevenueCat handlers each returned 500 when invoked directly in the test harness. These are configuration failures, not validation of correctly signed deliveries. The fixture denied event inserts and protected related integrations, cash, entitlement and suppression tables. |
| Scheduler | Identified 12 distinct job names. Email dispatch, daily summaries, bed reminders and pruning. Push dispatch, missed first calls, overdue notices and pruning. Partner stats refresh, recorder mark pruning, usage pruning and program invite pruning. Each job function was inaccessible to anon, authenticated and service_role. No actual pg_cron job was scheduled. The migrations include conditional pg_net calls. Do not rely on missing provider keys alone. |
| Failures | Wrong origin or peer, plaintext, incomplete checks, stale timestamps, wrong key, non-test address, timeout, redirect, changed generation, failed upstream and changed DB sentinel all failed closed. Missing adapter never produced a readiness marker. |
| Cleanup | The final runner exited 0, checked the PostgreSQL PID had exited, checked both Unix sockets and removed only its temporary folder. A separate process and directory check found no leftovers. The original app patch still applied in reverse without edits before documentation changes. |

[Edge handler tests](../../scripts/android-lab/backend/edge-test.mjs) transpile local sources using installed TypeScript, intercept Deno.serve in memory and supply an empty environment. Supabase creation and fetch are traps. Neither was attempted. This does not run a live Edge runtime, verify vendor delivery or validate configured provider branches. The first SQL pass denied the temporary test helper because default function access was revoked. The fix granted only that temporary invoker-rights helper to the three simulated roles. Subsequent SQL, gateway and drift passes exited 0. Client isolation, mocked Android flows and static readiness checks also exited 0.

## Remaining prerequisites and next decision

1. **First prerequisite** — an authorized, disposable backend with existing compatible Postgres, Auth and PostgREST binaries or verified offline images. These were not available as a verified runnable stack here. Obtain permission before starting services, fetching missing components or creating any provider credentials or synthetic accounts. Never reuse production accounts, keys or a database snapshot.
2. Require an isolated network with no public routes or unrestricted proxy, verified device and backend egress denial, no active cron, pg_net dispatch, provider workers, SMTP, webhook routes or production secrets. Verify independently. Replace the empty stubs with standard authentication and least-privilege RLS. Review functions individually before expanding grants. Do not remove the guards simply to make a smoke test pass.
3. Require a lab-only publishable key and an already trusted test TLS identity for the loopback IP. None was used or created. A new certificate, private key, trust installation or device tunnel exceeds the current authorization. Do not disable TLS checks or expose a nonlocal listener.
4. Implement the verified adapter against that backend and repeat the negative tests on the real network boundary before any app launch. Separately authorize Android tooling, test signing and device work under [the source-isolation plan](android-isolation.md). No evidence here certifies a device, build, release or store submission.

Rollback requires only removing this backend folder and reverting the accompanying local documentation changes. No applied migration, running service or persistent user record needs reversal.
