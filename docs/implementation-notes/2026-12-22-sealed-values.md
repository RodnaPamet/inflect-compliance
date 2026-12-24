# 2026-12-22 — A write is always sealed

## Design

The field-encryption layer used to skip a value on write when it began with
`v1:` or `v2:`, so that it could be handed ciphertext and not seal it twice. The
same prefix test decided on read whether to open a value. One test served two
questions, and it can answer neither: a prefix is text, and anybody can type it.

The two questions now have their own answers.

- **On write there is no question.** What application code hands to a manifest
  column is text and is sealed, whatever it looks like. Code that has an
  envelope to store writes it with raw SQL, which does not pass through the
  layer.
- **On read the question is the shape of an envelope** (`isSealedEnvelope`):
  a version prefix, then base64 of at least an IV and a tag. A value without
  that shape was never sealed by anything and is returned as the text it is. One
  with the shape that does not open is damaged or belongs to another key, and
  the read is refused as before.

"Sealed once" used to follow from the prefix test. It now follows from three
facts, none of which is the value itself. Prisma copies the arguments for each
extension, so a retry or a second use starts from what the caller wrote. One
operation records which field of which object it has sealed (`SealRecord`), so an
upsert whose `create` and `update` are one object is sealed once. And each layer
marks the client it returns, so it cannot be composed onto it a second time.

The read walk now mirrors the write walk: the listed fields of a manifest model,
by name on any other model, following real relations only.

Wrapped tenant keys get a derivation and a prefix of their own (`dk1:`, HKDF info
`inflect-tenant-dek-wrap`), so one derived key serves one purpose. The earlier
form shares the `v1:` prefix and key of the field values.

## Files

| File | Role |
| --- | --- |
| `src/lib/db/encryption-middleware.ts` | Seals every write; `SealRecord`; the read walk that mirrors it; composed once |
| `src/lib/security/pii-middleware.ts` | One seal per object for `upsert` and `createMany`; composed once |
| `src/lib/security/encryption.ts` | `isSealedEnvelope`; `wrapKeyMaterial` / `unwrapKeyMaterial` |
| `src/lib/security/dek-wrap-activation.ts` | Which form a new wrap takes |
| `src/lib/security/tenant-keys.ts` | Reads both wrap forms, writes the active one |
| `scripts/seal-prefixed-text.ts`, `…-main.ts` | Finds and seals stored text that begins with a prefix |
| `deploy/restore-drill/remote.sh` | The drill's key check reads both wrap forms |

## Decisions

- **Raw SQL is the way to store an envelope; there is no "already sealed" type.**
  A marker type was considered. No caller needs one: every writer that holds
  ciphertext (both rotation sweeps, the backfills, the legacy decrypter) already
  uses SQL, because it must also bypass the read half. A marker would be a second
  way in, to be guarded for ever, with no user.
- **"Skip when it decrypts under our key" was rejected.** That a value opens says
  nothing about what the caller meant by it. A write has one rule, with no case
  to decide.
- **A value with a prefix but no envelope shape is returned, not refused.** A
  list page reads many rows, and one such value used to fail all of them. A
  value the layer sealed always has the shape, so nothing sealed is let through
  unopened by this.
- **JSON members are not opened.** Neither walk seals them. The nested-write note
  of 2026-12-21 kept the read path opening ciphertext at any depth; that
  exception ends here, together with its remark that a prefix is taken for
  ciphertext.
- **The repair separates what it can prove from what it cannot.** Text without
  the envelope shape is sealed by `--confirm`. A value that has the shape and
  opens under no key could be damaged ciphertext whose key may still turn up, so
  it is counted and listed, and sealed only with `--include-unreadable`.
- **The new wrap form takes two deploys.** A container from before this change
  cannot open a `dk1:` wrap, and during a rolling deploy both run. This change
  ships the readers with `DEK_WRAPPED_UNDER_OWN_KEY = false`; setting it true is
  its own change once every container reads both. Wraps already stored keep
  their form until a tenant-key or master-key rotation writes them again.
