# 2026-12-22 — A connection's credential, address and external-write review stay together

**Commit:** `fix(security): bind a connection's credential, rung and reviews to the address they were given for`

## Design

A connection carries three things that are only meaningful for one address: its
credential, the external-write rung an owner climbed to, and the tools an owner
reviewed. None of the three recorded which address it was given for. Each now
follows one rule.

```
credential   /api/mcp/entra-grant and /api/mcp/entra-service-principal
             admit a token Inflect ISSUED for this connection and this path
             (digest in IntegrationConnection.outboundTokenHash)
             Test: a stored secret is used only with the host it was saved for
rung         a save that changes the address: rung → DISABLED,
             pins, parameter sets and prior-state pairings removed
journal row  dispatch and reconcile refuse a row whose endpointUrl
             is not the connection's current address
```

The two outbound endpoints check a credential that lives in the connection's
own secret, because the dispatch sends that field as its `Authorization`
header. A form can write the field, so a match with it says only that somebody
typed the value. `mintMcpServerToken` therefore also stores
`SHA-256(path \n secret)` in a column of its own, and the endpoints ask for that
digest after the secret matches. The path is inside the digest, so pointing the
connection at the other endpoint does not carry the token across.

The write tools on both endpoints also read the connection's rung and answer
only at PROPOSE_ONLY or AUTOMATIC. Reads answer at every rung, because a dry run
records the prior state they return.

## Files

| File | Role |
| --- | --- |
| `src/lib/integrations/outbound-endpoint.ts` | The two paths, the digest, the rung rule for the write tools |
| `src/app-layer/usecases/mcp-server-token.ts` | The one writer of `outboundTokenHash`, and the page's read of whether a token is in place |
| `src/app-layer/usecases/entra-grant-auth.ts` | Admits a caller only on the digest for the path it called |
| `src/app-layer/usecases/external-write-policy.ts` | `resetExternalWriteForNewAddress`, called in the save's transaction |
| `src/app-layer/usecases/external-write-dispatch.ts`, `external-write-reconcile.ts` | The address check before a send and before a read back |
| `src/app-layer/usecases/integrations.ts` | Test runs the save's validators and never sends a stored secret to another host |
| `src/app-layer/integrations/config-schema.ts` | BambooHR's subdomain is a host-bearing field |
| `ExternalWriteLadderClient.tsx` | The card that issues and replaces the token |
| `prisma/migrations/20261222090000_integration_connection_outbound_token_hash` | The nullable column |

## Decisions

- **Every existing connection to the two endpoints must be issued a token.**
  No backfill is possible: a stored value cannot be told apart from a typed one,
  and accepting what is there would keep the case the column exists to end. The
  external-write page says plainly that the connection has no token and offers
  the button.
- **A new column, not a flag in `configJson`.** The form writes `configJson` and
  the secret. The guard holds one writer for the column.
- **The page derives "issued" from the stored secret and the digest together**,
  so typing over the credential, or moving the connection, reads as not issued.
- **Issuing requires this deployment's own origin; admitting compares the path.**
  The token is stored on the connection, so issuing one for a foreign address
  would hand that address a credential for ours. At the endpoint the request has
  already reached this deployment.
- **The address is compared exactly**, unlike the host comparison that decides
  whether a stored credential may be reused: another path on the same host is
  another server. A name or credential change resets nothing.
- **A credential replaced at the same address resets nothing.** It cannot be
  told from a rotation.
- **An agent's grant of a tool on the old address is kept.** It offers nothing
  without an accepted definition, which is removed, and an owner reviews each
  tool again.
- **Test validates only the values that differ from the stored ones.** Some
  stored keys are written by other usecases and are not form fields, and
  resending a saved configuration must not be refused.
