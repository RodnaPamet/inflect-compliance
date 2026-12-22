# 2026-12-22 — Typed text that looks like ciphertext

**Commit:** `fix(encryption): encrypt typed text that starts with "v1:" or "v2:"`

## The defect

Stored ciphertext is `v1:` or `v2:` followed by base64. Every place that had to
tell ciphertext from text asked only whether the value started with the prefix.
A person who described a task as "v2: rollout plan" therefore had it taken for
ciphertext: the write path stored it as typed, in plaintext, and the read of the
row it had just written tried to decrypt it, failed its integrity check and
failed the request. A row that did get stored failed every read of it, and a
tenant key rotation counted it as an error and never finished.

## Design

`src/lib/security/ciphertext-envelope.ts` holds the one definition of the shape:
the prefix, then at least 38 base64 characters and nothing else. An empty text
encrypts to a 12-byte IV and a 16-byte tag, which is 38 characters and two of
padding, so no real ciphertext is shorter.

Three questions use it differently:

| Question | Rule |
| --- | --- |
| Read: should this be decrypted? | The shape. |
| Write: is this already encrypted? | The shape, and it decrypts under this deployment's or this tenant's keys. |
| Rotation: what is a selected row with no shape? | Typed text to encrypt, in a manifest column; damage to report, in a sealed credential column. |

## Files

| File | Role |
| --- | --- |
| `src/lib/security/ciphertext-envelope.ts` | The shape, in TypeScript and for SQL. Imports nothing, so client code can use it. |
| `src/lib/db/encryption-middleware.ts` | `isOwnCiphertext` decides on writes. |
| `src/app-layer/jobs/tenant-dek-rotation.ts`, `key-rotation.ts` | Encrypt typed rows the old check left in plaintext. |
| `scripts/encrypt-existing-data.ts` | Its SELECT no longer skips them. |
| `src/app-layer/integrations/mcp/egress-scan.ts` | Refuses ciphertext, no longer a sentence starting "v2:". |
| `user-combobox.tsx`, `AuditLogTable.tsx` | Hide ciphertext by shape, not by prefix. |

## Decisions

- **Writes try to decrypt; reads do not guess.** The shape alone would leave a
  hole on writes: somebody can type `v2:` and 40 base64 characters, and that
  text would be stored in plaintext and fail on every read. Decrypting settles
  it. On a read, a shaped value that no key opens stays an error, because there
  the likely cause is damage or a missing key, and showing it as text would
  hide that.
- **The cost of the attempt is only paid by shaped values**, which on a write
  means a payload walked twice or a caller that encrypted for itself.
- **A failed key lookup keeps a `v2:` shape.** During one, reads hand the
  ciphertext back, so a value read and saved again may really be this tenant's
  own. Encrypting it again would bury it. A typed value of that exact shape
  written during such a failure is stored as it is.
- **SQL keeps matching the prefix.** Real ciphertext always has it, so the
  rotation SELECTs and the write-once triggers that admit a re-wrap are still
  right, and no migration was needed.
- **No backfill.** A row stored as typed text reads correctly now, and the next
  edit or rotation encrypts it. `scripts/encrypt-existing-data.ts` does it at
  once.
- **Left alone:** a person who pastes a value that is genuinely this tenant's
  own ciphertext still has it stored as such and reads it back decrypted. They
  would have to read the database to have one.
