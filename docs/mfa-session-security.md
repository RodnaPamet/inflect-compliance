# MFA & Session Security — Architecture & Operations Guide

## Overview

Epic 4 implements tenant-level MFA enforcement, two second factors (an authenticator app and a passkey), session revocation, and brute-force protections. All features are tenant-scoped with server-side enforcement only.

**Every sign-in owes one second factor** (owner decision, 2026-12-22), an
authenticator-app code or a [passkey](#passkeys), whatever the
method (password, Google, Microsoft or a workspace's SSO) and whatever the
workspace's policy says. `everySignInOwesACode()` in
`src/lib/auth/second-factor-floor.ts` is the one reader of that rule, and a
tenant's `mfaPolicy` only adds to it: it decides whether that workspace also
asks a person whose session gave its code in another one.

The *policy* is tenant-scoped; the *enforcement* is not. `mfaPending` is set
at sign-in and then rides the session, so the edge
gate applies it to every authenticated request the user makes — tenant routes,
the 93 flat API routes, `/api/org/**` and `/api/admin` alike. Until #2223 the
gate was keyed on the `/t/` URL prefix instead, which left everything outside
that prefix reachable mid-challenge — including `GET /api/audit-log` and
`GET /api/evidence`. The allowlist (`isMfaAllowedPath` in
`src/lib/auth/guard.ts`) is the only thing that softens enforcement, and it
holds just the challenge page, the enrolment page, their APIs, and
`/api/auth/`. Public and machine-caller paths need no entry: `isPublicPath`
returns them before the JWT is read. A static file is public by where it lives
(a file at the root, `/_next`, a directory of `public/`), never by the extension
its path ends in: an app or API path may end in anything.

The edge is not the only holder. `getTenantCtx`, `getLegacyCtx`,
`getTenantServerContext`, `getOrgCtx` and `getOrgServerContext` refuse a session
whose primary workspace still waits for its code, and the workspace and
organization layouts send its pages to the challenge that is owed
(`src/lib/auth/session-mfa.ts`). The routes that build no context ask for
themselves: the password change and `/api/org` refuse while ANY workspace's code
is owed, a name or photo change while the primary's is. The session's claim
names at most 50 workspaces; when it was cut short, the password change,
`/api/org` and the two organization gates read the workspaces past it from the
database and ask those too. The challenge and enrolment pages and APIs stay
reachable throughout.

## Architecture

```
Login → JWT callback
 ├─ primary workspace → mfaPending=true → challenge, or set-up when not enrolled
 └─ every other workspace, by its own policy
     ├─ DISABLED, or OPTIONAL + not enrolled there → nothing more
     └─ OPTIONAL + enrolled there, or REQUIRED → mfaPendingTenantIds

Middleware intercepts EVERY authenticated request when mfaPending=true
 ├─ Pages → redirect to /t/[slug]/auth/mfa   (slug from the URL, else the token)
 ├─ APIs → 403 "MFA verification required"
 └─ MFA challenge + enrolment + /api/auth/ → allowed (exempt)

Session revocation: sessionVersion bump (all of a person's JWTs) or
UserSession.revokedAt (one sign-in each, named by the JWT's userSessionId)
 └─ JWT callback detects either → SessionRevokedError → no session
```

## Every sign-in owes one code

"Code" below means either factor: a passkey is owed, given and recorded exactly as
a TOTP code is.

The code is owed in the session's PRIMARY workspace (the oldest membership; an
SSO session has only its own), so a person in five workspaces that ask for
nothing themselves gives one code, not five. Somebody not enrolled there is
sent to set up an authenticator app or a passkey, and completing the set-up is
that session's pass: nobody enrols and is then asked again.

- **Once per sign-in.** A session lasts 30 days from the sign-in unless the
  workspace set a shorter maximum age, and nothing asks for the code again
  before it ends.
- **A failed policy read does not let anybody through.** The floor is not read
  from the database, so `mfaFailClosed` now matters only for the other
  workspaces, and for a deployment with the floor off.
- **If the primary workspace changes during a session** (the person left it),
  the new primary asks only when this session has given no code anywhere.
- **Sessions open when the rule arrived continue** until they end. Revoke All
  on the security page makes a workspace's members sign in again at once.
- **An account with no workspace** has nowhere to enrol and reaches no
  workspace data. It is asked at its first sign-in after it joins one.
- **`MFA_REQUIRED_FOR_EVERYONE=0` turns the rule off** for the deployment,
  leaving each workspace's policy. Unset is ON, except under
  `AUTH_TEST_MODE=1`, whose harnesses sign in with a password and no phone.

Known limits: the first person to sign in with a not-yet-enrolled account's
password can enrol their own factor, so the rule protects an account
from its first set-up on. There are no backup codes; an Owner or Admin resets
a member's enrolment on the Members page, and only another Owner resets an
Owner's. A second factor held on another device (a passkey beside the app) is
what keeps a sole Owner from needing the operator.

## Which workspaces ask, and how a challenge clears

MFA is asked of every workspace a session can reach, not only the one it
signed in to (`src/lib/auth/workspace-mfa.ts`). `mfaPending` is the PRIMARY
workspace's flag (the oldest membership) and holds the whole session at its
challenge; every other workspace whose policy wants a code is listed in the
token's `mfaPendingTenantIds`, and the edge holds that workspace's paths until
its own challenge is passed. A workspace past the `MAX_JWT_MEMBERSHIPS` claim
cap is not in the token at all, so `getTenantCtx` asks it at the server gate
(`workspaceStillAsksThisSession`): an API request gets the edge's own 403 and a
page is sent to that workspace's challenge.

A pass belongs to the session that answered it. `verifyMfaChallenge` appends
the workspace to `UserSession.mfaPassedTenantIds` on the token's own session
row, and the `jwt` callback clears a pending workspace only from that row, so
passing the challenge on one device clears nothing on another, and a request
that names no live session of the user cannot pass. A TOTP code is accepted
once: `UserMfaEnrollment.lastAcceptedTotpStep` records the step of the last
accepted code, and a code is accepted only for a later step, through a
conditional update. Enrolment verification records its step too.

A read that fails while the callback checks whether a challenge was passed
leaves the workspace pending, for every tenant. The tenant's `mfaFailClosed`
switch governs only the sign-in policy read — whether a session is admitted
when the policy itself cannot be read. The flag has its own one-column read,
ahead of the policy read, so a failure of the policy read does not also hide
the flag; when both fail, the token keeps the value a previous pass read.

## MFA Policy Modes

What each policy asks of a workspace that is not the session's primary one (and
of every workspace when the floor is off):

