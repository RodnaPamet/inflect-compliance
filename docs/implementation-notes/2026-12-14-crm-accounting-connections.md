# 2026-12-14 — CRM accounting connections and links (P07.2a)

## Design

P07's adapter step: "Define CustomerLink, ItemLink and InvoiceLink per tenant
and connection. Build fixture adapters from guide/CRM.md. Check provider
capabilities, limits and response shapes in an authorized test company before
enabling any write." This change builds the first two links, the connection
they hang on, the adapters and the capability check. Nothing issues an
invoice: issuance, attempts and reconciliation are P07.3.

```
finance (crm.finance_review)
   │
   ├─ admin/crm/accounting-connections          create · rename · disable · check
   │      └─ CrmAccountingConnection            provider + label, no credential
   │             capability check ──► accountingAdapterFor(connection)
   │                                     FIXTURE → in-process synthetic company
   │                                     NULA    → unreachableTransport
   │
   └─ crm/finance/accounting/:connectionId
          ├─ provider-records   a page of the book's customers/items + suggestions
          └─ links              CrmAccountingCustomerLink / CrmAccountingItemLink
                                checked against the book, written under a lock
```

The connection holds no credential and none is collected (the pack: "Do not
contact a live service or collect signing credentials"). `resolve.ts` is the
one place a provider gets a transport. `FIXTURE` answers in-process, in the
shapes CRM.md documents for Nula, with ids derived from the connection id so
two connections never share a book, and two customers sharing a name so name
matching can be shown ambiguous. `NULA` gets a transport that refuses every
request, so the adapter's readers are exercised (by the fixture) without any
socket.

The readers are strict. A shape they do not know is `UNEXPECTED_SHAPE`; a
body is bounded; a page whose `current_page` / `next_page` / `last_page`
disagree is refused; an invoice-number lookup that answers in text (CRM.md:
"Several response examples are strings") is reported as `answeredInText`,
never as a match.

The capability check runs seven probes (customers list, a second page, one
customer read back, items, templates, an invoice number no book issues, and
invoice creation) and stores each result with its code. Invoice creation is
never attempted: it passes on the synthetic company by declaration
(`SYNTHETIC_TEST_COMPANY`) and is BLOCKED for a real provider
(`NO_AUTHORIZED_TEST_COMPANY`). Each provider lists the open questions CRM.md
names for it ("Unresolved before provider enablement"); the fixture has none.

`writesEnabled` is stored now and used by P07.3. It turns on only for
`FIXTURE`, after a check that PASSED in the last 24 hours, on a connection in
use. A check that does not pass, and disabling, turn it off in the same write.

## Files

| File | Role |
|---|---|
| `prisma/schema/crm.prisma`, `enums.prisma`, `auth.prisma` | the three models, two enums, back-relations |
| `prisma/migrations/20261214060000_crm_accounting_connections/` | tables, CHECKs, partial uniques, guard triggers, grants, RLS |
| `src/lib/crm/accounting/contract.ts` | adapter interface and failure codes |
| `src/lib/crm/accounting/nula.ts` | Nula paths, strict readers, status mapping, the adapter |
| `src/lib/crm/accounting/fixture.ts` | the synthetic company and its transport, with injectable faults |
| `src/lib/crm/accounting/capabilities.ts` | the check, its codes, open questions, `writesRefusal` |
| `src/lib/crm/accounting/resolve.ts` | `accountingAdapterFor`, the one transport seam |
| `src/app-layer/usecases/crm/accounting-connections.ts` | list, read, create, update, check |
| `src/app-layer/usecases/crm/accounting-links.ts` | list links, set or retire a link, the book's page with suggestions |
| `src/app-layer/schemas/crm/accounting.schemas.ts` | strict bodies and queries |
| `src/app/api/t/[tenantSlug]/admin/crm/accounting-connections/**` | CRM's admin section routes |
| `src/app/api/t/[tenantSlug]/crm/finance/accounting/**` | finance's link routes |
| `src/app-layer/usecases/crm/import-commit.ts` | an import reversal keeps an account with an accounting link |

## Decisions

- **One connection model for both providers, not a provider table per
  product.** The links name a connection, so a second book (or a second
  company in the same product) is a second connection, and a link is never
  ambiguous about which book it is in.
- **Links are retired, never deleted or rewritten.** A replacement names the
  effective link it replaces, under the connection's advisory lock; a stale
  name is 409 with the current link. One EFFECTIVE link per record and per
  external id, held by partial uniques, so two records can never claim one
  customer in the book.
- **A link is checked against the book before it is written**, outside the
  transaction. "No such id" refuses. A book this deployment cannot reach
  (`NOT_REACHABLE`, today every real provider) records the typed id as
  `TYPED`; any other failure refuses, so a typed id never hides a failing
  book.
- **Nothing links by itself.** The book's page suggests a record (a verified
  company number, else a name exactly one record shares) only for a record
  finance may see and that is not linked on the connection yet. Finance
  confirms every link.
- **The invoice link's connection is deferred to P07.3a.** `CrmInvoiceLink`
  (P07.1, `MANUAL`) gains `connectionId` with issuance, because only an issued
  document belongs to a connection; a manual reference does not.
- **Plaintext column names avoid the encryption manifest.** `connectionLabel`,
  `externalCustomerId`, `externalItemId`, `retireReasonCode`: none is a
  manifest field name, so nothing on these models is encrypted by accident.
