# 2027-01-02 — An individual's trade records and the project module, in a one-person export

Step 6 of the one-person export (F4).

## Design

**Trade.** An ERP customer of kind `PERSON` is a person's record, but it names
no person id: it is mapped to a CRM account (`ErpCrmMapping`). Platform reads
CRM's part first and passes ERP the accounts the contact belongs to
(`RelatedRecords.crmAccountIds`, from `CrmAccountPerson`). ERP's exporter reads
the individual customers mapped to those accounts, then reads through them, as a
`via` column does (`throughIds`), their sales orders, documents, open items,
reminders and journal lines. Those tables are sealed by `erp_accounting.view`.

**Projects.** The project module's exporter reads its manifest as the others do:
memberships, time, time off, capacity, reviews, watches, preferences and the
records that name the person, private projects included.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/person-export/types.ts` | `RelatedRecords`, passed by Platform |
| `src/lib/dsar-person-export/collect.ts` | `throughIds`: rows found by other means, read through |
| `src/app-layer/usecases/erp/person-export.ts` | individual customers and their trade, sealed |
| `src/lib/modules/erp/person-export-manifest.ts` | five tables read through a customer |
| `src/app-layer/usecases/pm/person-export.ts`, `src/lib/modules/pm/person-export.ts` | the project module's exporter |
| `src/app-layer/usecases/person-export/module-sections.ts` | CRM first, and what it found passed on |

## Decisions

- **Only an exact chain finds a trade record.** Contact, account it belongs to,
  effective mapping, customer of kind `PERSON`. A company's customer record is
  the company's, even when the contact works there.
- **An individual supplier is not found.** It names nobody ERP can match, and a
  match by name would be a guess. The export's cover file says so.
- **Modules never read each other.** Platform passes ERP the CRM account ids;
  ERP never reads a CRM table.
