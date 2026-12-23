# Inflect Business acceptance cases

> **Status: living design** — P00's release gate asks for explicit acceptance
> cases and rollback owners for the two legacy baselines, CRM only, ERP only
> and the Business bundle. The legacy cases run today; the others are
> specified here and run once their phases exist. See "Current state (true
> today)" and "Roadmap (future direction)".

Every case is run with synthetic fixtures in CI or an isolated test tenant.
No real delivery, filing, payment, posting or activation is switched on for
any of them.

## Current state (true today)

### The surfaces every case is run against

A case passes only when it holds on each surface, not just in the browser:

1. browser navigation and deep links;
2. tenant API routes, called directly;
3. flat `/api/*` routes that resolve the primary workspace;
4. API keys, at REST and at `/api/mcp`;
5. MCP read tools such as `list_tasks`, and the in-product assistant;
6. search, notifications and the calendar;
7. exports, files and downloads;
8. the SIEM audit stream and automation webhooks;
9. queued jobs, including a retry after revocation.

Two tenants with overlapping record names and one person who is a member of
both are part of every fixture.

### Legacy profiles (run today)

| Profile | Must succeed | Must be refused | Test | Rollback owner |
|---|---|---|---|---|
| Ungrouped workspace | Every route its baseline row admits, identical to a Compliance workspace | Organization routes (no organization) | `legacy-edition-access-baseline.test.ts` | Platform lead |
| Compliance workspace | Every route its baseline row admits: controls, risks, reports, deep links | Every `crm` and `erp` path: the module gate refuses them (P01.1), as for the other two profiles | `legacy-edition-access-baseline.test.ts`, `edition-route-walk.test.ts` | Platform lead |
| Audit firm | Its allowlisted routes, its Client and External auditor namespaces, its five roles | Every route outside the allowlist, the seven side doors, every role outside its five | `legacy-edition-access-baseline.test.ts`, `edition-route-walk.test.ts`, `client-edge-allowlist.test.ts` | Platform lead, with the Audit product owner |

Result on this revision: the three cases pass on surfaces 1 to 3 and on the
side doors of surface 4, at the layers the baseline records (side door,
edition rule, the builders that refuse outside the audit edition), route by
route, and at the role layer the named role suites hold. Surfaces 5 to 9 (MCP
tools and the assistant, search, notifications, exports, the audit stream and
jobs) are not tied to the baseline yet: the cross-surface fixture (two
tenants, one shared person, one uniquely named record) is built with the P01
gate. The run is recorded in the review record for P00.H.

## Cases for the new profiles

| Profile | Must succeed | Must be refused | Rollback owner |
|---|---|---|---|
| CRM only | Lead to accepted offer; handoff to external books | ERP ledger, GRC controls, Audit workpapers, on every surface | CRM product lead |
| ERP only | Direct sale, receipt, stock issue, settlement and close with no CRM record | CRM pipeline, GRC and Audit routes | ERP product lead, with the controller |
| Business (CRM + ERP) | An authorized seller hands one approved revision to ERP, exactly once | A CRM-only user opening ERP, an ERP-only user opening CRM, any implicit GRC or Audit access | Platform lead |
| Explicit, empty | The Platform surfaces: account settings and recovery, the admin console, tasks, calendar and notifications | Every module root and every GRC or Audit route, cached results, deep links, new exports, delayed jobs | Platform lead |
| Revoked module | The other modules keep working | The revoked module on every surface, including a job queued before revocation | Platform lead |
| OWNER or ADMIN without payroll keys | Workspace administration as today | Salaries, personal identifiers, bank details | Platform lead, with the owner |
| GRC-only caller on a shared surface | GRC tasks, files and evidence as today | CRM or ERP records through `/api/tasks`, an evidence file download, MCP `list_tasks`, the assistant, the audit stream or a webhook | Platform lead |

For each new case the closing test is one uniquely named restricted record
per tenant, checked absent from every unauthorized surface, including
screen-reader labels and notification previews.

### What "rollback owner" means

The rollback owner decides, and is accountable for, reverting the module's
release switch or grant. A release switch may narrow rights immediately and
never grants by itself. Once a legal document, payment or filing exists,
rollback means pause, reconcile and correct forward; it never means restoring
a database.

## Roadmap (future direction)

| Case | First runnable | Blocked on |
|---|---|---|
| Explicit, empty; Revoked module | P02 | Routes and pages decided in the baseline test since P02.1b; side doors and surfaces 5 to 9 wait on P02.2 |
| CRM only | P13 | CRM phases P03–P07 for the flow; its routes are decided in the baseline test since P02.1b |
| ERP only | P27 | ERP phases P14–P26 for the flow; its routes are decided in the baseline test since P02.1b |
| Business | P10 and P13 both passed | The intent contract for the flow; its routes are decided in the baseline test since P02.1b |
| Surfaces 5 to 9 for every profile | P01 | The cross-surface fixture |
| OWNER or ADMIN without payroll keys | P02 | The payroll and bank keys, off for both by default (U20, decided) |
| GRC-only caller on a shared surface | P02 | Source-module checks on shared services |
| Every case above before release | P01 | U19 (decided): a feature flag in production, on internal workspaces only |
