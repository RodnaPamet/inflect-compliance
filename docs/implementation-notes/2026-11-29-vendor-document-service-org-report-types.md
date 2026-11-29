# 2026-11-29 — Service-organisation report types on vendor documents, deploy 1 of 2 (#6017)

## Design

Track 3 of `docs/isa-integration-design.md`. ISA 402 has a user auditor rely on
a service organisation's report:

- SOC 1 Type 1 or Type 2, or ISAE 3402 outside the US;
- the bridge letter the service organisation issues to cover the gap between a
  report's period and the user's year end.

`VendorDocumentType` had none of them.

The enum is a database enum. A Prisma client that meets a value it was not
generated with fails the whole read, not just the row. So the three values land
the way `AI_ADMIN` did (#3699):

```
deploy 1 (this)   ALTER TYPE … ADD VALUE ×3; every reader handles them;
                  no writer accepts them
deploy 2          SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE = true
                  (one reviewed line), once production runs deploy 1
```

`src/lib/vendor-document-types.ts` is the one vocabulary, and it is client-safe:

- `VENDOR_DOCUMENT_TYPES`: what a row can carry. The vendor page labels and
  filters with it.
- `RECORDABLE_VENDOR_DOCUMENT_TYPES`: what a person may record now. The API
  schema's `z.enum`, `addVendorDocument` and the add form all read it.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261129100000_vendor_document_service_org_report_types/` | Adds the three values, alone in its migration |
| `prisma/schema/enums.prisma` | Declares them, naming the brake |
| `src/lib/vendor-document-types.ts` | The vocabulary and the brake |
| `src/lib/schemas/index.ts` | `CreateVendorDocumentSchema.type` from the recordable list |
| `src/app-layer/usecases/vendor.ts` | `addVendorDocument` refuses a non-recordable type before any write |
| `src/app/t/[tenantSlug]/(app)/vendors/[vendorId]/page.tsx` | Labels and filters every stored type; offers recordable ones only |

## Decisions

- **Refused twice.** The route schema and the usecase both refuse the new
  values. The schema is the HTTP boundary, but the usecase is what any later
  caller reaches.
- **The filter lists every stored type, the form only the recordable ones.**
  After deploy 2 a row can carry a new type before every reader is on a build
  that offers it, so reading never waits on writing.
- **The test holds the vocabulary to the generated enum.** A value added to the
  database without a classification here fails CI, and so does the reverse.
- **No revert path for the migration.** Postgres cannot drop an enum value
  without recreating the type, so the doctrine is forward-fix. Reverting the
  app image is safe because no row carries a new value until deploy 2.
- **The OpenAPI enum does not move in deploy 1.** The recordable list is the
  same seven values in the same order.
