# 2026-12-13 — Agent 365 Step 5a: the member's Microsoft sign-in for Work IQ

## Design

Work IQ accepts only a person's delegated token. Entra's agent on-behalf-of
flow (Step 5b) needs that token to be issued for the customer's BLUEPRINT:
`aud` must be the blueprint's client id, or Entra refuses with AADSTS50013. The
blueprint cannot sign anybody in, so the customer's own web app does (owner
decision 2). Its id and secret go on the Agent 365 connection.

```
agent page ─ Connect ─▶ POST /api/t/:slug/agent-365/work-iq
                         ├─ seal flow {slug, userId, agentId, PKCE verifier} → HttpOnly cookie on the callback path
                         └─ { authorizeUrl }  (customer app, blueprint scope, S256, no offline_access)
browser ─▶ login.microsoftonline.com/<tenant> ─▶ /api/integrations/agent-365/work-iq/callback
                         ├─ flow cookie must match state; session user must equal flow user
                         ├─ exchange the code (safeFetch): tid, aud ∈ blueprint, scp, oid, not app; ≤ 2 h
                         ├─ oid must equal the member's directory-sync account (resolveOwnerSponsor)
                         └─ stage Agent365WorkIqToken (encrypted), replacing the member's staged one
next run ─ claimWorkIqTokenForRun (5b, at admission) ─▶ runId set, conditional on staged and live
run settles ─ trigger agent365_work_iq_token_erase() ─▶ row deleted
data-lifecycle ─ deleteExpiredWorkIqTokens() ─▶ expired rows deleted
```

Every round trip ends in a redirect to the agent page with `?workiq=<outcome>`.
There are eight outcomes, each one sentence in the UI.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/agentic.prisma`, migration `20261213140000_agent365_work_iq_token` | The table, the one-staged-per-member partial unique index, the claim CHECK, RLS, and the SECURITY DEFINER settle trigger |
| `src/lib/security/encrypted-fields.ts` | `tokenEncrypted` in the Epic B manifest |
| `providers/microsoft-agent-365/{index,work-iq-flow,work-iq-consent}.ts`, `config-schema.ts` | The connection's sign-in app fields; the sealed flow cookie; the authorize URL and the checked code exchange |
| `usecases/agent-365-work-iq.ts` | The only writer: status, start, complete, disconnect, claim, read for a run, and the sweep |
| `api/t/[tenantSlug]/agent-365/work-iq/route.ts`, `api/integrations/agent-365/work-iq/callback/route.ts` | The member routes and the callback |
| `jobs/executor-registry.ts` | `data-lifecycle` runs the sweep |
| `tabs/WorkIqConnectSection.tsx`, `tabs/leave-for-microsoft.ts` | The section in the Agent 365 card, and the navigation seam a rendered test replaces |

## Decisions

- **The token is held for one run, and the database erases it.** Owner
  decision 3 is "Run only", and a trigger is what enforces it. A staged row
  waits for the member's next run; the claim sets `runId` once, conditional on
  the row still being staged and live. Any write that settles the run
  deletes the row. That includes an operator's Abort, the reaper and a raw
  update, which is why it is a trigger and not a call in the settle helpers.
  No `offline_access` is requested, so no refresh token exists to keep, and a
  stray one in the response is never read.
- **Their own account, by the sponsor's match.** Owner decision 5. The token's
  `oid` must equal the member's account in the blueprint tenant's Entra
  directory sync, matched by exact email to exactly one account. This is
  `resolveOwnerSponsor`, reused rather than rewritten, so the two cannot
  disagree about who a member is in Entra. A mismatch stores nothing and is
  audited with its code. `prompt=select_account` lets a member who holds
  several Microsoft accounts choose the right one.
- **Signature not verified, claims checked.** The token arrives over TLS from
  Entra, in answer to our own code exchange. Its claims are read only to
  REFUSE a token that is not what was asked for: wrong tenant, wrong audience,
  an app token, no `oid`. Work IQ and Entra's on-behalf-of endpoint verify the
  token itself. The reader says this in its docblock so that nobody reuses it
  to decide who somebody else is.
- **The scope is configurable.** The default, `api://<blueprint>/access_agent`,
  follows Microsoft's ASP.NET sample. A blueprint that exposes another scope
  sets `workIqUserScope`, which must match `api://<host>/<name>` and cannot
  carry a second scope. The accepted audiences are that resource and, for a
  GUID resource, the bare id that Entra writes in v2 tokens.
- **The route gate is the run pages' gate.** The routes take `admin.view` or
  `admin.agent_registry_view`. The usecase then requires a PERSON with the
  role-tier write, which is the floor for starting a run. An API key, an agent
  and a job are refused, because only the member can sign in as themselves.
- **The callback is not a tenant route.** Its path is fixed, because it is the
  redirect URI registered on the customer's app. It authorises through the
  sealed flow and `getTenantCtx` for the slug inside that flow.
- **Nothing calls Work IQ yet.** 5a stops at the staged and claimed token. The
  on-behalf-of exchange, the MCP connection, the read/write classification and
  the ladder for writes are Step 5b.
