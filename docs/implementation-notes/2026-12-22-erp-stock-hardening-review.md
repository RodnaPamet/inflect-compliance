# 2026-12-22 — ERP stock and purchasing hardening review (Inflect Business P25.H)

**Commit:** see the pull request that adds this note.

## Design

P25.H checks P25.1 to P25.3 on the whole combined branch:

- items, units, warehouses, bins, lots and serials, and who holds a warehouse's stock;
- the one journal of movements, its balances, holds, transfers and corrections;
- purchase orders, receipts, returns, reorder proposals and bill matching;
- sales orders, dispatches, delivery outcomes and what the month's report is told;
- the inventory, warehouse, purchasing and sales order pages.

The reviewer built none of it. Two later steps were being built at the same
time: the sales order's own keys and second approver (P25.3e), and the rule
that a supplier with an open order is matched first (P25.3f). They, and the
two owner decisions built after (P25.3g and P25.3h), have their own suites and
were read by two further people: see "Second reading".

Two suites run the review through the real usecases, route handlers and
database triggers, with row-level security live:

- `tests/integration/erp-stock-review.test.ts` has 18 tests: the release
  gate, the failure exercise, the recovery rehearsal, bills against receipts,
  the month, the sequence of acts, the database, and a tenant purge.
- `tests/integration/erp-stock-review-boundaries.test.ts` has 23 tests. It
  reads every stock, purchasing and sales order route from disk and sends
  each one a request that would succeed for the right person.

The workspaces are one that holds ERP alone, in an organization with the
EXPLICIT module policy; a second organization's; one without the grant; and a
legacy one. Every company, item and code is synthetic. The stock and posting
brakes stay as the source has them, and no live service is used.

## Checks

| Check | Result |
| --- | --- |
| Release gate: open ten, hold four, send those four | Six on hand, six available. Each replay returns the first answer and writes nothing |
| The final unit asked for by two dispatches at once, by ten, and by a hold, a sale's hold, a transfer and a dispatch together | One takes it. The rest are refused by name |
| One delivery across two lots; a transfer | Each lot gives its own units. The company's count is unchanged |
| Failure exercise: four of ten sent, the receipt cut off, the dispatch replayed, three received, one missing | Six at the source, three arrived, one in transit and unresolved. The ten reconcile, and both journals and the open exception say so |
| Recovery rehearsal | Frozen; movements read against the count; an approved opposite movement corrects it. Availability while frozen is the last confirmed figure with its time |
| A receipt reversed | Once only. The order waits for the goods again, and a crossed return and re-receipt never exceed the order |
| A bill for more than was received | Held until a second person accepts it |
| A bill whose receipt was undone after the match | **Posted. Finding 1, fixed** |
| НАП month: dispatch at month end, partial delivery, return, parcel nobody took | Counted apart, each in its own month and outlet |
| READER, AUDITOR, AI_ADMIN, a custom stock reader; keys for stock reading, books, Audit and MCP; an agent's key | 403 on every route that writes, one `AUTHZ_DENIED` row each, no figure changed |
| EXTERNAL_AUDITOR, CLIENT | 403 on every one, before the key is read, so no row of the key |
| A key holding every scope, an agent's included | Refused on every approval, on record |
| Jobs, automation rules, agent tools | None reaches a stock usecase. A job's own context is refused every act that needs a person |
| A role changed, a membership ended | Refused at the next request |
| Another workspace's ids, on every route that names a record | 404, or the same words an unknown id gets where the id is a body field. Nothing of the record is said |
| ERP off, never granted, or a legacy workspace | 404 on every route and method, for the owner and for a key with every scope. No page opens |
| CRM, GRC and Audit off | Every flow above runs with ERP alone |
| Four hundred random acts, the second half four at a time (seed 252026) | Balances rebuilt from the journal equal the stored ones, no figure below zero |
| Ten rounds of orders over the same items in opposite line order | All end. No deadlock |
| `app_user` and the owning client write a balance, or rewrite the journal | Refused by the database |
| Tenant purge | The stock record and the orders stay. Working figures, names and master records go |
| Key rotation, data subject requests | No P25 column is encrypted or a person column, so the re-wraps to `v1:` and `v2:` have nothing to rewrite. People are held as user ids, with no foreign key to `User` |
| Barcode entry at 360 px in Chromium, in Bulgarian | Bin label, then three quick scans of one item: three units received. Unknown code, item not on the order, and more than was held are each refused in words, and what was scanned stays |
| Inventory, warehouse, purchasing and sales order pages and sheets, Bulgarian, 360 and 1280 px, as a clerk and as an owner | No sideways scroll, no missing text, no field under 16 px on the phone |

The failure exercise prints both warehouse journals and the exception's id.

## Findings

The first three were found by this review, and each has a test that failed
before its fix.

1. **A bill matched for goods that later left the order still posted.** A
   match compares the bill with what the order had received and kept that
   day. When the receipt was undone, or the goods were sent back, between the
   match and the posting, the match still said MATCHED and the bill posted
   for goods nobody had.

   `assertMatchedGoodsAreKept` refuses the posting with 409
   `ERP_BILL_MATCH_OUTDATED` until the bill is matched again. Migration
   `20261223195000_erp_bill_match_goods_undone` adds the read both sides use
   and a trigger that refuses the bill's journal for any writer. The trigger
   is on the journal and not on the bill's stamp, so a posting that already
   wrote its journal can finish.

