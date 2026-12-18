# 2026-12-18 — The PM module's settings (Islestone module A4a and A4b)

## Design

Islestone's Settings pages for teams, workflows, work item types and labels,
ported into the PM module's section of the one admin console
(`/t/<slug>/admin/pm…`, decision 822). The section's layout asks the module
gate; each page asks `gateAdminPage` with a row in `ADMIN_PAGE_REQUIREMENTS`.
Those rows are the first that admit every product membership role: the
console's own rows admit OWNER and ADMIN by the inflect role, but a module
Admin may be an inflect EDITOR or READER, so the PM rows name
`LAYERED_ADMIN_SECTION_ROLES` and the key `pm_admin.view`, which comes from
the person's role in the module. The edge already deferred `admin/pm…` to the
page (A1), refusing only the confined roles; the two role lists now live
together in `layered-admin-section.ts`.

The components are Islestone's, cut to A2's configuration, reading and
writing A2's routes through `settings-data.ts` (tenant SWR reads, `pmSend`
writes) and the undo toast for deletes.

## Files

| File | Role |
|---|---|
| `src/components/pm/settings/*` | The five pages' components, the shared form dialog, the undo delete, the workflow order and the data hooks |
| `src/app/t/[tenantSlug]/(app)/admin/pm/**` | The section's layout and five gated pages |
| `admin/_lib/admin-page-requirements.ts` | The PM rows |
| `src/lib/modules/layered-admin-section.ts` | The admitted and refused roles of a layered section |
| `src/lib/modules/pm/manifest.ts` | `adminPages` and `adminNavigation` |
| `src/components/pm/work-items/MyWorkView.tsx`, `pm/page.tsx` | The home's Settings link for `pm_admin.view` |

## Decisions

- **The inflect matrix tests leave the layered rows out.** "OWNER and ADMIN
  reach every gated page" stops being true by design: an inflect OWNER whose
  module role is MEMBER is refused. Those rows have their own block.
- **The home links the section.** The admin landing is OWNER and ADMIN only,
  so a module Admin holding another inflect role would have no way in.
- **A refusal shows `reason`**, the server's sentence, as Islestone did; the
  port first read the machine code in `details.reason`.
- **Rendered tests render inside `<main>`**, as the shell does; outside it the
  list page's headers read as nested banners to axe.
- **One project create dialog (A4b).** The settings page and the Projects
  page open the same `ProjectCreateDialog`, as Islestone's decision 57 had
  them; the Projects page asks `mayCreateProject` on the server, and the
  dialog's link to the Teams settings is a prop the server sets only for a
  holder of `pm_admin.view`, never a client-side role check.
