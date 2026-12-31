# 2026-12-25 — ERP's move from a former system (Inflect Business P27.1 to P27.3)

**Commit:** see the pull request that adds this note.

## Design

Until P27 ERP kept books beside a company's former system. P27 brings the
former system's records over, compares one month worked in both, and then moves
one area of a company's books at a time.

```
former system ─ signed file ─▶ ErpMigrationPack ─▶ parts ─▶ rows ─▶ the module's own usecases
                                     │ accepted by a second person, read back from ERP
rehearsal workspace ─ one month ─▶ ErpParallelRun ─▶ checks, differences ─▶ certificate (sealed)
exercises ─────────────────────▶ ErpCutoverDrill                              │ carried by hand
                                                                               ▼
ErpCutover: PLANNED ─▶ FROZEN ─▶ ACTIVE ─▶ CLOSED          checklist = shared tasks (U23)
                 figures and checklist signed by hash
ErpCutoverDomain (SALES, PAYMENTS, FILINGS, PAYROLL, STOCK): NATIVE from its first day

every act that issues, pays, files or approves pay ─▶ assertErpEffectsOpenInTx
restored database ─ manifest ─▶ ERP's hold ─▶ ErpLostEffect, UNKNOWN attempts ─▶ settled ─▶ released
```

**One writer.** In each area of a book the writer is the former system, or ERP
once a cutover made the area NATIVE and its first day has come. One function
answers for every act, `assertErpEffectsOpenInTx`. It is asked after the act's
own locks and its replay and before it writes, so an act done earlier is
answered and never refused.

**The freeze.** An act shares the lock `erp-effects:<book>`. A freeze takes it
alone and commits, and only then reads the closing figures in a transaction of
its own. Nothing is half done when the figures are read, and two locks are
never taken in opposite orders.

**A rehearsal is a workspace.** It is marked before its first book and never
unmarked. It computes everything. Its numbers start with `TEST`, its papers are
watermarked, and it hands nothing out. So the parallel month never shares a
number, a customer or a tax date with the real books.

**A pack is signed, then frozen.** Signing names a hash over the counts, the
control totals and the rows of each kind. Loading goes through the usecases a
person would use, so a loaded invoice obeys the rules a typed one does. A
second person accepts, and acceptance reads ERP's own records again rather than
what the loader reported. Lev amounts stay as signed; the euro figure is worked
out per line and the cents that differ are a line of their own.

**A cutover is over only when a month is closed.** Each area starts on its own,
on signed figures. It can go back until ERP did something outside the company
in it. After that a mistake is corrected in ERP.

**A restore starts held.** `scripts/erp-restore-hold.ts` places ERP's hold from
a manifest kept outside the database. What was on its way becomes UNKNOWN. What
the restored database no longer knows becomes an `ErpLostEffect` that a person
settles with evidence. A lost invoice is recorded again with its own number.
`ErpNumberFloor` keeps every later number above the highest one ever given. The
owner releases once six checks pass. CRM's hold is its own.

### Prepared for running ERP as a service of its own

| What | Where |
| --- | --- |
| Two published events, `erp.effect.unconfirmed` and `erp.authority.changed` | `src/lib/modules/erp/events.ts`, `docs/inflect-business/module-events.asyncapi.json` |
| The owner's export, `inflect-erp-export/2` since #6956 | `src/lib/modules/erp/exports.ts` |
| Records, certificates and restore manifests carried by value with a version and a hash | `src/lib/erp/cutover/{migration,parallel}.ts`, `src/lib/erp/restore-hold.ts` |
| Each table and outside call the module uses, listed with its reason | `docs/inflect-business/module-shared-tables.json` |
| One reader of what has no answer yet, whatever sent it | `usecases/erp/cutover/unsettled-effects.ts` |
| A queue of the module's own for its jobs, off by default | `src/app-layer/jobs/queue-routing.ts` |

## Files

| File | Role |
| --- | --- |
| `prisma/schema/erp-cutover.prisma`, `prisma/migrations/20270406100000_erp_cutover/` | Sixteen tables with their policies, CHECKs and triggers |
| `prisma/migrations/20270405100000_erp_cutover_task_link` | The task link value `CUTOVER_ITEM`, in a deploy of its own |
| `src/lib/erp/cutover/` | Pure rules: areas, plan, packs, the month's comparison, exercises |
| `src/app-layer/usecases/erp/cutover/` | Every read and command, the guard and the loaders |
| `src/app-layer/usecases/erp/restore-hold.ts`, `scripts/erp-restore-hold.ts` | The hold, its checks and its release |
| `src/app/t/[tenantSlug]/(app)/erp/{cutover,migration,parallel}/` | The screens |
| `scripts/erp-month-end-load.ts` | A month end at size beside another workspace's reads |
| `docs/runbooks/erp-cutover.md` | What people do, step by step |

## Decisions

- **Outward acts only.** Drafts, internal journals, stock records and the month
  close stay possible before the cutover. A parallel month needs them.
- **A row per source record, and no direct write to a target table.** It is
  slower than a bulk load and it is why no loaded record can break a rule. An
  opening of 1,500 open items is one journal.
- **The certificate travels as a file.** No read crosses two workspaces, so a
  rehearsal can sit in another database.
- **An exercise that failed stays on record**, and the newest one somebody
  reviewed decides. Otherwise one good day would hide a later bad one.
- **A lost payment is never recorded again as another batch.** It is settled
  once the bank's line is matched to what it paid. Two lost part payments need
  two matches.
- **No switch of its own.** The hold stops a workspace, a freeze stops an area,
  and the earlier phases' switches still apply.

## Limits

- A cutover turns on no bank, provider, НАП or НОИ channel. Sending is off in
  every earlier phase and stays off.
- An invoice settled outside ERP after a restore cannot sit in ERP's
  receivables, because the customers' account takes no journal by hand. The
  runbook gives the way by hand. Whether ERP should offer one of its own is a
  product question.
- CRM's own handoff does not ask ERP whether a source was settled outside. The
  runbook keeps such an entry on CRM's hold.
- A month of more than 5,000 VAT documents is refused by P17, and one of about
  4,800 invoices with 20,000 lines reaches P19's limit of 32 MiB for a SAF-T
  file. Both are refusals, not wrong figures.
- Valuing stock grows evenly with its movements. P26 measured 12,000 of them in
  32 to 46 seconds.
- A restore does not list lost protocols under article 117. They reach nobody
  outside the company, so nothing has to be stopped: a person issues them again
  from the PDFs, in their old order, before any new one. ERP's number floor
  covers invoices and notes only.
- At the usual size (2,000 invoices, 3,000 stock movements, 100 payslips) a
  month end took 22 seconds, and another workspace's slowest reads (p95) went from
  11.0 ms to 12.4 ms, 13% slower; an earlier run on the same kind of machine
  measured 39%, so take it as a range. The proposed objective is under 10%. The
  worker queue of its own is there for this, and operations decide on it (U08).
