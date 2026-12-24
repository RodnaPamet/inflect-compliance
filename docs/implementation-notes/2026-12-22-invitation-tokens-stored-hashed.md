# 2026-12-22 — Invitation tokens are stored hashed and shown once

**Commit:** `fix(security): store invitation tokens hashed and return the link once`

## Design

The token in `/invite/<token>` (a workspace) and `/invite/org/<token>` (an
organization) is a credential. It now exists in the link and nowhere else:

```
mintInviteToken()  → token      → the link, returned once and emailed
                   → tokenHash  → TenantInvite / OrgInvite
a link is opened   → hashInviteToken(token) → lookup by tokenHash
```

This is the shape `PasswordResetToken` already has. Every write and every
listing of an invitation selects its fields by name (`INVITE_SELECT`,
`ORG_INVITE_SELECT`), so neither the token nor its hash is in a route's answer,
in a page's props or in the row a usecase hands on. The create response keeps
the link (`url`); the token is no longer repeated beside it as a field.

## Files

| File | Role |
| --- | --- |
| `src/lib/auth/invite-token.ts` | Mints a token with its hash; hashes the token of a link |
| `src/app-layer/usecases/tenant-invites.ts`, `org-invites.ts` | Store and look up by hash; select fields by name; build the link where the token is minted |
| `src/app-layer/usecases/client-people.ts`, `external-auditors.ts` | Take the link from the invitation writer |
| `prisma/schema/auth.prisma` | `tokenHash` on both models, mapped to the existing column |
| `prisma/migrations/20261222100000_invite_tokens_stored_hashed/` | Converts the stored values |

## Decisions

- **A plain SHA-256, no salt or key.** The token is 256 random bits, so there is
  nothing to guess, and a keyed hash would tie every outstanding link to a key
  rotation.
- **The physical column keeps its name.** Prisma calls it `tokenHash` through
  `@map("token")`, so the migration changes data only, both unique indexes stay,
  and the previous release can still read and write the table. A renamed column
  would have made every query of a container still running that release fail.
- **Existing rows are converted in the migration**, so an outstanding link keeps
  working. A raw token is 43 characters and a hash is 64 hexadecimal ones, so
  the statement recognises what it has already converted and can run again.
- **No second column for a transition.** Writing both for one release would let
  old and new containers overlap without a gap, at the price of keeping the raw
  tokens in the database until a later release removed them. Production does not
  overlap: its one app container stops before the next one starts and runs the
  migration. In a deployment that does overlap, the old container answers "not
  found" for a link until it is replaced, which uses nothing up, and an
  invitation the old container creates after the migration has to be sent again.
- **No fallback to a raw match.** Looking a link up by its raw value as well
  would make a stored hash open an invitation.
- **No database CHECK on the shape of the value.** Under a rolled-back image it
  would refuse every new invitation.
- **Sending a link again means inviting the address again.** That already
  replaced the token and reset the seven days; it is now the only way, because
  nothing can rebuild a link from what is stored.
