# JORA Section 1 — Tasks 31–50 Reliability Acceptance

Date: 2026-12-20
Repository: Hitesh709/Jora
Branch: main

This checklist is an evidence-oriented acceptance map for the initial durable-worker reliability section. A task is not complete merely because a test exists; implementation and verification evidence must support it.

| Task | Reliability capability | Evidence / acceptance |
|---:|---|---|
| 31 | Durable worker state contract | Worker lifecycle persists a versioned state envelope |
| 32 | Startup state recovery | Stale RUNNING job is recovered and attempt count increments |
| 33 | Active worker exclusion | Fresh RUNNING heartbeat prevents a second worker startup |
| 34 | Lifecycle consistency | Start, cycle, stop, completion and failure states remain coherent |
| 35 | Graceful stop | Stop during a cycle allows current cycle to finish and prevents the next |
| 36 | Lease ownership | Lease token is required and ownership loss requests shutdown |
| 37 | Heartbeat resilience | Heartbeat failures are captured and stop the worker safely |
| 38 | Heartbeat serialization | Slow heartbeat calls cannot overlap |
| 39 | Persisted ownership guard | Worker/job identity change is detected instead of overwritten |
| 40 | Failure normalization | Non-Error throws become durable readable failure messages |
| 41 | Cleanup on startup rejection | Acquired lease is released if persisted active-worker check rejects |
| 42 | Cleanup on persistence failure | Acquired lease is released after initial state write failure |
| 43 | Cleanup despite release error | Local runtime flags reset even if lease release fails |
| 44 | Retry after failure | Worker instance can be run again after a failed cycle |
| 45 | Bounded event history | History remains bounded to 100 entries |
| 46 | Adapter contracts | Store, lease and queue adapters are validated at construction |
| 47 | Queue cycle integration | Claimed queue jobs complete/fail through adapter contract |
| 48 | State persistence safety | JSON store writes atomically and serializes same-process mutation |
| 49 | Regression and fault tests | Failure-path tests exercise lease, heartbeat, recovery and persistence |
| 50 | Reliability gate | Full CI completes with no failed or cancelled test; external production checks separately documented |

## Current implementation evidence

- `src/core/durable-worker.js`: configuration and adapter validation, heartbeat, lease ownership checks, recovery, graceful stop, queue adapter calls, failure history, metrics.
- `src/core/json-store.js`: atomic temp-file/rename writes, corruption quarantine, per-path in-process locking, serialized `mutate`.
- `src/core/persistent-execution-store.js`: durable lifecycle records and bounded trace/results.
- `test/durable-worker.test.js`: lifecycle, recovery, ownership, heartbeat, adapter, failure, cleanup and history regression coverage.

## CI issue discovered and corrected

CI run #1803 cancelled `test/durable-worker.test.js` at 120 seconds. The ownership-change test previously waited for a heartbeat without changing persisted ownership, so it did not exercise its stated scenario and could remain in the worker's default long interval.

The regression test now changes persisted worker identity during the cycle, then verifies the heartbeat notices ownership loss and the worker stops.

## Verification limits

- The correction is committed and should be validated by the new GitHub Actions run.
- In-memory adapter tests do not prove cross-process Neon locking, live Vercel behavior, or production service recovery.
- Task 50 remains gated on a successful complete CI run and explicit external integration evidence.