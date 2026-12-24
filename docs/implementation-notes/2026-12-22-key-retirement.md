# 2026-12-22 — A key is retired only once nothing is sealed under it

**Commit:** `fix(security): a key is retired only once nothing is sealed under it`

## Design

This stands on `2026-12-22-key-rotation-every-encrypted-column.md`, which made
both rotations reach every column the encryption layer seals. That note says what
a sweep covers; this one says when the key it replaces may go.

Rotating a workspace's data key (DEK) has three parts: put a new key on the
`Tenant` row beside the old one, move every value to the new key, drop the old
one. The third part is the only one that cannot be undone, so it is the one that
needs a proof. The proof has two halves, and neither is enough alone.

- **No value can still arrive under the old key.** Every process keeps the DEK
  it read from the row, and learns of a rotation only when it reads the row
  again. That is now at most 30 seconds (`KEY_CACHE_TTL_MS`), but a container of
  an earlier build keeps its copy for as long as it runs. The old key therefore
  stays for 24 hours from the rotation, longer than any deploy runs two builds.
- **No value that is there needs the old key.** After the hold, the job sweeps
  once more, then reads every sealed value of the workspace back under the new
  key alone. One value that does not open keeps the old key.

```
POST tenant-dek-rotation     tenant-dek-rotation job       data-lifecycle (daily)
        |                            |                              |
  swap both columns  ------->  sweep; hold not over         hold over? enqueue the job
  stamp dekRotatedAt           previous key stays                   |
                                                       sweep -> verify -> clear previous key
```

The hold is held by the database (`tenant_data_key_guard`), because the build
that would clear the key too early is the one already running during the deploy
of this change. Its job is refused by name, and the daily run finishes for it.

**Two rotations of one workspace.** A master-key (KEK) rotation re-wraps the
DEKs. It now re-wraps both columns, and each rotation writes them only while
they still hold what it read. While a DEK rotation is open the trigger also
refuses the current key changing without the previous one, which is a re-wrap
that was read before the rotation.

**Which columns.** The sweep and the read-back walk one list:
`encryptedColumns()`, the integration credentials, and `FORMERLY_SEALED_COLUMNS`,
the columns the layer sealed once and no longer does
(`DataSubjectRequest.fulfilmentNotes`), whose stored values still need their key.
The audit diff withholds the columns `encryptedColumnsOf` names, because the
prior read is decrypted and the audit row is not encrypted.

On a table every workspace shares, a value that opens under neither of a
workspace's keys is another workspace's. The read-back therefore keeps the
previous key there only for a value that key opens; on a workspace's own table
any value that does not open under the new key keeps it.

**Values that are not whole envelopes.** The sweeps seal text that merely begins
with a prefix. A ciphertext cut short has the same shape as such text, and once
sealed it no longer stands out. Each one is therefore logged with its model,
field and row (`sealed_as_text`), never its value, and marked when it reads like
base64 rather than prose, while the key that could open an intact copy is still
there.

**Audit streaming.** A flush runs from a timer, and a timer keeps the async
context of whatever armed it. The signing secret is sealed under the workspace's
key, so the settings are now read in a context that names the buffer's own
workspace. A read that fails keeps the batch and is counted as a failed
delivery. Only a workspace with no URL drops its events without a record.

## Files

| File | Role |
|---|---|
| `src/lib/db/encrypted-columns.ts` | The columns of one model, and the columns sealed once |
| `src/lib/security/tenant-key-manager.ts` | Bounded key cache; the swap is conditional on both columns |
| `src/app-layer/jobs/tenant-dek-rotation.ts` | Sweep, hold, verification, retirement, daily resume |
| `src/app-layer/jobs/key-rotation.ts` | Conditional re-wrap of both DEKs; a row that refuses `v1:` is sealed under the workspace's key |
| `prisma/migrations/20261222200000_tenant_previous_key_hold/` | `dekRotatedAt`, the hold and the guard trigger |
| `src/app-layer/events/audit-stream.ts` | Settings read in the workspace's own context; nothing dropped without a record |
| `src/lib/prisma.ts` | The audit diff withholds every column the layer seals |

## Decisions

- **A hold instead of a check on each write.** Asking the row for the current
  key on every write would close the window at the price of a query for every
  sealed value. Broadcasting the change would miss a process that is not
  listening. A fixed wait needs neither, and its cost is that the old key exists,
  wrapped, for a day longer and that a second rotation waits for the first.
- **The hold is one SQL function.** The trigger and the job read the same
  definition, so they cannot disagree about when it is over.
- **Exclusion by condition, not by lock.** The sweep runs for minutes; a lock
  held that long blocks the other rotation for no reason, since the two write
  the key columns only for an instant. Each write names the values it read, and
  a loser reads again.
- **A row a trigger will not take back under the master key is sealed under the
  workspace's key.** Most frozen tables admit only a move to a `v2:` envelope.
  The master-key sweep used to report such a row as an error on every run, so the
  previous master key could never be removed. Trying the other key once covers
  every such trigger, those still to be written included, and changes none.
- **The old master key is removed by hand, from a list.** The master-key rotation
  has no hold of its own: an operator removes that key by hand, from the runbook's
  post-flight list. The list now names the workspaces nobody can sign in to: a
  deleted one keeps its regulatory records, sealed under a data key the old master
  key wraps, so that key stays until their rotation has run too.
- **Unreadable stream settings back off to five minutes** and keep up to the
  buffer's cap. The alternatives were to drop the batch, which is what is being
  corrected, or to ask the database again for every event.
