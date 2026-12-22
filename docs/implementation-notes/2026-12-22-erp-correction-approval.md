# 2026-12-22 — A second approver for ERP's corrections (Inflect Business P16.H)

**Commit:** see the pull request that adds this note.

## Design

A source revision issued by the external handoff can be corrected by a later
revision that ERP issues itself. Such a revision is held, and one person other
than whoever bound it confirms it. A workspace may now ask for a second
approver (owner decisions, 2026-12-22). The setting starts off, and once on it
is never off.

| Setting | People a correction needs |
| --- | --- |
| Off | the preparer and one approver |
| On | the preparer and two approvers |

The setting is a row in `ErpCorrectionApprovalRule`: the row means on, no row
means off. It is written once. The trigger refuses an update, and `app_user`
holds no UPDATE or DELETE.

With it on, the first confirmation is recorded on the held source
(`firstApprovedByUserId`, `firstApprovedAt`) and the source stays held, so
nothing can be issued for it. Somebody else's confirmation completes the
review. Voiding still takes one person, because nothing is then issued.

It applies when ERP issues the revision and the revision it corrects was
issued outside: `correctsExternalDocument` in `src/lib/erp/routing.ts`. A
voided revision is skipped when finding what is corrected. The guard trigger
applies the same rule in the database, and a CHECK keeps the two approvers
apart from each other and from the preparer.

The setting is the first page of ERP's section of the admin console
(`/admin/erp`, `erp_accounting.accounting_approve`), so an administrator turns
it on in person. The page says it is permanent before anything is sent, counts
the active members whose role can approve, and warns below three: with two, a
correction prepared by one of them has nobody left for the second approval.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261222172000_erp_correction_approval/` | the rule table, the two columns, the CHECK and the guard |
| `src/app-layer/usecases/erp/correction-approval.ts` | reads the setting and turns it on |
| `src/app-layer/usecases/erp/routing.ts` | the first and second approval |
| `src/app/api/t/[tenantSlug]/admin/erp/correction-approval/route.ts` | GET and POST; there is no way to turn it off |
| `src/app/t/[tenantSlug]/(app)/admin/erp/` | the page |

## Decisions

- **Two gaps in the review were closed beside it.** The check that every
  earlier revision has settled with the other issuer ran only for a source
  held as `CROSSES_CUTOVER`. A correction held for a closed period skipped
  it. It now runs for every confirmation. And a revision following a voided
  one was compared with the voided one alone, so it was routed with no review
  although it corrected an external document. It is now held.
- **A warning, not a refusal, below three people.** A clerk who cannot
  approve may be the only one who prepares corrections, and then two
  approvers are enough.
- **The count reads roles, not seats.** Where ERP is bought by named seat,
  an approver also needs a seat, and the page says so.
- **A correction in review when the setting is turned on follows it.** The
  setting is read when somebody confirms, not when the source was held.
