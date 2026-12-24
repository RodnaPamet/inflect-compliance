# 2026-12-22 — The MFA hold is applied on the server as well as at the edge

## Design

A session that still owes a workspace its code is held in two places by one rule.
The edge holds pages and APIs by path. The server gates (`getTenantCtx`,
`getLegacyCtx`, `getTenantServerContext`, `getOrgCtx`, `getOrgServerContext`) ask
the session's own claims through `src/lib/auth/session-mfa.ts` and
`workspaceStillAsksThisSession`. The challenge and enrolment paths are exempt in
both, by `isMfaAllowedPath` and `isOwnMfaPage`.

| Scope | Waits for |
| --- | --- |
| A workspace | its own code, and the primary workspace's |
| An organization, the organization list and creation | every code the session owes |
| Password change | every code the session owes |
| Display name, photo | the primary workspace's code |

An SSO-scoped session is refused the organization list, organization creation and
accepting an invitation (`src/lib/account/sso-scope.ts`), as `getOrgCtx` already
refused it a named organization.

## Files

| File | Role |
| --- | --- |
| `src/lib/auth/session-mfa.ts` | What a session's claims say it owes, and which challenge comes next |
| `src/lib/auth/workspace-mfa.ts` | The per-workspace question, now asked with the primary's flag |
| `src/lib/auth/guard.ts` | `isStaticAsset`: a static file is public by where it lives |
| `src/lib/account/sso-scope.ts` | The account-level refusals no context builder makes |
| `src/app-layer/usecases/mfa-enrollment.ts` | A verified enrollment is never started over; removing one's own needs this session's pass |
| `src/lib/security/rate-limit.ts` | `MFA_WRONG_CODE_LIMIT`, `refundRateLimitAttempt` |

## Decisions

- **The MFA claims are required parameters** of the two server-component gates and
  of `assertAccountWideWriteInScope`, so a new caller cannot forget them.
- **Removing one's own authenticator ignores the membership claim.** The claim
  answers what was asked at sign-in; an authenticator added afterwards was never
  proven by this session. Resetting somebody else's keeps the claim's answer.
- **A session held at the challenge keeps one way to a new password**: the emailed
  reset link, which proves the mailbox and revokes every session.
- **The per-person ceiling counts wrong codes only.** An attempt is charged before
  the code is read and given back when it is correct, so concurrent attempts stay
  inside the limit and a member of many workspaces is not locked out by entering
  one correct code in each. No correct code clears it.
- **`/api/org` answers 403, not `getOrgCtx`'s 404**: no organization is named, so
  there is nothing whose existence the answer could give away.
