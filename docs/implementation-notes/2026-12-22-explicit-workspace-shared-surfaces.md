# 2026-12-22 — What a CRM-only or ERP-only workspace sees of GRC on the shared surfaces (Inflect Business P02.1b)

**Commit:** see the pull request that adds this note.

## Design

A workspace of an organization in `EXPLICIT` module mode is refused every GRC
page and route by path, at the edge, in the context builders and in the `(app)`
layout. The Platform surfaces it does reach (tasks, calendar, notifications,
the proposal queue, `/api/mcp`, the admin console, scheduled jobs) are admitted
by path and still named GRC inside. This change asks one question there.

```
policy.ts                      the allowlists (unchanged; still the one source)
  └─ legacy-surfaces.ts        record kind / task type / permission domain /
  │                            provider / AI feature → the GRC page it belongs to
  ├─ module-policy-surface.server.ts   the server's answer: refuse a write, mask
  │                            permission keys, filter a list
  └─ explicitOfferedPages() ─► tenant layout ─► OfferedPagesProvider
                               the browser's answer: the server's own list
```

No screen imports `policy.ts`: the browser is handed the list the server
computed. In `LEGACY` mode, and in a workspace with no organization, that list
is `undefined`, the mask returns the same object and every check passes, so
those workspaces behave as they did. An unreadable organization reads as
`EXPLICIT`, as in the gates.

A refused write is a 400 with `COMPLIANCE_NOT_IN_WORKSPACE`. The mode is read
only when a write names something of GRC's, so an ordinary task write makes no
new query.

## Findings

Class 1 is a read or a write that reaches a GRC record or a module the
workspace does not hold; 2 is an option, link or request the gate refuses; 3 is
wording.

| # | Surface | Class | Finding | Result |
| --- | --- | --- | --- | --- |
| 1 | `usecases/task.ts` | 1 | Create, update and link took a control, any GRC link type and a GRC task type; adding evidence to a task wrote an `Evidence` row | Refused |
| 2 | `usecases/compliance-calendar` | 1 | Every GRC source was read, and its events are also pushed to external calendars | GRC sources are not read; not reported as a missing permission either |
| 3 | `usecases/agent-proposals.ts` | 1 | A proposal of a risk, control, finding, policy and so on was queued, and approving one created the record | Both refused; the row stays pending |
| 4 | `lib/mcp/auth.ts` | 1 | `/api/mcp` and every engine offered and ran GRC tools by role and scope, never asking the mode | GRC permission keys are off on both halves of the authority |
| 5 | `usecases/integrations.ts`, SharePoint connect and import | 1 | A provider that only fills a GRC register could be connected, after which nightly jobs wrote checks, evidence and employees | Not listed; save, test, connect and import refused |
| 6 | `jobs/compliance-digest.ts` | 1 | A weekly GRC email went to the people of every workspace | Skipped, by schedule and by id |
| 7 | `jobs/snapshot.ts`, `jobs/compliance-posture-summary.ts` | 1 | Daily GRC posture rows and an AI summary for every workspace | Skipped |
| 8 | `jobs/agent-credential-hygiene.ts`, `jobs/integration-passport-sweep.ts` | 1 | Wrote findings and evidence for any workspace with a key or an MCP connection | Skipped |
| 9 | `notification-settings/run-job` | 1 | The daily evidence sweep could be started by hand | Refused, and its button is hidden |
| 10 | `usecases/notification.ts` | 2 | The bell listed rows whose link is refused | Left out, as in the audit edition |
| 11 | New task, edit panel, task page, task filters | 2 | GRC types, control picker, links, evidence and the requests behind them | Hidden |
| 12 | Calendar page | 2 | GRC category filters | Hidden |
| 13 | Module switcher | 2 | First entry "GRC", opening a refused dashboard | "Workspace", opening the tasks page |
| 14 | Breadcrumbs | 2 | "Dashboard" crumb on every shared page | A crumb to a page not offered is dropped, by one rule the shell supplies |
| 15 | Admin hub, API keys, roles, security, privacy, AI features, integrations, notifications | 2 | Links, scope groups, permission rows and cards of GRC | Hidden |
| 16 | Shell assistant | 2 | The assistant's requests are refused | Not mounted |
| 17 | Sidebar and command palette | 2 | Both filtered their pages by edition only, so GRC pages were offered | Hidden, by the one hook both already ask (`useEditionAdmits`) |
| 18 | The review queue of agents' proposals, and agent runs (#6796, added 2026-12-25) | 2 | `/agent-proposals` and `/agent-runs` were admitted and send their reader on to `/agents/proposals` and `/agents/runs`, under a root that is refused, so nobody in such a workspace could open the queue | Admitted by their first two segments (`EXPLICIT_PAGE_FAMILIES`); the register's own pages stay refused and are left out of the pages' menu, trail and back link; the workflows a person can start there, which all work on GRC records, are not offered and a start is refused |

