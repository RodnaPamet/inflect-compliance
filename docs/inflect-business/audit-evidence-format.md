# The stock evidence export, `inflect-business.audit-evidence/1`

ERP gives an auditor the stock of a period as five CSV files and one manifest.
This page is the format, for whoever reads the files. It needs nothing of ERP's
code or database.

No receiver has validated this format. Infleqt Audit's inventory work (issue
6255) imports a client's stock lists through its own import, where the auditor
says what each column is. It knows nothing of this format, and nobody has
imported a set with it. Until a receiver accepts one, treat the columns ERP
added to the first sample as a proposal.

Three other files about stock exist and are separate: the tax authority's
SAF-T file, the N-18 stock annex and this export. They share no code, no codes
and no approval, and none stands in for another.

## The set

| File | One row for |
| --- | --- |
| `manifest.json` | The set: what it covers, and each file's rows, controls and hash |
| `stock.csv` | Each item in each warehouse at the end of the period |
| `movements.csv` | Each change of a stock's quantity or value booked in the period |
| `sales.csv` | Each delivery or return of a sales order line in the period, and each later cost of goods already sold |
| `purchase-costs.csv` | Each opening, receipt, return to a supplier and later cost, since the warehouse joined the books |
| `prices.csv` | The price agreed on each order line the period delivered or took back |

A set is whole or it is nothing. A reader refuses one that lacks a file, holds
another file, or holds files of two revisions.

An auditor's counts, samples and conclusions are never in a set.

## The files

- UTF-8 with no byte order mark. Lines end in LF, the last one too. The first line is the header.
- A cell with a comma or a quote is in quotes, and a quote in it is doubled. No cell holds a line break: a control character in a name is written as a space.
- A **text** cell that starts with `=`, `+`, `-` or `@` has an apostrophe before it, so that no spreadsheet runs it. A number is never changed: `-4` is a number.
- An empty cell means the figure or the reference does not exist. It never means zero.

| Cell | Written as |
| --- | --- |
| quantity | A plain decimal with up to 6 decimals and no trailing zeros, in the item's own unit |
| money | Euro with exactly 2 decimals |
| price | Euro with 2 to 6 decimals |
| day | `2026-11-30` |
| moment | `2026-11-11T09:00:00+02:00`, on the company's own clock. A day alone where no time is known |

Every file starts with `warehouse`, `sku`, `unit` and `currency`. The currency is `EUR`.

### `stock.csv`, ordered by warehouse and item

| Column | Meaning |
| --- | --- |
| `snapshot_date` | The last day of the period |
| `description_bg` | The item's name as the company keeps it |
| `lot` | Empty. Stock is valued by item and warehouse, never by lot |
| `opening_qty`, `opening_value` | What was there before the first day |
| `closing_qty`, `closing_value` | What was there at the end of the last day |
| `unit_cost` | `closing_value` over `closing_qty`, worked out for the reader. The value is the exact figure |

An item that was empty throughout, with nothing booked on it, has no row.

### `movements.csv`, ordered by `value_entry`

| Column | Meaning |
| --- | --- |
| `movement_id` | `MV-<movement>-<line>`, or `VE-<entry>` for a change of value alone |
| `effective_at` | When it happened |
| `posted_at` | When it was recorded |
| `kind` | One of the kinds below |
| `signed_qty`, `value_change` | What it added to the stock. Less is negative |
| `source_line` | The order or transfer line it came from |
| `reversal_of` | The `movement_id` it undoes |
| `journal_id` | The journal that booked it |
| `booked_on` | The day it counts on. This day decides which period it belongs to |
| `late` | `yes` when it is booked on a later day than it happened |
| `value_entry` | Its number in the value ledger. Numbers never repeat in one company's books |

