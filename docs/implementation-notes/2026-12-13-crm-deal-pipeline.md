# 2026-12-13 — CRM deal pipeline: stage rules and the move command (Inflect Business P04.1)

## Design

```
CrmAccount ──< CrmDeal >── CrmStage >── CrmPipeline
                  │
                  └──< CrmStageChange   (append-only, one per version step)
                          │
                          └── ModuleOutboxEvent (CRM, crm-deal-stage-changed)
```

A workspace's first CRM read of the pipeline creates its default pipeline
under an advisory lock: New, Quote and Negotiation as OPEN stages, then one
WON and one LOST outcome. Only OPEN stages carry a position; the outcomes sit
after them and are never reordered, renamed into another kind or retired. A
manager (`crm.team_manage`) adds, renames, reorders and retires open stages
and creates further pipelines.

`moveCrmDeal(ctx, dealId, { toStageId, expectedVersion, commandId, ... })` is
the one write that changes a deal's stage. In one transaction it:

1. looks the command id up: a recorded change made by the same person, on
   the same deal, with the same destination, version, reason and note returns
   the first result (`replayed: true`); any other use of the id is 409
   `CRM_DEAL_COMMAND_REUSED`;
2. reads the deal through `visibleDealWhere` (an unseen deal is a 404) and
   asks `assertMayWorkDeal` (`crm.deals_manage`, and the owner or a
   `crm.team_manage` holder);
3. locks the destination stage `FOR SHARE`, so a retirement cannot slip a
   deal into a stage it is closing;
4. checks the transition (cross-pipeline needs `transfer`, LOST needs a
   reason, leaving WON or LOST needs a note, a correction needs a note and
   names the latest change);
5. bumps the version with a conditional `updateMany` on `expectedVersion`; a
   count of 0 re-reads the command id (a concurrent replay) and otherwise
   answers 409 `CRM_STALE_VERSION` with the latest permitted deal in
   `details`;
6. writes the `CrmStageChange`, the timeline event, the audit row and the
   outbox event.

`crm-deal-stage-changed` is the outbox's first consumer. It runs through the
executor registry, which asks `readModuleJobAdmission` first, so it never runs
for a workspace that no longer holds CRM. It reads the deal's stage when it is
applied, not when the event was written, and makes a PROSPECT account a
CUSTOMER only while the deal is in WON.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm.prisma`, `enums.prisma`, `auth.prisma` | Four models, three enums, three timeline kinds |
| `prisma/migrations/20261213210000_crm_deal_pipeline/` | Tables, CHECKs, partial uniques, triggers, grants, RLS and the module policy |
| `src/lib/crm/money.ts` | Decimal text ↔ integer minor units, per-currency digits |
| `src/app-layer/usecases/crm/pipelines.ts` | Default pipeline, stage add/rename/reorder/retire |
| `src/app-layer/usecases/crm/deals.ts` | Create, read, list, update, per-currency summary |
| `src/app-layer/usecases/crm/deal-moves.ts` | The move command |
| `src/app-layer/usecases/crm/deal-outcomes.ts` | The outbox consumer |
| `src/lib/modules/crm/jobs.ts` | The module's job entry, imported by the executor registry through a declared seam |
| `src/app-layer/usecases/crm/policy.ts` | `visibleDealWhere`, `assertMayWorkDeal` |

## Decisions

- **Amounts are `Int` minor units, capped at 2,000,000,000 (€20M a deal).**
  The audit extension serialises each write's data with `JSON.stringify`,
  which throws on a `BigInt`, and the throw is swallowed: a `BigInt` column
  would lose every audit row about it without a sound. `Decimal` was refused
  for the same reason and because the pack forbids binary floating point. A
  total is a `BigInt` sum in the usecase and leaves it as decimal text.
- **Totals are per currency.** No exchange rate is applied until finance
  approves a policy (CRM.md). EUR is listed first.
- **The summary and the list share one where.** `summarizeCrmPipeline` and
  `listCrmDeals` both build `dealListWhere`, so a stage's total is the sum of
  the rows its drill-down shows, private accounts excluded for anybody but
  their owner.
- **The command record is the stage change.** `CrmStageChange.commandId` is
  unique per workspace, and the change's own columns are the input it was
  given, so a replay compares them. A separate idempotency table would be a
  second record of the same fact.
- **Retirement locks the stage before its deals.** It updates the stage row
  first, then takes `FOR UPDATE` on its deals, the opposite order to a move's
  `FOR SHARE` on the destination only, so a move and a retirement serialise on
  the stage row and neither deadlocks.
- **A won deal promotes, never demotes.** Moving a deal out of WON leaves the
  account a CUSTOMER, and an INACTIVE account is never touched: those are a
  person's decisions.
- **Next action is P05's.** Deal next actions are Tasks linked through
  `TaskLink`, whose ACCOUNT and DEAL entity types ship in P05 in two deploys.
- **An import reversal keeps an account that has deals.** Deleting it would
  cascade into a seller's pipeline.
