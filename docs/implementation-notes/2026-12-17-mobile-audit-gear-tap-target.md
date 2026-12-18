# 2026-12-17 — Mobile audit #6295: the table gear, Entra labels, the external NIS2 page

**Commit:** `fix(mobile): the table gears reach 44px on touch; Bulgarian Entra labels; audit the external NIS2 page`

## Design

The nightly audit's regression on `/audits` was one instance of a shared
defect: the "Toggle columns" gear (and its twin, "Edit filter cards") is a
24px square on every list page's toolbar, measured on 16 list pages in each
configuration. The shared `ChecklistGearButton` now carries
`pointer-coarse:min-w-11`, the convention the other touch controls use, so
both gears reach 44px wide on a touch screen and stay 24px with a mouse.

## Files

| File | Role |
|---|---|
| `src/components/ui/checklist-gear-button.tsx` | `pointer-coarse:min-w-11` on the shared gear |
| `messages/bg.json` | "(client)" translated in the Entra and Work IQ client-ID labels |
| `scripts/mobile-audit/fixtures.ts` | An external NIS2 assessment, opened through its route, so its page is measured |

## Decisions

- **The shared primitive, not the page.** Fixing `/audits` alone would have
  left the same 24px gear on fifteen other pages, already counted in the
  baseline.
- **The CRM record pages are a separate issue.** Capturing them needs the
  seed organization granted CRM on the platform key during the run, plus one
  record of each kind. That belongs to the CRM work.
