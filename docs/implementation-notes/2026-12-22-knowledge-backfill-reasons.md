# 2026-12-22 — Knowledge backfill: say why a file is missing, and retry it from VM apply

## Design

The `knowledge-index` VM check of 2026-12-22 found one of production's five
evidence PDFs missing from the index and could not say why. The reason existed
only in the queue (a failed `knowledge-index` job) and in worker logs that a
redeploy had already replaced.

Three parts close that:

- **A failed run's message names the guard's rules.** `PARSE_WITHHELD` used to
  leave the outcome alone. `knowledgeIndexFailureMessage` now writes the
  outcome and every code the run has, the rule ids included. Its reader,
  `knowledgeIndexFailureLabel`, is in the same module and repeats only a message
  that function could have written.
- **The backfill reads the queue for the files it finds missing**
  (`knowledge-index-last-runs.ts`): waiting, failed with which codes on which
  day, or nothing on record. It groups the answer, so no file is named.
- **Two `VM apply` actions run it**, `knowledge-backfill-preflight` and
  `knowledge-backfill`, with fixed arguments and one summed line of output.

```
VM apply ── knowledge-backfill-preflight ─▶ worker: knowledge-backfill --all --totals
         └─ knowledge-backfill ───────────▶ the same report, then --confirm
                                              └─ knowledge-index jobs, 00:30 UTC window
```

## Files

| File | Role |
| --- | --- |
| `src/lib/knowledge/index-outcome.ts` | the failure message and its reader |
| `src/app-layer/jobs/executor-registry.ts` | writes that message on the job |
| `src/app-layer/services/knowledge-index-last-runs.ts` | the queue's record of missing files, grouped |
| `scripts/knowledge-backfill.ts` | `unindexedFiles` in the report, and `--totals` |
| `deploy/vm-apply/remote.sh`, `vm.sh`, `.github/workflows/vm-apply.yml` | the two actions |

## Decisions

- **This changes one decision of 2026-12-10**, "a command, not a scheduled job
  or a VM apply action". That assumed an operator signed in to the VM. Sessions
  hold no login there any more, and a failed parse turned out to need the
  command again, so it needs a way in that the owner approves. It is still not
  scheduled: a document the guard withholds would be parsed and refused every
  night, and each parse takes minutes of a 75-minute window.
- **The command reads the reason, not the VM check.** The check is a shell
  script, and reading BullMQ's Redis keys from it would copy their layout and
  put the Redis password on another command line. The command already holds the
  queue client, and one preflight then shows both the reason and the plan.
- **The write needs a report first.** `backfill_lines` fails when no totals line
  came back. An image older than `--totals` ignores the flag and prints a line
  per workspace, which is withheld, so the action stops there and never reaches
  `--confirm`.
- **An unknown message is `UNNAMED`.** A thrown error's text can carry anything,
  and this log is public.
- **`NONE_ON_RECORD` is stated as a limit.** BullMQ trims the shared failed set
  to the failing job's own `removeOnFail`, as low as 50, so an old failure can
  be gone. A retry then leaves a fresh one.
