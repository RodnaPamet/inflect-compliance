# 2026-12-18 — The PM module joins the module set (deploy 1)

**Commit:** pull request P2 of `docs/inflect-business/islestone-module.md`

## Design

Islestone becomes inflect's PM module (owner decisions 798 and 807). A Prisma
client meeting a `GrantedModule` value it was not generated with fails the
whole read, so the value ships in two deploys. This one teaches every reader:

- `GrantedModule` gains `PM` in a migration of its own; the next migration adds
  `Task_source_module_not_pm` and `TaskReminder_source_module_not_pm` (decision
  799: the module never writes a Platform task or task reminder).
- `GRANTED_MODULE_ROOTS` gains `pm`, and the lists that spelled `crm`/`erp`
  derive from it: the held-module flags (`heldModuleFlagsOf`, the provider's
  type), the grant routes' accepted values, the boundary helper's types.
- An empty `PM_MANIFEST` and `PM_AGENT_TOOLS`, `MODULE_PREVIEW_PM_TENANTS`
  (unset: names nobody), the ownership map's `modules` and `reservedRoots`, the
  switchers' glyph and the name "Islestone".
- No writer takes PM: the grant and the workspace opt-out refuse it by name
  (`MODULES_NOT_OFFERED_YET`, 409 `MODULE_NOT_OFFERED_YET`). Deploy 2 (P3)
  empties that list.

## Decisions

- **No `page:pm` / `api:pm` entry in the ownership map.** The map names only
  what is on disk; the legacy access baseline's `pm` probes take their owner
  from `reservedRoots` instead, and the registry tests hold a module with no
  page to no organization page.
- **The organization overview's PM link throws.** It is unreachable until F1
  (no organization page lists PM), and a literal `/t/${slug}/pm` would name a
  page that does not exist.
- **The opt-out refusal comes before the workspace is read**, so a refused
  request reads nothing.
