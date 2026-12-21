# JORA Section 4 — Identity & Multi-Tenant Architecture (Tasks 91–110)

## Implemented primitives and persistence

- Canonical user, organization, and tenant identity validation in tenant-identity.js.
- Verified-principal authorization middleware; principal resolver must use authenticated session/token claims and must not trust body/query tenant IDs.
- Resource tenant scope and owner-user assertions.
- Tenant-prefixed storage namespace and numeric quota guard.
- PostgreSQL tenant registry with organization mapping, ACTIVE/SUSPENDED/CLOSED lifecycle and JSON policy.
- PostgreSQL membership directory with owner initialization, invite state, active membership authorization, and safe removal (owner cannot be removed).
- Tenant audit event records and tenant/metric/period usage counters.
- Atomic tenant + owner creation; membership foreign key prevents orphan member rows.
- Unit tests cover missing/unsafe identities, tenant mismatch, ownership mismatch, quota boundaries, middleware failure, tenant creation, member invite/removal, lifecycle, policy, usage aggregation and membership authorization.

## Task mapping

| Task | Status / implementation |
|---|---|
| 91 Canonical user identity | Identity context validates stable user IDs |
| 92 Organization identity | organizationId in identity and tenant registry |
| 93 Tenant enforcement | tenant assertions and verified-principal middleware |
| 94 Project ownership | generic owner assertion available; project adapter integration remains |
| 95 Mission ownership | generic owner assertion available; mission adapter integration remains |
| 96 Agent ownership | generic owner assertion available; agent adapter integration remains |
| 97 Tenant middleware | Express-compatible guard |
| 98 Cross-tenant rejection tests | tenant guard and resource-scope tests |
| 99 Tenant-aware event logging | PostgreSQL tenant audit table |
| 100 Tenant storage namespace | validated tenant/type/resource namespace |
| 101 Tenant execution limits | quota primitive; queue integration remains |
| 102 Resource quotas | validated quota policy and tenant JSON policy store |
| 103 AI model config per tenant | policy JSON persistence; runtime selection integration remains |
| 104 Billing records | usage counter persistence; billing ledger integration remains |
| 105 Tenant analytics | metric/period usage aggregation foundation |
| 106 Tenant migration support | additive CREATE IF NOT EXISTS; versioned rollout/legacy backfill remains |
| 107 Member invitations | INVITED membership record |
| 108 Member removal | soft removal; owner removal rejected |
| 109 Tenant lifecycle | ACTIVE/SUSPENDED/CLOSED state changes |
| 110 Security acceptance | focused unit suite added; full production acceptance remains |

## Security / rollout caveats

- Middleware deliberately requires an injected resolvePrincipal from trusted authentication. It does not create authentication or make unverified claims trustworthy.
- The generic ownership assertion is not yet wired into every existing project/mission/agent route and persistence adapter; do not describe those paths as fully tenant-isolated until integration tests prove it.
- Billing, model selection, and queue limits currently have tenant-aware foundations, not end-to-end enforcement in every runtime path.
- Test doubles validate contract/logic; CI and real Neon integration must be green before production acceptance.
