# 2026-12-19 — CRM orders and deliveries hardening review (Inflect Business P10.H)

**Commit:** see the pull request that adds this note.

## Design

P10.H asks for an independent check of P10.1 to P10.3 (the order policy and
sales orders, the stock mirror and its deliveries and returns, the
delivery-note templates and notes, and their screens) and an attempt to
disprove its release gate: the fixture shows ten delivered, one returned and
nine net; both approval paths resolve to one invoice instruction; no
warehouse mutation reaches an external service. Its challenge is "stock
appears available twice": one unit shown to two sellers, reserved by the
stock system before either confirms, and the read adapter switched with old
delivery events pending.

`tests/integration/crm-orders-review.test.ts` runs it through the real
usecases and routes with row-level security live, on three workspaces: ALONE
(an explicit organization granted CRM only, so GRC, Audit and ERP are off),
SWITCHED (the same organization, a workspace that opts out and back in) and
LEGACY (an organization never granted CRM). The stock system is the synthetic
provider over CRM's fixture tables; nothing is read from or written to a real
one. ALONE's staff are an owner, a manager (ADMIN), two sellers, a reader and
a warehouse member whose custom role holds `crm.fulfilment` and no other CRM
key.

| Check | Where | What holds |
| --- | --- | --- |
| The gate | ALONE | ten chairs ordered and confirmed; four delivered (`GATE-1`); seven refused `OVER_DELIVERY` and one in kilograms `UNIT_MISMATCH`; six delivered (`GATE-2`) read by two refreshes at once (one applies it, the other replays) and again (replayed); the same six resent under another source id with the delivery reference in other case and spacing `DUPLICATE_DELIVERY_REFERENCE`; one returned (`GATE-R1`). The seller's and the warehouse's reads both show ordered 10, delivered 10, returned 1, net 9; the order went CONFIRMED, PARTIALLY_FULFILLED, FULFILLED, PARTIALLY_FULFILLED, one FULFILMENT event each |
| НАП | ALONE | each movement keeps the provider's own `occurredAt`; the order's confirmation time, customer reference and shop reference are unchanged by deliveries; the order carries no payment detail. Each note prints its delivery date, the order number, the customer reference and the shop reference on separate lines, and never the confirmation day as the delivery date; a delivery at 01:30 in Sofia prints that day (the second finding below) |
| Stock seen twice | ALONE | two sellers each draft an order for the one lamp the provider holds; both read it FRESH, available 1, enough. The provider reserves it before either confirms: both read available 0, not enough. A figure older than 15 minutes reads STALE and promises nothing (`sufficient: null`). Both confirm, and the provider's balance rows are byte-identical before and after; the provider delivers its one unit to one order (FULFILLED), the other stays CONFIRMED and says not enough. No P10 model has a reservation column besides the fixture's own `reserved` |
| The adapter switched | ALONE | `ERP` is not a stock provider (400 `CRM_STOCK_PROVIDER_INVALID`; only `SYNTHETIC`). Twenty ordered; connection A applies two movements, one with a delivery reference and one without, and holds two more unread; A is stopped and B, a second connection to the same stock system, reads all four under their own source ids: the two A counted are refused (`DUPLICATE_DELIVERY_REFERENCE`, `DUPLICATE_SOURCE_ID`), the two it did not are applied. B is stopped and A resumed: A reads its two pending movements, which B counted, and refuses both. Ten delivered, ten net, four notes issuable (the first finding below) |
| Two finance paths | ALONE | a direct offer and an order offer for one revision at the same moment: one CREATED, one EXISTING, one intent. An order offer racing a cancellation, three times: either the order is cancelled and the offer EXCLUDED `ORDER_CANCELLED` with no intent, or the cancellation is refused `CRM_ORDER_INVOICE_INTENT_EXISTS` and the offer CREATED |
| Races on one order | ALONE | two cancellations at once: one wins, one CANCELLED event. A cancellation racing a confirmation, three times: exactly one wins and the version moved once. A cancellation racing a delivery read, three times: CANCELLED with the delivery REJECTED `ORDER_CANCELLED`, or FULFILLED with the delivery APPLIED and the cancellation refused (`CRM_ORDER_STATE` or `CRM_STALE_VERSION`) |
| A retired template | ALONE | a note issued while its template is retired: issued before the retirement (its time is not after it) or refused `CRM_DELIVERY_TEMPLATE_RETIRED`, never after; later issues are refused, the template leaves the choices, a retirement cannot be undone (400), and the notes issued keep serving |
| The recovery | ALONE | with `CRM_ORDER_CREATION_ACTIVE` and `CRM_STOCK_REFRESH_ACTIVE` off: a new order is 409 `CRM_ORDER_CREATION_PAUSED`, a stock read and a refresh are 409 `CRM_STOCK_REFRESH_PAUSED`, the order's totals are unchanged and its sheet offers no stock action, an issued note is still served, a draft can still be confirmed and another cancelled, an order is still handed to finance, and the quote offers no new order. An order-policy change against a stale count of open orders is 409 `CRM_ORDER_POLICY_REVIEW_STALE`; under ORDER_REQUIRED a direct offer is EXCLUDED `ORDER_REQUIRED` with no intent. Brakes back on: the delivery the provider held is read once, and a new order opens |
| Who reads what | ALONE | the warehouse lists confirmed orders and not drafts (a draft is 404), with no price, discount, content hash, deal, quote or payment in its JSON; it is refused (403) the seller's order read and list, the quote, availability, a refresh, the finance queue and an offer, campaigns, lists, CRM search, private notes and template settings. A reader gets no action on an order and is refused opening, cancelling, refreshing and fulfilment. A warehouse role that loses `crm.fulfilment` is refused on its next request and admitted once it is restored; a SWITCHED context built before its workspace opted out is 404 `MODULE_NOT_GRANTED` for orders, order settings, stock connections, fulfilment and templates, and so is the route with a key, until it opts back in |
| Boundaries | repository | the walked templates equal the manifest's P10 APIs and admin APIs; every P10 route method and page is REFUSE in all three legacy profiles of the baseline; one Next config; no P10 file imports ERP, writes a module grant or names video, server code opens no socket, and the screens' helper fetches only CRM's own API |
| CRM not held | LEGACY | all 28 P10 route methods, CRM search, the import rejects export and the handoff download are 404 with a key; 32 P10 usecases refuse a real and a forged context with `MODULE_NOT_GRANTED`; no P10 row; every CRM job pauses `MODULE_NOT_HELD` |
| CRM alone, a workspace key | ALONE | the context holds CRM only; GRC controls and audits are 404 (200 in LEGACY); ERP jobs are not admitted. The key walk below |