| Policy | Not Enrolled | Enrolled (verified) | Admin Protection |
|--------|-------------|-------------------|------------------|
| **DISABLED** | Full access | Full access | None needed |
| **OPTIONAL** | Full access | Challenge at login | — |
| **REQUIRED** | Redirect to enrollment | Challenge at login | Anti-lockout check |

## TOTP Enrollment

- **Algorithm**: RFC 6238 (SHA-1, 30s step, 6 digits)
- **Crypto**: Pure Node.js `crypto` — no external TOTP library
- **Storage**: AES-256-GCM encrypted secrets, HKDF-derived keys from `AUTH_SECRET`
- **Never logged**: TOTP codes, secrets, otpauth URIs

### Enrollment Flow
1. `POST /security/mfa/enroll/start` → generates secret, returns `otpauthUrl` + `secret`
2. User scans QR or copies setup key into authenticator app
3. `POST /security/mfa/enroll/verify` → verifies first code, marks enrollment as verified
   and records this session's pass for the workspace
4. On every later login → challenge page

A verified enrollment is never started over: `enroll/start` answers 409 until it
is removed. Removing one's own needs a session that gave this workspace's code
(its `UserSession` row lists the workspace), so a session opened before the
authenticator was added passes the challenge first; the refusal names
`MFA_CHALLENGE_REQUIRED` and the page links to the challenge. Under a DISABLED
policy, or for an enrollment never finished, no code is asked for. With the
floor on, somebody who removes their authenticator sets one up again at their
next sign-in, which is how a person moves to a new phone.

