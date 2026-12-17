# 2026-12-17 — CRM mailbox and calendar connections (P08.1a)

## Design

P08's first step: connect a shared mailbox or calendar to CRM so a later step
can read it, with the narrowest access that works and every widening a
separate, recorded act. This change builds the connection, its access
switches, the people it is shared with, the health check and the revocation.
It reads no message and no event: sync and triage are P08.2, bookings P08.3.

```
manager (crm.team_manage, a person, never a key)
   │
   └─ admin/crm/channels                          list · connect
          └─ :connectionId                         read · change · revoke · check
                 └─ CrmChannelConnection           kind + provider + label
                        │                          address (encrypted) + keyed hash
                        │                          grant token (encrypted, never read back)
                        │                          content / reply / write switches
                        │                          assignees, pause, sync and check results
                        └─ channelAdapterFor ──► SYNTHETIC (in process, no network)
```

Only the `SYNTHETIC` provider exists. Each real mailbox or calendar provider
is a new sub-processor with its own notice window, so adding one is that
step's diff, not this one. The synthetic adapter answers `authorize`,
`revoke` and `probe` in process; its token is opaque to the usecase and
carries the scopes it was granted. An address tagged `+refuse`,
`+unavailable`, `+timeout` or `+revoked` makes the adapter answer that way,
so every failure path is exercised without a socket.

Access is a set of scopes derived from three switches by `scopesFor`:

| Kind | Base (always) | content | reply | write |
|---|---|---|---|---|
| Mailbox | headers | bodies and attachments | send as the mailbox (needs content) | refused |
| Calendar | free/busy | refused | refused | create and move events |

Connecting asks for the base scope only. Turning a switch on asks the
provider for the wider grant first, outside any transaction; a refusal is a
409 and nothing is stored. Turning one off asks for the narrower grant; if
the provider cannot narrow, the switch still goes off in CRM (CRM will not
use the wider access) and the answer says `providerNarrowed: false`. A grant
the provider returns narrower than asked is released and refused.

Each change names the version it read (409 `CRM_STALE_VERSION` with the
latest). A manager's change moves the version by one; a sync or a check
records its result without moving it, so a background sync never makes a
manager's page stale. The database trigger holds that split.

Revoking clears the token and stamps the connection in one transaction, then
asks the provider to release the grant. A release that fails is audited
(`CRM_CHANNEL_GRANT_RELEASE_FAILED`) and reported, never retried silently: the
connection is already unusable from CRM's side. A revoked connection is
frozen by trigger.

## Files

| File | Role |
|---|---|
| `prisma/schema/crm-channels.prisma`, `enums.prisma`, `auth.prisma` | the model, two enums, the Tenant back-relation |
| `prisma/migrations/20261217140000_crm_channel_connections/` | table, shape CHECK, one live connection per address, guard trigger, grants, RLS |
| `src/lib/crm/channels/contract.ts` | kinds, providers, scopes, `scopesFor`, failure codes, the adapter interface |
| `src/lib/crm/channels/synthetic.ts` | the synthetic provider and its fixture tags |
| `src/lib/crm/channels/resolve.ts` | `channelAdapterFor`, the one provider seam |
| `src/lib/security/encrypted-fields.ts` | `channelAddress` and `grantToken` |
| `src/app-layer/usecases/crm/policy.ts` | `assertCrmChannelManager`: a person holding `crm.team_manage` |
| `src/app-layer/usecases/crm/channel-connections.ts` | list, read, connect, change, revoke, check |
| `src/app-layer/schemas/crm/channel.schemas.ts` | strict bodies and the list query |
| `src/app/api/t/[tenantSlug]/admin/crm/channels/**` | CRM's admin section routes |

## Decisions

- **A person manages connections, never an API key.** The grant reaches
  outside Inflect, so `assertCrmChannelManager` refuses a key by name
  (`CRM_CHANNELS_NEED_A_PERSON`) before the permission check, and both
  refusals write `AUTHZ_DENIED`.
- **The address is encrypted and matched by a keyed hash.**
  `hashForLookup('crm:channel:' + address)` is a domain no sign-in or CRM
  contact lookup computes. One LIVE connection per kind and address is a
  partial unique; a revoked one does not hold the address.
- **The token never leaves the usecase.** `channelConnectionSelect` leaves it
  out of every read, and no audit row carries the address or the token (the
  audit extension also withholds manifest fields). The column names are
  unique to this model, so encrypting them encrypts nothing elsewhere;
  `syncCursor` is deliberately plaintext because another model uses the name.
- **Assignees are ACTIVE members who can read CRM**, judged with their
  membership's own permissions (`permissionsForMembership`), at most 50.
  P08.2 routes conversations to them; this step only records the list.
- **At most 20 live connections per workspace.** A list reads one past the
  cap and says `truncated`, so the page never shows a partial list as whole.
- **No new permission key.** The routes sit under `admin/crm`, whose rule is
  `crm.team_manage`; the console's own role gate still applies at the edge.