The key walk, one workspace key holding every scope, over the 28 P10 route
methods: configuration is a person's (stock connections, item links and
delivery-note templates 403 `CRM_STOCK_NEEDS_A_PERSON`, the order policy's
change 403 `CRM_ORDER_POLICY_NEEDS_A_PERSON`; reading the policy is 200);
fulfilment is a person's (403 `CRM_FULFILMENT_NEEDS_A_PERSON`); a stock refresh
is a person's (403); orders follow the deal keys a key may hold (`crm:write`
holds `crm.deals_manage`), so a key lists, reads and opens an order (201) and
its confirmation and cancellation reach the version check (409
`CRM_STALE_VERSION` for the stale version the walk sends); a note's PDF is read
as its order is (200).

## Findings

**Defect 1, fixed: a delivery read again through another stock connection
counted twice.** A movement is kept once per connection and source id, and a
second delivery under a delivery reference already counted is refused. Nothing
else recognised the same movement read through another connection, which is
exactly what switching the read adapter with events pending does: the new
connection reads the stock system's history under the same source ids. A
movement with no delivery reference, or one the new reader spelled
differently, was applied again, up to the ordered quantity, and could be
issued a second delivery note. The suite's adapter case reproduces it (three
applied where two were new). A movement whose kind and source id an applied
movement of the same order already holds, through any connection, is now
refused `DUPLICATE_SOURCE_ID`: `PlanPrior.sourceIds`, read by one exact query
on the order's applied movements (`stock-mirror.ts`), checked after the
delivery reference so a movement that repeats both is named as before. The
CHECK `CrmStockMovement_shape` gains the reason
(`20261219160000_crm_stock_duplicate_source`), and the screens word it.

