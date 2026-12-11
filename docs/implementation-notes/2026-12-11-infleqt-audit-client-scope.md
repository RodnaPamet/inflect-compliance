# 2026-12-11 — Infleqt Audit 2b: the Client's level and scope

**Commit:** see PR for #6232 (Infleqt Audit 2b)

## Design

A Client is a person at the audited company. Owner decisions 8 and 19 gave the
role two levels on the membership: a manager sees all of the company's
requests and reassigns them, a contributor sees the ones asked of it. 2b
stores the level and writes the one set of rules that decides what a Client
reads and does. The Client's pages and routes are Phase 3; nothing here is
reachable by a Client yet, because no route calls it and no writer makes a
Client until 2c.

```
TenantMembership.clientLevel ──(getClientCtx, fresh)──▶ ctx.client.level
                                                          │
            src/lib/client/scope-rules.ts  (pure, client-safe: the rules)
                                                          │
            src/app-layer/policies/client-scope.ts  (the one reader)
              assertClientMay(ctx, requestId, facts, action)   → 404 / 403 / 409
              assertClientMayAddColleagues(…)                  → ids added
              clientEvidenceRequestWhere(ctx)                  → Prisma where
```

| | Manager | Contributor |
| --- | --- | --- |
| Reads | every request Open, Submitted, Returned or Accepted | those asked of it, in the same statuses |
| Links evidence, submits, comments | on a request asked of them | on a request asked of it |
| Adds colleagues | while Open or Returned | never |

- **Visible statuses are an allowlist.** A draft is the auditors' working
  copy and a cancelled request is withdrawn; a new status is not a Client's
  until it is named.
- **An unseen request is missing.** `NOT_VISIBLE` is a 404, so a Client cannot
  learn that a draft or a colleague's request exists. It still writes an
  `AUTHZ_DENIED` row, like the other refusals about who acts (`NOT_ASKED`,
  `NOT_A_MANAGER`). A refusal about when (`WRONG_STATUS`, `AUDIT_READ_ONLY`)
  writes none, as the auditor-side request policy does.
- **Adding colleagues only adds.** The result is the current requestees plus
  the new ones, every new one an ACTIVE Client of the workspace, and the
  request still names at most five people to answer it. Naming only people
  already on it is refused (`NOTHING_ADDED`), not a silent no-op.
- **A Client is an eligible requestee.** `readEligibility` admits an ACTIVE
  Client without `evidence.upload`, which the role does not hold. The general
  request routes still refuse a Client (`getTenantCtx` refuses the role), so
  this only lets an auditor send a request to one.
- **No `ctx.client`, nothing.** The where-builder returns `{ id: { in: [] } }`
  and every assert refuses as not visible, whatever the role says.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261211190000_client_level/` | `ClientLevel` type, the column, the CHECK (validated: no CLIENT row exists) |
| `prisma/schema/enums.prisma`, `auth.prisma` | the enum and `TenantMembership.clientLevel` |
| `src/lib/client/scope-rules.ts` | the rules: read, link, submit, comment, reassign; the reassignment rule |
| `src/app-layer/policies/client-scope.ts` | the asserts and the where-builder |
| `src/app-layer/types.ts`, `context.ts` | `ctx.client`, read fresh by `getClientCtx`; `CLIENT_LEVEL_UNREADABLE` |
| `src/app-layer/usecases/audit-evidence-requests.ts` | an ACTIVE Client is an eligible requestee |
| `src/data/error-i18n/bg.json` | Bulgarian for the new and changed sentences |

## Decisions

- **Owner decisions 44-47** (2026-12-11): a Client sees requests from Open
  onward; any requestee may submit; a manager reads and reassigns a request
  not asked of them, and adds themselves to act on it; reassignment only adds.
- **Comments follow linking's rule of who, not its rule of when.** A person a
  request is asked of may comment in every status they see, Accepted included,
  as the auditor side can. Only the audit going read-only stops it.
- **The level column has no writer here.** The firm's invitation (2c) sets it
  when it creates the membership. No path changes a level yet.
- **The CHECK is validated in its own migration**, unlike the built-in-scope
  CHECKs, because the column is new and no CLIENT membership exists: there is
  no row that could fail it.
