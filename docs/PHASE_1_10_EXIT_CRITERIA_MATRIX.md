# JORA Phase 1–10 Consolidated Exit-Criteria Matrix

**Purpose:** Track actual delivery acceptance criteria across Phases 1–10, independently of roadmap task estimates. A phase is not complete merely because a component or test file exists.

**Status vocabulary**
- `PASS`: acceptance criterion demonstrated by current automated or recorded integration evidence.
- `PARTIAL`: some functionality exists, but the criterion is not consistently enforced or tested end to end.
- `BLOCKED-EXTERNAL`: requires provider, database, sandbox host, GitHub, or deployment credentials/configuration not available in repository-only CI.
- `NOT-VERIFIED`: implementation may exist; evidence is not sufficient to certify the criterion.

## Acceptance matrix

| ID | Phase | Exit criterion | Evidence required | Current assessment |
|---|---|---|---|---|
| J1-REQ-01 | 1 Strategy & Architecture | User intent, constraints and acceptance criteria are normalized and retained in the execution context | Planner contract tests + execution trace | PARTIAL |
| J1-REQ-02 | 1 Strategy & Architecture | Architecture plan and dependency DAG affect actual generated build, not just telemetry | E2E fixture asserts builder receives plan/DAG | PARTIAL |
| J2-CORE-01 | 2 Core Platform | Mission, task, project and tenant identities remain consistent through execution | Runtime integration + tenant isolation tests | PARTIAL |
| J2-CORE-02 | 2 Core Platform | Durable state survives process restart and duplicate/retry handling | Neon/Postgres restart + idempotency test | BLOCKED-EXTERNAL |
| J3-ORCH-01 | 3 Orchestration | Canonical delivery path invokes assigned specialists and records their handoffs | Canonical runtime integration test | PARTIAL |
| J3-ORCH-02 | 3 Orchestration | Parallel execution is bounded, cancellation-safe and failure-aware | Load, cancellation and partial-failure tests | PARTIAL |
| J4-AGENT-01 | 4 Agent Factory | Generated/selected agents meet capability, reliability and quality thresholds | Provisioning + benchmark + retirement tests | PARTIAL |
| J4-AGENT-02 | 4 Agent Factory | Every assigned independent reviewer submits a valid approval before promotion | Mandatory canonical-path review evidence; reject missing/reject/unassigned votes | PARTIAL |
| J5-EVOL-01 | 5 Evolution | Learning/evolution changes are evaluated against a baseline and regression suite | Reproducible experiment and rollback tests | PARTIAL |
| J5-EVOL-02 | 5 Evolution | Eligible mission outcomes schedule measured improvement runs with safe limits | Scheduler integration + budget/stop-policy tests | PARTIAL |
| J6-CODE-01 | 6 Code Master | Existing-project edits hydrate a bounded, safe repository snapshot | Modification E2E tests + path/symlink security tests | PARTIAL |
| J6-CODE-02 | 6 Code Master | Generated code is built, tested, repaired and retested in an isolated real workspace | Real sandbox-host acceptance and failure-repair trace | BLOCKED-EXTERNAL |
| J7-MEM-01 | 7 Memory & Knowledge | Knowledge records retain source, tenant, timestamps and confidence/provenance | Retrieval and provenance integration tests | PARTIAL |
| J7-MEM-02 | 7 Memory & Knowledge | Production-critical memory/lineage state is durable and tenant-scoped | Neon restart, cross-tenant denial and migration tests | BLOCKED-EXTERNAL |
| J8-SBX-01 | 8 Sandbox & Execution | Workspace execution cannot escape allowed paths or expose secrets | Threat tests + hardened container-host acceptance | PARTIAL |
| J8-SBX-02 | 8 Sandbox & Execution | Checkpoints, retries and external side effects are idempotent or compensatable | Crash/retry integration tests | PARTIAL |
| J9-EVAL-01 | 9 Testing & Evaluation | Promotion requires test, security, benchmark, candidate and affirmative CI evidence | Delivery-gate tests + real CI artifact/evidence | PARTIAL |
| J9-EVAL-02 | 9 Testing & Evaluation | Independent evaluation compares candidate to champion and reports reproducible reasons | Full delivery acceptance suite | PARTIAL |
| J10-GOV-01 | 10 Security & Governance | Auth, policy, tenant boundaries and audit records apply to every sensitive path | RBAC, tenant isolation, policy-deny and audit-integrity tests | PARTIAL |
| J10-GOV-02 | 10 Security & Governance | Promotion/deployment fail closed on missing evidence or policy rejection | Gate-bypass tests + live deployment acceptance | PARTIAL |

## Mandatory delivery gate order

1. Validate request, constraints, tenant and actor authorization.
2. Produce architecture and dependency plan; validate task contracts.
3. Assign specialists and record negotiation/handoffs.
4. Build candidate in isolated workspace; retain provenance and manifest.
5. Run project tests, runtime/interaction checks when available, security scan and independent quality evaluation.
6. Collect explicit approval from **every assigned reviewer**; missing, rejected, duplicate-invalid or unassigned votes fail closed.
7. Compare benchmark/quality against baseline/champion; record evidence and decision.
8. Require affirmative CI evidence tied to the exact candidate revision.
9. Apply governance/policy and deployment preflight; promote only if all required gates pass.
10. Persist state/evidence durably, monitor health/SLO, and execute tested rollback/recovery on failure.

## Evidence rules

- Unit tests prove component behavior, not production integration.
- Mock providers and fake CI evidence are useful fixtures but do not certify real provider, Neon, sandbox-host, GitHub-write or Vercel deployment behavior.
- A successful CI run applies only to its exact commit SHA.
- Missing evidence is `NOT-VERIFIED`, never a silent pass.
- Do not claim Phase 1–10 complete until every required exit criterion is PASS or explicitly accepted as out-of-scope with documented owner/risk.

## Current integration blockers

1. Wire the unanimous specialist review graph into the canonical delivery/promotion path and ensure actual review evidence is generated before the promotion validator runs.
2. Replace process-local shared artifacts with a durable, tenant-scoped store and verify production state-domain adapter selection.
3. Verify Neon schema/migrations, transaction boundaries, restart recovery, idempotency and cross-tenant isolation.
4. Exercise a real configured model provider and hardened isolated execution host on a generated sample app.
5. Verify CI evidence is revision-bound, and run staging deployment + health + rollback against configured deployment adapters.
6. Connect SLO health signals to incident correlation and recovery decisions; reconcile the version ledger against Git history.

**Readiness:** Integration-stage advanced prototype; not production-certified. Update this matrix only when implementation and corresponding test/operational evidence are checked together.
