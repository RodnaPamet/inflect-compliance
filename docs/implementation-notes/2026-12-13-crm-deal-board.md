# 2026-12-13 — CRM's deal board and list (P04.3)

## Design

One page, `crm/deals`, shows the deals of one pipeline as a board or as a list.
Both read the same thing, so they cannot disagree:

```
URL ?owner&stage&close&outcome&currency&q   (+ view=list, deal=<id>)
        │  useFilterContext (the shared filter system)
        ▼
   dealQuery ──► dealListPath ──► useCrmList  ──► board columns / list rows
            └──► pipelineReportPath ──► report ──► three totals + column totals
```

`filter-defs.ts` turns the URL into one `DealQuery`, and from it into the
list's API path, the report's API path and the server page's first-read
filters. The three are built from one function, so the list, the board and
the totals always use the same filters (a unit test compares the two paths
key by key). The board and the list are two views of ONE `useCrmList`: the
same pages under the same SWR key, with "Load more" adding to both.

The totals are the pipeline report (`summarizeCrmPipeline`), read with the
list's own filters. There are three: every deal on screen, the open pipeline,
and what was won. Each is counted and summed per currency, EUR first, never
converted. The board's columns are the report's stages in board order,
narrowed by the stage or outcome filter. A column shows a total in every
currency on screen, and zero where it holds no deal. That is the gate's
reading: moving the only €1,250 deal out of New leaves New at €0.

A move is the P04.2a move command and nothing else (`use-deal-moves.ts`):

1. The deal is laid over the list at once, marked as on its way
   (`OPTIMISTIC_MOVES`).
2. The server's answer replaces it and stays until the list reads the deal at
   that version or later (`effectiveDeals` / `settledOverrides`).
3. A stale refusal shows the deal as the server holds it (`details.latest`)
   and says so.
4. Another refusal puts the deal back and shows the server's sentence.
5. A move that got no answer (network or server fault) is put back and
   offered again. The retry uses the SAME command id, so it can never move
   twice.

After each answer the report is read again. A column total therefore lags a
move that is still on its way, while the card has already moved.

Drag and drop uses native HTML5 drag. Every card also carries a Move menu
(`Popover.Menu`, `role="menu"`, arrow keys). That menu is the keyboard path,
and the one the tests drive. A move into Lost asks for a reason first, and a
move out of Won or Lost asks for a note first (`moveNeeds`, the server's own
rules), so neither is sent only to be refused. The deal sheet (`deal=<id>`)
shows the deal and its stage history. From there a person can move it, edit
it, or correct the latest move, which sends `correctsChangeId` and a note.

The account profile's Deals tab now lists the account's deals
(`listCrmAccountDeals`, under the same visibility wheres as the list) and can
add one for the account.

## Files

| File | Role |
| --- | --- |
| `crm/deals/page.tsx` | Server page: pipeline choice, first list page and report for the URL's filters |
| `crm/deals/DealsClient.tsx` | Filters, view toggle, totals, board or list, sheet and dialogs |
| `crm/deals/DealBoard.tsx` | Columns, cards, drag and drop, the Move menu |
| `crm/deals/PipelineTotals.tsx` | The three totals and the per-currency money list |
| `crm/deals/use-deal-moves.ts` | The move command, laid over the list, with retry |
| `crm/deals/MoveDealModal.tsx` | A move that needs a lost reason or a note, and a correction |
| `crm/deals/DealFormModal.tsx` | Add or edit a deal (decimal text, one create key per opening) |
| `crm/deals/DealSheet.tsx` | One deal and its history |
| `crm/deals/filter-defs.ts`, `deal-ui.ts` | The shared query, paths, row shapes and pure board logic |
| `crm/deals/use-scroll-memory.ts` | Scroll position per view, for the tab |
| `crm/accounts/[accountId]/AccountDealsPanel.tsx` | The account's Deals tab |
| `usecases/crm/deals.ts` | `listCrmAccountDeals` |
| `lib/crm/send.ts` | A refusal's `details` are returned |

## Decisions

- **One list for both views.** Two reads (a board read per stage and a list
  read) could disagree about a deal moved in between. One read, laid out two
  ways, cannot. The cost is that a column on the board can be partial while
  more pages exist. The column then says "N of M shown" and points at "Load
  more".
- **Totals from the report, never summed in the browser.** The browser holds
  only the loaded pages, so a sum there would be a sum of what was loaded.
  The report reads the same where clause as the list, over every deal.
- **The person retries; the board never resends by itself.** An automatic
  resend of an unanswered move is safe (same command id), but it would keep
  a card moving after the person had looked away. The notice says the move
  got no answer and offers "Send again".
- **Next action is P05's.** The plan's "next action" on a card is a Task
  linked to the deal. P05 ships the `TaskLinkEntityType` values for accounts
  and deals in two deploys, so cards carry none yet.
- **A transfer between pipelines stays the API's.** The board shows one
  pipeline, and the Move menu offers its live stages only. A move into
  another pipeline needs the explicit transfer flag, which no screen sends
  yet.
- **Rollback.** Set `OPTIMISTIC_MOVES` to `false` to make every move wait for
  the server. The list view is the server-backed list. A bad move is
  corrected from the sheet with a recorded compensating move.