### Checked, nothing to do

- **Search.** Fixed in P14.H.
- **Automation.** The rule builder sits on `/processes`, which is refused. A
  rule that creates a task goes through the task usecase, so finding 1 holds.
- **Audit log.** It has no record-type filter.
- **Members, billing, DSAR, assignee picker.** They name no GRC record.
- **Reminder jobs** (policies, retention, vendors, SLA, exceptions). They act
  on GRC rows, and nothing in such a workspace can write one now.
- **Agent builder.** Its tools are already filtered by the modules held.

### Not fixed

| Where | Class | What |
| --- | --- | --- |
| `src/components/ForbiddenPage.tsx:37`, `:71` | 2 | "Back to dashboard" goes to `/dashboard`, which the layout sends on to `/tasks`: it works, the label is wrong |
| `src/app/t/[tenantSlug]/(app)/agent-runs/page.tsx:15`, `agent-proposals/page.tsx:15` | 2 | Old addresses that redirect to `/agents/…`, refused, so they end at `/tasks`. No link leads to them; an EXPLICIT workspace has no screen for its proposal queue |
| `src/app/t/[tenantSlug]/(app)/admin/api-keys/page.tsx:160` | 2 | The `admin:*` scanner and agent-register scopes are still offered. They are the register's, not a GRC record's, and the group holds real admin scopes |
| `src/app/t/[tenantSlug]/(app)/admin/members/page.tsx:233` | 3 | The line-of-defence column, used only by the auditor's independence check |
| `src/app/t/[tenantSlug]/(app)/admin/privacy/page.tsx:177`, `:181` | 3 | Vendor counts, always zero there |
| `src/app-layer/integrations/bootstrap.ts:38`, `:39` | 2 | The `mcp-server` and `a2a-peer` providers stay offered: module agents may use external tools, but a tool is granted on the register, which is refused |
| `src/app/api/t/[tenantSlug]/automation/rules/route.ts` | 2 | The rules API is a Platform root with no screen in such a workspace, and accepts a trigger on a GRC event that never fires there |
| `src/app-layer/jobs/agent-owner-orphan-pass.ts:34` | 1, inert | Visits every tenant; its mode is `DISABLED` until an owner sets it on a page that is refused |
| `src/app-layer/jobs/snapshot.ts:75` | 1, by request | An explicit `tenantId` is honoured as given, as for a removed workspace |

## Files

| File | Role |
| --- | --- |
| `src/lib/modules/legacy-surfaces.ts` | What belongs to which GRC page; pure data, safe in a browser |
| `src/lib/server/module-policy-surface.server.ts` | The server helper: refuse, mask, filter |
| `src/lib/modules/use-offered-pages.tsx` | The provider and hooks over the server's list |
| `src/lib/modules/policy.ts` | `explicitOfferedPages()`, the allowlists as a list |
| `src/lib/server/module-grants.server.ts` | `readTenantModulePolicy` also takes a tenant id; `COMPLIANCE_WORKSPACE_WHERE`, the workspaces a scheduled GRC job covers (the policy column is read in this file only, as its guard holds) |
| Usecases, jobs, pages above | Ask the helper |
| `tests/unit/module-policy-surfaces.test.ts` | The maps against the enums, permission schema and provider registry; server and browser agree page by page |
| `tests/integration/explicit-workspace-shared-surfaces.test.ts` | CRM-only, ERP-only, LEGACY and organization-less workspaces, each with planted GRC rows |
| `tests/rendered/explicit-workspace-screens.test.tsx` | The task form and the breadcrumbs, with the list and without |

## Decisions

- **By page, not by a list of GRC things.** A record kind maps to the page it
  is kept on, and `policy.ts` says whether the page is reached. A root moved to
  Platform there moves its records with it.
- **A new kind must be classified.** The unit suite compares each map with the
  Prisma enum, the permission schema or the provider registry, so an
  unclassified value fails instead of being offered.
- **The proposal queue and MCP are masked by permission key** rather than by a
  second list of tools: each GRC tool already asks for one.
- **Refused, not dropped.** A write naming a control is refused by name; it is
  not saved without the control.
- **Jobs filter in the query.** The mode can be set only while an organization
  has no workspace, so a workspace never crosses over with rows behind it.
- **Cost.** One indexed read per MCP invocation and per tenant page render.
