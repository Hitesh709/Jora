# JORA PostgreSQL Reliability — 15-Batch Engineering Pass

Date: 2026-12-20  
Branch: `main`  
Scope: PostgreSQL queue, execution history, project state persistence, and GitHub Actions integration.

## Completed engineering batches

1. Re-read the current queue, execution-store, project-state-store implementations and tests before changing behavior.
2. Confirmed real PostgreSQL queue integration is wired into GitHub Actions; CI run #1729 passed on the previous integration-test commit.
3. Added JSON serialization validation for execution inputs, trace events, and terminal results with actionable errors.
4. Corrected execution trace aggregation to retain event order while truncating to the configured newest-event limit.
5. Added execution-store pool-size validation (1–100) before creating a PostgreSQL pool.
6. Added tests for circular/BigInt execution payload rejection.
7. Added tests that assert chronological trace ordering and the bounded trace SQL.
8. Added execution-store factory pool-size validation test.
9. Added JSON serialization validation for persisted project-state payloads.
10. Exposed configurable `maxRecords` in the project-state store factory and passed it to the store.
11. Added project-state factory pool-size validation (1–100).
12. Added project-state tests for circular JSON rejection and custom retention configuration.
13. Added JSON serialization validation for queue constraints, context, and completion results.
14. Added queue factory pool-size validation (1–100) and matching tests.
15. Expanded real PostgreSQL integration coverage for queue namespace isolation, expired lease recovery/retry, execution namespace isolation, chronological trace trimming, and project-state retention.

## Reliability properties under test

- Job and execution data are namespace-scoped.
- Queue claim is concurrency-safe using PostgreSQL locking.
- Lease ownership and expiry prevent stale workers from completing/failing jobs.
- Expired jobs recover within configured retry budgets.
- Execution terminal states are not overwritten.
- Execution trace history is bounded and retains chronological order.
- Project-state retention is configurable and limited to the caller's namespace.
- Invalid JSON payloads fail early rather than reaching PostgreSQL as opaque database errors.
- PostgreSQL integration tests use an ephemeral CI service and clean up their own rows.

## Verification

- Previous baseline: CI #1729 passed with actual PostgreSQL queue integration coverage.
- Current expanded test run: CI #1738 is in progress at report creation; this report does not mark it as passed.
- Any failed or skipped integration coverage must be reviewed from the run logs before calling the batch production-verified.

## Remaining follow-through

- Confirm CI #1738 fully succeeds; repair failures and rerun.
- Add a deterministic real-Postgres test for terminal execution update races if needed.
- Exercise production Neon migration/connection settings without exposing credentials.
- Review app-level wiring so queue recovery and execution persistence are used in the normal runtime path, not just library tests.
