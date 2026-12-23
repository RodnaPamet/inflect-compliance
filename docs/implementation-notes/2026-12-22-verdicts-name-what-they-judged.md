# 2026-12-22 — A verdict names what it judged

**Commit:** `fix(security): a provider's delivery starts a check instead of standing for its result` and the commits after it

## Design

Several writes record an answer: a check passed, a control was tested, a piece
of evidence was approved. Each is now tied to the thing that can give that
answer, rather than to the message, task or screen that prompted it.

```
provider delivery ──▶ which keys? ──▶ automation-runner ──▶ provider asked ──▶ IntegrationExecution
task pointer SET  ──▶ the record's own write permission ──▶ (later) completion moves the record
evidence opened   ──▶ reviewMarker ──▶ decision re-reads under a row lock ──▶ 409 if it changed
```

The same reasoning covers three gates beside them: a connection's sign-in
callback asks what starting it asks, the nightly purge re-reads each row it is
about to delete, and an organization waits for the code of every workspace the
session reaches, those past a cut-short claim included.

## Files

| File | Role |
|---|---|
| `src/app-layer/integrations/execution-rows.ts` | which rows are results; the ids of a delivery's run and job |
| `src/app-layer/domain/task-completion-targets.ts` | what completing a task would change |
| `src/app-layer/policies/task-completion-targets.policies.ts` | the permission each of those records asks |
| `src/app-layer/integrations/admin-consent-flow.ts` | the one sealed sign-in flow, bound to the person who started it |
| `src/app-layer/domain/evidence-review-marker.ts` | the hash of what a reviewer read |
| `src/lib/auth/workspace-mfa.ts` | `assertOrganizationMfaSatisfied` |

## Decisions

- **Ask when the pointer is set, not at completion.** The person who completes a
  task is often not the person who may edit its record, and that is the point of
  assigning it. A producer that raises the task from the record itself calls
  `createSourceRemediationTask`, and a guard lists those callers.
- **Old delivery rows stay.** They are history of the table. Every reader of
  results leaves them out, so nothing had to be migrated or deleted.
- **A delivery runs only controls set up for automated checks.** That includes
  `AD_HOC` ones, which are otherwise run by hand only.
- **The review marker is optional.** A caller that sends none decides on the
  evidence as it stands, so existing API clients keep working. The product's own
  screens always send it.
- **An organization does not ask for a workspace that would refuse the session
  anyway** (enforced single sign-on, or the Entra gate). The session could never
  pass that challenge, and the claim leaves such a workspace out too.
- **A purge batch locks its rows before it deletes.** A project restored between
  two batches of a drain keeps what has not been drained yet.
