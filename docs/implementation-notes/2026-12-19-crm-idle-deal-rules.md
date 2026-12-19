# 2026-12-19 — CRM's idle-deal rule on the automation backbone (Inflect Business P11.3a)

**Commit:** P11.3a, CRM idle-deal rule

## Design

```
module-automation-sweep-dispatch (Platform, '25 */4 * * *')
  └─ per workspace with an ENABLED rule whose sourceModule is CRM
       └─ crm-automation-sweep (module job; the executor registry pauses it where CRM is not held)
            └─ per enabled CRM rule: one CrmAutomationRun, one CRM_DEAL_IDLE event per idle deal
                 └─ automation-event-dispatch (the one dispatcher)
                      ├─ loads rules WHERE sourceModule = moduleOfAutomationEvent(event)
                      ├─ claims an AutomationExecution (idempotency rule:event:stableKey)
                      └─ executeAction → runModuleRuleAction (module held NOW?)
                           └─ CRM automation-actions → applyCrmIdleDealFiring
                                └─ decides again as the author, under a per-rule lock
                                     └─ one Task (shared engine) + one CrmAutomationFiring, one transaction
```

The rule is a Platform `AutomationRule` with `sourceModule = CRM`. CRM keeps
what the backbone has no place for beside it: numbered configuration
revisions, one run row per sweep of a rule, and one firing row per follow-up.
The backbone keeps what it already does: matching, claiming an execution,
counting executions, and the module visibility policy.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm-automation.prisma` | Revision, run and firing models |
| `prisma/migrations/20261219200000_crm_automation_rules/` | `AutomationRule.sourceModule`, the module rule CHECK and guard trigger, `module_visibility` on rules and executions, CRM's insert guard and write-once trigger |
| `src/lib/crm/automation-rules.ts` | Pure rules: config bounds, defaults, the idle decision, keys, the event's data |
| `src/lib/crm/automation-brake.ts` | `CRM_AUTOMATION_ACTIVE` |
| `src/app-layer/usecases/crm/automation-rules.ts` | Create, revise, status, list, detail, preview, planning |
| `src/app-layer/usecases/crm/automation-sweep.ts` | The sweep: runs and events, nothing created |
| `src/app-layer/usecases/crm/automation-firings.ts` | The action: every check again, then the follow-up |
| `src/app-layer/automation/module-actions.ts` | The executor's one seam to each module's declared actions |
| `src/lib/modules/crm/automation-actions.ts` | CRM's declared action map |
| `src/app-layer/jobs/module-automation-sweep-dispatch.ts` | Which workspaces to sweep, per module |
| `src/app/api/t/[tenantSlug]/admin/crm/automation-rules/…` | The admin API (list, create, detail, revise, status, preview) |
| `tests/helpers/owning-client-module-reads.ts` | The detector both owning-client guards share (tasks, rules) |
| `src/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/page.tsx` | The rules page (P11.3a2): server read and the section's gate |
| `src/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/AutomationRulesClient.tsx` | The list, archived rules included |
| `src/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/RuleFormModal.tsx` | Make or change a rule, previewed first |
| `src/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/RulePreview.tsx` | The preview: which deals it would follow up, and which it holds |
| `src/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/RuleSheet.tsx` | One rule: status, revisions, runs and follow-ups |
| `src/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/ArchiveRuleDialog.tsx` | Archiving, final |
| `src/app/t/[tenantSlug]/(app)/admin/crm/automation-rules/automation-rule-ui.ts` | Badge tones keyed on the server's own outcome and decision types |

## Decisions

- **No second rules engine.** The rule is an `AutomationRule`, matched and
  claimed by the one dispatcher, so execution counts, idempotency and the
  executions log are the backbone's. The module part is only the action and
  the sweep that finds what is due.
- **A module event never matches a legacy rule, and the reverse.** Every
  owning-client read of rules names `sourceModule`; a guard reads `src/` for
  it with no allowlist (the task engine's twin, sharing its detector). The
  generic rule usecases refuse a module event by name, so a legacy rule cannot
  be pointed at `CRM_DEAL_IDLE`, and the guard trigger refuses a legacy rule
  chaining into a module rule.
- **The sweep creates nothing.** It emits events; the action decides. An event
  can be old (a replay, a second worker, emitted before a pause, a revision or
  a deal change), so every check the sweep made is made again under a lock per
  rule, as the author, from rows read in that transaction.
- **One follow-up per idle period, held by the database.** A period is named by
  the deal's `updatedAt` when it went idle; the firing is unique per rule,
  deal and period, and the task's create key is the same triple, so racing
  sweeps and workers end in one task. Any change to the deal begins a new
  period; the cooldown then decides whether it may fire again.
- **The rule acts as its author.** It reads only deals its author may see (a
  private account stays its owner's), and stops when the author leaves or
  loses `crm.team_manage`. That is a FAILED execution and an
  `AUTHOR_NOT_AUTHORISED` run, so the rules page can say why it stopped,
  never a silent skip.
- **A skip is SUCCEEDED, a refusal is FAILED.** `ALREADY_FIRED`, `COOLDOWN`,
  `PAUSED` and the rest are the rule working; counting them as failures would
  make a correct rule look broken in the executions log.
- **Status writes no revision.** A revision is a configuration someone can
  compare; pausing and relabelling are recorded in the audit trail only.
- **Both ends of a run on the application's clock.** `startedAt` and
  `finishedAt` are both written by the sweep, so the CHECK
  `finishedAt >= startedAt` never compares two clocks.
- **The module's grant is asked when the action runs**, not only when the
  sweep runs (D16): an event queued before a grant was withdrawn settles
  FAILED naming the module, and writes nothing.

## Residual risks

- A rule whose author has left stays enabled and stopped, because the author
  is frozen; a manager archives it and creates a new one. Taking a rule over
  is not built; the rules page shows why a rule stopped.
- The sweep reads at most a fixed number of idle deals per rule per run and
  says `truncated`; the rest wait for the next run.
