# 2026-12-11 — Infleqt Audit 2c: the client invitation, the one writer of CLIENT

**Commit:** see the pull request for issue #6233.

## Design

Deploy 2 of the CLIENT role. 2a shipped every reader with no writer, and 2b
put the level on the membership. 2c adds the one writer: a partner or manager
of the firm invites a person at the audited company, with a level, and
redemption makes the CLIENT membership at that level.

```
Members page (audit edition, admin.members)
  └─ Client people section ──POST /admin/client-people──▶ inviteClientPerson
                                                           │ refuses outside AUDIT
                                                           ▼
                                           writeClientInviteInTx (tenant-invites.ts)
                                           TenantInvite { role CLIENT, clientLevel }
                                                           │ email, inviter's language
                                                           ▼
                         redeemInvite / redeemPendingInvitesByEmail
                         → TenantMembership { role CLIENT, clientLevel }
  └─ level change ──PATCH /admin/client-people/:id──▶ setClientLevel (CLIENT_LEVEL_CHANGED)
```

The level travels on the invitation (`TenantInvite.clientLevel`, a CHECK makes
it present exactly when the role is CLIENT), so the redemption writes what the
partner chose rather than a default.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261211210000_client_invite_level/` | `TenantInvite.clientLevel` and its CHECK, added NOT VALID then validated |
| `src/app-layer/usecases/tenant-invites.ts` | `writeClientInviteInTx`; the redemption's CLIENT branch; every other writer refuses a Client's membership and a pending Client invitation |
| `src/app-layer/usecases/client-people.ts` | list, invite and level change; each refuses outside the audit edition |
| `src/app/api/t/[tenantSlug]/admin/client-people/` | the two routes, `admin.members` |
| `src/app/api/t/[tenantSlug]/admin/_lib/create-invite-handler.ts` | `inviterLocale`, and the email's locale override |
| `src/lib/email/invite-email.ts` | `locale` parameter; CLIENT is a worded role |
| `src/app/t/[tenantSlug]/(app)/admin/members/ClientPeopleSection.tsx` | the section and its invite modal |
| `tests/unit/client-role-writers.test.ts` | the census: one writer, one caller |
| `tests/integration/client-invite.test.ts` | invite → redeem → level change, and every refusal, against a real database |

## Decisions

- **The edition is asked by name.** `editionAdmitsTenantRole('COMPLIANCE',
  'CLIENT')` is true, because Inflect Compliance admits every role. So the
  usecase and the redemption ask for `AUDIT` directly (`NOT_IN_EDITION`,
  `CLIENT_INVITE_NOT_IN_EDITION`); going through the shared helper would have
  let a compliance workspace take a Client.
- **One person is never both the firm's and the client's** (owner decision 51).
  A membership in another role refuses the invitation at any status, not only
  ACTIVE, because redeeming onto a deactivated firm membership would quietly
  turn a former auditor into a client. Redemption refuses it again, for a
  membership made after the invitation went out. The sign-in redemption skips
  such an invitation BEFORE its claim, so it is not burnt.
- **The reverse holds too.** `createInviteToken` and the External auditor
  writer refuse a Client's membership (`CLIENT_MEMBERSHIP_STAYS_CLIENT`, the
  2a reason) and a pending Client invitation, and both now clear
  `clientLevel` on a re-used invitation row, which the CHECK would otherwise
  refuse.
- **The inviter's language** (owner decision 50) is the `inflect_locale` cookie
  of the request that invited. Every other invitation keeps the workspace's
  default language (#5996); the override is a parameter, not a new default.
- **Level change is in place** (owner decision 49): no remove-and-reinvite. It
  only ever writes `clientLevel` on a CLIENT membership; any other membership
  is a 404 to this verb. It is audited with before and after and the person by
  id.
- **Reads filter with `role: { equals: 'CLIENT' }`.** The census reads a
  `role: 'CLIENT'` object literal as a write; the read filters say `equals` so
  the census keeps measuring writes, and `client-people.ts` is listed as a
  naming file whose reason says it never writes the role.
