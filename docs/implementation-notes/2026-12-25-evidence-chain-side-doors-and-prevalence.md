# 2026-12-25: the invoice evidence chain, its side doors and a production count

Two follow-ups to roadmap F5 (`docs/reasoning/ROADMAP.md`). No product code changed.

## Side doors

`tests/integration/crm-evidence-chain-side-doors.test.ts` asks every other way out of CRM
for the chain's answer, through the real routes and the real `/api/mcp`: CRM search and
the product's search, the sales report with its records and CSV files, the pipeline
report, the migration export, the owner's export, an entry's own page, and CRM's three
read tools for agents. The askers are a seller without finance review, an API key with
every scope made by a finance reviewer, an agent's key and, for the owner's export, the
owner. No leak was found.

A leak is a gap code, a next step, a field only the chain has, or anything of the hidden
entry: an issued entry whose account was made private, which finance's sheet still lists.
A seller may open their own entries, so an entry's id is not a leak by itself.

Not covered: `crm_propose_task` (it writes a proposal), agent tools outside CRM, and CRM
routes that are not a search, a report, an export or a list of deals.

## The check

`evidence-chain-prevalence` joins the `VM check` list. It prints two tables of counts:

1. One row per gap code: how many entries or accepted quotes could have the gap, and how
   many do. An empty population reads NOT ASSESSED. `REVISION_NOT_RECONCILED` reads NOT
   COUNTED, because it re-prices each quote and SQL cannot.
2. One row per bounded read of the chain, and for two reads of the evidence-gap panel
   (`evidence` and `evidenceLinks`): how many workspaces would be past half its limit,
   and past it, if the answer were asked for now. NOT ASSESSED here means there was no
   workspace to look at. A workspace with no rows for a read counts as not cut.

`tests/integration/evidence-chain-prevalence-check.test.ts` lifts both statements out of
the script and compares them with `getCrmInvoiceEvidenceChain` and `projectEvidenceGaps`:
the day limits and the sending grace as figures, each count over records on both sides
of its limit, and each read's row count exactly. It proves the rules those records
exercise, not every rule.

## Decisions

- **The rules are written a second time.** A check on the VM has only SQL. The test
  compares the two, and it runs in CI.
- **"Would be listed" ignores the limits.** Where a read is cut, the sheet lists fewer
  entries or none. The second table says how often that is.
- **The release flag and the paid term are not read.** They live in the app. A workspace
  that switched CRM off, whose organization lost it, or that was deleted is left out.
- **The second table does not ask who would see the answer.** The panel rows cover every
  workspace, with the panel on or off (it is off by default and then reads nothing). The
  chain rows cover every workspace that holds CRM, released to it or not.
- **The panel's other reads are not counted, and any of them can be cut.** A 0 in both
  panel rows does not say the panel is complete. The projection's later reads (requirement
  links, the catalogue, the family's requirements, mappings) are not narrowed to one
  framework either, but start only when some control is losing evidence or due for review.
  Only the reads the panel makes before the projection depend on the framework that is open.
- **Not run on production.** The owner approves each run.
