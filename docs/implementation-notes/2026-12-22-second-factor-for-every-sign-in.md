# 2026-12-22 — A second factor at every sign-in

**Commit:** `feat(auth): every sign-in owes a second factor`

## Design

The owner asked for an authenticator code (or a passkey) at every sign-in, with
sessions kept open so nobody is asked often. MFA was a per-workspace choice that
defaulted to off, so the rule could not be a default on that column: a workspace
created later, or one whose owner chose Disabled, would be outside it.

`everySignInOwesACode()` (`src/lib/auth/second-factor-floor.ts`) is a floor under
the policy. The sign-in branch of the `jwt` callback sets `mfaPending` from it
before anything is read, and everything that already holds a pending primary
(edge, context builders, layouts) holds it unchanged. A workspace's policy still
decides whether that workspace asks a session that gave its code elsewhere.

```
sign-in (any method) -> mfaPending at the primary workspace
   enrolled      -> challenge  -> pass on UserSession -> open for 30 days
   not enrolled  -> set-up     -> the set-up code IS the pass -> same
```

Session length did not change: 30 days from the sign-in, or the workspace's
shorter maximum.

## Files

| File | Role |
| --- | --- |
| `src/lib/auth/second-factor-floor.ts` | The rule, and the only reader of `MFA_REQUIRED_FOR_EVERYONE` |
| `src/auth.ts` | Sets the flag at sign-in; keeps it honest when the primary workspace changes |
| `src/app-layer/usecases/mfa-enrollment.ts` | A verified set-up records this session's pass |
| `src/app-layer/usecases/mfa.ts` | The status and settings reads say the floor is on |
| `security/mfa/page.tsx`, `auth/mfa/page.tsx` | Set-up carries on to where the sign-in was going |
| `admin/security/page.tsx` | Says every sign-in is asked, so "Disabled" does not mislead |

## Decisions

- **A floor, not a migration of `mfaPolicy`.** Writing REQUIRED into every
  workspace would ask a person in five workspaces for five codes and five
  enrolments, and the next workspace would start outside it.
- **The primary workspace holds it.** Enrolment is per workspace, so the code has
  to belong to one; the primary already held the whole session.
- **The set-up code counts as the pass.** A TOTP code is accepted once, so the
  challenge after set-up made a person wait up to 30 seconds for a second code.
- **Sessions open at deploy carry on.** They end within 30 days; Revoke All
  forces it at once. Ending everybody's session was not asked for.
- **Removing one's own authenticator stays allowed** outside REQUIRED. It needs a
  session that gave a code, and it is the only way a sole Owner moves to a new
  phone. The next sign-in asks for a set-up again.
- **Off under `AUTH_TEST_MODE=1` unless set.** The browser and scan harnesses sign
  in with a password and hold no authenticator; production never sets that flag.
- **Not covered:** an account with no workspace has nowhere to enrol, and is
  asked once it joins one. The first person to sign in with an un-enrolled
  account's password can enrol their own app, as with any first-use enrolment.
