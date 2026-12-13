# 2026-12-13 — Agent 365 Step 6a: the MESSAGE trigger, read before written

## Design

Step 6 lets a member's message in Teams or Outlook start an agent run. A
profile version says which triggers may start it (`allowedTriggers`), so the
new path needs a new trigger value. Owner decision (2026-12-13): one value,
`MESSAGE`, for both Teams and Outlook.

The value lands in two halves. This step teaches every reader: `PROFILE_TRIGGERS`
gains `MESSAGE`, so `compileProfileDefinition` compiles a version that holds it,
the Behaviour tab labels it, and the CHECK `AgentProfileVersion_triggers_allowed`
admits it. Nothing can store it yet: the request schema and the editor read
`WRITABLE_PROFILE_TRIGGERS`, the readable list less `MESSAGE`. Step 6b, which
ships the messaging endpoint, moves `MESSAGE` into the writable list.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/agent-profile.ts` | `MESSAGE` in `PROFILE_TRIGGERS`; new `WRITABLE_PROFILE_TRIGGERS` |
| `src/app-layer/schemas/agent-profile.schemas.ts` | request schema takes the writable list |
| `.../agents/[agentId]/tabs/BehaviourEditorSheet.tsx` | the editor offers and sends only writable triggers |
| `prisma/migrations/20261213210000_agent_profile_message_trigger` | widens the CHECK |
| `messages/en.json`, `messages/bg.json` | the trigger's label |

## Decisions

- **Readers one deploy ahead of writers.** `compileProfileDefinition` reads an
  unknown trigger as an unreadable version and runs nothing. If the value were
  writable in the deploy that taught readers, a container still on the build
  before could meet a version it refuses. It also keeps anybody from allowing
  a trigger nothing sends yet.
- **A writable subset, not a flag.** `WRITABLE_PROFILE_TRIGGERS` `satisfies`
  the readable list, so a writable value that no reader knows does not compile.
- **No Work IQ change.** The 5b3 claim rule (`runMayClaimWorkIq`) refuses only
  automation, keys, A2A deliveries, jobs and child runs, so a run started in the
  member's own context with `MESSAGE` already qualifies, which is the owner's
  decision. 6b tests it on the real path.
