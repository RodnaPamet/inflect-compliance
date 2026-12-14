# 2026-12-14 — CRM finance handoff screens (Inflect Business P07.1b)

**Commit:** P07.1b, "feat(crm): finance hands queued quotes off and attaches their invoice numbers (P07.1b)"

## Design

The finance queue page (`crm/finance`) gains the screens for P07.1a's
handoff and external references. Nothing new on the server.

- **Hand off** (`HandoffModal`): reads the queued entries (one page of up to
  100, the handoff's own cap), every one chosen at first. Each change of
  selection posts the chosen ids, in queue order, to the preview route; a
  sequence number drops the answer for an older selection. The rows show the
  server's exclusion for each chosen entry, and the summary shows the
  server's totals per currency. Creating the handoff posts the same ids with
  a command id; the done step shows the batch reference, its totals and one
  link to its file.
- **Handoffs** (`HandoffsSheet`): the batches, newest first, paged with the
  CRM list hook; each opens its stored rows, and an included row opens its
  entry's sheet.
- **The entry's invoice section** (`IntentSheet`): the issuer the entry is
  locked to (or that it is not chosen yet), the handoff that took it with its file, the
  order reference, and every invoice number finance attached with its state,
  why it is in review, and how it was decided. Attach (`ReferenceModal`) and
  Decide (`ReviewDecisionModal`) are offered as the detail's `can` says.

## Files

| File | Role |
| --- | --- |
| `crm/finance/finance-ui.ts` | Paths, bodies and value lists for the handoff, the reference and the review |
| `crm/finance/HandoffModal.tsx` | Choose, preview, create, download |
| `crm/finance/HandoffsSheet.tsx` | The batches and their rows |
| `crm/finance/ReferenceModal.tsx` | Attach an invoice number |
| `crm/finance/ReviewDecisionModal.tsx` | Confirm or dismiss a number in review |
| `crm/finance/IntentSheet.tsx` | The entry's invoice section |
| `crm/finance/FinanceQueueClient.tsx` | The two header actions |
| `tests/rendered/crm-finance-handoff.test.tsx` | The dialog, the retry rule and the invoice section, rendered |

## Decisions

- **The command id follows the ordered selection.** The server fingerprints
  a commit by person and ordered ids, so a retry must repeat both. The dialog
  keeps the id while the selection key (the ids joined in queue order) is
  unchanged, and mints a new one when it changes. A lost answer sent again
  therefore replays the first batch instead of being refused as a reused key.
- **The preview is asked, never computed.** The browser could total the rows
  itself, but only the server knows that an entry was held or handed off
  since the list was read. A failed commit reads the queue again so the next
  preview shows why.
- **The handoff history is a sheet, not a page.** It is reached from the
  queue it came from and needs no page of its own (and none of the page
  ratchets a new route brings).
- **The download link has no language parameter.** The route names its
  columns in the reader's locale cookie, as the other CRM exports do.
- **The invoice date is a day.** Finance knows the date on the invoice, not a
  time. It is sent as that day's UTC midnight, and a day UTC has not reached
  yet is clamped to now, because the server refuses a time more than five
  minutes ahead.
- **No row selection in a DataTable.** Selection moves a DataTable's row click
  to a double click, so the dialog lists the entries as shaded rows with a
  checkbox each.
