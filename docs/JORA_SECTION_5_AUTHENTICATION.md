# JORA Section 5 — Authentication & Authorization (Tasks 111–130)

## Canonical task list

| Task | Scope |
|---:|---|
| 111 | Authentication architecture audit |
| 112 | Secure session lifecycle |
| 113 | Refresh-token rotation |
| 114 | Session revocation |
| 115 | Login rate limiting |
| 116 | Password policy |
| 117 | Password reset workflow |
| 118 | Email verification |
| 119 | OAuth provider framework |
| 120 | Multi-factor authentication |
| 121 | WebAuthn / passkeys |
| 122 | Role-based access control |
| 123 | Permission-level authorization |
| 124 | Organization-admin permissions |
| 125 | Project access policies |
| 126 | API token management |
| 127 | API token expiry and scopes |
| 128 | Authentication audit events |
| 129 | Authentication security regression suite |
| 130 | Authentication acceptance gate |

## Implemented foundation

src/core/auth-security-service.js currently provides framework-neutral primitives:
- Opaque random session/access/refresh credentials, digest-only credential lookup, access expiry and refresh expiry.
- Single-use refresh rotation; reuse of a known prior refresh credential revokes its session.
- Session revoke and user-wide revoke.
- Opaque API tokens, bounded TTL, scope checks and owner-checked revocation.
- Configurable login failure window/attempt limiter.
- Password policy validation and Node.js scrypt password hash/verify.
- In-memory structured auth lifecycle audit events.

Regression coverage: test/auth-security-service.test.js.

## Acceptance status

**PARTIAL — foundations only, not production authentication.** These primitives are intentionally not described as a complete login product. The service is currently in-memory and is not connected to OperatorApi, tenant/project route authorization or Neon persistence. Tasks 117–121 (reset, verification, OAuth, MFA, passkeys), 122–125 (full RBAC and org/project policies), durable audit storage, abuse controls across multiple instances, and a complete end-to-end acceptance gate remain outstanding. Do not deploy this standalone service as the only production identity layer.

## Required next proof

1. Persist sessions, refresh-token families, token revocation and audit events transactionally in Neon.
2. Integrate principal resolution into API middleware; fail closed on protected routes and enforce tenant + resource ownership.
3. Add reset/verification token workflows with single-use expiry, OAuth callback/state/PKCE validation, MFA enrollment/recovery and WebAuthn challenge verification.
4. Add role/permission policy evaluation with organization/project boundary tests.
5. Run secret-free auth regression, dependency/security checks and live persistence/concurrency acceptance against the exact release SHA.