**Defect 2, fixed: a delivery note printed its delivery's UTC day.** The НАП
check asks for the delivery date kept apart from the order's and the
payment's. It was, but as the UTC day of the movement, so goods that left at
01:30 in Sofia were dated the day before. A note now prints the delivery's day
in Bulgaria (`deliveryDayOf`, Europe/Sofia, `src/lib/crm/delivery-note/content.ts`),
and so does a template's preview. The instant itself is kept as the provider
gave it. The suite and a unit test pin both the winter and the summer offset.

Checked and not a defect: stock is never promised twice, because CRM reserves
nothing, a confirmation records the customer's word only, and a stale or
reserved figure never says there is enough; one authoritative reservation is
the stock system's own. An over-delivery, another unit, a replay and a
renamed delivery reference are each refused. The two finance paths, and every
race on one order, leave one winner. Imported movements keep their source ids,
and the order shows delivered and returned apart from net.

## Files

| File | Role |
| --- | --- |
| `tests/integration/crm-orders-review.test.ts` | The review suite above, with the regression tests for both findings |
| `src/lib/crm/stock/movements.ts` | `DUPLICATE_SOURCE_ID`, `PlanPrior.sourceIds` |
| `src/app-layer/usecases/crm/stock-mirror.ts` | Reads the order's applied movement under the same kind and source id |
| `prisma/migrations/20261219160000_crm_stock_duplicate_source/migration.sql` | The CHECK's reasons gain `DUPLICATE_SOURCE_ID` |
| `src/lib/crm/delivery-note/content.ts` | `DELIVERY_NOTE_TIME_ZONE`, `deliveryDayOf` |
| `src/app-layer/usecases/crm/delivery-notes.ts`, `delivery-note-templates.ts` | Date a note, and a preview, by `deliveryDayOf` |
| `messages/en.json`, `messages/bg.json` | The refusal's wording |
| `tests/unit/crm/stock-movements.test.ts`, `tests/unit/crm/delivery-note.test.ts` | Unit cases for both rules |
| `CLAUDE.md` | The stock mirror and delivery-note paragraphs name both rules |

## Decisions

- **Mutation-checked.** The suite's first run, before the fix, applied three
  movements through the second connection where two were new; the
  delivery-date case prints the UTC day without `deliveryDayOf`.
- **Exact, not under a cap.** The source-id check is one `findFirst` on the
  order's applied movements by kind and source id, not a member of the
  thousand-row read the delivery references come from, so no length of an
  order's history can hide a duplicate.
- **Of the same kind, from any connection.** A return carrying a delivery's
  source id still counts, as a delivery reference of the other kind does; the
  same connection never reaches the check, because its source ids are unique
  and a re-read is a replay.
- **A new migration, not an edit.** The P10.2 migration may already be on main
  when this lands, so the CHECK is dropped and added again with the one more
  reason; no stored row can hold it yet.
- **Bulgaria's day, by constant.** CRM has no per-workspace zone; its
  documents are Bulgarian (НАП), and its task default is Europe/Sofia. A
  workspace elsewhere would need a zone setting first.
- **Residual risks, for the owner.** Two movements from two different stock
  systems that happen to share a source id on the same order would be refused
  the second time, visibly, for a person to read. Only the synthetic provider
  exists: each real stock system is a new sub-processor, and ERP's own stock
  becomes a read-only provider only at P25, so "switch the read adapter to
  ERP" is BLOCKED until then and was tested as a switch between two
  connections to one stock system. Delivery notes purge with the workspace
  (U21's 90 days), not with an accounting retention; whether a delivery note
  is an accounting record kept ten years is for the accountant. No Annex 38
  data is reported, and nothing contacts a live service or holds a signing
  credential.
- **Verdict BLOCKED on production proof and on ERP.** Every local check
  passes. CRM is not switched on for any production workspace, so the proof by
  direct URL and API key waits for the rollout, which stays off; the ERP read
  adapter waits for P25.
