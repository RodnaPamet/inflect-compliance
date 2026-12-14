# 2026-12-14 — CRM quote documents, customer links and the presentation log (Inflect Business P06.3a)

## Design

P06.1 froze each priced revision and P06.2 moved it only by recorded
decisions. P06.3a makes the offer portable without sending anything:

```
            render (pdfkit, Cyrillic font, issuedAt = revision.createdAt)
 revision ─────────────────────────────────────────────► PDF bytes
    │                                                        │
    │ never approved: DRAFT watermark, served, not stored     │ approved: OFFER
    │                                                        ▼
    │                       object store (outside the transaction)
    │                                                        │
    │       transaction: advisory lock per (revision, language), re-check,
    │       FileRecord + CrmQuoteDocument (sha256, contentHash, template)
    │                                                        │
    ├── customer link: cql_<43> token, only its SHA-256 stored, 1..30 days
    │        │
    │        └── /api/crm-quote-document/<token>  (public, IP limited)
    │               hash → link → workspace holds CRM → creator still an
    │               ACTIVE member with crm.view → revision read AS the
    │               creator → offer still stands → bytes check out
    │               → count the open (+1, database clock) → bytes
    │
    └── presentation log: channel, time, whom, note
             first entry on an APPROVED revision = the PRESENT decision
```

Every later read of a stored offer serves the stored bytes after checking
the file record's hash, the size and the bytes' own hash, so a product,
seller or template change made afterwards never alters what was offered.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm.prisma`, `enums.prisma`, `auth.prisma`, `evidence.prisma` | Three models, two enums, the back relations |
| `prisma/migrations/20261214030000_crm_quote_documents/` | Tables, shape CHECKs, three guard triggers, RLS with `module_visibility`, no DELETE for `app_user` |
| `src/lib/crm/quote-document/{format,labels,render}.ts` | Amount and date formatting, the two languages' labels, the deterministic renderer |
| `src/app-layer/usecases/crm/quote-documents.ts` | Draft or stored offer, the stored-bytes check, links (list, create, revoke) |
| `src/app-layer/usecases/crm/quote-document-public.ts` | The public link read, on the global client |
| `src/app-layer/usecases/crm/quote-presentations.ts` | The presentation log and its PRESENT decision |
| `src/app-layer/usecases/crm/quote-decisions.ts` | Exports `readRevision`, `viewOf` and `applyDecision` for the log |
| `src/app/api/t/[tenantSlug]/crm/quote-revisions/[revisionId]/{document,document-links,presentations}/` | Seller routes |
| `src/app/api/t/[tenantSlug]/crm/quote-document-links/[linkId]/revoke/` | Revocation |
| `src/app/api/crm-quote-document/[token]/` | The customer's read |

## Decisions

- **Only an approved revision is stored.** A draft prints for the seller
  to check, watermarked, and leaves nothing behind: storing drafts would
  keep every intermediate price, and a draft is not something a customer
  should ever be able to hold up as offered. The document trigger refuses
  a row for a revision with no APPROVE (or within-limits SUBMIT) decision.
- **Render and write outside the transaction, keep the first copy.** The
  bytes depend only on the frozen revision, so a render inside the
  transaction would hold the quote's lock for a PDF build. Two first
  readers each write an object; the advisory lock lets one row win and the
  loser's object stays unreferenced, the cheaper mistake.
- **The link reads AS its creator.** A link is not an authority of its
  own. Reading the revision through the creator's context makes every
  existing rule end it: removal, a lost `crm.view`, an account made private
  to somebody else, the workspace's CRM grant or opt-out. CRM.md asks that
  removing a user revoke further grants; this does it without a sweep.
- **Every refusal is the same 404.** The token's holder learns nothing
  about why; the reason is in no response body.
- **The database stamps the open.** The link trigger requires +1 on a
  live link and sets `lastOpenedAt` to the greater of the old value and
  `clock_timestamp()`. An earlier draft required the application to pass a
  distinct time, which two opens in the same millisecond would have broken.
- **The log makes the PRESENT decision, the decision does not need a
  log.** The first entry on an APPROVED revision calls `applyDecision` in
  the same transaction, so a presentation always has its decision; later
  entries (a second call, a resend by post) add rows only. A LINK
  presentation must name a live link of the same revision.
- **The brake pauses making, never reading.** With
  `CRM_QUOTE_PRESENTATION_ACTIVE` off, new links and presentations are
  refused; stored offers and existing links stay readable, as the plan's
  recovery asks ("keep signed-off artefacts readable").
- **No email.** A link is copied by the seller and handed over by whatever
  channel they log; CRM sends nothing and issues nothing.
