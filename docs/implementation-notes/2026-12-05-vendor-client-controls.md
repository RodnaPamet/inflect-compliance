# 2026-12-05 — Client-side controls on the vendor page (#6017, ISA 402)

**Commit:** see the pull request "Part of #6017: client-side controls on the vendor page".

## Design

A SOC 1 or SOC 2 report lists complementary user entity controls: the controls
the vendor's CLIENT must operate for the vendor's own controls to work. ISA 402
has the user auditor check those are in place. The vendor page now keeps that
list and links each entry to the workspace's own control that meets it.

```
Vendor ─┬─< VendorClientControl >─┬── VendorDocument   (optional; SOC 1 T1/T2, SOC 2 of THIS vendor)
        │   reference (≤40)       └── Control          (optional; live, this tenant)
        │   description (≤1000, encrypted, sanitised)
```

- `VendorClientControl` (`prisma/schema/vendor.prisma`), tenant-scoped with the
  canonical RLS triple and FORCE RLS. Vendor FK cascades. The document and
  control FKs are composite `(id, tenantId)` with a column-scoped
  `ON DELETE SET NULL ("documentId")` / `("controlId")` written only in the
  migration; the schema declares no `onDelete`, because a plain SetNull on a
  composite FK would also null `tenantId`. The four resulting drift statements
  are signed off as group 9 in the residue file.
- `usecases/vendor-client-controls.ts`: list (read gate), add / update /
  remove (`vendors.edit`). Audit rows carry ids and changed field names only.
- Routes under `vendors/[vendorId]/client-controls`; writes carry a literal
  `requirePermission('vendors.edit')` and a rule in `route-permissions.ts`.
- `VendorClientControlsPanel` renders the tab; removal goes through the undo
  toast.

## Decisions

- **Numbers and paraphrase only.** The row holds the report's own number and a
  short paraphrase, and the form says so. Report text is the vendor's and often
  under NDA; a paraphrase is enough for the auditor's question.
- **A deleted control is not linked.** Controls soft-delete, so the pointer
  survives a soft delete; `toView` reads `deletedAt` and the summary never counts
  it. A hard delete nulls the pointer in the database.
- **Zero is never covered.** The summary is `linked of total`; with no rows the
  tab shows the empty state rather than a figure that could read as complete.
- **A bridge letter is not a source.** It covers a period gap and lists no
  client-side controls, so `CLIENT_CONTROL_SOURCE_DOCUMENT_TYPES` excludes it.
- **Cap of 200 per vendor**, read one past the cap so truncation is a fact the
  list reports rather than a silent limit.
- **Nothing is added to vendor posture here.** Report-period coverage is the
  next, separate step of #6017.
