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