Kinds: `opening`, `receipt`, `dispatch`, `customer_return`, `supplier_return`,
`transfer_out`, `transfer_in`, `count_gain`, `count_loss`, `undo`,
`bill_clearing`, `bill_variance`, `bill_undone`, `landed_cost`, `write_down`,
`write_up`, `settlement`, `method_change`.

### `sales.csv`, ordered by `value_entry`

| Column | Meaning |
| --- | --- |
| `document_line` | The sales order line, as `SO-0001/1` |
| `recognition_date` | The day the delivery is booked on |
| `signed_qty`, `allocated_qty` | The units delivered. A return is negative |
| `net_amount` | The part of the line's net amount that this delivery carries |
| `cost_of_sales` | What it moved in cost of sales |
| `movement_id`, `journal_id`, `value_entry` | As in `movements.csv` |

A line's net is shared over its deliveries, and the shares add up to the line's
net to the cent. **The amount is the order's, not an invoice's.** ERP keeps no
link from an invoice to a sales order line, so compare revenue with the invoices
apart.

A row with no `document_line`, no units and no amount is a cost that came after
the goods were sold. With it, `cost_of_sales` is what the ledger holds.

### `purchase-costs.csv`, ordered by `value_entry`

| Column | Meaning |
| --- | --- |
| `receipt_line` | The movement that brought the goods, or `VE-<entry>` for a later cost |
| `effective_date` | The day it happened |
| `supplier_ref` | The supplier's number in ERP, never a name |
| `quantity`, `total_cost` | The units, and all they cost |
| `unit_cost` | `total_cost` over `quantity`. Empty where there are no units |
| `basis` | See below |
| `value_entry` | As in `movements.csv` |

| Basis | What it is |
| --- | --- |
| `opening_history` | Booked before the period, or a stated opening. Never a receipt of the period |
| `period_receipt` | Goods received in the period, and receipts undone in it |
| `period_return` | Goods sent back to a supplier |
| `period_cost_change` | Bills that differ from the order, and landed cost. Counted in full, the part on goods already sold too |

### `prices.csv`, ordered by first delivery

| Column | Meaning |
| --- | --- |
| `price_list` | The order line the price was agreed on. ERP keeps no price list |
| `start_inclusive` | The day of the order |
| `end_exclusive` | The day after the period |
| `net_unit_price` | The price without VAT, for one of `unit`, which is the unit it was agreed in |

## The manifest

`manifest.json` is one exact text: keys sorted, two spaces, a newline at the
end. Its SHA-256 is what an approval names.

| Key | Meaning |
| --- | --- |
| `schema` | `inflect-business.audit-evidence/1` |
| `status` | Always `prepared`. An approval names the hash of this text, so it cannot be in it. Who approved, and when, is kept by ERP |
| `export_id`, `export_number` | The export's name, and its number in the company's books |
| `series_id`, `revision` | Exports of one series cover the same period and warehouses. The revision goes up by one each time |
| `source_company` | The company whose stock it is |
| `target_client`, `audit_id`, `request_ref` | The auditor's own references, as a person typed them |
| `period` | `start_inclusive`, `end_exclusive` and `time_zone` |
| `ledger_cutoff` | The last journal in the books when the export was opened |
| `value_entry_cutoff` | The last value entry the files know of |
| `warehouse_names` | The name of every warehouse code the set covers |
| `cost_policy` | `weighted_average`, `fifo`, or `mixed` when both were used |
| `cost_policies` | Every approved policy that valued stock in the period, with its class of items, revision, first day and method. An empty class is every item with none |
| `currency`, `money_scale`, `rounding` | `EUR`, `2`, `ROUND_HALF_UP`: half away from zero |
| `unit_scale` | The most decimals any quantity in the set has |
| `price_basis` | `sales_order`: amounts and prices are the order's |
| `ties` | How the files explain each other. See below |
| `outside_the_files` | What a reader of the files alone would miss. See below |
| `changes` | What changed since an earlier revision, or `null` |
| `files` | The five files, in the order above |

### Controls

