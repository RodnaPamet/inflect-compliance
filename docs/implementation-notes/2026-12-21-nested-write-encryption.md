# 2026-12-21 — Encrypt every nested write

## Design

The Epic B encryption layer is a Prisma client extension. Prisma calls it once
per operation, for the outermost model, so a write nested inside another write
is encrypted only if `walkWriteArgument` walks to it. The walk knew some of the
forms Prisma accepts and not others. These stored a manifest column in
plaintext:

- a nested `update` given as `{ where, data }`, one or a list;
- a nested `updateMany`, one or a list;
- a nested `upsert` or `connectOrCreate` given as a list;
- a value given as `{ set: '…' }`, nested or not;
- a top-level `updateManyAndReturn`, whose result was also not decrypted.

The walk also treated every nested model as unknown and encrypted by field
name. For a model that is in the manifest but leaves such a name out
(`Risk.description`, `AutomationRule.description`,
`TenantSkillVersion.description`) it stored ciphertext that a direct read of
the same model does not decrypt.

The rule now is one sentence: a nested write is encrypted exactly as the same
write made directly on the model it reaches. `walkNestedWrites` visits every
form that carries data, and `schema-relations.ts` answers which model a relation
field points at, read from Prisma's data model at load.

No code in the product, scripts or seed used any of these forms on an encrypted
column (checked by an AST scan of every write call), so nothing was stored
wrongly and there is nothing to backfill.

## Files

| File | Role |
| --- | --- |
| `src/lib/db/encryption-middleware.ts` | The walk, `{ set }`, `updateManyAndReturn`, the real model name passed to the walk |
| `src/lib/db/schema-relations.ts` | Model and field to relation target, and whether a column is JSON |
| `src/lib/security/pii-middleware.ts` | Uses the shared relation lookup instead of its own copy |
| `docs/epic-b-encryption.md` | The nested-write rule |

## Decisions

- **The model decides, not the field name.** Encrypting by name on a nested
  write was the safe-looking choice, but on a manifest model it disagrees with
  the read path, which decrypts that model's own fields only.
- **An unknown field is walked as an unknown model.** If the data model does not
  know a key, its contents are encrypted by name, so a gap in the lookup
  over-encrypts rather than leaving plaintext.
- **JSON columns are left alone.** The old walk descended into a JSON value that
  happened to hold a key such as `update`, and encrypted manifest names inside
  it. That was never intended (`epic-b-encryption.md` lists `*Json` columns as
  not encrypted), and `{ set }` inside a JSON value is data. The read path still
  decrypts ciphertext at any depth, so a value the old code sealed stays
  readable.
- **The PII layer keeps its own walk.** It does not reach nested writes or the
  `*AndReturn` operations. No call site sends it one today, so it is left for
  its own change.
- **Text that starts with `v1:` or `v2:` is still taken for ciphertext.** The
  check is a prefix test that the write path, the backfill and the rotation
  sweeps share. Changing it is a separate decision about the envelope.
