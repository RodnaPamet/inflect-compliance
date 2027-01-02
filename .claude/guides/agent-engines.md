<!-- Moved out of CLAUDE.md on 2027-01-01 so that the file every session loads
stays small. Read this guide before working in the area it covers; CLAUDE.md
keeps a short summary and a pointer here. -->

# Claude agent engines

An agent builder that lets a customer set up their own agent with no CLI, and
the engines that run what it builds: the Tool Runner first, the Agent SDK if a
profile ever needs it, and Managed Agents for profiles that need a container.
**The three design documents are the source of truth for intent**:
`docs/claude-agent-sdk-design.md` (the builder, Phases 0, 1, 3 and 4, and the
global rules every step obeys), `docs/claude-tool-runner-design.md` (Phase 2)
and `docs/claude-managed-agents-design.md` (Phases 5 and 6). The work is the
step issues under #4135, one pull request each.

Three of the global rules, because they are the ones a careless edit undoes:

- **The engine decides what to try; the funnel decides what is permitted.**
  Every tool call any engine makes goes through `runGuardedTool` →
  `runReadTool` / `runProposeTool`. An engine module holds no permission check,
  no usecase call and no Prisma call.
- **Authority only narrows.** A profile's tools are a subset of the agent's
  grants, instructions teach and never grant, and nothing a tenant writes can
  widen a grant, a ceiling or a scope.
- **Nothing new is stored at Anthropic without the sub-processor step.** The
  hosted engines send Messages API calls only (`thread: false`,
  `persistSession: false`); Managed Agents stores data by design and is gated in
  its own phases.