## Passkeys

A passkey (WebAuthn) is the other second factor, held in `UserPasskey` and
handled by `src/app-layer/usecases/passkeys.ts` over `@simplewebauthn/server`.
It is a second factor only: nobody signs in with a passkey alone. "Does this
person hold a second factor here?" is asked in one place,
`src/lib/auth/second-factors.ts`, so no policy counts one kind and misses the
other.

- **Per person and workspace**, as the authenticator is, because a workspace's own
  identity provider can sign somebody in to that workspace alone. At most ten.
- **Tied to a host.** A passkey belongs to the host it was made on (its RP ID).
  That is the request's host, and only when the deployment itself
  names it: `NEXTAUTH_URL`, `AUTH_URL`, `APP_URL`, `APP_HOSTS` or `AUDIT_EDITION_HOSTS`
  (`src/lib/auth/passkey-host.ts`). Any other host, a plain-http one or an IP
  address gets no passkeys, and the authenticator works there.
- **It may answer on our other hosts.** The challenge asks for a passkey made on
  this host first, else for one made on another host of this deployment. A
  browser allows the second when `/.well-known/webauthn` on the passkey's own host
  lists the page's origin (WebAuthn Level 3, related origins). A browser or
  password manager that does not support this refuses, and the page points to the
  host the passkey was made on and still offers the person's phone. So after a change of the production host name the
  old host must keep answering that path itself, never with a redirect, and people
  whose browser refuses need another factor
  ([the domain move](runbooks/app-domain-move.md)).
- **On a phone, by a QR code of our own** (`usecases/passkey-phone.ts`, owner decision,
  2026-12-29). The browser's own code needs Bluetooth and is missing in Firefox on
  Linux; ours shows in every browser. The phone opens `/passkey#<secret>`, signed in
  to nothing, uses or makes the passkey there and shows a six-digit number. The number
  is typed on the computer that asked, and only then is a passkey added or a pass
  recorded. **What it gives up:** Bluetooth proves the phone is beside the computer and
  a link cannot, so somebody with the password can send their code to the account's
  owner. They still need the number back, which is what an authenticator code is worth
  too. A passkey used directly in the browser keeps its full protection. The link is
  hashed at rest, bound to the session, workspace and host, and good for five minutes,
  one answer and five tries at the number.
- **User verification is required** at both ends: the device asks for a
  fingerprint, a face or a PIN each time.
- **The challenge is single use**, lives five minutes and is stored hashed in
  `VerificationToken`, bound to its purpose, person, workspace, session and host.