| File | Controls |
| --- | --- |
| `stock` | `closing_qty`, `closing_value`, `opening_value` |
| `movements` | `signed_qty` |
| `sales` | `cost_of_sales`, `net_amount`, `sold_qty` |
| `purchase-costs` | `historical_cost`, `historical_qty`, `period_receipts_qty` |
| `prices` | `price_records` |

Money is text. A whole quantity is a JSON number, and one with decimals is
text, so no reader's arithmetic changes it. A quantity summed over items with
different units means nothing by itself. It shows that no row was lost.

### Ties

- `ties.stock`: opening plus change is closing, in units and in money.
- `ties.movements_by_kind`: the rows, units and value of each kind.
- `ties.late`: the rows marked late and what they are worth.
- `ties.purchases`: the period's receipts, returns and later costs in money.

### What is outside the files

- `booked_after_period`: what happened in the period and was booked on a later day. It belongs to a later period.
- `held_after_period`: movements after the period that wait for a cost. A set is never made while one waits in the period itself.
- `in_transit`: goods that left one of these warehouses for another and had not arrived. They are in no warehouse and in no total.

### Changes

A later revision is compared with the last approved one before it, and with the
last completed one where none was approved.

- `compared_revision`, `compared_export_id`, `compared_manifest_sha256`: what it was compared with.
- `entries_since`: what the books valued between the two, by kind, with what it changed in the value of the stock. `booked` says whether it falls by the period's end or after it. What is after it is not in the files.
- `files`: the rows added, removed and changed in each file, and the keys of the first 25 of each. Rows are matched by `warehouse` and `sku` in `stock`, by `warehouse` and `price_list` in `prices`, and by `value_entry` in the others. `rows_compared` is `false` when more than 200,000 rows had no match, and only hashes and controls were compared.
- `controls`: every control that differs, before and after.

A name that the company changed between two revisions changes rows with no entry
behind it.

## Checking a set

A reader makes every check again from the bytes, in this order, and refuses the
set at the first that fails.

| Code | What failed |
| --- | --- |
| `MANIFEST_UNREADABLE`, `MANIFEST_SCHEMA`, `MANIFEST_NOT_CANONICAL` | The manifest is not JSON, not this version, or not its exact text |
| `FILE_LIST` | It does not name the five files, once each, in order and of its own revision |
| `FILE_MISSING`, `FILE_UNKNOWN` | A file was not given, or one too many was |
| `FILE_NOT_READABLE` | A header, line or cell is not of this format |
| `FILE_HASH`, `FILE_ROWS`, `FILE_CONTROLS` | The bytes, the rows or a control differ from the manifest |
| `FILE_WAREHOUSE` | A row names a warehouse the manifest does not |
| `SET_EMPTY` | There is no stock in it. An empty set proves nothing |
| `SET_TIES`, `SET_SCALE` | The files do not explain each other, or a quantity has other decimals |

`verifyStockExport` in `src/lib/erp/costing/export/verify.ts` is this check. The
hashes show that a set is unaltered since the manifest was written. They do not
show who wrote it: compare the manifest's hash with the one in ERP.

## Versions

- A column, control, kind or code that is added, removed or given another meaning is a new schema version. None changes in place.
- A set is pinned to `value_entry_cutoff` when it is opened. What is booked later never alters it, and a correction is the next revision.
- ERP can withdraw an approved set. Its hashes stay on record, and ERP gives out its files no more. A copy already given out does not change, so ask before relying on one.

## Limits

- One file holds up to 2 GB.
- One set covers up to 200 warehouses.
- Sales in another currency than the euro are refused, never converted.
- A name is a label. `sku` identifies an item. An item renamed while a set was being written can carry both names in it, in different files.
- The apostrophe is put before a cell that starts with one of the four signs, and nowhere else. A program that splits a cell at a semicolon, or drops the spaces before a sign, reads something else than was written: read the files as comma separated text.
