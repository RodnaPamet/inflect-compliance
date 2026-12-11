# 2026-12-11 — Infleqt Audit 2d: a Client always signs in with MFA

**Commit:** see the pull request for issue #6234.

## Design

A workspace's MFA policy (`DISABLED` / `OPTIONAL` / `REQUIRED`) decides
whether a member owes a code at sign-in. A Client is held to `REQUIRED`
whatever the workspace says, through one rule, `effectiveMfaPolicy`, in
`src/lib/auth/workspace-mfa.ts`:

```
effectiveMfaPolicy(workspacePolicy, membershipRole)
  = 'REQUIRED'          when the role is CLIENT
  = workspacePolicy     otherwise
```

Readers:

| Reader | What it decides |
| --- | --- |
| `auth.ts` sign-in, primary workspace | `mfaPending`: the whole session is held at the challenge |
| `workspacesAskingForCode` | every other workspace at sign-in, a workspace gained on refresh, and one beyond the capped claim (`workspaceStillAsksThisSession`) |
| `getUserMfaStatus` | `mfaRequired` on the enrolment page |

Sign-in reads the Client workspaces off the token's own membership claim
(`alwaysAskedTenantIds`) and adds them AFTER the policy reads, so a read that
throws (which otherwise fails open unless the workspace chose to fail closed)
still holds a Client.

## Files

| File | Role |
| --- | --- |
| `src/lib/auth/workspace-mfa.ts` | `effectiveMfaPolicy`, `alwaysAskedTenantIds`; `workspacesAskingForCode` reads the membership's role |
| `src/auth.ts` | primary and other workspaces: Clients pending from the claim |
| `src/app-layer/usecases/mfa.ts` | `getUserMfaStatus` reports Required for a Client |
| `src/app/t/[tenantSlug]/(app)/admin/members/ClientPeopleSection.tsx` | Reset MFA per Client, through the existing route |
| `src/app/t/[tenantSlug]/(app)/admin/security/page.tsx` | audit edition: the policy does not apply to Clients |

## Decisions

- **Every sign-in method, SSO included** (owner decision 52). The workspace's
  SSO may already have asked for a second factor, but Inflect cannot see it;
  one rule with no exception is the one that can be held.
- **Reset by a partner or manager** (owner decision 53), through
  `DELETE /security/mfa/enroll`, which already admits an admin resetting any
  member who is not an Owner or AI admin, emails the person and audits it. No
  new route or key.
- **No new column and no policy value.** A Client's requirement is a property
  of the role, not a setting anybody can turn down; storing it would make it
  writable.
- **The workspace setting is unchanged and still governs the firm's own
  people** in that workspace. The Security page says so in the audit edition.
