# 2026-12-22 — Passkeys as a second factor

**Commit:** `feat(auth): a passkey answers the second factor`

## Design

Every sign-in owes a second factor since the change before this one. The owner
asked for that factor to be an authenticator app or a passkey. This adds the
passkey beside the app; it does not add passwordless sign-in.

```
add      start  -> options + challenge kept (hashed, 5 min, one per person/workspace)
         verify -> attestation checked -> UserPasskey row -> this session's pass
answer   start  -> the person's passkeys made on THIS host
         verify -> budget -> challenge spent -> signature, origin, RP ID, UV, counter
                -> UserSession.mfaPassedTenantIds, as a code
```

Everything after "a pass is recorded" is unchanged: the `jwt` callback, the edge,
the context builders and the layouts read the same session row.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/auth.prisma`, `20261222180000_user_passkeys` | `UserPasskey`: the public half, the host it was made on, its last use |
| `src/lib/auth/second-factors.ts` | The one answer to "does this person hold a factor here?" |
| `src/lib/auth/passkey-host.ts` | Which hosts may have passkeys, and their origins |
| `src/lib/auth/passkey-challenge.ts` | The single-use challenge |
| `src/lib/auth/passkey-client.ts` | The browser half, loaded when a button is pressed |
| `src/app-layer/usecases/passkeys.ts` | Add, answer, list, remove |
| `src/app-layer/usecases/mfa-enrollment.ts` | Who may add or remove a factor, for both kinds |
| `security/mfa/`, `auth/mfa/` pages and routes | Set-up, list and challenge |

## Decisions

- **A library, for the first time in this area.** TOTP is thirty lines of HMAC.
  WebAuthn is CBOR, COSE and a list of checks that are each a hole when missed.
  See `docs/dependency-risk-review.md`.
- **Per workspace, like the app.** One passkey for all of a person's workspaces
  would be kinder to them, but a workspace's identity provider can sign somebody
  in to that workspace, and a factor added there would then answer elsewhere.
- **The RP ID is the exact host, not the parent domain.** Two editions answer on
  different hosts. A shared parent would let any sibling subdomain ask for the
  passkey. The cost is that a passkey works on one host, which the challenge page
  says, with a link.
- **Only the first factor can be added without proving one.** The set-up APIs are
  open while a code is owed, or nobody could begin. This closed the same opening
  for the authenticator, where it was held only by "already enrolled".
- **No attestation.** It would exclude authenticators by maker, which nobody
  asked for, and it is the part of WebAuthn that identifies a device.
- **Under REQUIRED the last factor stays, but an extra one can go.** Before, the
  remove button was hidden outright, so a person could not move to a new phone.
- **An admin's reset takes the passkeys too.** It is used for a lost device or an
  account in the wrong hands, and a factor left behind defeats either.
- **The counter is stored and a backward one refused**, though most synced
  passkeys always report zero.
