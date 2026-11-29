# 2026-11-29 — Auditor fieldwork: checklist results and raising findings (#6035)

## Design

The owner decided on 2026-11-29 that the Auditor role is the fieldwork role: it
records checklist results and notes, and raises findings. It stays on rung 2
(`canWrite` false), because raising its rung would admit it to most of the
product's writes. Fieldwork is its own key instead:

```
audits.fieldwork          OWNER ADMIN EDITOR AUDITOR = true; READER AI_ADMIN = false
floor                     canWrite || (canRead && audits.fieldwork)
                          src/lib/audit-fieldwork.ts (pure) → audit-fieldwork.policies.ts (throws)
```

| Write | Floor |
| --- | --- |
| `updateAudit` carrying only `checklistUpdates` | the fieldwork floor |
| `updateAudit` changing any other field | `canWrite`, as before |
| The Fail cascade's remediation task | `createChecklistFailureTask`, the fieldwork floor |
| `createFinding` | `findings.create`, and `canWrite` or the fieldwork key |
| `createFinding` without `canWrite` | refuses the client's fields |

"Not applicable" became recordable in this release: `RECORDABLE_CHECKLIST_RESULTS`
gained it in a commit of its own, after deploy 1 (#6052) taught every reader.

## Files

| File | Role |
| --- | --- |
| `src/lib/permissions.ts` | `audits.fieldwork`; AUDITOR's `findings.create`; `DERIVED_FROM.audits.fieldwork` |
| `src/lib/audit-fieldwork.ts` | The floor as a pure predicate, and its key half |
| `src/app-layer/policies/audit-fieldwork.policies.ts` | The floor that throws |
| `src/app-layer/policies/finding.policies.ts` | The create floor; the client-field refusal |
| `src/app-layer/usecases/audit.ts` | Checklist-only updates take the fieldwork floor |
| `src/app-layer/usecases/task.ts` | `createChecklistFailureTask`, which selects the fieldwork floor through a module-private symbol |
| `src/lib/audit-checklist-results.ts` | `NOT_APPLICABLE` recordable (its own commit) |
| `src/app/t/[tenantSlug]/(app)/audits/*` | The result picker and Finding follow the floor |
| `src/app/t/[tenantSlug]/(app)/findings/*` | Create follows the floor; no assignee or due date without the write |
| `tests/guards/audit-fieldwork-floor-reach.test.ts` | Who reads the floor, and who opens the task |

## Decisions

- **The Auditor holds `findings.create`, and the fieldwork key only lifts the
  rung.** Admitting the fieldwork key as an alternative to `findings.create`
  was tried first and refused by the findings route test. Every write-capable
  built-in role holds `audits.fieldwork`, so a custom role on an ADMIN base
  that withholds `findings.create` would have kept creating findings, and lost
  its `AUTHZ_DENIED` row at the route. With the key on the Auditor, the route
  stays `findings.create` alone and a withheld key still binds every role.
- **A stored custom role gains no write.** `fieldwork` derives from the blob's
  own `audits.manage` (`DERIVED_FROM`). A stored Auditor-based custom role
  therefore records nothing until somebody re-saves it with the key. A stored
  blob that carries no `findings` domain does read the Auditor base's new
  `findings.create: true`, but it cannot create without the fieldwork key, which
  it does not have.
- **A narrow task path rather than an unchecked one.** The Fail cascade's task
  goes through `createChecklistFailureTask`, which asserts the fieldwork floor and
  fixes the task's type, source, severity and missing assignee. Exporting an
  unchecked `createTask` body would have let any caller skip `tasks.create`. The
  finding needed no such path: the create floor admits fieldwork.
- **The client's finding fields** are those the owner named (assignee, due date,
  root cause, corrective action) plus the free-text `owner`, which is the same
  fact as the assignee. A caller without `canWrite` setting one gets a 403 naming
  the fields, not a silent drop: a dropped field would read as saved.
- **No API key gains fieldwork.** No scope maps to `audits.fieldwork`, so a key
  reaches fieldwork only through `canWrite`, as before.
- **The reach test pins importers, not call sites.** A control, evidence or
  policy write path that imported the floor would fail it, whatever it then
  called.
