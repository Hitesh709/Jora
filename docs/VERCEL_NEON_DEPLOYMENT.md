# JORA Deployment Architecture — Vercel + Neon

Railway and Render are not part of the supported deployment stack. JORA uses Vercel for the web application/API deployment and Neon PostgreSQL for durable database state.

## Supported services

- **Vercel:** web dashboard/static UI and supported serverless API routes.
- **Neon PostgreSQL:** persistent task/job, execution, tenant, audit and operational data where the PostgreSQL adapters are configured.
- **GitHub Actions:** repository CI and exact-commit verification.

## Deployment rules

1. Keep `vercel.json` as the Vercel deployment configuration.
2. Configure Neon through `DATABASE_URL` / `JORA_DATABASE_URL` in Vercel project environment variables; never commit credentials.
3. Verify the Vercel API route runtime and database connection limits against serverless execution constraints.
4. Do not rely on local JSON files, process memory, or `/tmp` as durable/shared production state.
5. A continuously running worker or Docker sandbox cannot be assumed to run persistently inside Vercel serverless functions. It needs a separately configured compatible worker runtime; until that adapter is deployed and verified, document the worker as not production-hosted.
6. Confirm deployment using Vercel build/deployment logs, API health/readiness checks, and Neon integration tests. A config file alone is not deployment evidence.

## Current acceptance gaps

- Verify every production API endpoint is compatible with Vercel serverless lifecycle, request limits, and timeout constraints.
- Verify Neon persistence, transaction boundaries, retries, idempotency, and concurrent access against a live Neon database.
- Identify and configure the supported persistent worker/sandbox host; do not add Railway or Render configuration.
- Run fresh CI and live deployment acceptance tests before marking production readiness.
