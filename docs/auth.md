# Authentication

> **New to the codebase?** Start at [CONTRIBUTING.md](../CONTRIBUTING.md) — the developer onboarding guide.

Inflect's auth stack is **NextAuth v4.24.15 (stable)** with the
`@next-auth/prisma-adapter@1.0.7` Prisma adapter and a JWT session
strategy. Provider paths share one session shape:

| Provider | Files | Session shape |
|---|---|---|
| Credentials (email + password) | `src/lib/auth/credentials.ts`, `src/lib/auth/passwords.ts`, `src/lib/auth/credential-rate-limit.ts` | JWT with `userId`, `tenantId`, `role` |
| Google OAuth | `src/auth.ts` | Same JWT shape, tenant resolved post-signIn |
| Microsoft Entra ID (via v4's `azure-ad` provider — same OAuth endpoints, Microsoft renamed the product to "Entra ID") | `src/auth.ts` | Same JWT shape |
| Enterprise SSO (SAML / OIDC) | `src/app/api/auth/sso/`, `src/lib/auth/sso-handoff.ts` | The callback verifies the identity provider's answer and issues a single-use hand-off; the `sso-handoff` Credentials provider redeems it, so the session is NextAuth's own, scoped to that one workspace (`ssoTenantId`). See [enterprise SSO](./enterprise-sso.md) |

This doc is the operator-facing reference for the credentials path. For
a deeper architectural rationale, see
`docs/implementation-notes/2026-04-22-auth-*.md` (early hardening) and
`docs/implementation-notes/2026-04-25-gap-04-nextauth-v4-migration.md`
(v5-beta → v4 migration).

> [!IMPORTANT]
> **GAP-04 — production stack.** This codebase migrated off
> `next-auth@5.0.0-beta.30` to the v4 stable line on 2026-04-25, and
> runs `4.24.15` today.
> Both `next-auth` and `@next-auth/prisma-adapter` are pinned exactly
> in `package.json`; silent drift is blocked by lockfile + a
> structural guardrail at `tests/guardrails/auth-stack-pinning.test.ts`.

## Type augmentation — extending Session and JWT safely

The codebase stores 15+ custom fields on the JWT (memberships, MFA
state, session-tracker id, OAuth refresh tokens, sessionVersion). Two
module augmentations in `src/auth.ts` declare these once so every
read site is statically typed end-to-end:

```ts
declare module 'next-auth' {
    interface Session { user: { id, email, tenantId, role, mfaPending, memberships, … } }
}
declare module 'next-auth/jwt' {
    interface JWT { userId, sessionVersion, tenantId, role, memberships, mfaPending, … }
}
```

To add a new field, declare it in BOTH augmentations (if it's
client-facing) or just in `JWT` (if it's server-only — accessToken,
refreshToken, mfaFailClosed, error). The middleware reads
`token.role` / `token.memberships` directly with full type safety.

**There are zero `as any` casts in the auth-critical path** — the
v5-beta-era 8 casts were eliminated as part of GAP-04. The
guardrail at `tests/guardrails/auth-stack-pinning.test.ts` fails CI
if a future PR reintroduces them in `src/auth.ts`,
`src/middleware.ts`, or `src/app/api/auth/[...nextauth]/route.ts`.

## Server-side helpers

| Helper | Where to use | What it does |
|--------|--------------|--------------|
| `getServerSession(authOptions)` | New code, all server contexts | The canonical v4 helper. Returns `Session \| null`. |
| `auth()` | Existing 15+ server-component sites | Back-compat shim for the v5 export name. Internally calls `getServerSession(authOptions)`. New code should not use it. |
| `signOut({ redirectTo })` | The 2 pages that log a user out before showing a "no access" UI | Server-side shim for v5's `signOut`. Redirects to `/api/auth/signout?callbackUrl=…`. |
| `next-auth/react.signIn` / `signOut` | Client components | The standard NextAuth client API. Unchanged from v5. |

## Middleware enforcement

`src/middleware.ts` reads the JWT directly via `getToken({ req,
secret: env.AUTH_SECRET })` and applies five gates:

1. Public-path allowlist (login, auth callbacks, static, etc.)
2. Unauth → `401 JSON` for API routes, `redirect(/login?next=…)` for pages
3. Admin-path role check (ADMIN ∪ OWNER) + Sec-Fetch-Site cross-site CSRF guard.
   A tenant admin path (`/t/:slug/admin/**`, `/api/t/:slug/admin/**`) is judged
   by the role in the `token.memberships` entry for `:slug`, never by the
   primary membership's `token.role` (#3701). A slug missing from the claim is
   left to gate 5, which refuses it, or defers to the server gate when the claim
   was truncated. The flat `/admin` page names no tenant and uses `token.role`.
   The pure check is `checkAdminAccess` in `src/lib/auth/guard.ts`. The
   built-in `AI_ADMIN` role (#3699) is admitted on the agent admin paths only
   — the subtrees in `AI_ADMIN_ADMIN_PATH_PREFIXES` (`/api/t/:slug/admin/agents`,
   `/api/t/:slug/admin/mcp/quarantine`, and the agent redirect pages under
   `/t/:slug/admin`), matched on segment boundaries and refused in any
   non-canonical form — and refused on every other admin path, the flat
   `/admin` page included. The handler's `requirePermission` stays the
   authority.
4. MFA enforcement when `token.mfaPending === true` and the path is not
   in the MFA-allowed list (challenge / enrollment / signout)
5. Tenant-access gate — the URL slug must appear in `token.memberships`

All gate decisions read from the JWT — zero DB hits per request.

## OAuth sign-in and account linking

The `signIn` callback links a Google or Microsoft sign-in to the existing
account holding the same email, and redeems pending invites addressed to
it, only when the provider vouches that the person owns the address
(`oauthEmailIsVerified` in `src/lib/auth/oauth-email-trust.ts`, #5322):
Google's `email_verified`, and Microsoft's optional `xms_edov` claim.
Any other provider, or a Microsoft token without the claim, links nothing
— the sign-in is refused `OAuthAccountNotLinked` when an account already
holds the address — and redeems no invite by address. An emailed invite
link still works, because it proves possession of the token.

Email verification at registration is off by default, so a password
account can be registered under somebody else's address. When the
address's owner later signs in through a provider that vouches for it,
and the account carries a competing credential (a password or another
provider link), the sign-in claims it: the password and other provider
links are removed, every session is revoked, outstanding reset links are
spent, the address is stamped verified, and the claim is audited as
`AUTH_UNVERIFIED_ACCOUNT_CLAIMED`. Memberships are kept, without the
record that the person joined them (`acceptedAt`), which was made before
anybody had proved the address. MFA enrolments are kept. An account with
no competing credential is only stamped verified.

The provider vouches for the `email` claim it sends and for no other
address. An account linked to a provider keeps the address it was created
with, so a returning sign-in claims the account and redeems invites by
address only when the claim equals the stored address
(`oauthVouchesForAddress`).

An OAuth sign-in never continues the session already open in the browser.
NextAuth can attach a new provider account to whoever is signed in; Inflect
does not offer that, and `withSignInLinkRule`
(`src/lib/auth/oauth-account-adapter.ts`) turns it off. Signing in with a
second provider account while signed in opens that account's own user, or a
new one.

## Credentials flow

```
                 POST /api/auth/callback/credentials
                                │
                                ▼
                     NextAuth Credentials.authorize
                                │
                                ▼
                    authenticateWithPassword       ← src/lib/auth/credentials.ts
                        │
                        ├─▶ checkCredentialsAttempt (per-email rate limit)
                        ├─▶ prisma.user.findUnique by lowercased email
                        ├─▶ verifyPasswordWithScheme vs stored bcrypt hash
                        │      (pre-hashed or legacy scheme; dummy-compare
                        │       on unknown email → timing-safe)
                        ├─▶ if AUTH_REQUIRE_EMAIL_VERIFICATION=1 and
                        │   user.emailVerified is null → reject
                        ├─▶ silent rehash-on-verify (legacy scheme, or
                        │   BCRYPT_COST ↑)
                        ├─▶ resetCredentialsBackoff (clear rate bucket)
                        └─▶ recordLoginSuccess → audit + structured log
                                │
                                ▼
                      JWT callback enriches with
                   userId / tenantId / role / MFA state
                                │
                                ▼
                    __Secure-next-auth.session-token cookie
                    (HttpOnly, Secure over https, SameSite=lax)
```

Every failure path that isn't rate-limited runs the same bcrypt CPU
cost as the real-verify path (via `dummyVerify` in `passwords.ts`), so
an attacker can't enumerate registered emails via response time. That
includes an empty or over-long input and a missing or malformed stored
hash (#5392); the input handed to bcrypt is capped at
`MAX_PASSWORD_LENGTH`.

### The pre-hashed password scheme

bcrypt reads only the first 72 bytes of its input, so two passwords that
shared their first 72 UTF-8 bytes used to verify alike. `hashPassword`
now passes `prehashForBcrypt(plaintext)` — SHA-256, then base64, 44 bytes
whatever the input — to bcrypt, so every byte of the password counts
(#5592). It is the only `bcrypt.hash` call in `src/` and `prisma/`, and
every password writer (registration, both password-management paths,
the rehash-on-verify, the seeds) reaches bcrypt through it.

A stored hash cannot be converted, and no column records which scheme
wrote it. `verifyPasswordWithScheme` therefore tries the pre-hashed form
and falls back to the legacy raw form, reporting `legacyScheme`; on a
successful sign-in with a legacy hash, `credentials.ts` rewrites it in
the new scheme while the plaintext is in hand. A user who never signs in
again keeps a legacy hash that still verifies.

Every failure path collapses to `CredentialsSignin` on the client —
"Invalid credentials" regardless of whether the email exists, the
password is wrong, or the account isn't verified. The typed
`AuthResult.reason` (`credentials_invalid | email_not_verified |
rate_limited`) stays server-side for audit / observability.

## Registration flow

`POST /api/auth/register` body `{ action: 'register', email, password,
name, orgName }`. Creates the `User`, a personal `Tenant`, and an
`ADMIN` `TenantMembership` in sequence, then issues a verification
token (`issueEmailVerification`). Response is `{ user, tenant,
emailVerificationRequired: boolean }`; the client uses the last flag
to decide whether to show the "check your inbox" copy.

Without `orgName` it creates the account only, for a live workspace or
organization invitation in the request's cookie that was sent to the same
email; the sign-in that follows redeems it.

`action: 'login'` was removed on 2026-04-22 — login now flows
exclusively through NextAuth. `AuthLoginSchema` is gone from
`src/lib/schemas/`.

### Legacy `token` cookie — removed

The register route used to set a second, legacy `token` cookie signed
with `JWT_SECRET`, and `getSession` in `src/lib/auth.ts` read it as a
fallback session that honoured neither `sessionVersion` nor
`UserSession.revokedAt`. Both the writer and the reader are gone, so an
outstanding cookie is inert; `/api/auth/logout` still clears a `token`
cookie a browser may hold. NextAuth's session cookie is the only session.

## Verification flow

```
               issueEmailVerification(email, { userId })
                        │
                        ├─▶ generate 32-byte raw token (hex)
                        ├─▶ sha256(raw) → store in VerificationToken
                        │      (raw NEVER touches DB)
                        ├─▶ prisma.$transaction: delete prior tokens
                        │   for this email + delete expired tokens
                        │   globally + create the new row
                        ├─▶ sendEmail with ${APP_URL}/api/auth/verify-email?token=<raw>
                        └─▶ recordEmailVerificationIssued → audit

               GET /api/auth/verify-email?token=<raw>
                        │
                        ├─▶ sha256(raw) → lookup VerificationToken
                        ├─▶ if expired → delete row → 302 ?verifyStatus=expired
                        ├─▶ if not found → 302 ?verifyStatus=invalid
                        ├─▶ prisma.$transaction: delete token + set
                        │   User.emailVerified = now()
                        ├─▶ recordEmailVerified → audit
                        └─▶ 302 ?verifyStatus=verified

               POST /api/auth/verify-email/resend  body: { email }
                        │
                        ├─▶ per-email rate limit (shared with login bucket)
                        ├─▶ if user exists AND !emailVerified →
                        │   issueEmailVerification (re-issue; prior links
                        │   invalidated by the deleteMany in the transaction)
                        └─▶ 200 + uniform copy, always (no enumeration)
```

- Token TTL: **24h** (`VERIFICATION_TOKEN_TTL_MS`)
- Token entropy: **256 bits** (32 bytes / 64 hex chars)
- Storage: **SHA-256 hash only**; raw lives in the email body, never in the DB
- Single-use: consume deletes the row inside the same transaction as
  `User.emailVerified = now()`
- Maintenance: `issueEmailVerification` opportunistically prunes all
  expired rows on every write. `pruneExpiredVerificationTokens()` is
  also exported for cron/job wiring if issuance ever becomes infrequent

## Audit event catalog

| Action | When | Tenant attribution |
|---|---|---|
| `AUTH_LOGIN_SUCCESS` | Successful credentials sign-in | User's first ACTIVE `TenantMembership` |
| `AUTH_LOGIN_FAILURE` | Wrong password for a *known* user | Same |
| `AUTH_LOGIN_RATE_LIMITED` | Per-identifier bucket tripped for a known user | Same |
| `AUTH_LOGIN_EMAIL_VERIFICATION_REQUIRED` | Gate on, user unverified | Same |
| `AUTH_EMAIL_VERIFICATION_ISSUED` | Token written, email queued | Same |
| `AUTH_EMAIL_VERIFIED` | Token consumed, `emailVerified` set | Same |

**Unknown-user failures** (email not registered) do **not** write
audit rows — no tenant to attribute to, and writing every attempt
would become a DoS sink. Those still leave structured logger entries
for SRE visibility (`event: "login_failure"`, `reason: "unknown_email"`,
`identifierHash`).

### Privacy invariants (enforced by tests)

- Raw email never written to audit `detailsJson` or structured logs —
  only `hashEmailForLog(email)`, the deployment's keyed lookup hash
  (`hashForLookup`, HMAC-SHA256 under `LOOKUP_HASH_KEY`, 64 hex characters,
  equal to `User.emailHash`). Rows and log lines written before #5950 part 2
  carry a 16-char unsalted SHA-256 prefix instead and keep it; nothing matches
  rows on either value
- Raw verification tokens never logged
- Passwords never logged, anywhere, ever
- `userId` suppressed from the `unknown_email` log line specifically,
  so a future log leak doesn't enable enumeration

## Rate limiting

**Two independent gates, same Upstash/memory fallback** (both in
`src/lib/rate-limit/authRateLimit.ts` and `src/lib/auth/credential-rate-limit.ts`):

| Gate | Key | Limit | Catches |
|---|---|---|---|
| Per-IP | SHA-256(ip + UA-hash) | 10 per 60s | Volumetric abuse from one source (any NextAuth endpoint) |
| Per-email | SHA-256(lowercased email) | 5 per 15-min sliding window | Credential stuffing across rotated IPs |

### Operator kill switches

Matching `authRateLimit.ts` semantics:

- `AUTH_TEST_MODE=1` — both gates short-circuit. E2E tests use this.
- `RATE_LIMIT_ENABLED=0` — both gates short-circuit. Emergency kill
  switch if Upstash misbehaves.

On Upstash exception (network partition, credential expiry), **both
gates fail open** — one log line per failure, auth path proceeds.
Losing logins across the fleet would be a bigger incident than letting
one extra brute-force attempt through.

### Reset-on-success

After a successful verify, the chokepoint calls
`resetCredentialsBackoff(email)` to clear the per-email counter. A user
who typo'd their password four times and then got it right isn't
locked out on the correct fifth attempt. Both stores are cleared
synchronously — the in-process memory fallback gets a `Map.delete`,
and Upstash mode gets a direct `DEL` on the sliding-window key via
the bare `Redis` singleton kept alongside the `Ratelimit` wrapper.
Failure on the Upstash `DEL` falls open (logs + lets the login
proceed; the bucket will age out within 15 minutes anyway) — better
than 500ing a successful login on a Redis blip.

## Cookie / session settings

`src/auth.ts` sets neither `cookies` nor `useSecureCookies`, so
NextAuth v4's own default decides the session cookie's name: it adds the
`__Secure-` prefix, and the `Secure` flag, when the deployment URL is
https.

| Deployment URL | Cookie name | `Secure` | `SameSite` | `HttpOnly` |
|---|---|---|---|---|
| https (every hosted deployment) | `__Secure-next-auth.session-token` | yes | lax | yes |
| http (local dev) | `next-auth.session-token` | no | lax | yes |

`SameSite=lax` is the NextAuth default and the right choice for OAuth
callback flows — `strict` breaks the redirect-from-Google step. Since
every mutating action in the app goes through either NextAuth's CSRF
token or per-endpoint double-submit patterns, `lax` doesn't weaken CSRF
protection.

The session itself is a JWT carrying `userId`, `tenantId`, `role`, the
membership claims and MFA state (`mfaPending`, `mfaPendingTenantIds`,
`mfaFailClosed`). Each sign-in also writes a `UserSession` row (Epic C.3),
named by the JWT's `userSessionId`, which every JWT pass checks through
`verifyAndTouchSession`: a revoked or expired row ends the session at
once. `User.sessionVersion` is the coarse backstop, re-read at most every
five minutes (`SESSION_CHECK_INTERVAL`); a bump revokes every JWT the
person holds. See [MFA and session security](./mfa-session-security.md).

## Environment variable reference

Every flag the credentials path honors:

| Var | Required | Default | Effect |
|---|---|---|---|
| `AUTH_SECRET` | **yes** | — | NextAuth JWT signing secret (≥16 chars) |
| `JWT_SECRET` | yes (env schema) | — | Still required (≥16 chars) by `src/env.ts`, but nothing reads it since the legacy `token` cookie was removed |
| `AUTH_TEST_MODE` | no | unset | `1` disables **both** credentials rate-limit gates. It does not change the session cookie, whose name and `Secure` flag follow the deployment URL's scheme. E2E tests set this |
| `MFA_REQUIRED_FOR_EVERYONE` | no | unset (= on) | On, every sign-in owes a second factor (an authenticator-app code or a passkey), whatever the workspace's MFA policy says. `0` leaves it to each workspace's policy, and is the rollback. Unset is off only under `AUTH_TEST_MODE=1`. See [MFA and session security](./mfa-session-security.md) |
| `AUTH_REQUIRE_EMAIL_VERIFICATION` | no | unset | `1` rejects credentials login when `User.emailVerified` is null. Default OFF so existing deployments behave unchanged. **On in production** (owner decision, 2026-12-29): `deploy/docker-compose.prod.yml` sets it on the `app` service, which overrides the env file |
| `RATE_LIMIT_ENABLED` | no | unset (= enabled) | `0` disables both rate-limit gates. Operator kill switch |
| `RATE_LIMIT_MODE` | no | `upstash` | `memory` to use in-process fallback (dev/CI) |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | if `RATE_LIMIT_MODE=upstash` | — | Rate-limit backing store |
| `APP_URL` | no but recommended | unset | Base URL used to construct verification links in outbound email. Unset → relative URL which most mail clients won't render as clickable |
| `SMTP_FROM` / `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | if real email is needed | none — `SMTP_FROM` must be an address on a domain your relay has verified, or it rejects every message `550 ... domain is not verified`. Unset, senders fall back to `UNCONFIGURED_SENDER` in `src/lib/email/sender-identity.ts`, which is a placeholder and delivers nowhere | `src/lib/mailer.ts` picks `NodemailerProvider` when `SMTP_HOST` is set; otherwise `ConsoleEmailProvider` logs the message to stdout |
| `APP_HOSTS` | no | `app.inflect.bg,app.infleqt.io` | Comma-separated exact host names the main product is served on besides the one in `APP_URL` (`src/lib/http/own-hosts.ts`). A sign-in started on one ends on it, a passkey works on the one it was made on, and the page editor connects from it. Each needs its own callback addresses at Google and Microsoft. See [the domain move](runbooks/app-domain-move.md) |
| `AUDIT_EDITION_HOSTS` | no | `audit.infleqt.io` | Comma-separated exact host names that are Infleqt Audit. On such a host the sign-in page carries that name, offers no public sign-up, and the register route refuses a new organization (`SIGN_UP_BY_INVITATION_ONLY`); verification and reset emails asked for there link to it. A sign-in started on such a host ends on it, by every method: NextAuth and the SSO routes answer on that host (`signInOrigin`), so each listed host needs its own callback address registered with Google, Microsoft and a workspace's identity provider. A host never decides what a signed-in person may reach — the organization's edition does (`src/lib/edition/`) |
| `AUDIT_EDITION_SMTP_FROM` | no | `SMTP_FROM` | The sender an Infleqt Audit workspace's own email defaults to. Must be an address the relay has verified |

## Operational caveats

- **`AUTH_REQUIRE_EMAIL_VERIFICATION=1` requires a working mailer.**
  Otherwise newly-registered users can't log in. Test SMTP before
  flipping this flag in prod.
- **`AUTH_TEST_MODE=1` bypasses both credentials rate-limit gates.**
  Never set in prod except as a rollback measure. Prefer
  `AUTH_REQUIRE_EMAIL_VERIFICATION=0` + OAuth-only if that's the goal.
- **Mailer failure does not fail register.** The token row is written
  before `sendEmail` runs; SMTP errors are swallowed inside
  `issueEmailVerification`. Two operator-facing signals fire on
  every send attempt — alert on either when SMTP is unreliable:
  - **OTel counter** `auth.verification_email.failed{flow=register|resend}`
    (paired with `.sent`). Non-zero `.failed` ahead of flipping
    `AUTH_REQUIRE_EMAIL_VERIFICATION=1` locks real users out of
    verification.
  - **Structured pino warn** `event=verification_email_send_failed`
    with `flow`, `userId`, and `error` fields.
- **Rate-limit counters reset on success.** A user who typo'd their
  password four times and then gets it right is not locked out. The
  attacker-who-just-learned-the-correct-password case is already past
  the point where more attempts matter.
- **Upstash failure → rate limit fails open.** Structured log line on
  every failure; alert on `component=rate-limit level=error` in Grafana.
- **Session version is the revocation mechanism.** Bump
  `User.sessionVersion` to force a user's active JWTs to be rejected
  on next request (or within 5 minutes, whichever comes first).

## Pre-prod checklist

Before flipping `AUTH_REQUIRE_EMAIL_VERIFICATION=1` in a live deployment:

- [ ] `SMTP_HOST` + creds set and verified with a test send
- [ ] `APP_URL` set to the canonical public URL (not a VM IP) so
      verification links are clickable in email clients
- [ ] Existing users without `emailVerified` audited — either backfill
      `emailVerified` for known-good accounts or communicate the flow
- [ ] Rate-limit config (`RATE_LIMIT_MODE=upstash` + creds) validated
      against a live Upstash project
- [ ] Audit action grep (`AUTH_LOGIN_*`, `AUTH_EMAIL_*`) wired into
      whatever dashboards / alerting the compliance team relies on
- [ ] `/api/auth/verify-email` verified reachable from the public
      internet (email links 302 back to `APP_URL/login`)
