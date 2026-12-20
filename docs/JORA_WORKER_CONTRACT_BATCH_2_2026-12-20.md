# JORA Engineering Batch 2 — Durable Worker Adapter Contracts

Date: 2026-12-20  
Scope: constructor-time contract validation and regression tests for the durable worker.

## Ten acceptance items delivered

1. Reject a non-callable cycle handler.
2. Require a callable persistence-store read method.
3. Require a callable persistence-store write method.
4. Reject lease adapters without acquire.
5. Reject lease adapters without heartbeat.
6. Reject lease adapters without release.
7. Reject queue adapters without claim.
8. Reject queue adapters without complete.
9. Reject queue adapters without fail.
10. Accept correctly shaped lease and queue adapters together.

The runtime now validates these adapter contracts during construction, before the worker starts or writes state. This converts delayed runtime TypeErrors into actionable configuration errors.

## Changed files

- `src/core/durable-worker.js`
- `test/durable-worker.test.js`

## Commits

- `5bf55a6995bc43245df54b9e711182e3af6745b1` — validate cycle and persistence adapter contracts
- `94c9a2b27645cd979d69b323a2040d5efd410e06` — add ten adapter contract tests

## Verification

CI is triggered for the latest main commit. Tests are not declared green until the workflow completes for that exact SHA. These constructor tests do not certify live Neon, cross-process worker leasing, provider integration, or production deployment.

## Next acceptance batch

Prioritize execution lifecycle integrity beyond constructor validation: durable-store write failure cleanup, lease acquisition/release failure paths, heartbeat rejection behavior, queue claim/completion error propagation, and worker shutdown/recovery consistency. Each needs regression proof against the actual runtime contract.
