Historical results from the previous proposal only. See [current results](../README.md).

# Local verification record

## SQL and operator workflow

Run from the app repo with `PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH" python3 review/google-play/deletion/test.py`. The harness initializes and removes a fresh Unix-socket-only PostgreSQL cluster under /tmp. Auth tables, session claims, identities, refresh tokens, Storage catalog, NOLOGIN groups and simulated operator sessions are local fixtures. No hosted account, real token or external delivery participates. The non-logical WAL warning is expected. Replication is not tested.

* Initial integration had three unsuccessful SQL parsing runs. Generated function delimiters and regex endings were corrupted by JavaScript replacement syntax. Fixed in the actual SQL. Baseline, old retention reproduction, reviewed deletion and rollback then passed.
* First workflow audit passed restricted queue access, distinct roles, stale/revoked JWT and staff privileges, duplicate request, concurrent locks in separate psql processes, changed membership, stale revisions, late Auth rollback, retries, delayed upload, delivery failure and closed-receipt purge. Active requests prevented rollback.
* Second audit found potential collateral Directory history deletion and surviving document references. Changed the handling of SET NULL versus cascading claims, added shared-file and late-write guards and post-commit rechecks. The expanded fixture initially failed because its unrelated practice now had a protected case. Used a separate fictional account for the missing-membership test. Retained the original practice and verified its document survived. Rerun passed.
* Third audit found action_required intake inaccessible to the operator. Added a contact-only claim and new consent step. Final harness exited 0 across 81 migrations, baseline, review fixtures, separate-session concurrency, intake without membership, wrong-scope denial, confirmation with preserved age, rollback and baseline replay. No further significant failures in the exercised fixture set. The harness stops its own cluster in finally. No rf-pg test server or temporary cluster remained at handoff.

## Typechecks and tests

Commands used installed Node 22.23.0, TypeScript and Vitest. No package installation or service call.

* App `node node_modules/typescript/bin/tsc --noEmit --pretty false --extendedDiagnostics`. First bounded retry stopped at 120 seconds (wrapper 124, no compiler verdict). The second had a 240-second ceiling and **exited 0** in 25.43 compiler seconds, 802 files. This uses the root Expo tsconfig with strict mode. It excludes supabase/functions and portal. It does not compile native projects, test production configuration or include the separate public website.
* Website `node node_modules/typescript/bin/tsc --noEmit --incremental false --pretty false --extendedDiagnostics` exited 0 with 754 files in 67.27 compiler seconds. Final rerun after disclosure changes exited 0 in 4.61 seconds. Website tsconfig covers its TS, TSX, MTS, tests and any included .next/types, with skipLibCheck.
* Website `node node_modules/vitest/vitest.mjs run tests/legal.test.tsx tests/pages.test.tsx --maxWorkers=1 --pool=threads --no-file-parallelism --no-cache --configLoader runner` initially exited 1 in 88.02 seconds. 32 passed, home and intake reached the default five-second test limit. A 45-second per-test ceiling passed 34/34 in 1.81 seconds, exit 0. No permanent config change.
* Exactly one isolated rerun used the same flags, pages.test.tsx only, `-t "is noindex and renders the form shell with a no-JavaScript message" --testTimeout=30000 --reporter=verbose`. Exit 0, one passed in 89 ms, 23 skipped by filter, 287 ms overall, 60-second process bound. Original assertions unchanged. The test dynamically imports the route, uses a fictional token, checks metadata and statically renders the loading and no-script safety text including 911 and 988. The client fetch is inside useEffect and does not run here. Slow cold imports are plausible given the home timeout, dataless files in local dependencies and 60.78 seconds of TypeScript I/O on the first website check. Exact cause unproven. No intake submission or network behavior tested.
* Updated policy and support drafts for the new restricted verification record. Added disclosure assertions. Final targeted website run exited 0 in 1.40 seconds with 35/35 passing (24 pages, 11 legal). No other Vitest suites run here.
* Both Android script checks and the 12 app regressions listed in [the audit](README.md) exited 0. The UI checks use mocks. No device, browser end-to-end, managed Auth, real file deletion, push, provider, mailbox, backup, load or restore tests.

## Deployment boundary

The only proposed backend change is [proposal.sql](proposal.sql), outside automatic migrations. Validate ownership, permissions, managed schemas, writer isolation and operator coverage before authorizing any rollout. See [operations](operations.md) and [operator commands](operator.md). The public site and app have different baselines. No publication or merge is implied.
