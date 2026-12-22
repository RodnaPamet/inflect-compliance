# 2026-12-22 — Key rotations reach every encrypted column

**Commit:** `fix(security): key rotations reach every encrypted column`

## Design

The field-encryption extension encrypts more than the manifest lists. On a model
outside `ENCRYPTED_FIELDS`, a text column that shares a manifest field's name is
encrypted too: `Policy.description`, `RiskControl.rationale`, `Cve.summary` and
some fifty others. Both rotation sweeps walked the manifest. A workspace rotation
therefore sealed new values under the new key, left these under the old one,
counted no error, and cleared `Tenant.previousEncryptedDek`, the only copy of the
key that still opened them. A master-key rotation did the same to their `v1:`
values once `DATA_ENCRYPTION_KEY_PREVIOUS` was removed.

`encryptedColumns()` (`src/lib/db/encrypted-columns.ts`) answers "what does the
extension write" from Prisma's model metadata, by the extension's own rule. It
came out of the prefixed-text repair script and now serves that script, both
sweeps and the global sweep.

```
workspace key   every encryptedColumns() column + TENANT_SEALED_COLUMNS
master key      columns whose table has a tenantId, per tenant (as before)
                the others, once, by scripts/rotate-global-pii.ts
```

## Decisions

- **Shared tables in a workspace rotation.** A table with no `tenantId` can hold
  a value sealed in one workspace's context. The sweep tries every `v2:` value
  there with this workspace's old key. One that does not open is another
  workspace's, so it is skipped and not counted as an error. The cost is that a
  damaged value on a shared table no longer stops a rotation.
- **Typed text no longer stops a rotation.** A value that begins with a prefix
  and is not `isSealedEnvelope` is text nobody sealed. In a column people type in
  it is sealed on the way past. In a credential or PII column it stays an error,
  because nobody types there. A value with the full shape that no key opens still
  stops the rotation, everywhere.
- **One trigger changed.** `access_review_connected_decision_one_way` refused a
  re-wrap of a recorded decision's `notes`. It admits exactly that write now,
  from `v1:` or `v2:` to a sealed value of either form, with every other column
  as it was.
- **The outbound scan asks for the shape.** `findInternalSecret` refused any text
  beginning `v1:` or `v2:`. It now asks for a prefix and at least 38 base64
  characters, and knows the wrapped-key form `dk1:`. The pattern is anchored at
  the start only, so ciphertext with words after it is still refused.
- **What this cannot repair.** A value a past rotation left behind is under a key
  that no longer exists anywhere but in a backup of the `Tenant` row.
  `scripts/seal-prefixed-text.ts` in its dry run lists such rows as `unreadable`.
