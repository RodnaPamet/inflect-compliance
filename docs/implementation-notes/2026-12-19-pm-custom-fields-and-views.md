# 2026-12-19 — The PM module's custom fields and saved views (A5a)

**Commit:** the A5a commit of the Islestone module's delivery (module map, A5).

## Design

Islestone's sub-phase 2.4, ported into the `pm` schema: a project's typed
fields and their options, an item's values in the column of each field's
type, and saved views (a scope, filters, sort, lanes, layout and columns,
personal or shared). A5 is split: A5a is the model, the usecases and the
routes; A5b the list's sorts and field filters; A5c the interface.

The value row carries its item's and its field's project in both composite
keys (`ON UPDATE NO ACTION`), so no value sits on another project's item and
no item changes project while it holds values: the move clears them first.
A person value names a member through a NO ACTION key; the module's
member-removal hook clears them after locking every item that names the
person (assignee or person value) in id order in one statement.

## Files

| File | Role |
|---|---|
| `prisma/schema/pm-fields.prisma` | The four models and three enums, in `pm` |
| `prisma/migrations/20261219200000_pm_custom_fields_and_views/` | DDL, grants, RLS with `module_visibility`, CHECKs, partial uniques |
| `src/lib/pm/work-items/custom-fields.ts` | The per-type table, caps, filter and sort spellings (client-safe) |
| `src/lib/pm/work-items/saved-view.ts` | The saved-view configuration schema (client-safe) |
| `src/app-layer/domain/pm/custom-field.ts` | Value and condition parsing (pure) |
| `src/app-layer/repositories/pm/CustomFieldRepository.ts`, `SavedViewRepository.ts` | Queries |
| `src/app-layer/usecases/pm/custom-field.ts`, `saved-view.ts` | The usecases |
| `src/app-layer/policies/pm/saved-view.ts` | Who may save, change and delete a view (`pm_views`) |
| `src/app/api/t/[tenantSlug]/pm/{projects/[projectId]/custom-fields,views,work-items/[workItemId]/custom-fields}/**` | Routes |

## Decisions

- **Keys are the module's.** Definitions take `pm_projects.edit` (Islestone's
  decision 58), values `pm_work_items.edit`, views `pm_views.*`; moderation of
  a shared view is a module Admin's (`pm_admin.manage`), never an inflect role.
- **The configuration is cut to today's views.** Filters, orders and lanes the
  module does not have yet are refused; a later area widens the lists. A stored
  configuration that no longer parses reads as the defaults, so neither a
  widening nor a narrowing breaks a page.
- **The layout enum is created whole** (LIST, BOARD, TIMELINE, CALENDAR), so
  the timeline (A15) and the calendar (A17) need no enum migration; the request
  schema takes LIST and BOARD until then.
- **Values reach the detail only.** List rows carry no values until A5b, so
  the list's statement counts and plans do not move here.
- **Error sentences are whole sentences.** A name check throws one sentence
  per kind ("A field needs a name.", "An option needs a name."), not a word
  slotted into a pattern, so each has its Bulgarian translation.
