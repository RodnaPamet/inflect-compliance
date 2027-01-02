# 2027-01-02 — The cancellation protocol of a wrong invoice

**Commit:** `feat(erp): the cancellation protocol of a voided invoice`

## Design

ЗДДС чл. 116 ал. 4, until 30 June 2028: when a wrong invoice or note is already
in either side's VAT registers, the two hold a protocol with the ground, the
cancelled document, the one issued in its place and both signatures. The
customer needs it to deduct the tax on the new document (ППЗДДС чл. 58).

```
ISSUED ── void ──▶ VOIDED ── draw up ──▶ VOIDED + day + replacement ──▶ PDF, twice
                                 └── again, naming another document
```

`ErpSalesDocument` gains `cancelProtocolDay` and `replacedByDocumentId`. The
guard trigger lets a VOIDED row change in those two alone, and holds the
replacement to a later issued document of the same kind and book.

## Files

| File | Role |
| --- | --- |
| `src/lib/erp/cancellation.ts` | The last day, and when the protocol is optional |
| `src/lib/erp/documents/cancellation-pdf.ts` | What it prints, in Bulgarian and English |
| `src/app-layer/usecases/erp/sales-cancellation.ts` | Drawing it up and printing it |
| `src/app/api/.../sales-documents/[documentId]/cancellation-protocol` | GET the PDF, POST the act |
| `prisma/migrations/20270415100000_erp_cancellation_protocol` | The columns and the guard |

## Decisions

- **When a document may be voided did not change.** Once it is posted, closed or
  in our own VAT return, a note still corrects it: since 1 January 2027 чл. 115
  ал. 1 names the correction of a wrong invoice as a reason for a note. So the
  protocol serves the case where the customer recorded a document we had not
  reported. Cancelling a reported one with opposite signs in the register
  (ППЗДДС annex 12) is not built; whether it is needed beside the note is a
  question for the accountant.
- **No number of its own.** The law asks for none, and ППЗДДС чл. 80 leaves this
  protocol out of its numbering rule.
- **Two columns, not a table.** One protocol belongs to one document, and it is
  printed from content that is already frozen.
- **A replacement is optional.** An invoice issued twice has none.
- **It is refused from 1 July 2028**, when a credit note takes its place.
- **Nothing is sent, and no register or journal changes.**
