# 2026-12-19 — Module event contracts and the shared-table census (microservice enablers E1, E2)

**Commit:** see the pull request that adds this note.

## Design

The modules stay in one application (owner decision of 2026-12-19: one
database, one identity, a module may run in its own container from the same
image, never an extracted service). Two enablers make a later split work on
the boundary rather than a rewrite.

```
src/lib/modules/crm/events.ts      CRM_EVENT_CONTRACTS (name, version, consumer, entity types)
            │   (SEAM: event-contracts.ts → <m>/events)
src/lib/modules/event-contracts.ts MODULE_EVENT_CONTRACTS, moduleEventContractFor()
            │
   appendModuleEvent ── refuses an undeclared event; writes eventName + eventVersion
            │
   ModuleOutboxEvent ── CHECK ModuleOutboxEvent_contract_shape; one-way trigger freezes both
            │
   module-outbox-dispatch ── claims only rows with no contract or a known one at ≤ its version;
                             counts the rest deferred_newer_contract; payload carries both
            │
src/lib/modules/module-events-asyncapi.ts → docs/inflect-business/module-events.asyncapi.json
```

E2 is a census, not a new rule: `module-data-access` already refuses a
module touching another module's model or writing a shared GRC/Audit one.
The census lists what is left (Platform and shared models a module reads or
writes directly) with a reason per model, so the list of calls a split would
need is written down and grows only by a reviewed entry.

## Files

| File | Role |
|---|---|
| `src/lib/modules/event-contract-types.ts` | The contract's shape, pure |
| `src/lib/modules/crm/events.ts` | CRM's six contracts, one per outbox consumer |
| `src/lib/modules/event-contracts.ts` | The registry across modules and the lookup the writer uses |
| `src/lib/modules/module-events-asyncapi.ts` | Builds the AsyncAPI 3.0 document from the registry |
| `docs/inflect-business/module-events.asyncapi.json` | The published document, generated |
| `prisma/migrations/20261219180000_module_outbox_event_contract/` | Two nullable columns, the CHECK, the trigger re-created to freeze them |
| `src/app-layer/automation/module-outbox.ts` | The writer resolves the contract first |
| `src/app-layer/jobs/module-outbox-dispatch.ts` | The claim filters on known contracts; the payload carries the contract |
| `tests/unit/module-event-contracts.test.ts` | Contracts well formed, one per consumer job, the document equal to them |
| `tests/guardrails/module-shared-table-census.test.ts` | The census equal to the code, every entry with a reason |
| `docs/inflect-business/module-shared-tables.json` | The census |

## Decisions

- **Contracts live beside the manifests, not in them.** A manifest reaches
  every route's client bundle through the module gate; the contracts are
  server-side only, reached through one new SEAM entry in the boundary rule.
- **The writer refuses, the dispatcher defers.** An undeclared event is a
  programming error, refused before any row exists. A row naming a contract
  the dispatcher does not know at that version was written by a newer build
  in a rolling deploy; it is left unclaimed, never held back, exactly like a
  newer `MODULE_POLICY_REVISION`.
- **Rows written before E1 name no contract and publish as before.** The
  columns are nullable and both-or-neither, so the migration rewrites nothing
  and an older container's rows stay valid.
- **The document's version is derived, not chosen**: `1.<contracts>.<sum of
  raised versions>`, so any change to the contracts moves it and nobody has
  to remember to.
- **The payload stays identifiers only.** The consumer reloads the record
  under the workspace's current grant, as before; the contract describes the
  envelope, never record content.
- **Channels are the consumer jobs.** In one application a channel is the
  job's queue; a split would map the same channel to a topic.
