# 2026-12-13 — CRM deal API (Inflect Business P04.2a)

**Commit:** see the pull request that adds this note.

## Design

P04.1 built the deal pipeline and its one move command with no route. This
step puts the seller's API in front of them. The board and the list (P04.3)
read these routes; the stage settings a sales manager edits (rename, reorder,
retire, add a pipeline) become an admin-console section in P04.2b, because a
module's settings live at `admin/crm…` (U24) and that path needs its own
gate and policy wiring.

```
/api/t/:slug/crm/<…>  ── requirePermission('crm.<key>')
                           getTenantCtx: module gate (404 without CRM) → key (AUTHZ_DENIED)
                         ── strict zod body / stripped query (deal.schemas.ts)
                         ── usecases/crm/{deals,deal-moves,pipelines} (each asks assertCrm again)
```

| Template | Method | Key | Usecase |
| --- | --- | --- | --- |
| `crm/deals` | GET | view | `listCrmDeals` |
| `crm/deals` | POST | deals_manage | `createCrmDeal` (201, or 200 for a replayed `createKey` / `Idempotency-Key`) |
| `crm/deals/[dealId]` | GET | view | `getCrmDeal` (the deal and its history) |
| `crm/deals/[dealId]` | PATCH | deals_manage | `updateCrmDeal` (names `expectedVersion`) |
| `crm/deals/[dealId]/moves` | POST | deals_manage | `moveCrmDeal` |
| `crm/pipelines` | GET | view | `listCrmPipelines` |
| `crm/pipelines/[pipelineId]` | GET | view | `getCrmPipeline` |
| `crm/reports/pipeline` | GET | view | `summarizeCrmPipeline` |

The move body is `stageId`, `expectedVersion`, `commandId` (or the
`Idempotency-Key` header; neither is a 400 `CRM_COMMAND_ID_REQUIRED`),
optional `lostReason`, `reason` (the move note), `transfer` and
`correctsChangeId`. It answers the deal, the change and
`result: { stageId, version }`: the persisted stage and version CRM.md's API
table asks for. A stale version is the usecase's 409 `CRM_STALE_VERSION`,
whose `details.latest` is the deal as it is now (the error handler passes an
AppError's details through), so the board can put the card back where it is.

## Decisions

- **An amount is decimal text in the body, never a JSON number.** A JSON
  number has already been through a binary float by the time the route sees
  it, so `1250.1` may not be the value the seller typed. CRM.md forbids binary
  floating point for money; the schema refuses the number rather than
  converting it.
- **`transfer` is part of what a retry repeats.** P04.1's replay compared every
  member of the command but the transfer flag, so a transfer retried without
  the flag returned the first result: changed input under an old id that was
  not refused. A transfer flag on a move inside one pipeline, or on a
  correction, is now refused (`CRM_DEAL_TRANSFER_UNEXPECTED`), so the flag is
  true exactly when the recorded change is a transfer, and the replay compares
  it with the change's kind. No column was added.
- **The report and the list take one filter set.** `currency` joins the
  shared filters (`dealListWhere`), and the report answers the `filters` it
  applied, which the list takes unchanged as the drill-down CRM.md asks for.
- **`asOf` never shows a guess as history.** A deal's earlier amounts are not
  kept (an update changes the row in place), so stage totals at an earlier
  time cannot be rebuilt. The report answers an earlier time only when no deal
  the caller may see has changed since: then the deals as they are now are
  the deals as they were. Otherwise it is 409 `CRM_REPORT_HISTORY_UNAVAILABLE`
  with the watermark; a time still to come is a 400. Historical totals need
  an amount history, which no step of P04 asks for; it stays a residual.
- **Authorization at the report's time is today's.** "Derive stage totals from
  the same authorized records as the list" is read as the records the caller
  may see now. An account's visibility changing after `asOf` does not move a
  deal's `updatedAt`, so such a change is not a reason to refuse.
- **A total past one deal's cap stays exact.** Each deal is capped at
  2,000,000,000 minor units so it fits Postgres `int4`; Postgres sums `int4`
  into `bigint`, and the integration test sums two deals at the cap to prove
  the total reads back as 4,000,000,000.
- **Lost reasons are spelled out in the schema** (`CRM_DEAL_LOST_REASON_VALUES`,
  typed `satisfies readonly CrmDealLostReason[]`), so a request never depends
  on the generated client, and the route test holds it equal to the usecase's
  list.
