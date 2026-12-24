# 2026-12-18 — The PM module's board (A3c)

## Design

Islestone's board is ported into the PM module as it was (owner decision 847),
cut to A2's fields. `WorkItemsView` gains a "List / Board" toggle, remembered
per view with the swimlanes. The board renders one hidden `ColumnQuery` per
column, each the shared `useWorkItemList` with its own state filter, so a move
placed by the work-item cache shows in every mounted list. A drop, a keyboard
drop and the "Move to" menu all end in `commitMove`, which computes the
placement with the pure model and calls `moveOnBoard` (the module's move route
with `If-Match`); a lane change then writes the lane's field.

## Files

| File | Role |
|---|---|
| `src/components/pm/work-items/board/board-model.ts` | columns, lanes, placement and keyboard moves (pure) |
| `src/components/pm/work-items/board/use-board-dnd.ts` | the pragmatic-drag-and-drop wiring |
| `src/components/pm/work-items/board/WorkItemBoard.tsx` | the board |
| `src/components/pm/work-items/WorkItemsView.tsx` | the layout toggle and the lane picker |
| `package.json`, `package-lock.json` | the three pdnd packages at exact versions |

## Decisions

- pragmatic-drag-and-drop over the browser's native drag (CRM's deal board):
  the board's keyboard path, auto-scroll and virtualised drop targets were
  built on it, so porting it kept them; decision 847.
- The board is loaded with `next/dynamic`, so no list page's first load
  carries the drag-and-drop library.
- The list's own read is switched off while the board shows, so the page does
  not read the list it is not drawing.
- The lockfile was written by hand from the one npm produced, adding only the
  five new entries: the local npm dropped every entry's `libc` field.
