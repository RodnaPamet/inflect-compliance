# 2026-12-14 — CRM quotes: products, seller settings and priced revisions (Inflect Business P06.1)

## Design

A quote belongs to one deal. Each price the seller offers is a REVISION,
and a revision is frozen when it is written:

```
CrmQuote (deal, workspace number, version, latestRevision)
  └─ CrmQuoteRevision 1  SUPERSEDED   ← frozen: lines, totals, seller, buyer, hash
  └─ CrmQuoteRevision 2  DRAFT        ← the one live revision (partial unique)
        └─ CrmQuoteLine × n           ← written once, with the revision
```

Repricing writes a new revision and moves the previous live one to
SUPERSEDED in the same transaction, after a conditional bump of the
quote's version. Two concurrent reprices therefore cannot both commit: the
loser either replays the winner (same command id) or gets 409
`CRM_STALE_VERSION`.

Pricing is the pure module `src/lib/crm/quote-pricing.ts`. Quantities and
prices arrive as decimal text and are kept as given; every amount is
computed as an exact fraction in BigInt and rounded once, per line, half
up, to the currency's minor unit. Totals and the tax breakdown are sums of
the rounded lines, so a document always adds up. The rule's name
(`HALF_UP_PER_LINE/1`) is stored on the revision, and a revision whose rule
the code does not know reads as `RULE_UNKNOWN` rather than being re-priced
under another rule.

The revision's content (seller, buyer, lines, totals, validity, template
version) is hashed as canonical JSON (`quote-content.ts`). Every read
re-prices the stored lines and recomputes the hash and reports `VERIFIED`
or `MISMATCH`. P06.2's approval binds to that hash, so an approval can
never cover content other than what was approved.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm.prisma`, `enums.prisma`, `auth.prisma` | The five models, two enums, the quote timeline kinds, tenant relations |
| `prisma/migrations/20261214010000_crm_quotes/` | Tables, CHECKs, partial uniques, freeze and transition triggers, RLS with `module_visibility`, no DELETE for `app_user` |
| `src/lib/crm/quote-pricing.ts` | Pure BigInt pricing, percent and decimal parsing |
| `src/lib/crm/quote-content.ts` | The revision's canonical content and its hash |
| `src/app-layer/usecases/crm/quotes.ts` | Open a quote, revise it, list and read |
| `src/app-layer/usecases/crm/quote-views.ts` | Views, effective (read-time) expiry, integrity re-check |
| `src/app-layer/usecases/crm/products.ts`, `quote-settings.ts`, `quote-values.ts` | Catalogue, seller settings, shared input parsing |
| `src/app-layer/schemas/crm/quote.schemas.ts` | Strict request bodies |
| `src/app/api/t/[tenantSlug]/crm/{quotes,quote-revisions,products,quote-settings}/` | Seller API |
| `src/app/api/t/[tenantSlug]/admin/crm/{products,quote-settings}/` | CRM's admin section: catalogue and seller settings |

## Decisions

- **A new revision, never an edited one.** A draft could have been
  editable in place, but then "what did the customer see" depends on
  timestamps. A frozen row per price is simpler to reason about and is
  what an approval and a PDF can bind to. The trigger freezes every column
  but the status and its timestamp.
- **List price copied into the line.** The effective discount compares the
  line's unit price with the product's price at the time of quoting, so a
  seller lowering the price instead of entering a discount still reaches
  P06.2's approval threshold, and a later catalogue change moves nothing.
  It is rounded up, so a fraction over a limit is over it.
- **The seller is configuration, the buyer a snapshot.** The seller's legal
  name and numbers live in one settings row and are copied into each
  revision; a revision cannot be written until they are set. The buyer
  (company, identifiers, address, chosen contact) is copied from the
  account at revision time and classified as a person column.
- **Expiry is read, not swept.** A live revision past its `validUntil`
  reads as EXPIRED (`effectiveRevisionStatus`). P06.2 stamps EXPIRED when a
  decision is attempted on one, so no job is needed to keep it true.
- **Numbers per workspace under an advisory lock.** `max + 1` inside the
  lock gives gap-free numbers without a sequence table; the opening key's
  replay check runs inside the same lock.
- **NET by default.** B2B quotes in Bulgaria are usually quoted net of VAT;
  a quote may be GROSS, and its later revisions keep the basis unless told
  otherwise.
- **Finance has not reviewed the rounding rule (U05).** Nothing fiscal
  reads these totals; the rule is pinned by name so a reviewed rule can sit
  beside it without moving a stored total.
