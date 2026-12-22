# 2026-12-22 — An automation rule keeps its credentials sealed, and acts as whoever last decided it

**Commit:** see the pull request for this branch (`claude/sec-automation`).

## Design

Two rules about `AutomationRule`, each with one module that owns it.

**A webhook's address and header values are credentials**
(`automation/webhook-destination.ts`). Many services put the credential in the
address itself, and a custom header is usually one. They are stored together, as
one JSON string, in `webhookDestinationEncrypted`, which is in the Epic B
manifest like the signing key beside it. `actionConfigJson` holds the masked
form (`lib/automation/webhook-mask.ts`): the address's origin and the header
names. The same pure function masks a rule on its way out of the usecase layer
and in the audit extension's diff, so a rule stored in the older shape is masked
in both places before it is ever sealed.

An edit sends the masked form back for whatever it does not change. A masked
address is accepted only if it is the mask of the stored one. A masked header
value is kept only for the same header name and the same origin.

**A rule acts as the person who last decided what it does**
(`automation/acting-person.ts`). `decidedByUserId` is written when an update
changes the trigger, the conditions, the schedule, the action or the action's
settings, and when a rule goes to ENABLED. NULL means the author. The executor
reads the acting person for a created task, a status change and an agent run,
and resolves their membership when the rule fires, as it did for the author.

## Files

| File | Role |
| --- | --- |
| `src/lib/automation/webhook-mask.ts` | New. The masked form; pure |
| `src/app-layer/automation/webhook-destination.ts` | New. What a write stores, and what the executor opens |
| `src/app-layer/automation/webhook-backfill.ts` | New. Seals the rules nobody edits, from `data-lifecycle` |
| `src/app-layer/automation/acting-person.ts` | New. Whom a rule acts as, and what counts as deciding |
| `src/app-layer/automation/AutomationRuleRepository.ts` | Writes both columns |
| `src/app-layer/automation/action-executor.ts` | Reads both; outcomes name the host only |
| `src/lib/prisma.ts` | Records a webhook config masked in the audit diff |

## Decisions

- **Sealing runs in a daily job, not in the migration.** SQL cannot make the
  ciphertext, and the runtime image carries no scripts. The job is idempotent.
  Until it runs, a rule in the older shape fires as before and reads masked.
- **Everybody gets the masked form, administrators included.** Nobody needs the
  stored value back, and one shape has no case to get wrong.
- **A stored header value does not follow a new host.** Changing the host asks
  for the header values again, so a value goes only where it was entered for.
- **Failed deliveries are recorded by host and error code.** The client's own
  message can quote the whole address.
- **`createdByUserId` is not moved.** Authorship is history. A separate nullable
  column keeps it, and every existing rule keeps acting as it did.
- **Turning a rule on counts as deciding.** Whoever switches on a rule somebody
  else wrote decides that it runs. A pause decides nothing.
- **What is compared is the effective setting.** Sealing an older rule, or
  sending the masked form back, is not a change of what the rule does.
- **A module's rule is unchanged.** CRM's rules name their own actor and freeze
  their author by trigger.
- **Copies made earlier stay.** Audit rows are immutable and execution history is
  not rewritten, so credentials entered before this change should be replaced at
  the receiving end.
