# JORA Execution Batch 3 — Durable Worker Runtime Failure Paths

Date: 2026-12-20  
Repository: `Hitesh709/Jora`  
Branch: `main`

## Batch acceptance (10 items)

1. Validate lease adapter returns a non-empty token before worker state mutation.
2. Prevent overlapping heartbeat calls when an adapter or persistence operation is slow.
3. Fail closed and request shutdown when lease heartbeat reports lost ownership.
4. Fail closed when persisted worker/job identity changes during heartbeat.
5. Capture heartbeat exceptions and request safe worker stop instead of silently swallowing them.
6. Normalize thrown non-Error values into readable persisted failure messages.
7. Verify lease cleanup after a persisted active-worker guard rejects startup.
8. Verify lease cleanup after initial durable state write fails.
9. Verify local worker state is reset even when lease release throws.
10. Verify recovery/failure lifecycle does not block a later run and history remains bounded.

## Implementation

- Updated `src/core/durable-worker.js` with token validation, heartbeat serialization, ownership-loss stop signaling, surfaced heartbeat error state, and thrown-value normalization.
- Added ten regression tests to `test/durable-worker.test.js`.

## Commits

- `64acdb22f925efe493c7c55c6b7a4d4c0ed9dca9` — worker heartbeat and lease runtime hardening
- `4f1179d0397c75849943c7ee6a9b6f77ec77f885` — ten runtime failure-path tests

## Verification limits

GitHub Actions CI must be checked for the latest commit before marking this batch green. These tests use controlled in-memory adapters; they do not certify live Neon locking, cross-process race guarantees, Vercel deployment, or production operation.

## Follow-up

Investigate queue claim/complete/fail transaction boundaries, state-store schema validation, cancellation during long cycles, and durable failure recovery with a real PostgreSQL integration acceptance test.
