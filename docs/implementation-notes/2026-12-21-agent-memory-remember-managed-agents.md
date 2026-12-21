# 2026-12-21 — Agent memory, Step 7: remember on Managed Agents

## Design

A Managed Agents run whose profile version remembers now runs the same
remember pass as a Tool Runner run (`rememberAfterRun`). Two things had to be
decided differently because the session lives at Anthropic.

```
session ends end_turn, nothing latched
  └─ read the session's history once (paged, bounded)      ← before the settle
       └─ rememberConversationFromSession → task, results, final turn
settleSession (delete, or keep)                             ← unchanged
remember pass (shared with the Tool Runner)
  ├─ EXTRACT  ─┐  remember client: POST /v1/messages only,
  └─ DECIDE   ─┘  same workspace + key, the run's model
settlement (a kill or a mismatch during the pass is settled as one)
```

- **Material.** The engine keeps no whole conversation (a reconnected segment
  never saw the turns an earlier attempt drove), so the material is the
  session's own history, read once with the reconnect's bounded reader. The
  pure reader keeps the first `user.message`, each `user.custom_tool_result`
  that is not an error, and the `agent.message` text after the last `user.*`
  event.
- **Where the calls go** (owner decision D-MEM-9). A second client from
  `managedAgentsClientFor({ rememberModel })`, on the run's workspace with its
  key. Its allowlist admits one request: a non-streamed Messages call to the
  run's model with a string `system` and one user message. The run's client
  refuses `/v1/messages`. The Messages API stores nothing.
- **The pass is engine-neutral.** `RememberRuntime` now takes the engine's guard
  source and decision recorder; the Tool Runner lends `TOOL_RUNNER_GUARD_SOURCE`
  and `recordToolRunnerDecision`, Managed Agents its own source and a recorder
  writing provider `anthropic-managed-agents`.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/tool-runner/client.ts` | `rememberModel` on the one constructor; `managedAgentsRememberRequestRefusal`; `messages.create` counted on the tally; the run's refusal reads the run's routes only |
| `src/lib/agentic/tool-runner/remember.ts` | `guardSource` and `recordDecision` on the runtime; `unreadable` on the conversation |
| `src/lib/agentic/tool-runner/execute.ts` | Lends the Tool Runner's source and recorder |
| `src/lib/agentic/managed-agents/remember-material.ts` | The history → conversation reader (pure) |
| `src/lib/agentic/managed-agents/execute.ts` | Reads the history before the settle; runs the pass before settlement; a mismatch on the remember client fails the run |
| `src/lib/agentic/managed-agents/driver.ts` | Builds the remember client factory for a version that remembers |
| `src/lib/agentic/managed-agents/model-decision.ts` | `recordManagedAgentsRememberDecision`, provider `anthropic-managed-agents` |
| `src/lib/agentic/agent-profile.ts` | `RUNS_MEMORY_REMEMBER['managed-agents']`, flipped in its own commit |
| `deploy/vm-check/remote.sh` | The tally's endpoint list gains `messages.create` |
| `docs/agent-memory-design.md`, `docs/sub-processors.md`, `CLAUDE.md` | D-MEM-9, the Step 7 section, the customer-workspace row |

## Decisions

- **A second client, not a wider run client.** Admitting `/v1/messages` on the
  run's client would let any engine path send a Messages call during a run.
  The remember client is built only after a clean end and admits nothing else,
  so the widening is exactly the two calls.
- **The model is pinned in the allowlist.** A remember client refuses another
  model (`MODEL_NOT_THE_RUNS`), so the calls cannot go to a model the version
  was not approved to run on.
- **The history is read before the settle, the calls are made after it.** The
  session must exist to be read; the calls need nothing from it. A kept session
  (decision 4) is read the same way.
- **A mismatch on the remember client fails the run**, as one on the run's
  client does (#5854 finding 4). The call throws before the SDK reads the body,
  so no answer from another workspace is used.
- **Not in the session.** Sending two more user messages into the session
  would keep everything in one place but run under the tenant's instructions,
  could provoke tool calls mid-extraction, and leave only span-derived rows.
- **The release is the engine's `RUNS_MEMORY_REMEMBER` entry**, in a commit of
  its own. Until it is true, admission refuses such a version
  (`PROFILE_MEMORY_REMEMBER_NOT_RUNNABLE`) and the driver builds no remember
  client, so none of the new engine code runs.
