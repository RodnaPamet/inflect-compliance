# 2026-12-26 — File sizes over 2 GiB

**Commit:** `<sha> feat(evidence): file sizes over 2 GiB`

## Design

`FileRecord.sizeBytes` and its copy `Evidence.fileSize` were `Int` and failed at
2,147,483,648 bytes. They are now `Float` (double precision), exact for every
whole number to 2^53 - 1 (9 PB). A CHECK on each column refuses a fraction, a
negative number, NaN and Infinity. Each table has its own migration.

The value stays a JavaScript number, so the JSON responses, `Content-Length`,
the `_sum` in the storage metrics and the hashed audit details did not change.
The Excel writer now gives a whole number the format `0`: the general format
shows 12 digits or more with an exponent. The size column is 18 wide, because
a number that does not fit its column shows as `####`.

## Decisions

- **Not `BigInt`.** `JSON.stringify` of a BigInt throws in the audit writer and
  in every JSON response.
- **One step, not two.** A client generated with the `Int` declaration creates,
  reads, updates, filters and sums the new column correctly, 5 TB values
  included, so the previous version keeps working during a rolling deploy.
- **`SET`, not `SET LOCAL`, for `lock_timeout`.** `prisma migrate deploy` runs
  each statement of a file in a transaction of its own, so a `SET LOCAL` has no
  effect on the `ALTER` after it.
- **Columns left `Int`**, because what they measure stays small:
  `CrmQuoteDocument.sizeBytes`, `CrmDeliveryNote.sizeBytes` and
  `ReportRun.outputSizeBytes` are documents Inflect generates in memory;
  `ErpSupplierBill.sizeBytes` is at most 10 MiB and
  `ErpDeclarationProtocol.byteLength` 2 MiB (CHECKs); `byteLength` on
  `ErpFilingPacketPart` and `ErpTaxPackageFile`, `AgentRunCodeArtefact.byteSize`
  (5 MiB), `KnowledgeNote.noteBytes` and the page `stateBytes` measure content
  kept in the row itself. The delivery-note trigger reads a file's size into an
  `int`; it only ever reads the note it names. PM's file sizes were `BigInt`.
