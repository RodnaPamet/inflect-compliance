# 2026-12-19 — Named module seats

Inflect Business P12.1c. Owner decision 2026-12-19: a named seat per person per
module. Each person who uses CRM or ERP holds a seat of their organization. An
invitation reserves one, and the person claims it when they redeem the
invitation. An organization owner or admin assigns and releases seats. A member
without a seat keeps GRC and Audit but not the module.

## Design

```
OrganizationModuleSubscription (P12.1a)    seats per FULL offer, summed by commercialTermsOf
              │
              ▼
OrganizationModuleSeat                     RESERVED (invite) → CLAIMED (person) → RELEASED (final)
   │ written only by usecases/module-seats.ts, each write after
   │ organization_module_seat_count(org, module)  [SECURITY DEFINER]
   │      1. advisory lock per (organization, module), held to the end of the tx
   │      2. sweep: HOLDER_LEFT, INVITE_CLOSED
   │      3. return the live count
   ▼
module-grants.server.ts                    the only reader for access
   readModuleAccess(tenant, person?)       full → unseated when no seat ranks within the count
```

The seat count is the sum of `seats` over the FULL subscriptions that decide the
module (`commercialTermsOf`). `null` means unlimited. With unlimited seats,
self-hosting with no subscription, or a read-only module, nobody needs a seat.

A person holds the module in full only with a CLAIMED seat that ranks within the
count. Seats are ranked by `claimedAt`, then by id. Only seats whose holder is
still an ACTIVE member of a live workspace of the organization count, which is
the sweep's own rule (`seatHolderMembership`). If the count falls below the
seats in use, the latest seats lose the module first. It comes back as seats are
released or the count is raised. Nothing has to run for that to happen.

The seat is checked only where the caller names a person:

- a session (`resolveTenantContext`, the API gate in `getTenantCtx` / `getLegacyCtx`);
- an API key, which uses the seat of the person who created it;
- a member's or initiator's job context;
- a rule's actor;
- the module navigation;
- the four module layouts.

A question about the workspace alone keeps the workspace answer: a job's own
context, a public link, or the organization's console. A person without a seat
is refused the module's API paths with a 403 `MODULE_SEAT_REQUIRED`. Their
module keys are switched off, and its pages send them to the edition home.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261220110000_module_seats/migration.sql` | Table, partial uniques, CHECKs, the forward-only trigger, the count function, the audit action |
| `prisma/schema/modules.prisma`, `enums.prisma`, `auth.prisma` | `OrganizationModuleSeat`, `ModuleSeatState`, `ORG_MODULE_SEAT_CHANGED`, relations |
| `src/app-layer/usecases/module-seats.ts` | The one writer: plan, reserve, release, claim, list, assign, release |
| `src/lib/server/module-grants.server.ts` | The access reader: `unseated`, `readModuleSeatTerms`, `seatHolderMembership`, `MODULE_SEAT_REQUIRED` |
| `src/app-layer/usecases/tenant-invites.ts` | Invitations reserve; replace, revoke and confined writers release; redemption claims |
| `src/app/api/t/[tenantSlug]/admin/{members,invites}/route.ts` | Optional `seatModules` on an invitation |
| `src/app/api/org/[orgSlug]/module-seats/…` | The organization's list, assign and release (`canManageModules`) |
| `src/app-layer/context.ts`, `context-system.ts`, `lib/auth/api-key-auth.ts`, `lib/tenant-context.ts`, `lib/server/tenant-context.server.ts`, `automation/action-executor.ts`, `lib/modules/module-page.ts`, the module layouts | Pass the person to the reader |
| `tests/guards/module-seat-single-seam.test.ts` | One writer, the lock before every seat-adding write, one access reader |
| `tests/integration/module-seats.test.ts` | The behaviour, against the real database |

## Decisions

- **One function decides the count, and the writes stay in TypeScript.** The
  function takes the lock, sweeps and counts. The usecase then writes in the
  same transaction. That keeps the audit rows, the errors and the invitation's
  own records in the usecase, and the guard can check that every write which
  adds a seat calls the count first.
- **SECURITY DEFINER, with a guard of its own.** An invitation is written as
  `app_user` under one workspace's row policies. The count has to see every
  workspace's memberships and invitations in the organization. For `app_user`,
  the function refuses unless `app.tenant_id` names a live workspace of the
  organization it is asked about (`MODULE_SEAT_NOT_THIS_ORGANIZATION`). That way
  one tenant cannot count, or sweep, another organization's seats.
- **Lowering the count is applied when access is read, never by releasing
  seats.** Releasing seats when the count drops would need a sweep that guesses
  whom to cut. Ranking at read time gives the same answer on every read and
  undoes itself when the count goes back up.
- **A reservation counts until its invitation closes.** That means revoked,
  expired, replaced, or accepted more than an hour ago without a claim. The
  hour covers a redemption still in flight. An invitation to somebody who
  already holds a seat releases its reservation as `ALREADY_SEATED`, so nobody
  holds two seats.
- **Confined roles never take a seat.** An External auditor or a Client reaches
  no module. Their invitation writers release a reused row's reservations, and
  their redemption claims nothing.
- **The sweep is not audited.** It follows from a membership or invitation
  change, which is audited where it happens. An admin's assignment or release is
  one `ORG_MODULE_SEAT_CHANGED` row naming the person by id. A reservation and a
  claim are recorded on the invitation's own `MEMBER_INVITED` and
  `MEMBER_INVITE_ACCEPTED` rows.
- **PM is not sold by the seat.** Only commercially governed modules
  (`isCommerciallyGoverned`: CRM, ERP) take seats.
- **An API key uses its creator's seat.** Otherwise a seatless member could mint
  a key and reach the module through it.