- **Attestation is not asked for**, so any maker's authenticator is accepted.
- **Attempts are shared with codes**: the challenge spends the same two budgets
  as a code (see [Brute-Force Protection](#brute-force-protection)).

Adding a factor, of either kind, when the person already holds one needs a
session that gave it (`assertMayAddSecondFactor`), refused with
`MFA_CHALLENGE_REQUIRED` otherwise. Only the first set-up is open while a code is
owed; without this, a stolen password could add a passkey and answer the
challenge with it. While the primary workspace holds the session, only the
primary's own set-up is open.

Removing one's own takes the same proof, and under REQUIRED, or for a Client
whatever the policy, the last factor stays: the server answers 409
`LAST_SECOND_FACTOR_STAYS` (`removeOwnSecondFactor`), counting the authenticator
and every passkey, and two removals at once take turns. A passkey is removed one
at a time. An administrator's reset (`DELETE /security/mfa/enroll?userId=…`)
removes the member's authenticator and every passkey they hold in the workspace.

## Session Revocation

**Strategy**: two mechanisms, both checked by the JWT callback in `src/auth.ts`, which throws `SessionRevokedError` on either.

- `User.sessionVersion` — incrementing it invalidates every JWT the person holds, the one making the request included. It is how "revoke everything" works.
- `UserSession.revokedAt` — one row per sign-in, named by the JWT's `userSessionId`. Stamping rows revokes those sign-ins only, which is the only way to sign out a person's other sessions and keep the current one.

A session belongs to the person, not to a tenant, so either mechanism signs the person out of every workspace. Logic lives in `src/app-layer/usecases/session-security.ts`.

An administrator reaches that far only for a member who joined the workspace themselves, or who belongs to no other customer (`docs/epic-1-access-control.md`, "How far an administrator's act reaches"). For anybody else the sign-ins opened for this workspace are revoked (`UserSession.tenantId`), `sessionVersion` is left alone, and the result says so. A sign-in they opened for another workspace stays live, so to end their access here, deactivate the membership.

### Endpoints

| Endpoint | Access | What it revokes | Audit Event |
|----------|--------|-----------------|-------------|
| `POST /security/sessions/revoke-current` | Self | Every session of the caller's except the one making the request. When that session cannot be identified (no live `UserSession` row for the token's `userSessionId`), every session, and the response says `currentSessionKept: false` | `OTHER_SESSIONS_REVOKED`, or `CURRENT_SESSION_REVOKED` when nothing could be kept |
| `POST /security/sessions/revoke-user` | Admin | Every session of one member, or only those opened for this workspace: the response's `reach` is `EVERYWHERE` or `THIS_WORKSPACE`, and `newSessionVersion` is `null` for the second | `SESSIONS_REVOKED_FOR_USER` |
| `POST /security/sessions/revoke-all` | Admin | Every session of the tenant's ACTIVE members; the caller's current session is kept as above. `usersLimitedToThisWorkspace` counts the members who lost only the sessions opened for this workspace | `ALL_TENANT_SESSIONS_REVOKED` |

## Brute-Force Protection

### MFA Challenge Verify
- **Per person and workspace**: 5 attempts per 15 minutes, then a 5 minute lockout. A correct code clears that workspace's count and no other.
- **Per person, wrong codes across every workspace**: 10 per hour, then a 30 minute lockout. A correct code is not counted, and clears nothing.

### MFA Enrollment Verify
- **Limit**: 10 attempts per 15 minutes
- **No lockout** (enrollment is less sensitive than login-time challenge)

### Implementation
In-memory sliding-window rate limiter (`src/lib/security/rate-limit.ts`). For multi-instance deployments, swap to Redis-backed limiter.

## Anti-Lockout Safeguards

### REQUIRED Policy Guard
When enabling REQUIRED MFA policy, the system verifies at least one admin in the tenant has a second factor (a verified authenticator or a passkey). This prevents all admins from being locked out.

**Error**: `"Cannot enable REQUIRED MFA: at least one admin must be enrolled in MFA first."`

### Break-Glass Recovery
- Local login remains accessible for SSO-bypass if configured
- Admin can always downgrade policy from REQUIRED → OPTIONAL → DISABLED
- Session revocation does not affect login ability (login page is public)

## Audit Events

These are the audit events actually emitted today (via `logEvent`):

| Event | When | Emitted from |
|-------|------|--------------|
| `MFA_CHALLENGE_PASSED` | Successful login-time MFA challenge | `mfa-challenge.ts` |
| `MFA_CHALLENGE_FAILED` | Failed login-time MFA challenge | `mfa-challenge.ts` |
| `MFA_ENROLLMENT_STARTED` | A person starts an authenticator set-up | `mfa-enrollment.ts` |
| `MFA_ENROLLED` | An authenticator set-up is completed, or a passkey is added | `mfa-enrollment.ts`, `passkeys.ts` |
| `MFA_REMOVED` | An authenticator or a passkey is removed, by its owner or by an administrator's reset | `mfa-enrollment.ts`, `passkeys.ts` |
| `OTHER_SESSIONS_REVOKED` | User signs out their other sessions | session-revoke routes |
| `CURRENT_SESSION_REVOKED` | User revokes all own sessions, the current one included | session-revoke routes |
| `SESSIONS_REVOKED_FOR_USER` | Admin revokes a user's sessions | session-revoke routes |
| `ALL_TENANT_SESSIONS_REVOKED` | Admin revokes all tenant sessions | session-revoke routes |
| `MFA_POLICY_CHANGED` | The tenant MFA policy changes; `detailsJson.before` / `after` carry the old and new policy | `mfa.ts` |
| `SESSION_MAX_AGE_CHANGED` | The tenant's maximum session age changes; `before` / `after` carry the old and new minutes (`null` is the default) | `mfa.ts` |

**Safety**: Audit details never contain TOTP codes, secrets, session tokens, otpauth URIs, or passkey credential ids.

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `AUTH_SECRET` | Used for TOTP secret encryption (AES-256-GCM with HKDF) |
| `MFA_REQUIRED_FOR_EVERYONE` | `0` leaves MFA to each workspace's policy; unset or `1`, every sign-in owes one second factor |
| `NODE_ENV` | Controls secure cookie flags |

## Routes Reference

### Admin Routes
| Route | Purpose |
|-------|---------|
| `/t/[slug]/admin/security` | Security settings page (MFA policy + session management) |

### User Routes
| Route | Purpose |
|-------|---------|
| `/t/[slug]/security/mfa` | MFA enrollment and status |
| `/t/[slug]/auth/mfa` | MFA challenge page (during login flow) |

### API Routes
| Method | Route | Purpose |
|--------|-------|---------|
| GET | `/security/mfa/policy` | Read tenant MFA policy |
| PUT | `/security/mfa/policy` | Update tenant MFA policy (admin) |
| POST | `/security/mfa/enroll/start` | Start TOTP enrollment |
| POST | `/security/mfa/enroll/verify` | Verify enrollment code |
| GET | `/security/mfa/enroll` | Get enrollment status |
| DELETE | `/security/mfa/enroll` | Remove one's own authenticator, or reset a member's MFA (admin) |
| POST | `/security/mfa/enroll/passkey/start` | Options for making a passkey |
| POST | `/security/mfa/enroll/passkey/verify` | Check and keep the passkey |
| POST | `/security/mfa/{enroll,challenge}/passkey/phone/start` | A QR code's secret, to add or use a passkey on one's phone |
| POST | `/security/mfa/{enroll,challenge}/passkey/phone/verify` | Hand in the number the phone shows |
| POST | `/api/auth/passkey-phone/{open,answer}` | The phone's side, by the secret alone (not under the workspace) |
| DELETE | `/security/mfa/enroll/passkeys/[passkeyId]` | Remove one of one's own passkeys |
| POST | `/security/mfa/challenge/verify` | Login-time TOTP challenge |
| POST | `/security/mfa/challenge/passkey/start` | Options for answering with a passkey |
| POST | `/security/mfa/challenge/passkey/verify` | Login-time passkey challenge |
| POST | `/security/sessions/revoke-current` | Revoke own sessions |
| POST | `/security/sessions/revoke-user` | Revoke user sessions (admin) |
| POST | `/security/sessions/revoke-all` | Revoke all tenant sessions (admin) |

## Future Work (Non-Blocking)

- **Backup codes**: Not implemented. Add as an alternative 2FA method when the user loses their authenticator. Requires schema addition and separate verify flow.
- **Redis rate limiting**: Current in-memory limiter works for single-instance. For HA/multi-instance, replace with Redis-backed sliding window.
