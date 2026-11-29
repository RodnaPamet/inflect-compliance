# 2026-11-29 — "Not applicable" as a checklist result, deploy 1 of 2 (#6035)

## Design

The owner decided on 2026-11-29 that an auditor may record an audit checklist
item as not applicable. `ChecklistResult` is a database enum, so the value lands
in two deploys, as `AgentProposalKind.PROCESS_MAP` and the service-organisation
report types did: a Prisma client meeting a stored value it was not generated
with fails the whole read, which here is an audit's whole checklist.

This deploy adds the value and teaches every reader. Nothing writes it:

- migration `20261129130000_checklist_result_not_applicable` is one
  `ALTER TYPE … ADD VALUE IF NOT EXISTS`, alone, appended last;
- `src/lib/audit-checklist-results.ts` holds `CHECKLIST_RESULTS` (every stored
  value) and `RECORDABLE_CHECKLIST_RESULTS` (what a person may record), which
  leaves `NOT_APPLICABLE` out;
- the checklist update schema accepts only the recordable values, and the
  checklist's picker offers only them;
- the badge tone and the label are keyed on every stored value, so a value with
  no tone or label fails `tsc`.

Deploy 2 (Step 6b) adds the value to `RECORDABLE_CHECKLIST_RESULTS` in a commit of
its own, so reverting that commit withdraws it from every writer at once.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261129130000_checklist_result_not_applicable/migration.sql` | The value, alone in its migration |
| `prisma/schema/enums.prisma` | `NOT_APPLICABLE` appended to `ChecklistResult` |
| `src/lib/audit-checklist-results.ts` | Stored and recordable values (client-safe) |
| `src/lib/schemas/index.ts` | `ChecklistUpdateSchema.result` is an enum over the recordable values |
| `src/app/t/[tenantSlug]/(app)/audits/AuditsClient.tsx` | Labels for every stored value; the picker from the recordable list |
| `src/app/t/[tenantSlug]/(app)/audits/_lib/status-variants.ts` | A tone for every stored value |

## Decisions

- **The update schema used to take any string.** An unknown result reached
  Prisma and failed the write at query time. It is now a 400 at the boundary,
  the same refusal that keeps `NOT_APPLICABLE` out in this deploy.
- **A stored value the picker does not offer is named by the trigger's
  placeholder, never handed to the Combobox as its selection.** The Combobox
  lists its selection among the options, so handing it a value it does not
  offer would offer that value for picking. The row's badge names it too.
- **Every lookup keyed on a stored value narrows first.** The tone and label
  maps are `Record<ChecklistResultValue, …>`, so a stored string is passed
  through `isChecklistResult` before it indexes one, and anything else falls
  back to the neutral tone and the raw value. Keying the maps on `string` would
  have let a value with no tone or label compile.
- **No help-page change in this deploy.** Nobody can record the value yet; the
  help page describes it in Step 6b, where it becomes something a person does.