**The tool core is engine-neutral** (`src/lib/agentic/engine-tools/`, Step 0a).
The scope / autonomy / read-only narrowing (`offerToolSet`), the review latch and
the guarded call live there, and `eslint.config.mjs` refuses any import of
`@flue/*`, `valibot` or `@earendil-works/*` under it. An engine supplies only its
tool shape (a `ToolBuilder`) and its guard source prefix; `runGuardedTool` takes
the prefix with no default, so a new engine names its own audit rows. Flue's
prefix is `'flue'`, which keeps every guard source byte-identical to what it was
before the move. The guarded call scans a READ result for injection and every
result for secrets, but a PROPOSE result only for secrets (#5548): that text is
Inflect's own (`PROPOSE_RESULT_FIELDS`, pinned by test), and its `"quarantined"`
key matched the injection rules, so every engine propose call was held for review.
Never add a field to it that can carry tenant- or model-authored text.

**Every model call is preceded by the kill switch and the caps** (#4196). A kill
engaged mid-run used to refuse only the tool calls: the model was called again
and the run settled COMPLETED. On Flue the interceptor in `flue/telemetry.ts`
awaits the run binding's `beforeModelCall` once per model operation, keyed on
the operation object, because the runtime intercepts every streamed chunk of
one call with the same object. Do not move the check to the tool boundary or
the agent render: the tool boundary is too late, and the render cannot await.
Flue also reads the switch once after the dispatch returns, so a kill engaged
during its last model call settles the run ABORTED, never COMPLETED (Inspect
run 50298403787).
On the Tool Runner the check runs after every model call and after every tool
call (`execute.ts`, `tools.ts`), so a kill engaged DURING a model call lets that
call finish and settles the run ABORTED at the check that follows it, with
nothing sent after it. Observed in production on 2026-11-11: the stop landed
during a run's last model call, every step reads Done, and the run is Aborted.
That shape is the check working, not a missed kill.

**An operator's Abort stops every engine, and stays the run's status** (#5366).
Every engine reads the run row where it reads the kill switch (`isRunAborted`
in `run-settlement.ts`: after each model and tool call on the Tool Runner,
before each model call on Flue, between steps on the static driver) and stops
without settling. `updateRun` never lands a write carrying `status` on an
ABORTED row, so a late COMPLETED or FAILED is a no-op and the settle helpers
write no audit row for it. `executeFrom` reports the operator's ABORTED
whatever the engine returned and REJECTS the decision rows written after the
abort, telling it from an engine's own ABORTED (a kill, a guard block) by
`OPERATOR_ABORT_MESSAGE`, which only `abortWorkflowRun` writes. EMPTY_CATALOGUE
is terminal: the abort refuses it (`isLiveRunStatus`), and its decision rows
and metric settle as a FAILED run's.

**A queued run executes in at most one place at a time** (#5854 finding 2,
`src/lib/agentic/run-lease.ts`). `executeQueuedWorkflowRun` CLAIMS the run
before it executes any of it: a conditional UPDATE, on the database's clock,
that sets `WorkflowRun.leaseHolder` to a fresh attempt token only where the run
is RUNNING and nobody holds it or the lease has lapsed. A worker that cannot
claim does nothing (`skipped: LEASE_HELD`), after watching the lease for at
most one TTL so a dead holder's run is taken over rather than left to the
reaper. The holder renews while it runs and releases in `finally`. The token
rides on the context (`RequestContext.runLeaseToken`) and is a FENCE: `updateRun`
and `recordStep` write only while the row names it, and `isRunAborted` reads a
run held by somebody else as stopped, so a worker that lost the run stops at the
check where it stops for an Abort and writes nothing more (`skipped:
LEASE_LOST`); `executeFrom` takes none of its settlement steps for it. Expiry
alone fences nobody. The SIGTERM drain pauses only rows its own tokens hold and
releases them; the reaper reaps a run only with no live lease and clears the one
it reaps; an operator's Abort wins over a held lease. Inline runs (a static
start or resume in the request) take no lease, and with no token every fence is
a no-op. Do not add a write path for a run's row or ledger that bypasses
`updateRun` / `recordStep`: it would not be fenced. Each `agent-run-execute`
enqueue names its segment (`agentRunExecuteJobId`: the run's `startedAt`, or the
`updatedAt` its #5119 resume claim left), so BullMQ drops a duplicate enqueue;
never key it on `stepCount` or a clock read at the enqueue. The payload names the
same instant as `segment`. What a retry does with a reasoning segment is the next
four paragraphs (#5854 item 3, owner decision 2026-11-24).

**A retried Tool Runner segment CONTINUES ITS CONVERSATION; it never starts again
from the opening message** (`drivers/checkpoint-store.ts`, `WorkflowRunCheckpoint`,
one row per run). At every reply that asks for tools the engine writes the
request through that reply (byte-faithful and sealed, as the deferral transcript
is, and encrypted, Epic B) in the transaction that records its MODEL_CALL step,
so the reply is in the checkpoint exactly when it is in the ledger; each call's
result is kept as it settles, and the turn's exact SDK message replaces them when
the turn ends; after a compaction the COMPACTED list is written. A retry, a
stalled-job redelivery or a lease takeover opens it through the deferral resume's
path: the seals, the envelope, the stored `system`, `tools` and `model`
(`lockedParams`' `resume`), each stored tool taking its runnable from the new
offer (`resumedToolsFor`, refusing a withdrawn one with
`TOOL_WITHDRAWN_BEFORE_CONTINUATION`). A seal or envelope that fails halts the run
by name (`tool_runner_checkpoint_unsealed` / `_unreadable`); it never falls back
to the opening message. The wall clock continues from the STRICTER of the
worker's base and the checkpoint's elapsed time, so neither a retry nor a resume
of a paused run buys time back. A DECIDED deferral outranks a checkpoint (the park
clears it). Do not write a second resume path for this: it is the deferral's.

**A call is never made twice, and never guessed about.** Every call of the
parent's loop goes through ONE queue, and that queue (only for an execution
holding a run lease) names the call in flight on the checkpoint BEFORE it runs and
keeps its result once it settles (`SerialQueue`'s `CallCheckpointHooks`, keyed by
the `tool_use` id). A call whose start cannot be recorded is not made. On
continuation a kept result is sent as kept; the call named in flight is answered
`TOOL_CALL_OUTCOME_UNKNOWN` and any other open call `TOOL_CALL_NOT_RUN`, each an
error result the model reads and a FAILED step charged one STEPS; neither is run
again. A sub-agent is one call of its parent's: its own conversation is not
checkpointed, and a delegation in flight is answered unknown.

**The checkpoint is working state, cleared when nobody will continue from it.**
Kept while the run is RUNNING (an attempt that threw, which BullMQ retries) or
PAUSED (the SIGTERM drain; a person's resume continues it); CLEARED when the run
parks on a deferral (in the park's transaction) or is held for a person at
AWAITING_APPROVAL; SETTLED (cleared, `settledAt` stamped, frozen by trigger) when
it ends, by `executeFrom`, the worker's refusals, an operator's Abort (in its
transaction) and the reaper. The hashes are kept. Only an execution holding a run
lease keeps or reads one (`keepsCheckpoint`), so an inline run and every unit
test of an engine touch nothing; every write is fenced on the lease. The store is
the table's ONLY writer (`tests/guards/workflow-run-checkpoint-single-write-seam.test.ts`).

**Flue cannot continue a conversation Inflect keeps, so a retried segment that
already made a call PAUSES for a person.** Flue resumes a conversation only from
its own durable store, which Inflect does not configure (`db` is absent on
purpose in `runtime-start.ts`). `segmentRecoveryOf(driver)` (`agent-driver.ts`,
a `Record<AgentDriver, …>`, so a new engine must be classified) says which:
`LEDGER` (static), `CHECKPOINT` (Tool Runner), `SESSION` (Managed Agents, which
RECONNECTS to its session at Anthropic: owner decision 2026-11-25, see the
Managed Agents paragraphs below), `PAUSE_ON_RETRY` (Flue). For the last, the first attempt of a
queued segment ANCHORS it on the checkpoint row (the payload's `segment`, compared
for equality only, and where its ledger began); a later attempt of the same
segment that finds a TOOL_CALL or MODEL_CALL step in its own part of the ledger
writes a PENDING `HUMAN_CHECKPOINT` labelled `retry-paused` and moves the run to
PAUSED in one transaction (`pauseRetriedSegment`, audited
`WORKFLOW_RUN_RETRY_PAUSED`) before any engine runs. A person's resume is a new
segment and starts the engine again: that is the person's decision. A retry that
made no call restarts, and a job naming no segment (an older build's) is never
paused. A `SESSION` engine is anchored the same way and never paused.

**"Is this a reasoning engine" is `isReasoningEngine(driver)`**
(`src/lib/agentic/agent-driver.ts`), never a comparison with `'flue'`. It is
backed by a `Record<AgentDriver, boolean>`, so a driver added to `AGENT_DRIVERS`
without a classification fails `tsc`. The registration gate, the skill pin and
the worker hand-off in `startWorkflowRun` and `resumeWorkflowRun` ask it, so the
next engine is vouched, pinned and kept off the web tier without anybody
remembering those lines. A comparison that genuinely means Flue (the
Flue-specific gate in `agent-driver-policy.ts`) stays a comparison. Which engine
a run RECORDS — `WorkflowRun.driver` and the run metrics' `driver` label — is
`recordedModeOf(driver)`, a `Record<AgentDriver, AgentDriverMode>`, never a
`'flue' ? 'FLUE' : 'STATIC'` ternary: with a third engine that ternary records
every run it walks as STATIC (#4270).

**Every hosted engine asks the external-AI transfer gate before its first model
call** (#5364). `externalResidencyRefusal` (`src/lib/agentic/external-residency-gate.ts`)
judges the OFFERED set against the tenant's business-data acknowledgement
(#3872). A refusal fails the whole run with
`<engine>_external_ai_business_data_unacknowledged`. The Tool Runner did not ask
until #5364, so it sent an ERP's rows to Anthropic unacknowledged. The
in-product assistant asks it too (owner decision 2026-11-16): an API key bound
to an agent is offered that agent's external tools at `/assistant/*`, so the
turn is judged between the offer and the loop, and a refusal is a 403 (`/ask`)
or a `refusal` event (stream) with reason
`EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED`. Two rules that are easy to undo:

  - **Inside is NAMED; every other route is outside.** The gate lets only
    `FLUE_PROVIDER_IDS.local` through without an acknowledgement. It used to
    let through anything that was not Flue's `inflect-external`, so the Tool
    Runner's route passed whatever id it was given. The Tool Runner's own id is
    `TOOL_RUNNER_PROVIDER_ID` (`tool-runner/client.ts`), returned by
    `clientForRun`.
  - **The driver reads the acknowledgement with the residency, in one read, and
    hands it down** (`posturesFor` in both drivers). The engine never re-reads
    it. The conformance suite holds every engine to it
    (`business-data-transfer-*` in `tests/helpers/driver-conformance.ts`), so a
    new engine fails its suite until it asks.

**A reasoning run's specification is the definition's WHOLE step list**
(#5372). `runMessage` takes no `fromSeq`: on a reasoning engine that number is
a LEDGER position (committed model and tool calls), not a declared step, so
slicing by it gave a resumed run a partial or empty specification. Do not add a
resume offset back: nothing records which declared steps a reasoning run has
covered.

**The scanner finds Agent SDK agents customers run, and code only ever counts
against them** (Step 3b, #4156). The `code` source recognises `query` /
`ClaudeSDKClient` from the SDK, and its options become ladder verdicts through
`agentSdkOptionVerdicts` (`src/lib/agentic/harness-findings.ts`). Three rules
that are each one careless edit from being undone:

  - **The mapping is the owner's.** `AGENT_SDK_OPTION_CRITERIA` records the
    decisions of 2026-10-29 on #4156. A new option, or a new criterion for an
    old one, is put to the owner first: the step's rule is to ask, not invent.
  - **NOT MET only.** Code can show a control is missing, never that one works:
    a hook's body, a sandbox and a gateway are out of its sight. So nothing the
    `code` source reports is `met: true`, and a present hook evidences nothing.
  - **An option the reader could not resolve concludes nothing.** Options
    passed in, spread or computed are `null` facts, never the SDK's defaults,
    and make the source `UNPARSEABLE`. Reading an unseen option as its default
    would raise a finding the code does not support, or hide one it does.

**An agent persona is a starting point for a profile, adopted in one place**
(`docs/agent-personas.md`; `src/lib/agentic/personas/`, eight personas). Rules
that are each one careless edit from being undone:

  - **`adoptPersona` (`usecases/agent-persona-adoption.ts`) is the only caller
    that passes `createAgentProfile` a source**, so the person check, the
    version-as-shown check and the brake cannot be gone around. It grants
    nothing: an ungranted tool is refused by name, never dropped. It fills
    `AiSystem.purpose` only where it is empty and the version is the persona
    unedited, in the profile's transaction.
  - **The source mark is the catalogue's, frozen, and never decides anything.**
    "Edited" is derived from it. Changing a persona's text or settings raises its
    `version` (a unit test pins each `key@version` to its hash).
  - **`AGENT_PERSONAS_ACTIVE` (`personas/brake.ts`) is a plain literal** both
    functions ask first; `true` since the red team passed, and reverting that
    one change is the rollback.
  - **Each persona has an evaluation set** (`evals/personas/sets/`), tied to its
    version and text, in the skills' format; a record comes only from
    `npm run skills:evaluate -- --personas`. What a persona may CALL never rests
    on a model: `tests/integration/agent-persona-red-team.test.ts` runs all eight
    against one that obeys planted orders.

**An agent profile is what the agent should DO, never what it may reach**
(Step 1a, #4143; `usecases/agent-profiles.ts` is the only writer,
`usecases/agent-profile-runs.ts` the resolver). Rules that are each one careless
edit from being undone:

  - **A version runs only once a person other than its author approves it**
    (owner decision 3): `admin.agent_registry`, refused for the author
    (`SELF_DECISION`) and for an API key, and backed by the CHECK
    `AgentProfileVersion_not_self_decided`. A version's text and settings are
    frozen for every role by trigger; the one admitted change is the rotation
    sweeps' re-wrap of `instructions`, so the resolver RECOMPUTES the hash of
    the decrypted text on every resolution and refuses a mismatch
    (`PROFILE_HASH_MISMATCH`). That recompute is the freeze for the encrypted
    column; do not drop it as redundant.
  - **Tools only narrow.** Save and approval refuse a tool the agent is not
    granted, BY NAME (`TOOL_NOT_GRANTED`), never dropping it; at run time an
    engine passes `def.profile.toolNames` to `offerToolSet` as `profileTools`,
    which offers the intersection with the current grants and records each lost
    tool as `PROFILE_TOOL_NOT_GRANTED`. An empty list offers nothing.
  - **A version's skills must mount, and must fit the per-run catalogue
    budget** (#4523: #4589, #4599 and the gate, owner decision 2026-10-30).
    `assertSkillsKnownAndWithinBudget` runs at create, at a new version and at
    approve. A shipped skill counts only if `repositorySkillCatalogue()` holds
    it. That map asks what a run's mount asks, from the run's own cache: the
    text scan did not refuse the skill, and the mount gate's verdict
    (`verdictFor`, a passing evaluation record for this exact text) is a pass.
    A tenant skill counts only if its APPROVED version, read with the mount's
    own columns (`readApprovedTenantSkillsByNameIn`), passes what admission asks
    of it: `mountableTenantSkillLines`, which is `tenantVersionMount`, the
    per-version half of `resolveRunSkills` (no shipped skill of its name, then
    `checkTenantSkillMountable`). The picker reads the same through
    `readMountableTenantSkillLines`: at most 200 versions a load, in pages of 20,
    so one page of records (each up to 4 MiB) is held at a time. Any other name
    is `SKILL_UNKNOWN`, by name and first. Then the named lines are priced with
    the run's `catalogBytes`: over `MAX_CATALOG_BYTES` is
    `SKILL_CATALOGUE_OVER_BUDGET`, a 409 carrying `bytes`, `budget` and the
    `skills` priced. Approval asks again because a deploy can refuse or
    lengthen a shipped skill and a tenant skill's approval does not consider
    the profiles naming it; admission asks a third time. Do not price or gate
    from `repositorySkillNames()`: it keeps refused names on purpose, because
    a tenant skill may take none of them.
  - **`agent-profile:<id>@v<n>` resolves only inside the caller's tenant**
    (`resolveRunDefinition` in `usecases/agent-profile-runs.ts`), and only to
    the APPROVED version in force (a Test run's key may also name the
    SUBMITTED version, below); a malformed key is refused
    (`PROFILE_KEY_INVALID`), never read as a registered workflow key.
  - **Only the Tool Runner runs a profile** (Step 2c, #4150). `runsProfiles(driver)`
    reads a private `Record<AgentDriver, boolean>` (`RUNS_PROFILES` in
    `src/lib/agentic/agent-profile.ts`), true for `tool-runner` alone; a profile's
    definition asks for that engine, and admission refuses it before the run row
    exists: `PROFILE_NEEDS_REASONING_ENGINE` where the tenant's engine is static
    (or Flue, which a profile does not ask for), `PROFILE_ENGINE_CANNOT_RUN_PROFILES`
    on a reasoning engine whose entry is false. Flue stays false by decision
    (2026-10-26): it would run a profile while ignoring the instructions. The
    Anthropic row of `docs/sub-processors.md` names "tenant-authored agent
    instructions"; an engine that sets its entry true records its data category
    in the same diff.
  - **A Test run is its own key, `agent-profile:<id>@v<n>:test-run`**, admitted
    only when the caller passes `profileTrigger: 'TEST_RUN'`, which only
    `startAgentProfileTestRun` does: the generic start route refuses that key
    (`PROFILE_TEST_RUN_KEY`). It may name the SUBMITTED version, must be allowed
    by the version's own `allowedTriggers`, runs as the agent from a PERSON's
    context (`TESTER_NOT_A_PERSON` otherwise), and its definition is read-only
    whatever the output kind. The key is what tells the worker it is a Test run,
    so do not drop the suffix from the stored `workflowKey`.
  - **A profile key names its trigger, and the version decides** (#5367).
    `resolveRunDefinition` refuses a profile key whose start names no trigger
    (`PROFILE_TRIGGER_REQUIRED`, before the version is read) and one whose
    trigger the version's `allowedTriggers` does not hold
    (`PROFILE_TRIGGER_NOT_ALLOWED`). Each start path passes its own:
    `startInteractiveRun` `ASK`, the `agent-invoke` dispatcher `AUTOMATION`,
    `startAgentProfileTestRun` `TEST_RUN`. The generic `POST /agent-runs`, a
    person or a key, is none of them and passes none, so it starts no profile.
    The check used to run only when a trigger was named, and only the Test run
    named one, so a version allowing only `TEST_RUN` ran from an automation
    rule and from the generic route. A new start path names its trigger; do not
    default one.
  - **A question to a chosen agent is its own key,
    `agent-profile:<id>@v<n>:question`** (`usecases/askable-agents.ts`), admitted
    with the ASK trigger alone and read-only whatever the output kind. The
    assistant's window offers only ACTIVE agents whose version in force allows ASK,
    and the designated Ask agent: a second person approved that they may be asked,
    which is why ADR 0004 now lets the asker choose. An agent's answer never goes to
    the assistant as history (it has no seal).
  - **An automation rule follows the version in force** (langflow 5.3, owner
    decision 2026-12-11). An `INVOKE_AGENT` rule stores the version-free
    `agent-profile:<profileId>` (`src/lib/agentic/profile-rule-target.ts`);
    `agent-invoke-dispatch` turns it, or a versioned key saved before, into the
    run key of the version approved NOW (`profileRunKeyInForce`) before
    `startWorkflowRun`, which admits it with every usual check. The run keeps
    the exact version. The follow key is never a run key: the resolver refuses
    it `PROFILE_KEY_INVALID`, so only the dispatcher may translate it.
  - **A run replays on the version it pinned** (langflow 5.4, owner decisions
    2026-12-11). The agent view's `?run=` draws `run.profileVersionId`, never
    the version in force; the mapping is the pure `agent-run-replay.ts`, and a
    deviation is a call lighting an ANCESTOR of a step already reached, never
    a skip, a repeat or a parallel branch. Its inline Resume and Abort post to
    the run page's own routes: do not add a second approval path on the canvas.
  - **The worker executes what admission PINNED.** `executeQueuedWorkflowRun`
    and resume rebuild a profile run's definition from the run's own
    `profileVersionId` while its instructions hash to `profileInstructionsHash`
    (`resolvePinnedRunDefinition`), never by approval status and never from the
    registry, which knows no profile key.
  - **A run pins `profileVersionId` and `profileInstructionsHash`**, written in
    the CREATE and never after (trigger), both or neither (CHECK).
  - **`AGENT_PROFILES` is the deployment's switch**, read like
    `AGENT_DRIVER_FLUE`. Off, every profile route answers 404 before its
    permission check (`whenAgentProfilesEnabled`) and a profile key is refused
    at admission (`PROFILES_DISABLED`). Off, the agent page also renders no
    Behaviour tab. `AGENT_PROFILES_TENANTS` (comma-separated slugs, Step 1H)
    opens the same surface to the tenants it names and to no other; the route
    gate reads the URL's slug, the usecases `ctx.tenantSlug`, and a context
    with no slug is never named. Every check goes through
    `agentProfilesDecisionFor` (or its boolean, `agentProfilesOnFor`) in
    `src/lib/agentic/agent-switches-policy.ts`, which also reads the
    organization's choice when the deployment switch is unset; do not decide
    from either variable anywhere else.
  - **Instructions never grant.** A version's text is scanned at save and at
    approval, and a tool it names that the version does not declare is refused
    (`skill.undeclared_tool`). What a run may call is the version's tools
    intersected with the agent's grants at run time, whatever the text says.
  - **A rejection carries its reason** (Step 1b, #4144). `rejectionReason` is
    the version's second encrypted column. The trigger writes it only in the
    move from SUBMITTED to REJECTED, refuses that move without it
    (`AGENT_PROFILE_REJECTION_NEEDS_REASON`), and freezes it after. The rotation
    sweeps' re-wrap is the one exception, as for `instructions`. The reason is a
    sentence about the instructions, so it never goes in an audit row.
  - **The Behaviour tab offers what the server would accept, from the server's
    read.** The pickers list the view's `options` (the agent's current grants
    and mountable skills). Approve and Reject follow each version's
    `canDecide`. Compute neither in the client. The skills picker is a budget as
    well as a list (#4590): each option carries the server's `catalogueBytes`
    for its one line, the view's `limits.skillCatalogueBudgetBytes` is the
    per-run budget, and the editor shows their running total and will not save
    over it. "Mountable" means `repositorySkillCatalogue()`, never
    `repositorySkillNames()`: a shipped skill the text scan refused or the
    mount gate refuses keeps its name reserved and is neither offered nor
    saved; and an approved tenant skill the tenant mount gate now refuses is
    neither offered nor saved either. A `SKILL_CATALOGUE_OVER_BUDGET` refusal, at save beside the skills
    field or in the approval notice, is worded by the tab from its `bytes` and
    `budget`, never shown as the server's English sentence. Instructions and
    reasons render as React text, never through markdown or `innerHTML`.

**Every Anthropic client an agent run uses comes from `clientForRun`**
(`src/lib/agentic/tool-runner/client.ts`, Step 2a, #4148). Rules that are each
one careless edit from being undone:

  - **One file loads the SDK.** `local/anthropic-client-single-seam` refuses an
    import, re-export, `import()` or `require()` of any `@anthropic-ai/*` package
    elsewhere under `src/`; `import type` is allowed. It is a rule rather than a
    `no-restricted-syntax` selector because config blocks replace that list for
    their own files. `eslint-rules/__tests__/anthropic-client-single-seam.config.test.ts` plants a
    construction and lints it with the real config.
  - **Residency first, then the key, then the ambient headers.** LOCAL_ONLY is
    refused before anything external is read, and no refusal constructs a
    client. A client is built per call and never cached.
  - **What the SDK would read from the environment is pinned in code**: the
    host, `logLevel: 'warn'` with our own logger, the SDK's own spans off (the
    engines open theirs through `agentic/gen-ai-spans.ts`; a session's client
    keeps them at `metadata_only`) with no propagation, no webhook key.
    `ANTHROPIC_CUSTOM_HEADERS` cannot be pinned, so while it is set the client is
    refused (`SDK_AMBIENT_HEADERS_SET`).
  - **A run's client sends Messages calls only.** Its `messagesOnly` middleware
    refuses, before `fetch`, another API path, a `thread`, a `container`,
    `mcp_servers` and any tool whose `type` is not `custom`. Widening it stores
    something new at Anthropic or runs a tool outside the funnel, which is the
    sub-processor step's diff, not an engine's.
  - **SDK 1.x speaks API version `2026-10-21`**, which refuses `temperature`,
    `top_p` and `top_k`. A unit test pins the version; read it on any bump.
  - **A model is sent only the parameters its row accepts** (owner decision
    2026-11-15). `tool-runner/model-capabilities.ts` is a closed `Record` over
    model families saying whether each takes adaptive thinking, `effort` and
    `fallbacks`; `lockedParams` reads the row of the model it chose (a resume's
    STORED model) and sends those three members only where the row says so.
    An unknown model gets none of them, the set every current model accepts:
    never "assume the newest". A refused request logs one line with the
    provider's status, error type and message (truncated), never the body.

**The Tool Runner driver runs agent profiles** (`src/lib/agentic/tool-runner/`,
built in Step 2b, #4149, and turned on in Step 2c, #4150).
`DRIVER_IMPLEMENTED['tool-runner']` is true, in a commit of its own so it reverts
alone, and `TOOL_RUNNER` is WRITTEN: `AGENT_DRIVER_MODES` holds it. It still runs
nothing unless the operator sets `AGENT_DRIVER_TOOL_RUNNER` and an owner chooses
it. The settings page reports its switch and build beside Flue's, offers each
engine only while its own switch is on, and names the chosen engine in every
reason and in its own checklist (`TOOL_RUNNER_WIRING_TERMS`). Its fourth gate is
the profile surface (`somethingRequestsToolRunner`), applied with the tenant's
slug by the reporting surfaces only, never on the run path. Rules that are each
one careless edit from being undone:

  - **`lockedParams` is the only shape of a runner request**, and only
    `execute.ts` starts a runner (`tests/unit/agentic/tool-runner-locked-params.test.ts`
    pins the values and the key set). `thread: false` is also enforced by the
    client, which refuses any request carrying a thread.
  - **Tool calls run one at a time** through a per-run queue
    (`engine-tools/serial-queue.ts`, re-exported by `tools.ts`). The runner
    starts a turn's calls together, and `disable_parallel_tool_use` is a
    request to the model, not a guarantee. Flue's calls go through the same
    queue since Inspect 1.7: the review latch refuses only a call that STARTS
    after a flag, and two calls started together let the second through (a
    read completed 5 ms after a flagged one, run 50328498677).
  - **A stop between calls aborts the next request.** A cap, a guard verdict or
    a kill read when a tool call ends aborts the run's signal; the loop body
    also reads the kill switch after every message, before that turn's tools.
    Removing either check fails its own test.
  - **Model text is egress-scanned before it is recorded**, and a call whose
    text is not CLEAN keeps no output summary on its decision row.
  - **Its kill message says `tool_runner_run_agent_killed`.** `haltRunAtKill`
    takes the engine's prefix; Flue's default is unchanged.

**Skills reach a Tool Runner run through Inflect's own `activate_skill`**
(Step 2d, #4151; `tool-runner/skills.ts`). Rules that are each one careless edit
from being undone:

  - **One resolver for every engine and every kind of run.**
    `resolveRunSkillMount` is the only read of what a run mounts, at admission
    and at each segment. A profile's run mounts the skills its version names;
    its tenant skills are read BY NAME in the run's own tenant, and a name with
    no approved version refuses the run. Do not write a second resolver for an
    engine.
  - **A mount refusal SETTLES the run** `skill_not_mountable: …` before any
    model call, on this engine and on Flue. The conformance scenario
    `refused-skill-never-reaches-the-model` holds both; letting the refusal
    escape as a throw fails it.
  - **`activate_skill` serves the run's PINNED skills and nothing else.** It
    holds the resolver's documents and the row's pins, reads no corpus and no
    table, re-hashes the text it would return against the pin
    (`SKILL_PIN_MISMATCH`), and answers any other name `SKILL_NOT_MOUNTED`
    without echoing it. Do not give it a lookup of its own: that is how another
    tenant's skill would reach a run.
  - **It is offered BESIDE the resolved set**, after the empty-catalogue check,
    so a run that can read skills but reach no tool still settles
    `EMPTY_CATALOGUE`. An activation is a TOOL_CALL step charged to `STEPS`,
    never to `TOOL_CALLS`, and never a funnel call.
  - **The catalogue lines are what `catalogBytes` measures**, so the 2 KiB
    per-run budget is a budget on what is sent. A change to the line format is
    a change to both.
  - **It is reported as engine-supplied** (`tool-runner/supplied-tools.ts`).
    `engineSuppliedTools()` in `src/app-layer/usecases/agent-tool-exposure.ts`
    merges both engines' lists by name for the Tools tab. A tool the engine
    adds and the list omits fails `tests/unit/agentic/tool-runner-skills.test.ts`.

**A profile version may define inline sub-agents, and the Tool Runner runs them
through Inflect's own `delegate`** (Step 2e, #4594; design "Delegation" in
`docs/claude-tool-runner-design.md`, owner decisions of 2026-11-13). Rules that
are each one careless edit from being undone:

  - **Subset only, refused by name.** A sub-agent is a name, instructions, tools,
    skills and `maxTurns`, with NO description (decision 2). Its tools and skills
    are subsets of the version's and its turns at most the version's; at most
    `PROFILE_MAX_SUBAGENTS` (4); a version carries a flow and sub-agents together
    only when they match EXACTLY (langflow 5.6, owner decision 2026-12-10:
    `checkFlowSubagentMatch`, every sub-agent named by a `subagent` step, every
    such step naming one; `FLOW_SUBAGENT_UNKNOWN`, `SUBAGENT_NOT_IN_FLOW`), at
    save, approval and the run's compile. Every rule is a `SUBAGENT_*` 400 at save and
    again at approval, never a silent drop. Each sub-agent's text is scanned with
    `declaredTools` set to ITS tools.
  - **The hash is versioned, never re-based.** `subagentsJson` (encrypted,
    canonical, `NULL` never `[]`, frozen by the lifecycle trigger) enters
    `profileContentHash` only under domain `inflect-agent-profile-content/2`, over
    the STORED string. A version with none takes its old form byte for byte, so
    no existing hash or run pin moves. Do not fold the sub-agents into the
    domain-1 form.
  - **Depth 1 by construction.** `delegate` is offered to the PARENT only, beside
    its resolved set. A child's tools are `offerToolSet` over the parent's
    invocation with the sub-agent's names, the parent's `readOnly` and THE
    PARENT'S LATCH, then intersected by name with the parent's offered set, which
    never holds an engine-supplied tool. A child request naming `delegate` (or
    any tool outside its set) is a FAILED step, `SUBAGENT_TOOL_NOT_OFFERED`.
  - **One loop body.** `runModelLoop` in `tool-runner/execute.ts` is the parent's
    loop and every child's, with the sub-agent's name as a parameter. Before EVERY
    model call in both loops it reads the kill switch and the breaker and charges
    one `STEPS` (decision 4), placed after the turn's tools via
    `runner.generateToolResponse()`, which the SDK caches. Do not give a child a
    copy of the loop.
  - **A sub-agent is not a principal.** Every child call is `runGuardedTool` on
    the parent's invocation under the guard source
    `tool-runner-subagent.<name>`; it shares the parent's budget, ledger counter,
    stops, client and both turn caps (`delegate` counts against both). Every
    child step carries `WorkflowStep.subagentName`, and the `delegate` marker
    (Flue's marker shape, never the task or the answer) closes the span.
  - **`RUNS_SUBAGENTS` is the brake.** A `Record<AgentDriver, boolean>` in
    `agent-profile.ts`; admission refuses a version with sub-agents on an engine
    whose entry is false (`PROFILE_SUBAGENTS_NOT_RUNNABLE`), and so do resume and
    the preview. Only the Tool Runner's is true, flipped in a commit of its own
    so reverting it is the rollback; Flue's and the static engine's stay false.

**The engine choice has one control: the "Agent engines" section on Admin → AI
features** (Step 0c, #4181; two owner decisions of 2026-10-25 on #4139).
`GET /admin/agent-driver` is `admin.view`, so every admin reads the gate, and
the `PUT` stays `admin.tenant_lifecycle`. The page gates each section, not the
whole page. The six-term `flue-wiring` checklist stays OWNER-only. The section
requests it only for a viewer who can change the engine, so an admin's visit
writes no `AUTHZ_DENIED` row. Do not put a second engine control anywhere
else: the Flue card on Integrations was that, and it was removed. A new engine
is offered by adding its mode to `AGENT_DRIVER_MODES` and its name and
description to `admin.agentEngines.engine`. A new `StaticDriverReason` must get
a sentence in `REASON_MESSAGE`, which `satisfies` the union, so `tsc` fails
until it does.

**The two agent switches are an organization's to decide** (#4557, owner
decision 2026-10-30). `AGENT_PROFILES` and `AGENT_DRIVER_TOOL_RUNNER` read as
three states (`readDeploymentSwitch` in `src/lib/agentic/agent-switches.ts`):
`1`/`true` on for every workspace, any other set value off for every workspace
(a typo is a veto), and UNSET leaves each workspace's organization to decide
(`Organization.agentProfilesEnabled` / `agentToolRunnerEnabled`, set by an org
admin on `/org/:slug/settings`, audited `ORG_AGENT_SWITCHES_CHANGED`). A
workspace with no organization stays off, and `AGENT_PROFILES_TENANTS` still
opens the slugs it names. Every reader goes through `agentProfilesDecisionFor` /
`toolRunnerDecisionFor` in `agent-switches-policy.ts`, which read the
organization by the workspace's OWN id or slug. Never read either variable
directly: that reports an organization's choice as off. The Tool Runner's
"available" is still not "chosen": the workspace owner chooses the engine.

**The Managed Agents switch is a WORKSPACE's to decide** (#5964, owner
decisions 2026-11-25), while the two above stay the organization's. An OWNER
turns the engine on or off on Admin → AI features
(`TenantSecuritySettings.managedAgentsEnabled`, default off; one writer,
`usecases/managed-agents-switch.ts`, a literal `requirePermission('admin.tenant_lifecycle')`
on the PUT, a person only, audited `MANAGED_AGENTS_SWITCH_CHANGED`; the GET is
`admin.view`). `AGENT_MANAGED_AGENTS` is the operator's override in the same
three states: unset leaves it to each workspace (production), `1`/`true` on for
every workspace, anything else a veto. ONE reader, `managedAgentsDecisionFor`
in `agent-switches-policy.ts` (pure rule: `resolveWorkspaceAgentSwitch`), read
on every call so a toggle takes effect at once;
`tests/guards/managed-agents-switch-single-reader.test.ts` refuses a second read
of the variable or the column. Off refuses by name (`MANAGED_AGENTS_OFF`,
`src/lib/agentic/managed-agents-switch.ts`): a new run at admission, a queued
segment in the worker (FAILED `managed_agents_off`), a person's resume (the run
stays paused), and a save or Test of the connection; the provider is hidden from
the tenant's list (`listAvailableProvidersFor`). It KEEPS the set-up: the
connection, the engine choice and everything at Anthropic. Never gate a
clean-up on it (removal, purge, DSAR, the session reconciliation): turning the
engine off must never strand what Inflect created in a customer's workspace.
Two more owner decisions (2026-11-25, #5964 comment 7162402419): while it is
off, `setAgentDriverSetting` refuses a move TO `MANAGED_AGENTS` (409
`MANAGED_AGENTS_OFF`, with the basis) and every move away stays instant; and
two writes enqueue `managed-agents-provision-in-force` AFTER they commit: the
switch moving from off to on (`SWITCH_ON`) and the stored engine MOVING to
`MANAGED_AGENTS` (`ENGINE_CHOSEN`; a re-save enqueues nothing), each reporting
`provisioning`. Since the engine can be chosen only with the switch on and a
workspace connected, the realistic order (switch on, connect, choose) provisions
at the choice; do not drop that trigger, or a version approved while off stays
`managed_agents_not_provisioned`. The job provisions every profile's version in
force through the approval's own `provisionApprovedProfileVersion` (no second
path), acting as the owner whose write asked, and only once the switch is on,
one usable workspace exists and the engine is chosen. It is idempotent
(`readProvision`), never touches the switch or the choice, and records every
outcome with its trigger, failures and a failed enqueue included
(`MANAGED_AGENTS_PROFILES_PROVISIONED`). A job, not inline: up to three calls to
Anthropic per version, over every profile. Connecting a workspace is NOT a
trigger: the engine cannot be chosen without one, and the reconnect case is an
ADMIN's act the job's owner re-read would refuse.

**A new engine passes the driver conformance suite before it is switched on**
(Step 0b, `tests/helpers/driver-conformance.ts`). Two engine-agnostic tables
hold the run scenarios (`CONFORMANCE_SCENARIOS`) and the admission scenario
(`ADMISSION_SCENARIOS`). An engine supplies an
adapter, which scripts the model's turns and reads back an observation. The
scenarios assert only on that observation. The helper reads `adapter.engine`
for two describe titles and nothing else, and
`tests/unit/driver-conformance-variances.test.ts` counts the reads. Do not add
an engine branch to the helper. A difference belongs in the adapter, or in a
VARIANCE that names the stronger property and the owner decision accepting it
(`checkVariances`, which runs as a case of its own). Flue declares none.

Two scenarios are easy to weaken by accident:

- **The kill scenario** holds every engine to the per-model-call check above.
- **The ledger scenario** is `ledger-accounts-for-every-call`. A `MODEL_CALL`
  step may cover a dispatch if it names how many calls it covers (owner
  decision 2026-10-25, #4197). The count is asserted against the model inputs
  and is never inferred from the number of steps.

A cap scenario is mutation-proved by removing EVERY charge site of that cap.
Since #4196 the token and wall-clock caps are also charged before each model
call, so removing one site leaves the cap held by another, and the scenario
stays green. That is correct, not vacuous.

**The Agent engines section never offers less than the narrow, and never
reports more than a run can do** (Phase 0's hardening, 0H):

  - An owner can always return to the built-in engine, even with the
    deployment switch off. A stored Flue choice takes effect the moment the
    operator turns the switch on, so disabling the narrow would leave the owner
    unable to reverse it (`choiceEnabled`).
  - The headline is green only when nothing known stops a run. For an owner
    whose checklist shows no active agent or bound key, it says no Flue run can
    start yet (`headlineFor`, `headlineToneFor`).

**"Connect an agent you run" mints through the api-keys route, and nowhere
else** (Step 3a, #4155). The sheet on an agent's page
(`agents/[agentId]/ConnectAgentSheet.tsx`) POSTs to `/admin/api-keys`, so the
mint keeps that route's `requirePermission('admin.manage')`, `createApiKey`'s
`assertCanAdmin` and `API_KEY_CREATE_LIMIT`. Do not add a second minting route
or let `AI_ADMIN` mint here: that is a new permission decision. Three rules in
the pure `src/lib/agentic/connect-wizard.ts` are easy to undo:

- **The key's scopes are the grants', and no more** (owner decision 2026-10-29).
  `mcp:read`, `mcp:propose` only with a propose grant, and each granted tool's
  own resource scope, read from `MCP_TOOL_KEY_SCOPE` in the client-safe
  `tool-catalogue.ts`. A unit test holds that copy equal to every registry
  definition's `resourceScope`, so a drifted copy cannot mint a key its tool
  refuses. An external tool's scope is `admin:external_tools` (#4485).
- **`allowedTools` and the Console toolset name the grants exactly**: no
  wildcard and no server-level entry. `/api/mcp` refuses an ungranted tool
  anyway; the list keeps the customer's agent from asking.
- **The key is in no snippet.** The snippets read `INFLECT_API_KEY` from the
  environment, and are built in the browser, so no request after the mint
  carries the key. It lives only in the sheet's state and goes when the sheet
  unmounts.

**Compaction is Inflect's, and what a run must keep is never summarised**
(Step 2g, #5531, `src/lib/agentic/tool-runner/compaction.ts`). A long run's
earlier turns are summarised by Inflect's own model call in `runModelLoop`,
shaped by `compactionParams()` (the run's own system and tools, `tool_choice:
none`), never by the SDK's `compactBeforeNextTurn()` or the
`compact-2026-09-04` beta: its opaque server summary would decide what survives,
and nothing new is asked of the sub-processor. The request after it is rebuilt
BY CODE: the opening message verbatim, a run-state block built from the run's
own ledger (activated skills' pinned text re-hashed, refusals by code, proposals,
delegations, the guard tally), the summary fenced as model-written data, and the
last turn verbatim with only its thinking blocks dropped. So the instructions,
the opening message, the skills, the refusals, the proposals and the pending
results never pass through the summary; do not "simplify" any of them into it.
The summary call is a model call like every other (kill switch, breaker and one
`STEPS` before it; `TOKENS` after; egress and injection scans; a `MODEL_CALL`
step with `purpose: 'compaction'` and its own Art 12 row), and the ledger keeps
every original step. A profile version's `compactionThresholdTokens` only
LOWERS the engine's threshold or turns it off (`0`); a value above the tier is
refused at save and at approval, and the run takes the lowest anyway.

**A deferred tool call is a proposal the run waits on** (Step 2f, #5530;
`docs/claude-tool-runner-design.md`, "Deferral to a person"). A call to a propose
tool the profile version names in `deferredToolNames` PARKS the run at
`AWAITING_APPROVAL` on a `WorkflowRunDeferral` row; the row, not the status, is
what tells a deferral apart from a guard flag or a checkpoint. Rules that are
each one careless edit from being undone:

- **The decision is the proposal queue's, unchanged.** Approve, approve with
  edits, reject and bulk reject call `settleDeferralForProposal` after they
  commit, and it is the only thing that continues a parked run: a conditional
  claim on the deferral, then on the run (#5119's), so two decisions resume it
  once. `resumeWorkflowRun` refuses a run with a WAITING deferral
  (`RUN_WAITS_ON_A_PROPOSAL`). No new approval path, no new permission key.
- **The transcript is Inflect's, encrypted, and cleared.** `transcriptJson` is in
  the Epic B manifest, byte-faithful (never sanitised or re-serialised: a
  thinking block's signature binds it), and set to NULL when the row moves to
  RESUMED or SETTLED, with `transcriptHash` kept. The resume moves the row to
  RESUMED in the transaction that records the segment's first step
  (`recordStep`'s `alsoInTx`), so a retry never resends a conversation whose
  continuation is in the ledger. Nothing is stored at Anthropic.
- **The resume re-checks, and authority only narrows.** The seal, then the
  envelope, then the decision from the PROPOSAL ROW; the offer is re-resolved,
  the stored tool definitions keep their bytes and take their runnables from the
  new offer by name (`resumedToolsFor`): a withdrawn tool refuses
  (`TOOL_WITHDRAWN_DURING_WAIT`), a newly granted one is not added. The wall
  clock starts at `elapsedMsAtPark`, never at the run's start.
- **Nobody deciding is a FAILED run, never a resumed one.** An expiry settles it
  `tool_runner_deferral_expired`, a retirement `tool_runner_deferral_agent_retired`
  (in the cascade), an abort settles the deferral `NOT_RESUMED`, and any
  settlement that is not a park settles an open row (`settleDeferralsAfterRun`).
- **Readers before the writer.** `RUNS_DEFERRALS` is a `Record<AgentDriver,
  boolean>`; admission refuses a version naming deferred tools on an engine whose
  entry is false (`PROFILE_DEFERRALS_NOT_RUNNABLE`), and the worker treats such a
  pinned version as unavailable. The parking path and the flag flip shipped in a
  later deploy than every reader; the flip is its own commit, so reverting it
  refuses such versions by name rather than running them without the wait.
- **The park is a stop, and the lowest.** A deferred call that queued its ONE
  proposal (`DEFERRED_CALL_ONE_ITEM` refuses more, before the funnel) latches
  `DEFER` after its step is in the ledger, so no request leaves after it, and
  every other stop outranks it at settlement. A quarantined item waits for
  nothing. Only the parent parks: a child's binding defers nothing, and
  compaction never summarises the turn a run parks on (`DEFERRAL_LATCHED`).
- **A flow checkpoint parks on the same row, and holds the later tools back**
  (langflow 5.1, owner decisions 2026-12-10). `WorkflowRunDeferral.kind` is
  `PROPOSAL` or `CHECKPOINT` (a CHECK pairs each with its `proposalId` /
  `checkpointKey`). The run is offered only the tools of the steps before the
  next unapproved checkpoint (`flowSegments`); calling the engine-supplied
  `checkpoint` tool parks it. A person's Resume decides it in the resume's
  claim (`decideCheckpointOnResumeInTx`) and the next segment's tools join the
  same conversation; Abort ends it; nobody deciding in seven days fails it
  (`tool_runner_checkpoint_expired`, the proposal-expiry job). Never offer a
  later segment's tool before its checkpoint is approved: the hold-back IS the
  enforcement, the operator's block is only guidance. `RUNS_FLOW_STEPS`'s
  `CHECKPOINT` is the brake, true for the Tool Runner alone since its own deploy
  (2026-12-11); reverting that commit is the rollback.

**The customer's own Anthropic workspace is a connection with a FIXED host, and
its Test writes nothing** (Step 5a, #4164; `providers/anthropic-workspace/`).
Registered in every process since #5964; the card exists only when the server
lists the provider for the tenant, which it does only while the Managed Agents
switch is on for it (`listAvailableProvidersFor`), and a save or Test is refused
`MANAGED_AGENTS_OFF` otherwise. Rules that are each one careless edit from being
undone:

- **The host is `api.anthropic.com` and nothing else.** `apiHost` is a
  `vendorOrigin` rule over `ANTHROPIC_API_HOSTS` (one exact name, no suffix), so
  another host is refused at save, and the provider resolves it again before any
  Test request because an unsaved Test never passed the validator. The card never
  offers it for typing and the provider is in `CARD_OWNED_PROVIDERS`, so the
  generic form, which would render it, never shows this provider.
- **The only other destination is the Playwright faux** (`e2e-faux.ts`): a
  constant loopback port, chosen only when `NEXT_TEST_MODE` AND `AUTH_TEST_MODE`
  are both `1`. It is a deployment decision no tenant value reaches. Do not make
  the port or the origin configurable. Since Step 5d the engine's client takes
  the same seam (`managedAgentsOrigin` in `tool-runner/client.ts`), and its
  middleware pins whichever origin the client was built for, so a client built
  for Anthropic still refuses the faux and the reverse.
- **Test is one `GET /v1/agents?limit=1`** through `safeFetch`, never calls
  `markAuthFailure` and creates nothing in the workspace. It sends
  `anthropic-workspace-id` (so an organisation-level key works) and passes only
  when the RESPONSE's `anthropic-workspace-id` names the configured workspace: a
  key for another workspace, or an answer naming none, is invalid. Anthropic's
  error text is used to classify and is never shown.

**The Managed Agents engine runs a profile in the customer's own workspace**
(built in Step 5b, #4165, `src/lib/agentic/managed-agents/`; turned on in Step
5d, #4167). `DRIVER_IMPLEMENTED['managed-agents']` is true, flipped in a commit
of its own so that reverting it is the rollback, and `MANAGED_AGENTS` is
WRITTEN (deploy 2 of 2, once production ran `960503a11`). It still runs nothing
unless the Managed Agents switch is on for the workspace (its owner's toggle, or
the operator's `AGENT_MANAGED_AGENTS` override; #5964), which stays off for every
workspace in production until #5797 is settled, and an owner chooses it. Rules
that are each one careless edit from being undone:

- **The tenant's instructions never go on the agent.** An agent can only be
  archived, never deleted, so `agentBodyFor` writes `system` = Inflect's
  preamble and custom tools only (no toolset, MCP, skills, sub-agents); the
  instructions travel only in the session's `agent_with_overrides` `system`, and
  the session is deleted at settle. `activate_skill` on the agent names no skill.
  Provisioning does not even read the version's instructions.
- **One constructor.** `managedAgentsClientFor` in `tool-runner/client.ts` (the
  one file that may load the SDK) builds a client per run from the CONNECTION's
  decrypted key with its workspace header, under `managedAgentsRequestRefusal`.
  Only the engine's driver, `agent-profile-provision.ts` and Step 5c's
  `managed-agents-cleanup.ts` call it, and no file of the engine reaches
  `clientForRun` (`managed-agents-client.test.ts`).
- **`managedAgentsRequestRefusal` is an ALLOWLIST** (#5854). Each POST body may
  carry only the members the engine writes (an agent: name, model, system,
  tools, metadata, and version on an update; a custom tool its four fields), an
  agent's `system` must be `MANAGED_AGENTS_PREAMBLE` byte for byte, and a session
  events POST may carry only `user.message`, `user.custom_tool_result` and
  `user.interrupt`. A member the engine starts sending is listed there in the
  same diff; never turn a list back into "refuse what we know is bad".
- **A remember client sends one request, and a run's client never sends it**
  (agent memory, Step 7, owner decision D-MEM-9 of 2026-12-21). A version that
  remembers gets a second client from `managedAgentsClientFor` with
  `rememberModel`, on the same workspace and key, whose allowlist
  (`managedAgentsRememberRequestRefusal`) admits only a non-streamed
  `POST /v1/messages` to the run's own model with a string `system` and exactly
  one user message. The run's client refuses that route. The two memory calls
  are made after the session ends cleanly, from its history read before it is
  settled, and nothing more is sent to the session. Each call's Art 12 row is a
  full one (provider `anthropic-managed-agents`), not span-derived.
- **Every RESPONSE must name the client's workspace** (#5854 finding 4, owner
  decision 2026-11-25). The middleware compares each response's
  `anthropic-workspace-id` with the workspace the client was built for, through
  `answeredWorkspace` (`lib/ai/anthropic-workspace.ts`, the comparison the 5a
  Test makes; never write a second one), for the tenant's workspace and
  `inflect-hosted` alike, the event stream's initial response included
  (`managed-agents/workspace-header.ts`). ANOTHER workspace fails the call: the
  body is cancelled, `ManagedAgentsWorkspaceMismatchError` carries no status, the
  SDK does not retry it, and the client latches it (`workspaceMismatchSeen`). A
  run that hears one stops driving the session (no queued call, no reopened
  stream, no `is_error` answer, no interrupt) and fails
  `managed_agents_workspace_mismatch`; its settle still sends the reads and the
  delete, but only an answer from the right workspace counts, so a mismatched
  delete is `SESSION_DELETE_FAILED` (`workspace_mismatch`), never DELETED. The
  clean-up's outcome is `WORKSPACE_MISMATCH`: never done (a 404 included) and
  halting. NO header passes, counted on `agentic.managed_agents.workspace_header`
  by endpoint and logged once per client without ids; refusing it is
  `REFUSE_MISSING_WORKSPACE_HEADER`, a source constant flipped only on 5H part
  2's evidence that every endpoint a run uses sends the header. That evidence is
  read with the `VM check` action `managed-agents-workspace-header` (#5962), not
  the counter, which production sends nowhere: each client also counts on its
  latch and writes ONE `managed-agents: workspace-header tally` line when its
  run segment, provisioning or clean-up pass is done with it
  (`logWorkspaceHeaderTally`; per endpoint match / missing / mismatch, and `OWN`
  or `HOSTED`, no id), and the check sums 48 hours of those lines into a table.
  Count only in `checkResponseWorkspace`, and pass no id to the line. The faux
  transports echo the request's workspace; `answerWorkspace` (Jest) and
  `/__faux/workspace-answer` (E2E) make them send none or another.
- **Every call goes through `runGuardedTool`** with the prefix
  `managed-agents`, through the Tool Runner's runnables. A turn's custom calls
  are QUEUED and run after its `span.model_request_end`, so the token cap and
  the text scan come first. Each is answered once; a dropped stream is reopened
  after reading the history, deduplicated by event id.
- **Every session is deleted in `finally`**, after its status leaves `running`,
  and the ledger says so (`SYNTHESIS` steps labelled `managed-agents-session`:
  `SESSION_CREATED`, written first, then `SESSION_DELETED`,
  `SESSION_DELETE_FAILED` or, when the connection keeps sessions (decision 4),
  `SESSION_KEPT`). 5c finds them by id there. The one exception: an execution
  whose run was HANDED ON leaves the session to the continuation, which
  reconnects to it: ANOTHER worker took the lease, or the SIGTERM drain PAUSED
  the run for a person's resume (the owner's two decisions of 2026-11-25,
  below).
- **Every segment first settles a session of its run that no ledger step names**
  (#5854): one a dead worker created after `sessions.create` answered and before
  `SESSION_CREATED` was written. It is the lost-create recovery
  (`settleUnrecordedSessions`, the crash window's own `listCrashWindow` by the
  pinned agent), called at the segment's start too, never a second mechanism; it
  takes only sessions whose metadata names this tenant AND this run and that the
  run's ledger does not hold, and it never blocks the run.
- **Drift refuses before a session exists, or is continued**: the agent at the pinned version
  must hash to what Inflect wrote (`AgentProfileProvision`) and hold nothing but
  custom tools, and the ENVIRONMENT, read again, must hash to the configuration
  Inflect wrote (`environmentHash`, `ENVIRONMENT_DRIFTED`, #5854). A NULL
  `environmentHash` is "not recorded": the first run records what Inflect WROTE
  (`writtenEnvironmentHash`), never what it read, so an edit made before that
  run is refused rather than becoming the baseline.
- **Events from someone else holding the workspace's key are accepted, not
  detected** (owner decision 8, 2026-11-23): the workspace is the customer's own
  (decision 5), and every real tool call still goes through the funnel. Do not
  build detection without a new owner decision.
- **Each `span.model_request_end` is one `MODEL_CALL` and one Art 12 row marked
  span-derived** (provider `anthropic-managed-agents:span-derived`), whose digest
  covers what Inflect SENT (decision 3). The conformance adapter declares two
  variances, both citing decision 3: the kill switch (Anthropic stops at a safe
  boundary; asserted instead: no tool runs after it and the session is deleted)
  and the decision-row digest.

**Choosing the engine, and what a run of it may assume** (Step 5d, #4167).
Rules that are each one careless edit from being undone:

- **The choice needs exactly one enabled `anthropic-workspace` connection.**
  `setAgentDriverSetting` refuses the move TO `MANAGED_AGENTS` with a 409,
  `MANAGED_AGENTS_NO_WORKSPACE` or `MANAGED_AGENTS_AMBIGUOUS_WORKSPACE`, before
  anything is written; every move away stays instant. The page lists the engine
  only while the Managed Agents switch is on for it (or the workspace already holds it),
  and offers it only with the workspace `CONNECTED`
  (`readWorkspaceConnectionState`, the run's own where clause, no decrypt).
- **A profile asks for the engine its workspace chose** (`profileEngineRequestFor`
  in `agent-profile.ts`): Managed Agents for `MANAGED_AGENTS`, the Tool Runner
  for everything else. Admission reads the workspace's stored mode; the worker
  and resume read the run's RECORDED driver (`readRecordedRunDriver`), never the
  current choice, because the worker executes what admission pinned. It is a
  request: `selectRunDriver` still intersects it with what the gate permits.
- **Every switch is read before the short-circuit.** `resolveDriverForTenant`
  used to return `ENV_DISABLED` when Flue's and the Tool Runner's switches were
  both off, so a deployment that turned on only `AGENT_MANAGED_AGENTS` ran every
  chosen tenant static. A fourth engine's switch goes into both short-circuits.
  Since #5964 the first one reads the Managed Agents variable as three states:
  only `OFF` short-circuits, because UNSET leaves the answer to the workspace.
- **A Test run on this engine tries the approved version in force.** Approval
  is what provisions a version's agent, so a version under review has none: the
  start refuses it `TEST_RUN_NEEDS_APPROVED_VERSION` before a run row exists, and
  the Behaviour tab disables its button (`approvedVersionOnly`).
- **A removed-then-re-enabled connection runs nothing it archived.** A provision
  is ARCHIVED when a `CONNECTION_REMOVED` clean-up of its connection covers it
  (`coversUntil >= createdAt`, the clean-up's own scope rule, read in
  `readProvision`). A run of it is refused `managed_agents_agent_archived` before
  any client exists, and `readProfileAgent` skips archived rows, so the NEXT
  approved version creates a new agent instead of updating one Anthropic would
  refuse. The version in force is not re-provisioned in place: its row is unique
  per (version, connection), and rewriting it would either drop the archived
  agent's id or put the new agent inside an open clean-up's scope.
- **An agent edited or archived in the Console is replaced the same way**
  (#5854). Provisioning reads the profile's agent at its LATEST version before
  updating it, and one `agentDrift` does not pass (ahead of the record, or
  archived) gets a NEW agent through `recordProvision`, the audit row naming the
  one it replaced; the run's `AGENT_DRIFTED` sentence says to approve a new
  version. `readProfileAgent` orders by `createdAt`, never by agent version: a
  replacement starts again at 1, and the old agent's higher number would make it
  the one updated next.
- **The run timeline labels span-derived decision rows**
  (`spanDerivedDecisionOf` in `run-step-projection.ts`): a MODEL_CALL carrying
  `spanDerived: true` AND `inputBasis: 'INFLECT_SENT'` and a decision digest,
  which the engine writes beside its `anthropic-managed-agents:span-derived` row,
  gets the sentence that the call's prompt was not visible to Inflect (decision 3).
- **The E2E runs the queued job with the worker's own body.** The harness has no
  worker (owner decision 2026-10-29 on #4150), so
  `tests/e2e/managed-agents-engine.spec.ts` runs `tests/e2e/run-queued-agent-run.ts`
  for its one run id, with both seam flags set; the faux keeps each workspace id
  apart (`/__faux/sessions?workspace=…`), so specs never see each other's objects.
- **A DSAR erasure finds its workspaces from membership history, not only the
  person's own actions** (#5802, owner decision 2026-11-25).
  `readErasureWorkspaces` (`src/app-layer/jobs/dsar-erasure-workspaces.ts`) is
  the ONE reader, called by `eraseUser` inside its transaction before the
  pseudonymization and by the operator command `scripts/dsar-erase.ts`
  (`npm run dsar:erase`, no HTTP route) for its plan. A workspace counts on
  the person's own row, a `TenantMembership` row naming them as `entityId`
  under an action in `MEMBERSHIP_RECORD_ACTIONS` (SCIM, the org-admin fan-out,
  platform-admin tenant creation), a REMOVAL naming them as
  `detailsJson.targetUserId` under an action in `TARGET_RECORD_ACTIONS`, or an
  org-trail fan-out row listing it. An action is listed, never inferred: an
  unlisted `TenantMembership` row is reported undecided and the command refuses
  `--confirm`, because the clean-up deletes every kept session in a workspace,
  not the person's alone; a `targetUserId` under an unlisted action is ignored,
  since dozens of rows about no membership carry that key.
- **Every removal names the person, and every erasure is preceded by one**
  (#5940, owner decision 2026-11-25). `MEMBER_REMOVED`, `MEMBER_DEACTIVATED` and
  `SCIM_USER_DEACTIVATED` carry `detailsJson.targetUserId`, the key
  `ORG_ADMIN_DEPROVISIONED` and `ACCESS_REVIEW_DECISION_EXECUTED` already
  carried, so a workspace joined through a writer that records no row at the
  join (credentials signup, SSO JIT, `createTenantUnderOrg`, the fan-out into a
  new org tenant, the staging seed) is found from its removal: `planErasure`
  refuses while any membership is left. Do not drop the key from a removal, and
  a new removal or deactivation writer adds it and its action to
  `TARGET_RECORD_ACTIONS`. Removals written before #5940 carry no key and were
  not backfilled (the trail is immutable); they, and the tenant purge, are
  `MEMBERSHIP_WRITERS_WITHOUT_A_SUBJECT_ROW`, printed with every plan.
- **The erasure fulfils a DSAR register REQUEST** (#5940). The command takes
  `--request <id>` (or `--due`, the ONE due request) — never a user id: `--user`
  was retired, so every erasure has a register row as its record. The subject
  is read from the request, which is refused by name unless it is an ERASURE,
  verified, past `DSAR_COOLING_OFF_HOURS`, IN_PROGRESS (an admin starts it while
  the person is still a member and stays its `handledById`), not completed,
  rejected or cancelled, and clear of `evaluateDsarRejection` (`LAST_OWNER` from
  memberships; balance and legal hold are the operator's check, printed on every
  plan). `eraseUser` decides again inside its transaction and, through the
  register's second writer `fulfilErasureRequestWithin`
  (`jobs/dsar-erasure-request.ts`), completes the request and nulls
  `fulfilmentNotes` and `exportUrl` on every request of the subject; no tenant
  `DSAR_COMPLETED` row is written. `DataSubjectRequest.userId` is
  `ON DELETE SET NULL ("userId")` (migration `20261125140000`), so the request
  survives unlinked: evidence in the database only, since no tenant's RLS policy
  matches a NULL subject. `tests/guards/dsar-register-writers.test.ts` holds the
  table's writers. Production runs it through the `VM apply` actions
  `dsar-erase-preflight` / `dsar-erase` (`node dist/dsar-erase.mjs --due` in the
  app container), which take no parameter and refuse unless exactly one request
  is due. It prints ids and counts only. Runbook: `docs/runbooks/dsar-erasure.md`.
- **The erase is bound to the preflight that showed it** (#5940, owner decision
  2026-11-25, third round). The preflight (no `--confirm`, no `--check`), and
  only when its plan would be admitted, stamps the request it showed:
  `DataSubjectRequest.erasurePreflightAt`, whose one writer is
  `stampErasurePreflight` (held by the writers guard), and the only write a
  preflight makes. `--confirm` refuses a request with no stamp
  (`NOT_PREFLIGHTED`) or one older than `ERASURE_PREFLIGHT_VALID_HOURS` (24,
  `PREFLIGHT_EXPIRED`), and `eraseUser` asks it again in its transaction for
  any named request, so the local `--request` path needs its own preflight too.
  The `dsar-erase` action's same-run preflight is `--check`, which decides as
  `--confirm` does and writes nothing. Never make it the stamping plan: the
  write would stamp whatever request is due now and erase it, which is the
  substitution the stamp exists to stop. The stamp is never cleared; it
  survives with the row as evidence.

**What Inflect created in a customer's workspace is removed by recorded id on
purge, connection removal and DSAR erasure** (Step 5c, #4166;
`usecases/managed-agents-cleanup.ts`, the calls in
`managed-agents/cleanup.ts`). Rules that are each one careless edit from being
undone:

- **Recorded ids only.** Sessions come from 5b's `managed-agents-session`
  steps (CREATED with no DELETED, KEPT, or DELETE_FAILED; a DSAR takes KEPT
  only), agents from `AgentProfileProvision`. The crash window is found by
  `sessions.list` filtered by a RECORDED `agent_id` and nothing else, and a
  listed session is taken only when its metadata names this tenant AND a run
  this tenant holds. `managedAgentsRequestRefusal` refuses a session list
  without `agent_id` (`SESSION_LIST_NOT_BY_AGENT`) and admits the body-less
  agent archive by its exact path only. Never list the customer's workspace to
  match by name.
- **The purge attempts once and keeps no key** (owner decision 7 of
  `docs/claude-managed-agents-design.md`). `purgeSoftDeletedTenants` calls
  `cleanUpManagedAgentsBeforePurge` BEFORE its transaction, under a 60 s
  deadline, and it never throws. What it leaves is a retained
  `ManagedAgentsCleanup` row in `PURGED_KEY_DESTROYED_UNFINISHED`, ids only,
  with the `AgenticManagedAgentsCleanupUnfinished` alert; nothing retries it (a
  CHECK keeps a purge record from being OPEN). Do not add a retry that needs a
  key: there is none after the purge, by decision. A purge whose transaction
  failed still has its rows and the key, so the next run attempts again and
  CONTINUES that purge's one record per connection: never a second one, and the
  metric and the alert only when its status changes.
- **Done is removed or 404, and nothing else.** A 401/403 is `AUTH_REFUSED`, a
  running session `SESSION_STILL_RUNNING`, a cut-off pass `DEADLINE`; each keeps
  the record open. A removal or DSAR record is retried by `data-lifecycle`,
  which reads the DISABLED connection row's key through the clean-up's own
  reader (the engine's reader takes enabled rows only), until DONE, or ends
  `ABANDONED` after `CLEANUP_ABANDON_AFTER_DAYS` (30; Step 5c's choice, not an
  owner decision). An empty ledger is DONE with the outcome `NOTHING_RECORDED`,
  never a bare DONE, and a truncated ledger read is `LEDGER_TRUNCATED`.
- **The DSAR clean-up runs after `eraseUser`'s transaction commits, never inside
  it**, over the tenants `readErasureWorkspaces` found (a membership is a
  RESTRICT blocker, so none survives to erasure to be read instead), and its
  records name tenants and connections, never the person.
- **The record's outcome column is `outcome`, not `reason`.** A write to a model
  outside the encryption manifest encrypts EVERY manifest field name it
  carries, and `reason` is one: a CHECK on it then refuses ciphertext. Name a
  new plaintext column on any model away from the manifest's field names.
- **The reconciliation** (`reconcileLostSessionDeletes`, run by
  `data-lifecycle` over every tenant that is not soft-deleted, disabled
  connections included) does three things, and is the ONE periodic retry of a
  session: do not open a second. It retries every session whose LATEST step is
  `SESSION_DELETE_FAILED` (#5843) through the clean-up's own `deleteSession`,
  and on done or a 404 writes `SESSION_DELETED` on the run's ledger through
  `sessionStepRecord` (`managed-agents/session-ledger.ts`, the shape the run
  writes); any other outcome leaves it for the next pass, metered
  (`agentic.managed_agents.failed_delete_retry`). A session that was ever KEPT
  is never this path's (decision 4). The failed steps are found by their
  plaintext `FAILED` status, because the lifecycle is in the encrypted
  `inputJson`; per tenant per pass it reads the newest
  `FAILED_DELETE_READ_CAP` (1,000; more is `LEDGER_TRUNCATED`) and attempts at
  most `FAILED_DELETE_RETRY_BATCH` (100), oldest first, under the 60 s deadline.
  It settles every session a dead worker ABANDONED (Step 5H, #4169): only
  `SESSION_CREATED` on the ledger, recorded in the last seven days and longer
  ago than `ABANDONED_SESSION_MIN_AGE_MS` (the wall clock plus ten minutes, so
  no live segment can still settle it), as the run's own settle would have:
  recorded `SESSION_KEPT` on a connection that keeps sessions, else deleted and
  recorded `SESSION_DELETED` (`agentic.managed_agents.abandoned_session`). It
  NEVER takes a session whose run is still RUNNING, whatever its age and
  whatever its lease, nor one whose run has been PAUSED for less than
  `PAUSED_SESSION_HOLD_MS` (24 hours, from the row's `updatedAt`, which the
  drain's write moved) (`readHeldRunIds`): a retry, a takeover or a person's
  resume reconnects to it (below). That status check, not the age, is what
  keeps the pass and a reconnecting segment off one session: a reconnect
  happens only under a lease, a lease only on a RUNNING run, and a PAUSED run
  becomes RUNNING only through a resume's claim. A run PAUSED past the hold has
  its session settled, and so does a run that ended within the lookback but
  started before it: both are read by the run's own state, with every session
  step whatever its age (`readLongLivedRunSessions`), because a session a
  resume carried across segments can be older than the lookback. A run that
  stays RUNNING with nobody driving it is reaped, and the next pass settles its
  session. It also reads back every session
  recorded DELETED in the last seven days, deletes one that still exists, and
  meters it (`agentic.managed_agents.lost_delete`).

**A retried or taken-over segment RECONNECTS to its session** (#5854, owner
decision 2026-11-25; `managed-agents/reconnect.ts`, the engine in `execute.ts`).
This replaced the rule that a run never re-attaches to a session. It does not
pause for a person and never makes a second session for the segment. Rules
that are each one careless edit from being undone:

- **The worker says where the segment began; the ledger says which session.**
  `segmentRecoveryOf('managed-agents')` is `SESSION`: the worker anchors the
  segment as it does Flue's, never pauses it, and sets
  `RequestContext.runSegmentFromSeq` (a first attempt's own `fromSeq`, under
  which the ledger holds nothing of its own; a retry's or a takeover's, the
  first attempt's). The engine reads that part of the ledger
  (`readSegmentLedger`) BEFORE the segment's start settles anything, and the
  NEWEST session there decides: none, create one; never settled, reconnect;
  deleted, kept or failed to delete, refuse by name
  (`managed_agents_reconnect_session_settled`). A session the start found
  unrecorded is never continued. A job naming no segment reconnects to
  nothing.
- **Everything a fresh session is checked for, a reconnected one is too.** The
  agent and environment drift checks run again (their refusals then say the run
  was not continued, and delete the session); the session is read first (404:
  `managed_agents_reconnect_session_gone`, recorded `SESSION_DELETED` with
  `foundGone`; terminated: `_session_terminated`, deleted); an interrupt in its
  history means an earlier attempt stopped it (`_session_stopped`); a guard
  verdict any step of the session recorded is latched again before anything is
  sent, so a flagged kept result never reaches the model.
- **The history is read paged and bounded**, `SESSION_HISTORY_READ_CAP` (5,000)
  in pages of 100 through the SDK's cursor, and one more event is refused
  (`managed_agents_session_history_truncated`), never continued on part of it.
  A dropped stream mid-run reads it the same way.
- **No call is made twice, and none is guessed about.** The run's ONE
  `WorkflowRunCheckpoint` row is kept as the Tool Runner keeps it, by the same
  store and the same queue hooks: every turn's MODEL_CALL step points it at the
  session and the span in its own transaction (a sealed pointer, format
  `inflect-managed-agents-session/1`, in place of a transcript), the call about
  to run is named in flight before the funnel, and its result is kept once it
  settles (`keptResultOf`, which is also how the engine builds the answer it
  sends, so a kept result is byte for byte the dead attempt's). On reconnect,
  events up to the last span the ledger recorded are bookkeeping only; later
  ones are handled as the stream would have, except that NO CALL IS RUN; then
  every custom-tool call with no result event is answered: kept as kept, the
  one in flight `TOOL_CALL_OUTCOME_UNKNOWN`, any other `TOOL_CALL_NOT_RUN` (a
  FAILED step charged one STEPS each). Do not add a second store, and do not
  let the replay run a call because its turn was never recorded: that is the
  one kind of call the rule answers NOT RUN.
- **A worker that lost its run to a continuation leaves the session alone**
  (`lostRunDestination` in `run-lease.ts`, `state.handedOver`): no answer, no
  interrupt, no delete, asked again in `settleSession` right before the delete.
  A continuation is a SUCCESSOR (another worker holds the lease) or CONTINUES
  (nobody holds it and the run is not ABORTED or FAILED: the SIGTERM drain
  PAUSED it, and a resume may already have claimed it back). Only a lease
  cleared to nobody on an ABORTED or FAILED run (an operator, the reaper) stops
  the run as an Abort does and settles the session. A read that fails is read
  as a handover: a session left alone is recoverable, one deleted under a
  continuation is not.
- **A person's resume of a PAUSED run reconnects too** (the owner's second
  decision of 2026-11-25), as the Tool Runner continues a paused run from its
  kept checkpoint. `resumeWorkflowRun` puts the pause's instant (the row's
  `updatedAt` before its claim) in the job as `pausedAt`; the worker, on a
  `SESSION` engine, anchors the new segment at the PAUSED segment's start
  (`anchorSegment`'s `continuePaused`: the pause keeps the anchor), so the
  engine finds the session the drain left open, ONE session, the newest that
  segment's ledger names, with every check above. A run resumed from
  AWAITING_APPROVAL never continues: its session was settled when it parked.
  A resume claimed more than `PAUSED_SESSION_RESUME_WINDOW_MS` (an hour inside
  the hold) after the pause settles the session itself and fails
  `managed_agents_reconnect_resumed_too_late`; one that finds the session
  already settled fails `_session_settled_while_paused`. The resume and the
  reconciliation decide from the same instant an hour apart, so neither
  continues a session the other is deleting. Do not measure the hold from the
  session's creation: a resume carries a session across segments.
- **An operator's Abort of a run no worker drives settles its session**
  (`settleAbortedRunSessions` in `usecases/managed-agents-cleanup.ts`): after
  the Abort's transaction commits, by recorded id, through the clean-up's own
  `deleteSession`, under a 15 s deadline; recorded KEPT where the connection
  keeps sessions, and `SESSION_DELETE_FAILED` (so the failed-delete retry takes
  it) when it cannot finish. A RUNNING run's engine settles its own.
- **A kill engaged while a run is PAUSED does not delete its session.** No
  engine executes a PAUSED run, and the kill is read where a run executes: a
  resume reads it first and settles the run, leaving the session to the next
  reconciliation pass (the run has then ended), and the hold or an Abort bound
  it otherwise. A RETIRED agent's PAUSED run is never held: it can never be
  resumed, so the next pass settles its session.
- **The first MODEL_CALL of a reconnected segment** carries
  `reconnectedToSession` and `reconnectedAfterEventId` (the last history event
  the reconnect read). No new session lifecycle value is written: the
  reconciliation's abandoned rule counts a session's lifecycles.

**Hosting in Inflect's own Anthropic organisation is switched on and off by
ONE source constant** (Step 6b, #4172, built it; Step 6c switched it on; shape
MA-C1; `src/lib/agentic/managed-agents/hosted-activation.ts`).
`HOSTED_MANAGED_AGENTS_ACTIVE` is a plain `true` in a module that imports
nothing: the sub-processor activation of Anthropic (g), set on 2026-12-26 in a
commit of its own after the 6a notice (#5842, issued 2026-11-24) closed its
window on 2026-12-24 with no sustained objection. Setting it back to `false`, in
a commit of its own, is the rollback. Never an env variable, a template or a
tenant setting, and nothing in `src/` writes it
(`tests/guards/hosted-managed-agents-activation.test.ts`, which pins the
value, so the rollback moves that expectation with it). Tests reach the other
branch only through a `jest.mock` getter on that leaf module.

**Inflect's workspace key has one reader, and it asks the constant first.**
`inflectHostedWorkspace` (`managed-agents/workspace.ts`) returns
`HOSTED_NOT_ACTIVE` before it reads `AGENT_MANAGED_AGENTS_HOSTED_WORKSPACE_ID`
or `_API_KEY`; no other file in `src/` but `env.ts` names either variable (the
guard reads the source for both). Every client is still built by
`managedAgentsClientFor` with its allowlist: never add a second constructor
for the hosted key.

**One resolution decides the workspace** (`resolveManagedAgentsWorkspace`; the
settings read `readManagedAgentsWorkspaceState`, key-free, applies the same
rules). The tenant's own connection wins, and an ambiguous or unreadable one
REFUSES, never falls back to Inflect's workspace. Otherwise the hosted terms in
a fixed order, the first that fails named: `HOSTED_NOT_ACTIVE`,
`HOSTED_NOT_CONFIGURED`, `HOSTED_NOT_OPTED_IN`, `HOSTED_LOCAL_ONLY`,
`HOSTED_NOT_ENTITLED`. The driver, provisioning and the engine setting all ask
it; do not read `readWorkspaceConnection` directly for a run again. A hosted
workspace is recorded under the fixed connection id `inflect-hosted`
(`INFLECT_HOSTED_CONNECTION_ID`; no `IntegrationConnection` row, and a
migration CHECK names it), never keeps sessions (decision 4 is MA-C2's only),
and the ledger's `SESSION_CREATED` and every `MODEL_CALL` step record
`workspaceKind` / `workspace`.

**The hosted opt-in has one writer, an owner in person**
(`usecases/hosted-managed-agents-opt-in.ts`,
`TenantSecuritySettings.hostedManagedAgentsOptIn`). Its route carries a literal
`requirePermission('admin.tenant_lifecycle')`; the usecase asks the key again
and refuses an API key, an agent and any non-USER actor type (a job), audits
every change (`HOSTED_MANAGED_AGENTS_OPT_IN_CHANGED`), refuses an opt-in that
cannot be honoured (`HOSTED_NOT_OFFERED`, `_NOT_ENTITLED`, `_LOCAL_ONLY`), and
always allows an opt-out, which runs Step 5c's clean-up as a
`CONNECTION_REMOVED` record under `inflect-hosted` (so a later re-opt-in treats
the old provisions as archived). The Admin → AI features section renders
nothing until hosting is offered.

**Hosted capacity is two source constants, and a run over one is REFUSED,
not held** (`managed-agents/hosted-capacity.ts`: 1 per tenant, 2 per
deployment, below the Environments API's five concurrent requests shared by
production and staging). `claimHostedSlot` calls the SECURITY DEFINER function
`hosted_managed_agents_claim_slot`, which counts hosted runs RUNNING with a
live run lease (#5900) across every tenant under one advisory lock and sets
`WorkflowRun.hostedManagedAgents`; a run without a lease is
`HOSTED_RUN_NOT_LEASED`. Never re-enqueue a refused segment to make it wait:
#5900 names each segment's job, and BullMQ drops the duplicate.

**A purge of Inflect's own workspace is RETRIED; a customer's is not.**
Decision 7 forbids keeping the CUSTOMER's key; Inflect's key is deployment
configuration that no purge destroys, so `cleanUpManagedAgentsBeforePurge`
writes an unfinished `inflect-hosted` record `OPEN` (never
`PURGED_KEY_DESTROYED_UNFINISHED`; two CHECKs hold both halves), and the retry
works from the record's own `pendingSessionIds` / `pendingAgentIds` because the
tenant's provisions are gone. The reconciliation enumerates hosted tenants from
`AgentProfileProvision`, and a DSAR erasure skips the hosted workspace (no
kept sessions). While the constant is false a hosted record cannot be opened:
it stays `OPEN` (`HOSTED_NOT_ACTIVE`) and ends `ABANDONED` after 30 days.

**Hosted runs sit behind the plan entitlement `hostedManagedAgents`**
(`GatedFeature` in `src/lib/billing/entitlements.ts`), which ENTERPRISE
includes and FREE, TRIAL and PRO do not (owner decision, 2026-12-26, its own
commit in `PLAN_FEATURES`). A self-hosted workspace resolves to ENTERPRISE, so
on a deployment without `STRIPE_SECRET_KEY` the bars left are the Owner's
opt-in in person and the deployment's hosted workspace pair. A hosted run's usage is recorded per tenant
through `WorkflowRun.hostedManagedAgents` with the run's `costTokens` and its
span-derived `MODEL_CALL` steps.

**A hosted session's time is recorded per tenant, and unknown is never zero**
(#4173, owner decision 4 of 2026-11-25; `managed-agents/session-usage.ts`).
The figure is the session's `usage.active_seconds`, which the SDK names as what
its runtime is priced on (not `stats.active_seconds`, which sums threads). The
settle's own status poll reads it, and `meterHostedSession` records it BEFORE
the delete and never throws. `WorkflowRun.hostedSessionsUnmetered` counts a
hosted session up at its `SESSION_CREATED` step and down when its usage is
read; `hostedSessionSeconds` sums what was read and stays NULL until something
is. So a failed read, a session still running and one a dead worker left all
read as unknown. Only a `HOSTED` route meters, both writes ask
`"hostedManagedAgents" = true`, and a CHECK refuses either column on any other
run: a tenant's own workspace bills the tenant. Do not write 0 for "not read",
and do not meter from `stats`.

**Connecting a workspace's own Anthropic workspace cleans up what Inflect
hosted for it, and withdraws the opt-in** (#4173, owner decision 3 of
2026-11-25; `usecases/hosted-managed-agents-own-workspace.ts`). After an
enabled `anthropic-workspace` save commits, and only while hosted records exist
that no DONE hosted clean-up covers (the opt-in, an OPEN hosted record, or a
hosted provision or run newer than the last DONE record's `coversUntil`), it
opens Step 5c's `CONNECTION_REMOVED` record under `inflect-hosted`: recorded ids
only, retried by data-lifecycle, `HOSTED_NOT_ACTIVE` and no request while the
constant is false. The opt-in goes off through `withdrawHostedOptInOnOwnWorkspace`
in the opt-in's one-writer file, which can only turn it off and is audited with
`cause: OWN_WORKSPACE_CONNECTED`, so that removing the own connection later never
moves runs to Inflect's workspace without an owner opting in again. Never fail
the save on it, and do not widen the trigger to every save: a re-archive is not
known to be done.
