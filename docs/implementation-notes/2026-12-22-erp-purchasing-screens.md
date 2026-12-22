# 2026-12-22 — ERP purchasing screens (Inflect Business P25.3d1)

**Commit:** see the pull request that adds this note.

## Design

Five pages under one rail entry, "Purchasing". Each is a list that opens a
record beside it. The pages add no business rule. Every act is a route that
P25.1b, P25.1c, P25.2b or P25.2c shipped.

| Page | What it shows | Acts |
| --- | --- | --- |
| `erp/purchasing` | purchase orders, by status, supplier and warehouse | order, edit, submit, approve, send back, cancel, close, receive, return |
| `erp/purchasing/reorder` | suggestions, with the figures behind each | ask for a warehouse, make the order, dismiss |
| `erp/purchasing/reorder/rules` | reorder points and quantities | add, change, retire |
| `erp/purchasing/bill-matches` | bills compared with their orders | match a bill, accept, dispute, set tolerances |
| `erp/purchasing/supplier-terms` | unit, price, minimum and lead time per supplier | add, change, retire |

- **One path per list.** The page reads its first page on the server for the
  filters in the URL. The browser then asks the API with the same path, built
  by `purchasing-ui.ts`. A filter is always the server's query.
- **Acts are offered by the server.** `purchasing-screens.ts` wraps the
  existing reads. It adds the names a record holds only as ids, and a `can`
  block: which acts the server would take from this reader now. It asks the
  questions the acts ask (the step graph, the key, the second person, who
  writes the warehouse's stock). The act asks them again under its locks.
- **Stock that cannot be received says why.** `stockBlocked` names a paused
  deployment, a warehouse whose stock is frozen, one that is archived, and one
  another system still writes. The order sheet shows that sentence in place of
  the Receive and Return buttons.
- **A held bill is labelled.** A match that is BLOCKED or DISPUTED carries a
  notice that the bill cannot be posted, and why.
- **A retry is one command.** Each dialog mints one command id when it opens
  and keeps it. After an answer that never arrived, the person sends again
  under the same id. A stale 409 reads the record again and asks the person to
  act again.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/erp/purchasing-screens.ts` | names, `can` and `stockBlocked` beside the existing reads; the desk each page starts from; bills waiting for a match |
| `src/lib/erp/purchasing-ui.ts` | list paths, status tones, input parsing, the request bodies the forms send |
| `src/lib/erp/send-ui.ts` | takes a method, for PUT and PATCH |
| `src/app/t/[tenantSlug]/(app)/erp/purchasing/` | the five pages, their sheets and dialogs |
| `src/app/api/t/[tenantSlug]/erp/purchasing/bills-to-match/route.ts` | approved bills not posted yet, for the match dialog |
| four existing GET routes for orders and matches | answer through the wrapper; fields are added, none changed |

## Decisions

- **The wrapper is a separate usecase.** The records' own usecases, and the
  suites that hold them, stay as they were. The jobs and other usecases that
  read an order do not pay for the names.
- **`bills-to-match` is a new read.** The books' bill list takes `erp.view`.
  A buyer holds `erp_inventory.purchasing` and may hold no key of the books, so
  the match dialog had no list to choose a bill from. The read gives what the
  dialog needs, up to 200 bills, and says when there are more.
- **People are ids in the API and names on the page.** The desk read, which no
  route serves, names the members who may approve or buy.
- **An estimate is labelled as one.** The order form multiplies quantity by
  price in the browser and rounds as the server does. It shows no figure where
  the typed text is not a number. The stored total comes from the server.
- **Purchase prices were first shown to every reader, the warehouse included.**
  P25.3g withholds them in the API. See "Who reads a price" below.
- **A list drops the previous answer when its filter changes.** The shared
  reader keeps the last answer on screen by default. In a dialog, that would
  show one item's units under another item, so these reads ask for a fresh one.

## Who reads a price (P25.3g)

One rule in `usecases/erp/policy.ts`, asked by every read and every command's
answer. The owner has not chosen it yet: it is the recommended option, in a
commit of its own.

| Prices | Who reads them | Who does not |
| --- | --- | --- |
| Purchase (`seesPurchasePrices`) | holders of `purchasing`, `approve` or `manage`, readers of the books (`erp_accounting.view`), plain readers | whoever holds `warehouse` or `sales` and none of those |
| Sales (`seesSalesPrices`) | holders of `sales`, `approve` or `manage`, readers of the books, plain readers | whoever holds `warehouse` or `purchasing` and none of those |

- **A price that is withheld is `null`**, and the answer says
  `pricesShown: false`. It is never zero. The screens say "Prices not shown" or
  leave the figure out.
- **A plain reader keeps the prices.** The built-in AUDITOR holds
  `erp_inventory.view` and not the books' key, so the rule asks what a person
  handles, not only what they read.
- **An order's content hash is withheld with its prices.** Prices are part of
  what it hashes, so a guess could be checked against it.
- **What a comparison found stays visible.** A bill match still shows its state
  and its flags, `PRICE` among them, and the tolerances. The amounts and the
  price differences are withheld.
- **No write rule moved.** A person who may receive goods still receives them.
  The answer has no price in it.
- **While ERP is held read-only, only the built-in AUDITOR is recognised as a
  plain reader.** That term switches every key but the views off, so a
  stockroom role and a reading role look the same. Anybody else who does not
  read the books reads no price until the term is restored.
- **API keys.** A key answers by its own scopes. Today a scoped key opens none
  of the purchasing or sales order routes, and a `*` key reads every price.