2. **A colleague was called a former member while the page was loading.** The
   stock and purchasing screens name who prepared a correction, an order or a
   match from the workspace's roster. Until the roster answered, every name
   read "Former member", which is the wrong thing to show the second person
   about to approve. It now reads "…" until then.

3. **Two inventory keys had no name in the custom role grid.** An
   administrator building a role saw the raw codes `warehouse` and
   `purchasing`, in both languages. `custom-roles-page.test.tsx` was red on
   the combined branch. P25.3e adds the same two labels, word for word.

One unit test was red for a rule that had changed under it: P25.1a made ERP's
rows readable only with an ERP key, and `list-cache.test.ts` still expected
holding the module to be enough. The test is corrected; the product was right.

## Second reading

Two readers who built none of it then went through the four steps built beside
or after this review (P25.3e to P25.3h) and the fix of finding 1. They found
three more things. The first two were gaps finding 1's own fix had left.

4. **A bill could be stuck for good.** A bill matched to an order whose
   receipt was then undone does not post until it is matched again. If the
   order had been cancelled meanwhile, it took no match, and the bill could
   not be said to be for no order either. An order a bill is matched to is
   now closed and never cancelled (409 `ERP_PURCHASE_ORDER_MATCHED`; migration
   `20261223196000_erp_matched_order_not_cancelled` for any other writer). A
   closed order still takes a match, which a second person accepts.

5. **A match judged on goods that had left the order looked settled.** The
   bill was refused only when somebody tried to post it. The list of matches,
   the match and the order now show it as blocked from posting and say what to
   do, from the same read the posting asks.

6. **A seller without the books' view key was offered "Edit" on a draft sales
   order**, whose form could not read its customers. It is no longer offered.

## Mutation checks

The assertions of the first review were checked by breaking the code and
running the suites:

| Broken on purpose | Outcome |
| --- | --- |
| The posting no longer asks whether matched goods are kept | 2 tests fail |
| The database trigger behind it is dropped | 1 fails |
| A command's earlier answer is not looked up | 2 fail |
| Anything counts as a person | 3 fail |
| The usecase does not ask for the key | 1 fails |
| The usecase does not ask whether the workspace holds ERP | 1 fails |
| A frozen warehouse's figure loses its time | 1 fails |
| Items are not locked before they are read | The review suites pass, because the database's own balance check still refuses the second taker. The builders' serial number race fails |

The fifth and sixth first survived, because the routes ask the same questions
before the usecase does. The suite now asks the usecase directly.

Areas examined with no defect found: the balance trigger and its sums, lock
order, replay by command id, freeze and cutover, reservations, lots and
serials, correction and reorder approvals, delivery attribution, the CRM
stock adapter (off), and the module gate.

## Residual risks

- **Purchase prices: closed in P25.3g.** Owner decision, 2026-12-22: hide them
  from people who only work in the warehouse. A custom role of that kind could
  read an order's unit prices and a supplier's terms. Now only people who buy, approve, run the stockroom's set-up or read
  the books, and plain readers such as the built-in auditor, are shown
  them.
- **Back-dated movements: closed in P25.3h.** Owner decision, 2026-12-22: allow
  them, and list them apart. A movement takes the day it happened, so a late entry can
  change a month already read. The month's page now names every entry recorded
  after the month ended, and what each list held then. Expiry is still judged
  on the day the movement happened.
- **An outlet's regime: open, in part.** Changing it after
  the fact changes how earlier months are attributed. The change is audited
  with the dates before and after. The month's page does not name it: the
  outlet's row says only that something changed, not what. That needs a column.
- Goods undone after their bill posted need a credit note. Nothing raises it.
- A bill held as a draft journal, because it uses a restricted account, may be
  approved after its goods were undone: the journal was already written.
- An accepted match has to be disputed before it can be matched again.
- Nobody can export stock records after the module's term ends: ERP has no
  exporter yet.
- A key, an agent's included, that is given `erp_inventory:write` moves stock
  over the API under the existing rule for keys. It approves nothing.
- The race tests prove the invariants for whichever order the database chose.
  They do not force each order.
- CRM's own `useMemberName` has the flash of finding 2. It is outside this
  phase.
- The month's figures and the numbering wait for an accountant.

## Verdict

**BLOCKED on production proof alone.** Every check that runs without
production passes: the release gate, the failure exercise and the recovery
rehearsal, with no open finding. Production has neither the module's brakes
released nor an authorized workspace, so nothing was observed there.

```bash
npx jest --selectProjects node -i --no-coverage tests/integration/erp-stock-review
npx jest --selectProjects node -i --no-coverage --testPathPatterns 'tests/integration/(erp-|crm-|module-|tenant-purge|pm-)'
npx jest tests/guards tests/guardrails tests/contracts --maxWorkers=1
npx jest --selectProjects node --maxWorkers=1 --no-coverage --testPathPatterns tests/unit/
npx jest --selectProjects jsdom --maxWorkers=1 --no-coverage
npx jest eslint-rules --maxWorkers=1 --no-coverage
npx next build --webpack
BUNDLE_BUDGET_REQUIRE_MANIFEST=1 npx jest tests/guardrails/bundle-size-budget.test.ts --no-coverage --ci
```

The build completes and every page is inside its bundle budget, so no budget
was raised; the largest stock or purchasing page is the reorder rules at
617 KB against 725. Post-quantum key suites need Node 24, which CI uses; they
pass there and cannot start on Node 22. The browser checks used a development
server over a synthetic workspace. The E2E suite was not run.
