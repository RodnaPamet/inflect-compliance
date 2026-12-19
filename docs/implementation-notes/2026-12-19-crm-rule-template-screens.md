# 2026-12-19 — CRM rule-template screens (Inflect Business P11.3b2)

## Design

P11.3b gave CRM's rule templates their routes: the organization writes them,
each workspace previews, applies and rolls back a version in its own admin
section. This step adds the two screens over those routes.

- **The organization's page**, `/org/:slug/crm/templates`, linked from the
  organization's CRM page. A server page reads the templates (retired ones
  too) and, when the URL names one, its detail. The client renders the list
  in `DashboardLayout` and the detail in a sheet beside it; opening a template
  replaces the URL and every write refreshes the server page, so the sheet
  always shows what the server holds. The sheet shows the newest values, each
  version with the fields it changed from the one before, and each
  workspace's standing as of its latest act. An administrator writes a new
  template or a next version in one form, and retires or restores it.
- **The workspace's page**, `admin/crm/rule-templates`, in CRM's admin
  section. It lists the organization's templates with where this workspace
  stands and a newer version when one is offered. A template's sheet reads
  the server's apply plan, rollback plan and history, shows each field the
  template and the rule disagree on with the fields changed here marked kept,
  and offers Apply and Roll back only as the server would take them.

## Files

| File | Role |
| --- | --- |
| `src/lib/crm/rule-template-screens.ts` | Pure helpers both pages share: fields, the form and its checks (the server's own rule), command ids, standing and outcome badges |
| `src/components/crm/RuleTemplateValues.tsx` | A template's values as both pages show them |
| `src/app/t/[tenantSlug]/(app)/admin/crm/rule-templates/…` | The workspace's page, list and sheet, and its wire helpers |
| `src/app/org/[orgSlug]/(app)/crm/templates/…` | The organization's page, list, sheet and form, and its wire helpers |
| `src/app/org/[orgSlug]/(app)/crm/page.tsx`, `OrgModuleOverview.tsx` | A link to the templates for portfolio readers |
| `src/lib/crm/rule-templates.ts` | `CrmTemplateApplicationOutcome` moves here so both pages key badges on it |
| `messages/en.json`, `messages/bg.json` | `modules.crm.settings.templates` |

## Decisions

- **The organization's page reads on the server and refreshes.** Organization
  pages have no tenant SWR hook; a server read plus `router.refresh()` after
  each write keeps one source of truth and no client cache to go stale.
- **One form for a template and its next version.** The only difference is
  the template's own name, asked only when writing a new one; a next version
  starts from the newest values and names the version read.
- **A command id per change, not per opening.** The form keys its command id
  on the body it would send: the same change sent again after a lost answer
  replays the first result, an edited form is a new command.
- **Shared helpers live in `src/lib/crm/`.** The two pages sit in different
  route surfaces, and one surface never imports another's, so the outcome
  union moved from the usecase to the pure rule file and the badge maps to a
  client-safe helper.
- **Apply is the sheet's one primary.** Roll back, New version, Retire and
  Restore are secondary; the rollback acts on the plan the sheet shows above
  it, which is the confirmation.
