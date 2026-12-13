# 2026-12-13 — Inflect Business P01.4: the organization's module switcher

**Commit:** see the pull request that adds this note.

## Design

The organization sidebar's header carried a workspace switcher
(`org-switcher.tsx`) that duplicated the top bar's
(`org-workspace-switcher.tsx`). The owner asked for that header to switch
between modules instead. It is now `OrgModuleSwitcher`:

```
/org/<slug>            ← the organization's own product (Compliance, or Infleqt Audit)
/org/<slug>/crm        ← CRM: the organization's workspaces using CRM
/org/<slug>/erp        ← ERP: the organization's workspaces using ERP
```

An organization holding no granted module sees its name and nothing to open.
One holding CRM or ERP gets a menu: its own product, then each module it
holds. On a module's organization page the sidebar is that module's (one
item, Workspaces), and the header is the way back. Switching workspace is the
top bar's alone.

Which modules an organization holds is read on the server by
`src/lib/server/org-modules.server.ts`. Until P02 builds organization grants
(U26: an organization is granted a module, its workspaces inherit it, and a
workspace may opt out), the grant source is still per workspace, so an
organization holds a module when one of its live workspaces does. P02 swaps
the source in that one file. With no workspace named anywhere (production
today), nothing is read from the database.

The module gate learned one kind, `org-module`: a page under a module root in
the organization console. The edge admits it only while some workspace
anywhere holds the module (it cannot read an organization's workspaces), and
otherwise sends it to `/org/<slug>`. The page's own layout asks the
organization (`orgModulePageRefusal`) on every render. An organization API
under a module root is still `stray`, refused for everybody. The edition gate
still applies after the module gate, so a grant never widens an audit firm's
console, and the organization layout offers only the modules whose page the
edition admits.

The module page lists the workspaces using the module that the viewer can
open: every one to an organization admin or owner, only those they are an
ACTIVE member of to anybody else, the same rule the old switcher applied for
#5309 item 16.

## Files

| File | Role |
| --- | --- |
| `src/components/modules/OrgModuleSwitcher.tsx` | The header: identity, and the module menu when the organization holds one |
| `src/components/modules/OrgModuleOverview.tsx` | A module's organization page: its workspaces, each linking into the module |
| `src/components/layout/OrgSidebarNav.tsx` | Mounts the switcher; on a module page shows the module's rail |
| `src/components/org-switcher.tsx` | Deleted (the duplicate workspace switcher) |
| `src/lib/server/org-modules.server.ts` | What an organization holds, and whose workspaces a person opens |
| `src/lib/server/org-module-page.server.ts` | The module pages' layout and page reads |
| `src/app/org/[orgSlug]/(app)/{crm,erp}/` | The two organization pages |
| `src/lib/modules/gate.ts` | The `org-module` kind, `orgModuleOfPathname`, the `orgHolds` question |
| `src/lib/modules/tenant-modules.ts` | `moduleNamesAnyWorkspace`, the edge's answer for an organization page |
| `src/middleware.ts` | 4c sends an organization's module page home while nobody holds the module |
| `src/lib/modules/manifest-types.ts`, `crm/manifest.ts`, `erp/manifest.ts` | `orgPages` |
| `src/app/org/[orgSlug]/layout.tsx`, `src/lib/org-context-provider.tsx` | The organization context carries `modules` |

## Decisions

- **The header switches modules, the top bar switches workspaces.** Two
  workspace switchers on one screen was the duplication the owner named. The
  top bar's pill is hidden below the `sm` breakpoint, so on a phone the way to
  a workspace from an organization page is the organization's workspace list.
- **No manifest is imported by the switcher.** The organization sidebar ships
  in every route's first load (`AppShell`), and the bundle budget has about
  2 KB of headroom. The switcher derives the roots from the gate.
- **An organization holds a module through its workspaces until P02.** Reading
  the organization's own grant needs P02's tables. Keeping the read in one file
  makes P02's change one function.
- **The edge cannot read an organization's workspaces.** It refuses an
  organization's module page only while no workspace anywhere holds the
  module; the layout gives the organization's own answer. The page never shows
  a module's records, only which workspaces use it.
- **A module entry never prefetches**, as in a workspace's switcher (P01.2).
