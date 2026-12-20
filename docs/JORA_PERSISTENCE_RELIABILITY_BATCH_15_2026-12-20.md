# JORA Persistence Reliability — 15 Batch Pass

Date: 2026-12-20 | Branch: main

## Engineering batches delivered

1. Inspected the current JSON persistence lock and write implementation.
2. Added atomic read-modify-write (`JsonStore.mutate`) using the existing per-file lock.
3. Preserved malformed JSON quarantine behavior during atomic mutation.
4. Added concurrent mutation regression coverage across multiple store instances.
5. Converted persistent execution creation to atomic append/retention.
6. Converted persistent execution update/trace/finish operations to atomic mutation.
7. Added a terminal-state allowlist to persistent execution completion.
8. Prevented overwriting already-terminal persistent executions.
9. Added terminal-state lifecycle regression tests.
10. Added concurrent persistent execution creation coverage.
11. Converted persistent project-state saves to atomic upsert/retention.
12. Added strict project-state listing limit validation.
13. Added concurrent project-state save regression tests.
14. Fixed PostgreSQL project-state factory to validate connection pool bounds and pass configured retention into its store.
15. Removed a literal escaped newline from the PostgreSQL task-queue factory source that could cause syntax failures.

## Verification caveat

These commits each trigger GitHub Actions. Earlier run #1750 failed against its earlier commit and surfaced existing syntax/import issues plus the not-yet-present atomic mutation method. It is not evidence that the latest fixes pass. The newer run after the fixes must complete successfully; review its exact SHA and logs before declaring the persistence batch green.

## Next hardening targets

- Process-level cross-instance JSON file locking (current mutex is process-local).
- Atomic terminal transition and stale-execution recovery in all storage adapters.
- PostgreSQL project-state retention factory and concurrent retention tests.
- Runtime selection/wiring of Postgres vs JSON stores from configuration.
- Neon connection timeout, SSL, pool shutdown and retry behavior.
- CI syntax-check coverage for every test and source file.


## Follow-up reliability pass — pool lifecycle ownership

### Finding
Both PostgreSQL adapters accepted caller-supplied pools but unconditionally invoked `pool.end()` from `close()`. That could shut down a shared pool owned by the application or another adapter. Conversely, factory-created pools should be closed by the adapter that created them.

### Fix delivered
- Added explicit `ownsPool` opt-in to `PostgresExecutionStore` and `PostgresTaskQueue`; direct construction defaults to caller-owned.
- Updated each connection-string factory to mark its newly-created pool as adapter-owned.
- Changed `close()` to end only adapter-owned pools; absent `end()` remains safe.
- Replaced tests that assumed every adapter owns its supplied pool with regression tests for caller-owned default and explicit owned-pool shutdown.

### Verification
Commit sequence:
- `5c9ca60cccb8d2a313dce2c961c1100309ed54aa` execution adapter ownership
- `2a25b897df2caffcbf4fb719119861a6a7898c4a` queue adapter ownership
- `092831df83516f43e58cafd9b351e91c327fd389` execution lifecycle tests
- `be09b59526117a10ce99c644d63c0639ac6f8e2a` queue lifecycle tests

CI must be checked against the final report commit SHA before this batch is called green.

### Next 15 reliability checks
1. Cross-process JSON file lock or explicitly document single-process scope.
2. Verify atomic rename durability and cleanup after interrupted writes.
3. Validate persistence file paths against symlink/path traversal hazards.
4. Normalize legacy terminal `DONE` to canonical status on read.
5. Add deterministic ID collision behavior and retry-safe create semantics.
6. Verify trace ordering and cap in the real PostgreSQL integration.
7. Add queue lease-expiry reclaim tests with a real DB clock.
8. Prevent stale worker completion after lease reclaim using lease token/fencing.
9. Validate tenant namespace on every queue/execution state transition.
10. Add PostgreSQL transaction rollback tests for multi-query claim paths.
11. Add Neon connection timeout, SSL and pool-error handling configuration.
12. Ensure schema initialization is safe under concurrent processes.
13. Test adapter shutdown during in-flight operations.
14. Add retention cleanup tests and indexes for high-volume rows.
15. Run restart/recovery acceptance against a configured Neon test database; keep external acceptance NOT-VERIFIED until credentials and evidence exist.
