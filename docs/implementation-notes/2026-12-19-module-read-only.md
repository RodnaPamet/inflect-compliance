# 2026-12-19 — The module gate reads the commercial term (Inflect Business P12.1b)

## Design

P12.1a recorded an organization's commercial term per module (FULL,
READ_ONLY, NONE) and granted nothing with it. This increment makes the term
the module gate's fourth term, beside the release flag, the organization's
grant and the workspace's opt-out:

```
flag ─ grant ─ term (NONE drops) ─ opt-out ─┬─ FULL      → held, every key, every path
                                            └─ READ_ONLY → readable, reading keys, GET/HEAD only
```

`accessByWorkspace` in `src/lib/server/module-grants.server.ts` returns
`{ full, readOnly }` per workspace. The subscriptions are read once per
organization, only for a module that is both granted and commercially
governed (PM is not), so a workspace the flag names for nothing still costs no
query.

Who sees READ_ONLY, and how:

| Surface | Reader | Read-only module |
| --- | --- | --- |
| Session and API-key context | `readModuleAccess` | in `heldModules` and `readOnlyModules`; keys masked to `view` / `*_view` |
| API gate | `assertModuleAdmitsRequest` | GET/HEAD admitted; other methods 403 `MODULE_READ_ONLY` |
| Page gate, data gate | `tenantSlugMayReadModule`, `assertTenantHoldsModule` | admitted |
| Navigation flags | `readHeldModuleFlags` | shown |
| Jobs | `readModuleJobAdmission` | paused, `MODULE_READ_ONLY` |
| Module outbox | `readModuleAccessByTenantIds` | held back, `MODULE_READ_ONLY` |
| System/job contexts, automation, email outbox, reminders, org console, public intake/booking/quote | FULL-only readers | not held |

## Files

| File | Role |
| --- | --- |
| `src/lib/server/module-grants.server.ts` | Fourth term; `WorkspaceModuleAccess`; read-only API gate; readable page and data gates |
| `src/lib/permissions.ts` | `withHeldModules(set, held, readOnly)`, `isModuleReadKey` |
| `src/lib/tenant-context.ts`, `src/lib/auth/api-key-auth.ts`, `src/app-layer/context.ts`, `src/app-layer/types.ts` | Carry `readOnlyModules` on the request context |
| `src/lib/modules/gate.ts` | `MODULE_READ_ONLY` job refusal |
| `src/app-layer/jobs/module-outbox-dispatch.ts` | Holds a read-only module's events back |
| `src/lib/modules/module-page.ts` | Page gate asks the readable question |

## Decisions

- **Read-only is enforced twice on writes, by the path and by the keys.** The
  API gate refuses a non-read method under the module's root before any
  handler, and the masked keys refuse in every `requirePermission` and usecase
  assert. Either alone would leave a gap: a route keyed on a reading key that
  writes, or a usecase reached outside the module's root.
- **A 403, not a 404, for a write to a read-only module.** The workspace knows
  the module (its pages are open), so a 404 would read as a broken link; the
  reason names the cause.
- **Every acting reader stays FULL-only.** Jobs, automation, the email outbox,
  reminders and the public links act without a person reading, so a lapsed
  term stops them. Widening one of them to read-only would turn a billing
  lapse into a cosmetic change.
- **Outbox events of a read-only module are held back, not deferred.** A
  deferred row stays unclaimed and sorts first in the oldest-first claim, so a
  long lapse would starve every other workspace. Like every hold-back, the
  event is never replayed when a payment restores the term: whether to
  reconcile its effect is the module's question, not the dispatcher's.
- **Masking keeps reading keys the person already held, never adds one.** A
  restricted ERP key (`payroll_view`) is kept for the person granted it; a
  review key (`finance_review`, `mail_review`) is not a reading key by name and
  is masked, so the finance queue and private mail review close during a lapse.
  Recovering data is the owner's export (P12.2), not a reopened route.
- **A hosted organization with no subscription now holds no module.** This is
  P12.1a's term applied; production is unaffected while the release flags name
  no workspace, and an internal preview workspace on a hosted deployment needs
  a `SANDBOX` subscription recorded through the platform route.
