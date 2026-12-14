# 2026-12-13 — CRM deal pipeline hardening review (Inflect Business P04.H)

**Commit:** see the pull request that adds this note.

## Design

P04.H asks for an independent check of P04.1 to P04.3 (stage rules, the move
command, the routes, the stage settings, the board and the list) and an
attempt to disprove the release gate: moving €1,250 from New to Negotiation
yields €0 and €4,650, Won stays €20,500, open stays €9,450 and all five deals
still total €29,950 after reload. Most of what it names already has a test
beside the code that built it. This step adds the pieces nobody had run end to
end: the deal pipeline through the real routes in a workspace that holds CRM
and nothing else, the disabled side holding for deals and the deal job, a
demoted seller, and a pointer move on the board.

`tests/integration/crm-runs-alone.test.ts` (P03.H) gains three cases on its
three workspaces (ALONE: explicit organization granted CRM only; SWITCHED: the
same organization, switched off part way; LEGACY: flagged for CRM, never
granted):

| Check | Where | What holds |
| --- | --- | --- |
| Five-deal fixture through the routes, with GRC, Audit and ERP off | ALONE, `*` workspace key | creates replay under their key; the gate's totals before and after the move |
| Same command twice, stages reordered during the retry, destination changed on the third | ALONE, `Idempotency-Key` header | 201, then 200 with the first change; reorder through the admin console's route; 409 `CRM_DEAL_COMMAND_REUSED`, deal unmoved |
| One id on two deals | ALONE | 409 |
| One transition and one outbox event per command | ALONE | counted in the database |
| Move into another pipeline without a transfer | ALONE | 400 `CRM_DEAL_MOVE_ACROSS_PIPELINES` |
| Reconcile by currency | ALONE | EUR and USD reported apart; each currency's list sums to its report total |
| Stale permission | ALONE, a seller demoted to READER | the next request's context holds no `crm.deals_manage`; the move is 403; the deal still reads |
| Missing grant | LEGACY | every deal usecase refused, a forged context claiming CRM too; deal routes 404 through the key; no pipeline or deal row written |
| Switched off after a move | SWITCHED | a context built while held is refused; deal routes 404; the delivered job pauses `MODULE_NOT_HELD`; the dispatcher holds the event back for good, so after the opt-in the account stays a prospect |

The P03.H API-gate case now counts CRM's admin console section
(`admin/crm…`) as CRM's, against the manifest's `apis` and `adminApis`
(fixed in P04.2b, where those routes first appear).

`tests/rendered/crm-deal-board.test.tsx` gains the pointer path: a card
dragged onto Negotiation sends the same single command as the Move menu, and a
card dropped back on its own column sends nothing.

## Files

| File | Role |
| --- | --- |
| `tests/integration/crm-runs-alone.test.ts` | The deal cases above, and deal tables in its clean-up |
| `tests/rendered/crm-deal-board.test.tsx` | The pointer move |

## Decisions

- **Through the routes, not only the usecases.** `crm-deals.test.ts` already
  proves the regression set on the usecases. The route pass adds what only a
  route can break: the command id taken from the header, the status codes
  (201 first, 200 for a replay) and the error envelope.
- **Mutation-checked.** Leaving CRM held in SWITCHED fails the held-back
  case; taking the board's drop handler away fails the pointer case.
- **No deal export to check.** CRM has no deal export yet; the only CRM
  export is the import rejects file, which P03.H checks.
- **Verdict BLOCKED on production proof only.** Every local check passes. The
  CRM flag is unset in production, so the proof by direct URL and API key
  there waits for an internal workspace to be flagged (U19).

## Residuals

- The board is checked in jsdom, not walked in a browser. Native drag and
  drop has no touch events, so on a phone the Move menu is the way to move.
- An earlier `asOf` is answered only when nothing the caller may see changed
  since, because earlier amounts are not kept.
- A card's next action waits for P05 (Task links to deals).
- A transfer between pipelines is the API's alone.
- A reopened won deal leaves its account a customer: the consumer never
  demotes.
- One deal holds at most 2,000,000,000 minor units (€20,000,000.00); totals
  are exact past that.
- A column total lags a move still on its way by one report read.
