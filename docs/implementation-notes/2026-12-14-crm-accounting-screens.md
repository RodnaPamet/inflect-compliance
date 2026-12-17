# 2026-12-14 — CRM accounting connections page and finance's links (Inflect Business P07.2b)

**Commit:** P07.2b, "feat(crm): accounting connections page and finance's accounting links (P07.2b)"

## Design

Two pages over P07.2a's routes. Nothing new on the server.

- **`admin/crm/accounting`** is a section of CRM's admin console. The page
  asks `gateAdminPage` (an `ADMIN_PAGE_REQUIREMENTS` row: `admin.view` and
  `crm.finance_review`) and reads the connections, stopped ones too, on the
  server. The landing links it through the manifest's `adminNavigation`,
  behind the finance key, so the section can show the accounting entry alone
  for somebody who holds that key without `crm.team_manage`.
  - `AccountingConnectionsClient`: the list (`ShadedRow`s), the add button,
    and a note that no credential is asked for.
  - `AddConnectionModal`: provider and label.
  - `ConnectionSheet`: link counts, the capability check with each result in
    the check's own order, the provider's open questions, the writes switch
    (offered only as `can.enableWrites` says, with the server's reason),
    rename, stop and use again.
- **`crm/finance/accounting`** is a subpage of the finance queue, refused
  to anybody who is not a finance reviewer. It reads one connection's book,
  customers or items, a page at a time, and lists the connection's links.
  - `AccountingLinksClient`: the connection and kind choice, the book's
    page (linked record, suggestion, or nothing), the links.
  - `LinkRecordModal`: link, replace or confirm a suggestion; the record is
    chosen with an `AsyncCombobox` over CRM's own reads.
  - `UnlinkRecordDialog`: asks first, then sends the unlink.

## Files

| File | Role |
| --- | --- |
| `src/lib/crm/accounting/screens.ts` | Value lists, the wire type, the command id minter |
| `admin/crm/accounting/*` | The connections page, its add dialog and its sheet |
| `crm/finance/accounting/*` | The book and links page, the link dialog and the unlink dialog |
| `crm/finance/FinanceQueueClient.tsx` | The link to the accounting page |
| `src/lib/modules/crm/manifest.ts` | The page, the admin page and its navigation entry |
| `tests/unit/crm/accounting-screens.test.ts` | Lists, paths and bodies against the server's own schemas |
| `tests/rendered/crm-accounting-links.test.tsx` | The book rows, the retry rule, the stale replacement, unlink, the unreachable book |

## Decisions

- **The current link is read before a change.** The link command names the
  link it replaces, and a suggestion row does not carry one. The dialog asks
  the links route for that record's link first (one row), so a link that
  somebody made meanwhile is refused as changed, never overwritten.
- **One command id per change, not per opening.** The id is kept while the
  kind, record, book id and the replaced link are the same, and a new one is
  minted when any of them changes, including after a stale refusal names a
  new current link. A lost answer sent again replays the first result; the
  server would refuse a reused id carrying another change.
- **An unreachable book is said so.** A `NULA` connection has no transport
  in this phase, so its book answers `NOT_REACHABLE`; the page shows that as
  a notice, never as an empty book that invites typing ids blindly.
- **No DataTable.** Both pages are short lists inside a page that does more
  than list (a book beside its links, a connection with its check), so they
  use shaded rows and need none of the list-page exemptions.
- **The finance key, not the team key, opens the admin section.** The
  connections are finance's set-up; an ADMIN without `crm.finance_review`
  (a custom role) is refused the page and is not offered the link.
