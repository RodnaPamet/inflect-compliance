# 2026-12-19 — Organization modules page (Inflect Business P12.3a)

## Design

The organization gets one page for its modules, `/org/:slug/modules`, in the
Manage group of the org sidebar as "Modules and plans". It is shown, and the
page answers, only for a person holding `canManageModules`; anybody else gets
the org forbidden page before anything is read. The org edition rule is an
allowlist of org page roots for an Audit firm, so the page is refused there
without a new rule.

The page is a server component that reads two usecases the API already
serves:

- `readModulePlansForOrganization` (P12.2d): each offer's plan, each module's
  term as the gate reads it, the trial refusal per offer, whether the caller
  may start trials, the billing mode and whether paid checkout is on.
- `getOrgModuleSettings` (P02): the modules granted to the organization and
  each workspace's opt-outs.

It renders three sections from them:

1. **Plans.** One row per offer (CRM, ERP, Business) with its status, the
   trial and grace ends, the exit window of an ended plan, seats and a
   payment hold. With no plan, the row says why a trial cannot start (the
   refusal code's sentence) or that only an owner may start one. "Start
   trial" opens a dialog that sends `{offer, commandId}` to the trials route.
2. **Terms.** One row per module: its access (full, read only, none), its
   phase, and the export window when one is open.
3. **Workspaces.** One switch per workspace and granted module. Off asks
   first, on saves at once, both through `PUT /api/org/:slug/modules`.

## Files

| File | Role |
| --- | --- |
| `src/app/org/[orgSlug]/(app)/modules/page.tsx` | Server page: org context, permission, the two reads |
| `…/modules/ModulePlansSection.tsx` | Plans and terms, notices, the trial dialog's host |
| `…/modules/ModuleOfferRow.tsx` | One offer's row |
| `…/modules/StartTrialModal.tsx` | The trial dialog, one command id per opening |
| `…/modules/WorkspaceModuleSwitches.tsx` | The per-workspace switches |
| `…/modules/modules-ui.ts` | Badge maps keyed by the server's unions, the command id |
| `src/components/layout/OrgSidebarNav.tsx` | The Manage entry, gated by `canManageModules` |
| `docs/inflect-business/ownership-map.json` | `org-page:modules` is PLATFORM |
| `docs/inflect-business/legacy-access-baseline.tsv` | The new org page row |

## Decisions

- **The page offers what the server would accept, from the server's read.**
  "Start trial" shows exactly where `trialRefusal` is null and
  `canStartTrials` is true. The page computes neither; a new refusal code
  needs a sentence in `plans.trialRefusal`, and a new subscription status or
  phase fails `tsc` in the badge maps (`Record` over the server's unions).
- **One command id per opening of the dialog.** A retry after a lost answer
  sends the same id, so the server replays the first trial rather than
  refusing a second one; closing and opening again is a new command.
- **Switching off asks, switching on does not.** Off takes the module away
  from every person in the workspace at once, so it is confirmed. Nothing is
  deleted either way. A refusal is shown in that workspace's row and the
  switch keeps its last saved state.
- **No price, no checkout.** The plans read reports `paidCheckout: 'OFF'`
  until the paid terms (U07) are approved, and the page says plans are bought
  through the provider. Self-hosted billing is said in one notice: every held
  module is open in full, with no plan.
- **Seats are not on this page yet.** Assigning and releasing named seats is
  the next step, on the same page.
