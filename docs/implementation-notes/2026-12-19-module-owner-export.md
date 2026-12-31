# 2026-12-19 — The owner export of a module's records (Inflect Business P12.2a)

## Design

When an organization's right to CRM or ERP lapses or ends, the module's own
routes stop (P12.1b: a term of NONE is not held). The pack's release gate asks
that "a permitted owner can recover data without reopening disabled module
routes". The export is therefore a Platform route beside the module, not a
module route left open:

```
GET /api/t/:slug/admin/module-exports/:moduleId           standing, contract, kinds
GET /api/t/:slug/admin/module-exports/:moduleId?kind=&cursor=   one page
        │ requirePermission('admin.tenant_lifecycle')
        ▼
usecases/module-owner-export.ts
        │ a person, never a key, agent or job (AUTHZ_DENIED row)
        │ readModuleExportStanding (module-grants.server.ts)
        │     governed? released here? live grant? term FULL / READ_ONLY,
        │     or ended with the exit window open?
        ▼
runInTenantReadContext(exportReadContext(ctx, module))   READ ONLY
        │ heldModules = readOnlyModules = [module], the module's read key
        ▼
src/lib/modules/exports.ts  ──SEAM──►  src/lib/modules/crm/exports.ts
                                          │ lazy per page
                                          ▼
                              usecases/crm/owner-export.ts (CRM's own reads)
```

The standing is decided by the one access reader (`module-grants.server.ts`),
from the same subscriptions the gate reads, so the export and the gate cannot
disagree about the term. The widened context lives for one read-only
transaction and is never returned, so nothing else the request does gains the
module.

## Files

| File | Role |
| --- | --- |
| `src/lib/modules/export-types.ts` | The exporter contract a module declares |
| `src/lib/modules/exports.ts` | The registry of the modules' exporters |
| `src/lib/modules/crm/exports.ts` | CRM's exporter, `inflect-crm-export/1`, its six kinds |
| `src/app-layer/usecases/crm/owner-export.ts` | CRM's page reads under its own visibility rules |
| `src/app-layer/usecases/crm/policy.ts` | The visibility wheres take only the person's id |
| `src/lib/server/module-grants.server.ts` | `readModuleExportStanding` |
| `src/app-layer/usecases/module-owner-export.ts` | Who may export, the standing, the read, the audit |
| `src/app/api/t/[tenantSlug]/admin/module-exports/[moduleId]/route.ts` | The route |
| `eslint-rules/module-boundaries.js` | The registry-to-exporter SEAM |
| `tests/guards/module-owner-export-single-seam.test.ts` | One importer of the registry, one reader of the standing, one widened read |

## Decisions

- **Platform, not the module.** A module route kept open past its term would
  be a second gate rule. The export is owned by Platform and reads module
  data only through the exporter the module declares, the same direction as
  the agent-tool seam.
- **Open while any right stands, or the window is open.** FULL and READ_ONLY
  both admit it (an owner should be able to take a copy before a lapse ends
  in NONE). ENDED admits it only until `exitWindowEndsAt`. A revoked grant
  closes it at once, whatever the term: a window never restores a withdrawn
  grant (pack recovery rule).
- **A workspace opt-out does not close it.** The opt-out is the workspace's
  choice to switch a module off; the records it wrote are still its own.
- **The owner, a person.** `admin.tenant_lifecycle` is OWNER-only; a key, an
  agent and a job are refused with an audited denial, because the export
  hands every record of the module to whoever calls it.
- **What the owner may see, nothing more.** The CRM reads use the same
  visibility wheres as the module's lists. A seller's PRIVATE account or
  person stays the seller's (CRM's privacy rule holds the OWNER out too), and
  a link naming a hidden record is left out. After the term ends a seller
  cannot export their own private records; that is the cost of keeping the
  privacy rule whole, and the next contract version can decide otherwise.
- **Contract `/1` is the records.** Accounts, people, links, leads, deals and
  quote revisions. Timelines, private notes, mail, bookings, stored documents
  and consent history are not in `/1`: each has its own privacy rule, and a
  later version adds them one at a time.
- **Pages by id, bounded.** 200 a page, keyset on `id`, one read past the page
  to say whether there is more; a cursor longer than 64 characters is refused.
  Every page writes one audit row with the counts, never a row's content.
- **No purge.** Nothing is deleted when a window closes; the records stay,
  unreachable, until a purge decision is made.

## Later

- 2026-12-26 (Islestone module 8.3a): PM declares an exporter too, `inflect-pm-export/1`
  (`src/lib/modules/pm/exports.ts`), so `MODULE_EXPORT_NOT_OFFERED` is gone. A module that
  is not sold by the module has no term, so its grant alone decides. An exporter may wait
  for a switch of its own (`ModuleExporter.isOpen`, PM's `PM_WORKSPACE_EXPORT`); closed, it
  answers `MODULE_EXPORT_NOT_RELEASED`.
- 2026-12-31 (#6956): ERP's exporter holds every record of ERP, `inflect-erp-export/2`
  (`src/lib/modules/erp/exports.ts`), so every module has one.
  - **A kind is an area** (books, stock, payroll), and each row says in `record` which of the
    area's sorts it is. A cursor is `<record>:<id>`, so a page goes from one sort to the next.
  - **What no role shows asks for its key.** An exporter names the restricted keys a kind needs
    (`ModuleExporter.needs`). The Platform reads them from the owner's own membership, lists the
    kinds they do not reach (`withheld`) and refuses each (403 `MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS`,
    with an `AUTHZ_DENIED` row). A kind is handed out whole or not at all. So salaries paid through
    the bank are in a kind apart from the other payments, and the entries of the books that say what
    people earn are in `payroll`, known by their account (`accountsOfPay`, `tests/integration/erp-owner-export-pay.test.ts`).
  - **An owner gives themselves the access beside the export.** `setMembershipRestrictedAccess`
    asked that the workspace holds ERP; the exit window counts as well now, or an owner of a
    workspace whose plan ended could never take its payroll away.
  - **What is left out is named** in `src/lib/erp/export/left-out.ts`, and
    `tests/guards/erp-export-covers-the-schema.test.ts` fails a table or a column that is in
    neither list. PM's guard reads the same helper, `tests/helpers/export-coverage.ts`.
