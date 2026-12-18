# 2026-12-18 — The PM module's work configuration (A2a)

**Commit:** `feat(modules): the PM module's work configuration (A2a)`

## Design

The first of A2's three parts: Islestone's 2.2 usecases and routes for the
configuration a work item stands on (teams and their workflow states, work
item types, labels, projects). Ported file by file from Islestone, with every
later area's branch (estimates, reviews, automation, templates, initiatives,
due dates, pages, calendar sync, search) left out until that area lands.

Each usecase asks its key through `assertPm` (module gate, key, `AUTHZ_DENIED`),
opens its transaction through `runInPmContext`, and writes through a repository
that carries `tenantId` and records its change notices. Routes are thin:
a literal `requirePermission`, a strict Zod body, one usecase call.

## Files

| File | Role |
|---|---|
| `src/app-layer/domain/pm/*.ts` | Copied pure rules: fractional index, keys, workflow categories, type icons |
| `src/app-layer/policies/pm/work-config.ts` | Predicates and assertions on the module's keys |
| `src/app-layer/policies/pm/project-visibility.ts` | Visibility by the person's module role |
| `src/app-layer/repositories/pm/*.ts` | Teams, types, labels, projects; the item locks the configuration needs; notice resolvers |
| `src/app-layer/usecases/pm/{team,workflow-state,work-item-type,label,project,placement}.ts` | The usecases |
| `src/app-layer/schemas/pm/work-config.schemas.ts` | Strict request schemas |
| `src/app/api/t/[tenantSlug]/pm/{teams,work-item-types,labels,projects}/**` | Twelve routes |
| `tests/integration/pm-work-config.test.ts` | The rules, the keys and a workspace without PM, against a real database |

## Decisions

- **One placement helper.** Islestone wrote "after X, before Y" inline in each
  configuration usecase; here it is `placeAmong`, used by states and types.
- **Name collisions answered by the usecase.** Islestone left a duplicate team
  or type name to the unique index, which a route answers 409 but a usecase
  caller sees as a Prisma error; the usecase now refuses it by reason.
- **A state's route checks its team.** The path names a team; a state of
  another team is a 404 rather than a write.
- **Notices through resolvers.** F2c's collector knows no table, so the item
  and project notices are resolved by the repository that owns the table,
  one statement per resolver per transaction.
