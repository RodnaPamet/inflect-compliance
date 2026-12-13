# 2026-12-13 — Module admin console sections, and CRM's pipeline settings (P04.2b)

## Design

U24 makes the admin console one console: a module adds its settings as a
section at `admin/<root>` or `admin/<root>-…`, and the `module-admin-console`
guardrail already held that placement. Until now nothing held the ACCESS: the
module gate classified a path as a module's only by the first segment after
`/t/<slug>/`, so `admin/crm` read as "outside", and in a Compliance workspace
the edition would have admitted a CRM section to every workspace, while an
EXPLICIT workspace holding CRM would have been refused it (the section is not
a Platform root).

`classifyModulePath` now reads a section segment under `admin` as the
module's: `kind: 'module'`, `adminSection: true`. Every gate that already
asked the classification follows with no change of its own: the edge (404 for
an API, the dashboard for a page), `assertModuleAdmitsRequest` in the context
builders, the `(app)` layout, and the baseline's `routeDecision` (every legacy
profile REFUSE). Explicit mode admits a section to that gate, as it admits a
module root. The shell is the one reader that must not follow: inside a
section the console's navigation stays, so `moduleOfPathname` (the shell's
question) answers only for a module's pages, and `moduleOwningPathname`
answers "does this path need the grant" for the palette's recents and the
module memory.

CRM's first section is its pipeline stage settings, over the P04.1 usecases:

| Route | Method | Usecase |
| --- | --- | --- |
| `admin/crm/pipelines` | POST | `createCrmPipeline` |
| `admin/crm/pipelines/[pipelineId]/stages` | POST | `addCrmStage` |
| `admin/crm/pipelines/[pipelineId]/stage-order` | PUT | `reorderCrmStages` |
| `admin/crm/stages/[stageId]` | PATCH | `renameCrmStage` |
| `admin/crm/stages/[stageId]/retire` | POST | `retireCrmStage` |

## Decisions

- **The module kind, with a flag, not a new kind.** Every gate asks
  `kind === 'module'`; a new kind would have had to be taught to each of them,
  and one forgotten would have admitted the section. The flag is read only
  where a section must differ from a page (the shell, the remembered module
  location).
- **The console's role gate still applies.** The edge admits
  `/api/t/:slug/admin/**` by the membership's built-in role (OWNER, ADMIN).
  A custom role granting `crm.team_manage` to an EDITOR membership does not
  open the section; that is the console's rule for every section, and widening
  it is a security-middleware decision of its own.
- **Stage routes are addressed by stage, not nested under a pipeline.** The
  rename and retire usecases read the pipeline from the stage; a nested address
  would have named a pipeline the route then had to check against the stage.
- **No admin read routes.** Reading pipelines is `crm/pipelines` (`crm.view`),
  which every seller needs for the board; the section's page reads through the
  usecases on the server.
- **`MODULE_POLICY_REVISION` is not raised.** No route existed under a module
  section before this change, so no grant, opt-out or key admits anything
  different, and no worker decision reads paths.
