inflect · ai architecture · agent-flow canvas · roadmap v2 · 2026-10-29

# The agent-flow canvas: Langflow's box, answered in the product, Layer 2

> **Status: living design** — the roadmap for the target architecture's Layer 2
> "visual workflow canvas", which the blueprint fills with Langflow and its
> TypeScript client. The owner decided on 2026-10-29 to build it in the
> product instead: a canvas on which a user draws what an agent does, saved as
> part of the agent's governed profile and run by a reasoning engine. Langflow
> is not adopted, and the canvas is built on the process canvas's **tldraw**
> renderer, not on xyflow, which that canvas is retiring (owner decision of the
> same day). The **Current state** section is true today (main 3.338.0,
> `a1c2f05c`). The **Roadmap** section is the plan. This is a child of
> [`docs/ai-architecture-roadmap.md`](../ai-architecture-roadmap.md): read that
> first for the target map, the global rules **G1–G13**, and the sequencing.
> The filename keeps the box's name so links into it stay stable. If the code
> contradicts a fact here, the code wins and the pull request that finds it
> corrects this document.

## Where it sits in the master roadmap

| | |
| --- | --- |
| Layer · box | 2 — Orchestration & workflow · "Langflow (visual workflow canvas)" + "TS Client" |
| Wave | 2 for viewing, authoring and preview (Phases 1–4); 3 for running (Phase 5) |
| Depends on | agent profiles (on `main`); the process canvas module and its tldraw renderer pieces (on `main`); for Phase 5, an engine that runs profiles — the Tool Runner, on since Claude engines Step 2c (#4512, `docs/claude-tool-runner-design.md`) |
| Unblocks | every agent on the register visible on the canvas, however it was created; customers composing their own agent flows with no code and no CLI |
| Owner decisions | **D-L2-1** decided 2026-10-29 (in-product canvas; Langflow not adopted); **D-L2-3** decided 2026-10-29 (tldraw, never xyflow); **D-L2-2** decided 2026-11-11 (reasoning engines must enforce flow checkpoints before the canvas offers a checkpoint node) |
| Complete at | Phase 5 |

## At a glance

Purple hexagon: a decision. Green: already on `main`, or decided. Blue: a
phase not yet on `main`; it turns green (`done`) in the pull request that meets
its "done when". Dashed: another roadmap this one waits on. Pink: the
evaluation record. Grey dashed: refused.

```mermaid
flowchart LR
  P0(["Phase 0 · decided<br/>2026-10-29<br/>in-product canvas on tldraw<br/>Langflow not adopted"]):::done
  P1["Phase 1 · done<br/>the flow inside the profile<br/>data-only flow, hashed and frozen<br/>tools only narrow<br/>acyclic and bounded"]:::done
  P2["Phase 2 · view every agent<br/>registration form, profile form,<br/>drawn flow, registry workflow<br/>read-only, no invented order"]:::done
  P3["Phase 3 · the canvas editor<br/>agent-flow document kind<br/>layout and logic kept apart<br/>no second write path"]:::done
  P4["Phase 4 · preview<br/>the exact run message<br/>enforced or advisory, per node<br/>visual diff for the approver"]:::done
  P5["Phase 5 · run and replay<br/>checkpoints enforced first<br/>invoked by the agent node<br/>live overlay on the canvas"]:::done
  G2(["D-L2-2 decided 2026-11-11<br/>engine enforces checkpoints<br/>before the palette offers one"]):::done
  PROF["Agent profiles<br/>approval, freeze, narrowing"]:::done
  CANV["Process canvas module<br/>tldraw renderer pieces"]:::done
  XY["xyflow renderer<br/>being retired (#2962)<br/>never used here"]:::declined
  ENG["Tool Runner<br/>runs profiles since Step 2c"]:::done
  INS["Inspect tasks<br/>a flow cannot widen authority"]:::eval
  LF["Langflow at run time<br/>refused: outside the funnel"]:::declined

  P0 --> P1 --> P3 --> P4 --> P5
  P0 --> P2 --> P3
  P1 -.->|adds the flow layer| P2
  PROF -.-> P1
  PROF -.-> P2
  CANV -.-> P2
  G2 --> P5
  ENG -.-> P5
  P5 --- INS
  P0 -.- LF
  CANV -.- XY

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
  classDef ext fill:#ffffff,stroke:#64748b,color:#334155,stroke-dasharray:3 3
  classDef eval fill:#fce7f3,stroke:#be185d,color:#831843
  classDef declined fill:#f3f4f6,stroke:#6b7280,color:#374151,stroke-dasharray:4 3
```

## Current state (true today)

**The product has a canvas, and a user draws what an agent does on it: a flow is
drawn, previewed, approved by a second person, run by the Tool Runner and
replayed.** The two agent-flow surfaces are described phase by phase in the
Roadmap section below; the rest of this section is what they stand on.

- **The process canvas** (`/processes`, `docs/processes-canvas.md`) is a
  business-process and automation canvas with snapshots and restore, a history
  sidebar, a diff overlay (`CanvasDiffOverlay.tsx`), a command palette and an
  inspector (`AutomationInspectorPanel.tsx`). Run replay draws on it
  (`canvas-execution-overlay`), and since 2026-10-15 a human checkpoint can be
  reviewed inline on the canvas.
- **That canvas is switching drawing engines, one tenant at a time.**
  - `@xyflow/react` 12 is the incumbent and still every tenant's default.
  - `tldraw` 3.15.6 replaces it under the per-tenant switch
    `TenantSecuritySettings.processCanvasUsesTldraw` (#2960). The switch is a
    migration flag with a scheduled end: Phase 4 of that migration (#2962)
    removes xyflow and then the column.
  - The tldraw pieces are on `main` under `src/components/processes/tldraw/`
    and `src/lib/processes/`: the shape and binding utils
    (`ProcessNodeShapeUtil`, `ProcessEdgeShapeUtil`), the rows ⇄ tldraw
    serializer, `TldrawProcessCanvas` / `TldrawProcessMap` /
    `TldrawProcessWorkspace`, autosave, selection, export, change diffing
    (`canvas-changes-tldraw.ts`) and inline checkpoint review.
  - The layout and drill-down engines name no renderer (`canvas-auto-layout.ts`
    since #3063, `canvas-drill-filter.ts` since #3066); `auto-layout-host.ts`
    and `drill-scope-host.ts` are their tldraw halves.
  - The serializer's contract is that `rowsToTldraw(tldrawToRows(x))`
    reproduces `x` exactly (#2963). Otherwise autosave writes spurious versions
    for ever and every diff shows changes nobody made.
- **tldraw's licence sets two rules** (`docs/dependency-risk-review.md`, the
  `tldraw` entry):
  - 3.x permits commercial production use, on condition that the tldraw
    watermark is not removed. 4.x and later forbid production use without a
    paid key, so `tldraw: { major: 3 }` in the dependency review's `REVIEWED`
    map is a ceiling: a bump to 4.x is a licence breach, not a version
    regression.
  - The editor may be imported only inside the process-canvas module
    (`src/app/t/[tenantSlug]/(app)/processes`, `src/components/processes`,
    `src/lib/processes`), held by
    `tests/guards/canvas-editor-stays-inside-its-module.test.ts`. The module is
    per tenant and off by default (`processCanvasEnabled`; its layout answers
    `notFound()` when off), and route-segment code splitting is what keeps the
    editor out of the bundle of a tenant without the module. An import from
    anywhere else would ship the editor to every tenant while the module still
    read "off".
- **Canvas and logic are two projections of one truth**
  (`src/app-layer/services/canvas-rule-sync.ts`, VR-3): `ProcessNode` owns
  geometry; `AutomationRule` owns logic; neither is written with the other's
  fields (`tests/guards/vr3-sync-invariant.test.ts`).
- **An `agent` node exists** (#3471): a fifth automation kind that owns an
  `INVOKE_AGENT` rule (`agentId` + `workflowKey`). The bridge learned about it
  only in #3541. Before that an operator could drag one on and save, and the
  node owned nothing; the file's own comment records that "it rendered, which
  is what made it look finished". That sentence is the standard this roadmap
  holds itself to.
- **The canvas was once a privilege escalation** (2026-07-29): saving a map
  needed EDITOR (`assertCanWrite`) while authoring a rule needed ADMIN, so the
  canvas was a lower-privilege path to the same writes, with unverified claimed
  ids and no cycle guard. Fixed with a conditional permission assert, in-tenant
  id verification, a cycle guard and rule-level audit.
- **Workflows are code, and their steps carry code.** `WorkflowDefinition`
  steps in `src/lib/agentic/workflow-types.ts` hold functions — `args`,
  `buildItems`, `synthesize`, `rationale` — which the static engine calls. So a
  drawn flow cannot become a static workflow; it can only become a
  *specification* for a reasoning engine.
- **A reasoning engine reads steps as a specification.** `flue/run-message.ts`
  hands the model "the description plus the steps it still has to cover"; it
  does not walk them. The static driver parks a run at a `HUMAN_CHECKPOINT`
  (`drivers/static-driver.ts`), and since 5.1 the Tool Runner parks one at a
  drawn flow's checkpoint; Flue does neither.
- **Agent profiles are the data-only, governed definition the product already
  has** (Claude engines Step 1a; `usecases/agent-profiles.ts`,
  `usecases/agent-profile-runs.ts`):
  - `admin.agent_registry` gates every act;
  - a version runs only after a person other than its author approves it;
  - versions are frozen by trigger, and the resolver recomputes the hash;
  - tools only narrow (`TOOL_NOT_GRANTED`, by name);
  - the run key `agent-profile:<id>@v<n>` resolves only inside the caller's
    tenant.

  Profiles are edited on the agent's **Behaviour** tab, one of nine
  (`overview, risk, policy, tools, skills, behaviour, coverage, runs, breaker`).
  `runsProfiles` is true for the Tool Runner alone since Step 2c (#4512); Flue
  stays false by owner decision of 2026-10-26. `AGENT_PROFILES` plus
  `AGENT_PROFILES_TENANTS`, or with the variable unset the workspace
  organization's own switch (#4557), gate the whole surface.
- **Agents come from two forms, and both open on the canvas** (Phase 2): the
  read-only view draws whatever the two forms hold, and Phase 3 draws a flow on
  top of the second.
  - The **registration form** (`NewAgentModal.tsx`) puts an agent on the
    register: name, description, autonomy level and the Annex I flag. Its
    authority — granted tools, policy card, risk tier — is set on the agent's
    other tabs.
  - The **profile form** (Behaviour tab) defines what it does: instructions,
    tools, skills, model tier (`balanced` or `deep`), effort, max turns, output
    kind (`ANSWER_ONLY` or `ANSWER_AND_PROPOSALS`) and allowed triggers (`ASK`,
    `AUTOMATION`, `TEST_RUN`).

  The canvas already supports drilling into a sub-flow
  (`CanvasDrillBreadcrumb.tsx`, P6-PR-A), so it can open an agent from a process
  map's `agent` node.
- **No Langflow, no Dify, no `@datastax/langflow-client`.**

## The decision, and what follows from it

**Decided 2026-10-29 (D-L2-1).** The visual canvas is the product's own.
Langflow is not adopted at run time. A Langflow flow makes its own model and
tool calls, bypassing the funnel (G3), the residency decision (G1), the guard
sandwich (G4), the decision log, the kill switch and the caps. A design-time
Langflow importer is not pursued; § Not pursued records how it would be done if
the decision is reopened.

**Decided 2026-10-29 (D-L2-3): the canvas is tldraw, and it lives inside the
process-canvas module.**
- Every agent-flow surface is drawn by tldraw, whatever the tenant's
  `processCanvasUsesTldraw` says: that flag migrates existing process maps, and
  the agent-flow canvas has no existing documents to migrate. Building it on
  xyflow would mean building it twice, once now and once when #2962 removes
  xyflow.
- No agent-flow module imports `@xyflow/*`. An ESLint `no-restricted-imports`
  entry over the agent-flow files makes that structural, so #2962 can delete
  xyflow without touching this feature.
- The agent-flow pages are routes **inside** the process-canvas segment,
  `/t/:slug/processes/agents/:agentId`. That keeps the editor confined, so the
  licence guard needs no new exception and the bundle rule holds.
- **The consequence:** an agent can be opened on the canvas only in a tenant
  with the process-canvas module enabled. Elsewhere the agent page and the
  Behaviour tab show no "Open on canvas" link, and the route answers
  `notFound()` exactly as `/processes` does. Making the canvas available
  without the module would mean adding the agent pages to the guard's
  `ALLOWED_OUTSIDE` list, which ships the licensed editor to every tenant.
  That is a separate decision with a licence question attached, and this
  roadmap does not take it.
- The tldraw version ceiling and the watermark apply unchanged. Nothing here
  hides the watermark or proposes moving past 3.x.

**The canvas edits the profile; it is not a new object.** A drawn flow becomes
a data-only `flow` on an `AgentProfileVersion`. It therefore inherits, with no
new code path:
- second-person approval and the frozen version;
- the recomputed hash;
- tool narrowing;
- the tenant-scoped run key;
- the engine refusals at admission (`PROFILE_NEEDS_REASONING_ENGINE`,
  `PROFILE_ENGINE_CANNOT_RUN_PROFILES`);
- the deployment switch.

A separate "flow" object would have needed every one of those built a second
time, and the repository's rule is that the second copy is the one that drifts.

**What a drawn flow means on a reasoning engine.** Some of what a user draws is
enforced; some is guidance. The canvas must show which is which, and must offer
no element that the engine would ignore.

| Drawn element | What enforces it | Status |
| --- | --- | --- |
| A tool on a node | `offerToolSet` offers only the flow's tools ∩ the agent's grants; save refuses an ungranted tool by name | enforced |
| A propose node | propose-not-commit: the run can only queue `AgentProposal`s a human approves | enforced |
| No propose node anywhere | the flow compiles to `readOnly: true`, so the run is offered the read surface only | enforced |
| A subagent node | since 5.6 the node names one of the version's own inline sub-agents, which the Tool Runner's `delegate` runs over a subset of the version's tools; save, approval and the run's compile hold the exact match (`checkFlowSubagentMatch`: every sub-agent named by a step, every step naming one). A node stored before 5.6 naming another profile is refused at approval (`FLOW_SUBAGENT_PROFILE_RETIRED`) and run by no engine | enforced on the Tool Runner (2026-12-10) |
| A skill | the skill mount gate: a skill mounts only with an evaluation record | enforced |
| Node order and edges | the operator's block lists the steps in order (5.2); the model may deviate | **advisory** — drawn dashed, and deviations shown on replay |
| A checkpoint node | the Tool Runner offers a run only the tools of the steps before the next unapproved checkpoint (`flowSegments`); the run calls the engine-supplied `checkpoint` tool, which parks it `AWAITING_APPROVAL` on a `WorkflowRunDeferral` row of kind `CHECKPOINT`; a person's Resume adds the next segment's tools and continues the same conversation, Abort ends it, and nobody deciding within seven days fails it (`tool_runner_checkpoint_expired`) | enforced on the Tool Runner (5.1: readers and migration 2026-12-10, the `CHECKPOINT` brake flipped 2026-12-11) |

## Roadmap (future direction)

### Phase 0 — Decide (done)

D-L2-1 was decided by the owner on 2026-10-29 and is recorded in the master's
decision table. **D-L2-2 was decided by the owner on 2026-11-11** and is
recorded there too, adopting the recommended answer: reasoning engines must
enforce flow checkpoints before the canvas offers a checkpoint node.
Enforcement is built in Phase 5.1, and the `checkpoint` kind enters the schema
and the palette in the same pull request.
Until then the palette offered no checkpoint node, and save refused one with
`FLOW_CHECKPOINT_UNENFORCED` (retired by 5.1). The decision closes the other branch: a
checkpoint drawn as advisory guidance, which an engine would ignore, is never
offered.

### Phase 1 — The flow inside the profile version

**Goal.** A flow is data on an `AgentProfileVersion`, validated, hashed and
frozen with the rest of the version, and compiled into the specification a
reasoning engine receives. No UI yet.

**Status: done** (branch `wf/agent-flow-phase1`; implementation note
`docs/implementation-notes/2026-11-11-agent-flow-phase1.md`). Four facts the
build and its review settled that the sub-phases below did not say:
- The content hash keeps its column name, `instructionsHash`. With no flow it
  is the instructions' hash byte for byte, so every existing version and run pin
  still verifies; with a flow it covers both (`profileContentHash`).
- A step's tool must be of the step's kind (`FLOW_TOOL_KIND_MISMATCH`), a flow
  names at least one tool (`FLOW_NAMES_NO_TOOL`, as the `toolNames` CHECK
  requires), and a propose step in an `ANSWER_ONLY` version is refused
  (`FLOW_OUTPUT_KIND_CONFLICT`): each is a step the engine would otherwise
  ignore.
- Labels are scanned with the instructions by the skill text scan, because they
  reach the run message beside them.
- `profileRef` was an `AgentProfile` id. Since Phase 5.6 a `subagent` node
  names one of the version's own sub-agents (`subagent`) instead; a stored
  node naming a profile still reads, is refused at save and approval
  (`FLOW_SUBAGENT_PROFILE_RETIRED`) and runs on no engine.
- A flow version runs only on an engine that performs every step it draws
  (`flowStepKindsNotRun` in `src/lib/agentic/agent-profile.ts`, per engine
  and per step kind): admission refuses any other with
  `PROFILE_FLOW_NOT_RUNNABLE`, naming the step kinds, before the run row
  exists, and so does the worker's pinned path. Since Phase 5.2 the Tool Runner
  performs read, propose and synthesis steps, and since 5.6 a `subagent` step
  naming one of the version's own sub-agents, which the run's `delegate` tool
  runs.
- The approver is shown what the hash covers. "No UI yet" held for authoring,
  but not for review: the Behaviour tab renders a version's flow as text
  (`describeFlowForReview`: every step in run order with its key, tool and
  profile reference, then every connection), diffs it against the version in
  force beside the instructions, and its hash note names the flow. A flow
  version's Test run is disabled and says why.

**Sub-phases.**
- [x] 1.1 `src/lib/agentic/agent-flow.ts`: a strict zod schema for a flow.
      - Nodes: `{ key, kind: 'read' | 'propose' | 'synthesis' | 'subagent',
        label, tool?, profileRef? }`.
      - Edges: `{ from, to }`.
      - At most `ENGINE_CAPS.MAX_STEPS` nodes.
      - Acyclic: a cycle is refused, as the canvas cycle guard already does for
        rule chains.
      - No `checkpoint` kind until Phase 5.1 (it arrived there, with its
        enforcement).
- [x] 1.2 Migration: `AgentProfileVersion.flowJson` (nullable).
      - The freeze trigger covers it.
      - It is in the hash the resolver recomputes, so a tampered flow is
        `PROFILE_HASH_MISMATCH` exactly as tampered instructions are.
      - Labels pass `sanitizePlainText`.
      - The column joins the encrypted-field manifest (labels are business
        content) and is classified in `sanitize-rich-text-coverage`.
- [x] 1.3 One source of truth for tools: when a version has a flow, its
      `toolNames` is derived from the flow's nodes, never entered separately.
      Save and approval refuse an ungranted tool by name (`TOOL_NOT_GRANTED`),
      and a `subagent` node's `profileRef` must name an APPROVED profile in the
      caller's tenant.
- [x] 1.4 `compileFlow(flow) → { stepsSpec, readOnly }`: a topological order of
      the nodes rendered as the step specification `run-message.ts` already
      consumes. `readOnly` is true when no propose node exists. It is a pure
      function with no I/O.
- [x] 1.5 The existing profile-version routes accept `flow` — **no new
      route**, so the permission (`admin.agent_registry` via
      `requirePermission`), the audit rows and the 404-when-switched-off
      behaviour are unchanged.

**Prompt.**
```text
Context (main): agent profiles (src/app-layer/usecases/agent-profiles.ts, agent-profile-runs.ts;
AgentProfileVersion in prisma/schema/agentic.prisma) are the governed, data-only agent
definition — admin.agent_registry for every act, approval by a person other than the author,
versions frozen by trigger, the resolver recomputes the instructions hash, tools only narrow
(TOOL_NOT_GRANTED by name), keys agent-profile:<id>@v<n> resolve in-tenant only. Static
WorkflowDefinition steps carry functions, so a drawn flow can only be a specification for a
reasoning engine; flue/run-message.ts renders "the description plus the steps it still has to
cover". docs/ai-architecture/langflow.md is the plan.

Task: Phase 1 — the flow inside the profile version. (1) src/lib/agentic/agent-flow.ts: a
strict zod schema (nodes {key, kind read|propose|synthesis|subagent, label, tool?,
profileRef?}, edges {from,to}), max ENGINE_CAPS.MAX_STEPS nodes, cycle refused, no checkpoint
kind. (2) Migration adding AgentProfileVersion.flowJson (nullable): covered by the freeze
trigger and by the recomputed hash; labels via sanitizePlainText; column added to
src/lib/security/encrypted-fields.ts and classified in the sanitize coverage ratchet. (3) When
a flow exists, toolNames is derived from it; save and approval refuse an ungranted tool by
name and a subagent profileRef that is not an APPROVED in-tenant profile. (4) compileFlow:
pure, topological, renders the step spec run-message.ts consumes, readOnly when no propose
node. (5) The existing version routes accept `flow`; add no route.

Constraints: no new permission path; no UI. Name tests for invariants: "a flow cannot offer a
tool the agent is not granted", "a tampered flow fails the hash", "a cycle is refused", "a flow
with no propose node runs read-only", plus the two-tenant test for a subagent profileRef
naming another tenant's profile. Write an implementation note.

Done when: typecheck, lint, the new tests, the ratchets (encrypted-fields, sanitize coverage,
rls-coverage, schema-index-coverage) and the fresh-DB migration gate are green.
```

**Hardening.**
- G3: no new route and no new permission check; the profile usecase stays the
  only writer.
- G9: the profile switch gates flows too.
- The hash and freeze cover the flow, which is the property that makes an
  approval mean something.
- The encrypted-field manifest gains a column, so the encryption invariants
  apply to it.
- G10: tests are named for invariants. The derived `toolNames` is the drift
  this phase is built to prevent: two lists that must agree, maintained by
  hand.

**Done when.** A version with a flow can be created, approved by a second
person and resolved through `agent-profile:<id>@v<n>`. Admission still refuses
it on every engine. That is correct until Phase 5. Met: the Tool Runner runs
profiles since Step 2c, so the refusal was `PROFILE_FLOW_NOT_RUNNABLE` rather
than `runsProfiles`; since 5.2 it is given only for a step the engine does not
perform.

### Phase 2 — View every agent on the canvas

**Goal.** Any agent on the register opens on the canvas, whatever created it:
the registration form, the profile form, a drawn flow or a code-registered
workflow. The view is read-only and stores nothing, so it has no write path at
all. It needs nothing that is not already on `main`, which is why it comes
before the editor; the drawn-flow layer joins it once Phase 1 lands.

**What is drawn depends on what defines the agent.** The layers stack: an
agent with a profile shows its envelope too.

| Defined by | What the canvas draws | Read from |
| --- | --- | --- |
| The registration form, plus the Tools, Policy and Risk tabs | the **authority envelope**: the agent; its granted tools, grouped read and propose; its autonomy level and the effective ceiling (an unscored risk tier drawn as deny); the pinned policy-card version; kill-switch and circuit-breaker state | `RegisteredAgent`, `RegisteredAgentTool`, `autonomy-ceiling.ts`, the policy card, the breaker |
| The profile form (Behaviour tab) | **plus** its allowed triggers on the left; model tier, effort and max turns on the agent; each profile tool marked *offered* or *narrowed away* (`PROFILE_TOOL_NOT_GRANTED`); its skills with their mount-gate state; its output kind on the right | the approved `AgentProfileVersion`, `offerToolSet`, the skills mount gate |
| A drawn flow (once Phase 1 lands) | **plus** the flow's nodes and edges, edges dashed because order is advisory | `flowJson` |
| A code-registered workflow | the workflow's steps in order, with their tools | `workflow-registry.ts` |
| Where the agent is used | every process map whose `agent` node invokes it, as links | `INVOKE_AGENT` rules |

**No invented order.** A form-built agent has no sequence: the form defines
none. So its view is hub and spoke — triggers into the agent, the agent out to
its tools, skills and output — and never a chain. Drawing an order the form
never defined would show the reader a plan nobody wrote, the same false signal
as a node that renders and does nothing.

**Sub-phases.**
- [x] 2.1 `projectAgentForCanvas(ctx, agentId, { versionId? })`, a usecase that
      returns a graph built from the layers above.
      - It reads through the existing repositories under RLS.
      - Tool states come from `offerToolSet`, the function the engines use
        (G3), so the view cannot disagree with a run.
      - Layout is computed deterministically from the graph and never stored:
        nothing to persist means nothing to write.
      - Landed as `usecases/agent-canvas-projection.ts` (shape in
        `src/lib/agentic/agent-canvas-projection.ts`). Each layer is read
        through the usecase that owns it: `getRegisteredAgent` (the tenant
        boundary), `listAgentTools`, and `getAgentProfile`, whose gate is
        caught and named (`OFF`, `NOT_PERMITTED`), never copied. The probe runs
        against `resolveMcpInvocation({ ...ctx, agentId })`, the invocation a
        run of the agent started by the viewer gets, with the options of the
        ONE run the shown version can have: the version in force as itself, a
        submitted version as its Test run (read-only whatever its output kind),
        any other version not at all (`VERSION_NOT_RUNNABLE`). It runs only for
        an ACTIVE agent; any other agent's profile tools read
        `AGENT_NOT_ACTIVE`. The invocation is built with
        `externalCatalogues: 'NOT_READ'`, so a page view decrypts no secret,
        exchanges no credential (an Entra exchange can rewrite the connection
        row) and calls no third-party server; a granted external tool reads
        `EXTERNAL_NOT_PROBED` rather than a guess.
- [x] 2.2 Read-only rendering on **tldraw**.
      - Agent node kinds (hub, trigger, tool, skill, output) join
        `node-taxonomy.ts` and are drawn by tldraw shape utils beside
        `ProcessNodeShapeUtil`, with a Tooltip naming each narrowing or refusal
        reason.
      - Positions come from `canvas-auto-layout.ts` (dagre, left to right)
        through `auto-layout-host.ts`, recomputed on every open. The editor is
        mounted read-only: no shape can be created, deleted or saved.
      - The route is `/t/:slug/processes/agents/:agentId`, inside the
        process-canvas segment, so `processCanvasEnabled` gates it.
      - An ESLint `no-restricted-imports` entry refuses `@xyflow/*` in every
        agent-flow file.
      - Landed. The seven kinds are `AGENT_VIEW_NODE_TAXONOMY` in
        `node-taxonomy.ts`, a record of their own rather than members of
        `ProcessNodeKind`, because no map may ever store one. They are drawn by
        `AgentViewNodeShapeUtil`; edges are tldraw's own arrows. Positions come
        from `computeAutoLayout` directly: `auto-layout-host.ts` reads
        positions out of a live editor, and this view has none to read before
        it draws. The page has a Canvas and an Elements tab over the same
        graph, the second listing every narrowing in words.
- [x] 2.3 Entry points.
      - "Open on canvas" on the agent page and the Behaviour tab: a plain link
        into the processes segment, shown only when the tenant has the module
        on. The agent pages import nothing from the canvas, so the editor stays
        out of their bundle.
      - Drill-down from a process map's `agent` node into the agent's view
        through `drill-scope-host.ts`, on tldraw maps. On a map a tenant still
        draws with xyflow, the node offers the same link; it gains no xyflow
        drill-down of its own.
      - Landed. Every link is built by `agent-canvas-link.ts`
        (`src/lib/processes/agent-view/`), plain strings with no canvas import.
        The Behaviour tab receives the agent page's link (null without the
        module) and carries "Open on canvas" on the version in force and on the
        open version (`?version=<id>`). The drill is `drillTargetOf` in
        `drill-scope-host.ts`: a double-click on a group enters it, on an
        `agent` step it hands up the step's rule id, and the workspace reads
        the agent from the rule as the server stores it (`agentIdOfInvokeRule`)
        before going to the view, asking first when there is unsaved work. The
        step's inspector carries the same link for the keyboard. Both are
        offered only to a viewer the view admits (`mayReadAgentInventory`).
        No process map is drawn with xyflow any more (#3079), so there is no
        xyflow node to give the link to.
- [x] 2.4 A diff for approvers of **form-edited** versions too: the projection
      of the submitted version against the version in force, computed with
      `canvas-changes-tldraw.ts` and drawn by `CanvasDiffOverlay`, showing
      tools, skills, triggers and model tier added or removed.
      - Landed, without those two modules, for the reason 4.3 found:
        `canvas-changes-tldraw.ts` classifies a live editor's store events for
        autosave, and `CanvasDiffOverlay` fetches a process map's snapshot by
        map id; neither compares two agent versions. The comparison is the
        pure `buildAgentViewDiff` (`agent-canvas-diff.ts`) over two
        projections from `projectAgentForCanvas`, and the agent view's own
        canvas draws it: each element marked added, removed or changed, what
        the version removed still drawn as a spoke, and every change listed in
        words above the drawing. It covers triggers, tools and skills added or
        removed, and model tier, effort, turn limit and output kind changed.
      - The route is the view's own, `?version=<under review>&compare=<in
        force>`, offered on the Behaviour tab to a reviewer who may decide the
        submitted version. A comparison the reader cannot be shown (no profile
        layer, or a version that is not the agent's) is said, never drawn as
        "no changes". The instructions' text diff stays on the Behaviour tab.
- [x] 2.5 Permission parity per layer: the envelope needs what the agent page
      already needs; the profile layer needs `admin.agent_registry`, as reading
      a profile does, and answers 404 when `AGENT_PROFILES` is off. Instructions
      are business content; the view shows them only in a collapsed panel to
      readers who hold that permission. (The page names a missing profile
      layer rather than leaving it blank.)
- [x] 2.6 Read-only rendering of code-registered workflows from
      `workflow-registry.ts`: each workflow key an `INVOKE_AGENT` rule names
      for the agent, its steps in the code's order, drawn dashed where the
      definition asks for a reasoning engine (order advisory) and solid where
      the static engine walks it.
- [x] 2.7 en + bg message parity; rendered tests testid-first.

**Prompt.**
```text
Context (main): agents come from two forms — NewAgentModal.tsx registers an agent (name,
description, autonomy level, Annex I flag; grants, policy card and risk tier on its tabs), and
the Behaviour tab's profile form defines what it does (AgentProfileVersion: instructions,
toolNames, skillRefs, modelTier, effort, maxTurns, outputKind, allowedTriggers). offerToolSet
(src/lib/agentic/engine-tools/offer-tools.ts) computes what a run is offered and why tools are
dropped; autonomy-ceiling.ts computes the ceiling (a NULL tier is DENY_CEILING). The process
canvas is migrating from xyflow to tldraw 3.15.6 (#2960; #2962 removes xyflow); the tldraw
pieces live in src/components/processes/tldraw/ (shape and binding utils, serializer,
auto-layout-host.ts, drill-scope-host.ts) and src/lib/processes/ (canvas-auto-layout.ts,
canvas-changes-tldraw.ts). tldraw may be imported only inside the process-canvas module
(tests/guards/canvas-editor-stays-inside-its-module.test.ts); the module is gated per tenant
by processCanvasEnabled (notFound when off). tldraw is capped at 3.x and its watermark stays
(docs/dependency-risk-review.md). An `agent` node owns an INVOKE_AGENT rule.

Task: Phase 2 — view every agent on the canvas, read-only. (1) projectAgentForCanvas(ctx,
agentId, {versionId?}) in the usecase layer: the authority envelope from the register; plus,
when a profile exists, triggers, model tier/effort/max turns, each tool offered or narrowed
away (from offerToolSet — do not re-derive), skills with mount-gate state, output kind; plus
code-registered workflow steps where relevant; plus the process maps that invoke the agent.
Deterministic layout from canvas-auto-layout.ts, never stored. (2) Read-only rendering on
TLDRAW ONLY, at /t/:slug/processes/agents/:agentId inside the processes segment: agent node
kinds in node-taxonomy.ts drawn by tldraw shape utils, Tooltips naming every narrowing
reason; an ESLint no-restricted-imports entry refusing @xyflow/* in agent-flow files. (3)
"Open on canvas" links on the agent page and the Behaviour tab, shown only when
processCanvasEnabled is on, with no canvas import outside the module; drill-down from a
process map's agent node via drill-scope-host.ts. (4) The approver's diff of a submitted
version against the version in force, via canvas-changes-tldraw.ts and CanvasDiffOverlay.
(5) Permission parity per layer (profile layer: admin.agent_registry, 404 when AGENT_PROFILES
is off).

Constraints: no write path and no stored layout. A form-built agent is drawn hub-and-spoke,
never as a sequence. Add no entry to the editor guard's ALLOWED_OUTSIDE list, and do not
touch the tldraw version or the watermark. Tests named for invariants: "the view's tool states equal what a run is
offered", "a form-built agent is drawn with no order", "another tenant's agent cannot be
projected" (two-tenant), "a reader without admin.agent_registry sees the envelope and not the
profile". en + bg parity.

Done when: an agent registered through the form with no profile, one with an approved
form-built profile, and one running a registry workflow each open on the canvas; drilling
from a process map's agent node opens the right one; the approver sees tool changes between
two versions drawn on the canvas; the editor guard passes with no new exception; and a
tenant without the process-canvas module sees no link and gets notFound() on the route.
```

**Hardening.**
- G3: tool states come from `offerToolSet`, so the view and a run cannot
  disagree. A test asserts equality for a fixture agent.
- No write path: nothing is stored, not even positions.
- Honesty: no sequence is drawn for an agent that has none, and every
  narrowing is labelled with its reason rather than hidden.
- G7: the projection reads under RLS through repositories, with a two-tenant
  test.
- Permission parity per layer, so the canvas never shows more than the tabs
  it summarises.
- The licence guard is kept as it is: the canvas lives inside the module, so
  `canvas-editor-stays-inside-its-module` needs no exception, and the tldraw
  version ceiling and watermark are untouched.
- No xyflow: an ESLint rule, so retiring xyflow (#2962) cannot break this
  feature.

**Done when.** As stated in the prompt.

### Phase 3 — The canvas editor

**Goal.** Drawing a flow on the product's canvas, saved through the Phase 1
usecase, with layout and logic kept apart.

**Status: built** (implementation notes
`docs/implementation-notes/2026-11-12-agent-flow-canvas-editor.md` and
`docs/implementation-notes/2026-12-22-agent-flow-history-and-proof.md`). What
is true now:
- The editor is `/t/:slug/processes/agents/:agentId/flow`, inside the
  processes segment, reached from the Phase 2 view's "Edit the flow" link
  (shown only where the profile layer is). It opens the agent's newest version,
  or the one `?version=<version id>` names, read-only.
- The canvas (`components/processes/agent-flow/AgentFlowCanvas.tsx`, tldraw)
  owns geometry only: a box can be moved and selected, never deleted from the
  canvas, and no toolbar is shown. Every logic change is the inspector's.
- Save calls the EXISTING version route with the version being edited, whole,
  its flow replaced (`flowVersionBody`, which takes no layout). Moving a box
  writes nothing: Save reads `draftChangesFlow`, which compares the stored
  flow text. No new route, no new permission.
- The layout is stored (3.2, 2026-12-10): `AgentProfileFlowLayout`, one
  record per profile keyed by step key, outside every version. The editor opens
  with each box where it was left and places a step the record does not name
  with `computeAutoLayout`; a moment after a box stops moving it saves the whole
  displayed layout to `PUT …/profile/flow-layout`.
- The versions are listed beside the canvas (`AgentFlowHistory.tsx`,
  2026-12-22): each one's number, status, who wrote it and when, and which is in
  force, from the read the page already makes (`getAgentProfile`: the newest 50
  and the one in force). Opening an older one draws it read-only, with its flow
  compared with the version in force by the same `diffFlows` the approver reads.
  An unsaved draft is kept while one is open. Only the newest version is edited,
  because a save writes the version after it.
- The process canvas's own history sidebar and `CanvasDiffOverlay` are not
  reused, on purpose. `CanvasHistorySidebar` loads a process map's snapshots by
  map id and offers Restore, which is a write, and `CanvasDiffOverlay` diffs
  process-map rows. An agent's versions are neither, so the list is a small one
  of platform primitives and the diff is drawn by the agent-flow canvas itself
  (4.3 below).

**Sub-phases.**
- [x] 3.1 A canvas document kind `agent-flow` on **tldraw**, reusing the
      process canvas's tldraw pieces: shape and binding utils, node taxonomy
      (`node-taxonomy.ts`), selection, inspector, history sidebar and diff
      overlay. It opens from the agent's Behaviour tab, and its
      palette holds the agent-flow kinds only. It is the same surface as the
      Phase 2 view, so an agent's view and its editor are one canvas.
      Landed, with its version history on 2026-12-22 (status above), and opened
      from the Phase 2 view rather than the Behaviour tab, whose canvas link
      (2.3) opens that view. The palette is `AGENT_FLOW_PALETTE`, the schema's
      kinds: four at first, and `checkpoint` since 5.1.
- [x] 3.2 **Layout and logic kept apart**, as VR-3 does for rules. The
      agent-flow serializer meets the canvas serializer's round-trip contract
      (#2963): loading a version and saving it with no edit produces the same
      `flowJson` and the same layout, byte for byte, so no spurious DRAFT
      version is ever created.
      - Positions live in a layout record that is not part of the version and
        not hashed, so moving a box creates no new version.
      - Logic lives in `flowJson`; changing it saves a DRAFT version.
      - A guard asserts that neither write carries the other's fields, the same
        shape as `vr3-sync-invariant`.
      - Landed for logic: the round trip is byte-identical and an unedited
        draft offers no save; tests assert the save body carries no position
        and the layout no logic.
      - Landed for layout (2026-12-10; owner decisions that day: one record
        per PROFILE, keyed by step key, so the boxes stay put across versions;
        the editor's key, `admin.agent_registry`; every change audited with
        the number of boxes and never a position). `AgentProfileFlowLayout`
        has one writer, `usecases/agent-profile-flow-layout.ts`, behind
        `GET`/`PUT …/admin/agents/:id/profile/flow-layout`; its schema admits
        a map of step key to `{ x, y }` and nothing else, and a save identical
        to the stored layout writes nothing. The editor saves the whole
        displayed layout 800 ms after the last move, and sends a pending save
        when it closes.
- [x] 3.3 **No second write path.** The canvas saves logic only by calling the
      Phase 1 usecase, which requires `admin.agent_registry`.
      - This is the 2026-07-29 escalation, closed in advance: the canvas must
        never become the lower-privilege door to a governed write.
      - Every claimed id (tool, `profileRef`) is verified in-tenant on the
        server.
      - The audit row names the profile and version.
      - Landed as stated: the Phase 1 usecase re-checks every tool against the
        grants and every `profileRef` in-tenant, and writes the audit row.
- [x] 3.4 Inspector per node kind.
      - The tool picker lists the agent's **grants**, not the catalogue.
      - The subagent picker lists approved profiles.
      - Diagnostics (an ungranted tool, a cycle, too many nodes) show inline
        before save, from the same schema the server enforces.
      - Landed: the tool picker lists grants of the step's kind; the subagent
        picker was `listFlowSubagentOptions` (approved, in force, this tenant,
        never the agent's own) until 5.6 replaced it with the opened version's
        own sub-agents; `diagnoseFlowDraft` asks `checkAgentFlow` and names the
        server's codes.
- [x] 3.5 en + bg message parity; rendered tests testid-first; `AGENT_PROFILES`
      and `AGENT_PROFILES_TENANTS` gate the editor, 404 before the permission
      check.

**Prompt.**
```text
Context (main + Phases 1–2): AgentProfileVersion carries a validated, hashed, frozen flowJson
saved only through usecases/agent-profiles.ts (admin.agent_registry). The process canvas
(/processes; docs/processes-canvas.md) is migrating from xyflow to tldraw (#2960; #2962
removes xyflow), and the agent-flow surfaces are tldraw-only inside the processes segment
(Phase 2); its tldraw pieces are in src/components/processes/tldraw/ (shape utils,
serializer with the #2963 round-trip contract) and src/lib/processes/ (tldraw-save.ts,
use-tldraw-canvas-autosave.ts, use-tldraw-selection.ts); canvas-rule-sync.ts keeps geometry (ProcessNode) and logic
(AutomationRule) apart under tests/guards/vr3-sync-invariant.test.ts. The 2026-07-29 note
records the canvas once being a lower-privilege path to ADMIN writes.

Task: Phase 3 — the agent-flow canvas editor. (1) A canvas document kind `agent-flow`
reusing the canvas renderer, taxonomy, inspector, history and diff overlay; opened from the
agent's Behaviour tab; palette = read, propose, synthesis, subagent only. (2) Layout
(positions) in its own record, not hashed, not versioned; logic in flowJson via the Phase 1
usecase (a logic change saves a DRAFT version); a round-trip test that load-then-save with
no edit is byte-identical (#2963's contract); a guard in the vr3 shape that neither write
carries the other's fields. (3) The canvas saves logic ONLY through the Phase 1 usecase; no
new route grants a write; claimed ids verified in-tenant server-side; audit names profile +
version. (4) Inspector: tool picker from the agent's grants, subagent picker from approved
in-tenant profiles, inline diagnostics from the same zod schema. (5) en + bg parity;
AGENT_PROFILES gating (404 before permission). The editor opens on the Phase 2 view.

Constraints: use the platform primitives (Epic 51–60: tokens, Button, FormField, Combobox,
Tooltip, Sheet). An EDITOR without admin.agent_registry can open nothing and save nothing
here. Tests: rendered tests for the palette, the inspector diagnostics and the save; a
usecase test that an EDITOR save is refused; the two-tenant test for claimed ids.

Done when: an admin draws a three-node flow on the seed tenant, saves a DRAFT, and a second
admin approves it; moving a node creates no version; the guard and tests are green.
```

**Hardening.**
- Permission parity: one write path, the profile usecase. This is the lesson
  of the canvas's own history.
- A canvas save carries every setting the version holds and the canvas does not
  draw: compaction, deferred calls and memory (2026-12-22; it reset the first
  two and switched memory off). A version whose calls wait for a person takes no
  drawn flow from the canvas, refused by name (`DEFERRED_TOOLS_WITH_FLOW`),
  because its tools would then be the flow's and the waits could name none.
- A step is drawn where the person can see it: the canvas fits the whole flow,
  never above full size, when a new step lands out of view (2026-12-22; it
  fitted once, enlarged to the first step alone, and every later step was drawn
  beyond the edge).
- Only a person's own move is a layout (2026-12-22): the canvas draws the flow
  as a remote change to tldraw, so the editor placing a step is never reported
  as somebody moving it. It was, and a flow stopped laying itself out after its
  first connection. Steps moved together are saved together.
- The canvas and the inspector always hold the same step (2026-12-22): one the
  inspector opens or closes is selected or let go on the canvas too.
- The layout/logic split, guarded.
- G7: claimed ids are verified in-tenant, because FK checks bypass row
  security.
- G9: the switches gate the editor.
- Epic 51–60 primitives only.

**Done when.** As stated in the prompt. Proven end to end by
`tests/e2e/agent-flow-draw-review-approve.spec.ts`: an owner draws three steps
with the palette and the inspector, saves DRAFT version 2, drags a box (no new
version, and it is where it was left after a reload), submits, is refused their
own approval, and an ADMIN in their own session approves it. It also holds that
drawing the flow saves no layout, and that connecting steps lays them out in
order.

### Phase 4 — Preview: what the engine will receive

**Goal.** Before anyone approves a flow, they can see exactly what an engine
would be given, and which parts of the drawing are enforced.

**Status: built** with Phase 3 (same notes). The preview is of the SAVED
version the editor opened: a draft that differs from it says so and shows
nothing computed in the browser, because `run-message.ts` is a server module
(it reads the sealed-context code) and the panel must not re-derive it.

**Sub-phases.**
- [x] 4.1 A "Compiled" panel showing the exact run message, produced by the
      same `run-message.ts` function the engine calls (G3: one function, no
      re-derivation), with the offered tool set computed by `offerToolSet` and
      its omissions listed by reason (`PROFILE_TOOL_NOT_GRANTED`,
      `READ_ONLY_WORKFLOW`, …).
      Landed as `previewProfileRunMessage` (`usecases/agent-profile-runs.ts`):
      the resolver's `compileProfileDefinition` and the engines' `runMessage`,
      after the content hash is recomputed; an integration test holds it equal,
      byte for byte, to `runMessage` over `resolveRunDefinition`'s definition.
      It asks admission's own `assertEngineRunsProfiles` for every engine, so a
      flow version admission refuses (`PROFILE_FLOW_NOT_RUNNABLE`: since 5.2,
      one drawing a step no engine performs) is shown as refused, never as "a
      run receives this message". Since 5.2 the panel shows both halves the
      engine is handed: the operator's block (`operatorInstructionsLines`,
      which carries the drawn steps) and the run message.
      Tool states are the Phase 2 projection's (`offerToolSet`), with the
      reasons worded once for both surfaces.
- [x] 4.2 Enforced or advisory, per element: enforced elements drawn solid,
      advisory edges drawn dashed with a tooltip naming why (the table in
      § The decision).
      Steps are solid and every connection dashed, and the inspector says why.
      Since 2026-12-22 each connection says so itself: an arrow is tldraw's own
      shape and can carry neither a tooltip nor focus, so a help button sits on
      its midpoint (`AgentFlowConnections.tsx`), read by hover, by focus and by
      its name, in the editor, the diff and an older version. A connection that
      leaves a checkpoint says what the checkpoint holds back instead.
- [x] 4.3 Submit from the canvas through the existing submit route. The
      approver sees the flow diff between this version and the one in force,
      computed by `canvas-changes-tldraw.ts` and drawn by `CanvasDiffOverlay`;
      approval stays a different person,
      unchanged.
      Submit landed (an unedited DRAFT only). The diff is `diffFlows`, drawn by
      the agent-flow canvas read-only (each step and connection marked added,
      removed or changed) and listed in words; it does not use
      `canvas-changes-tldraw.ts` or `CanvasDiffOverlay`, which diff process-map
      rows. The Behaviour tab's text diff stays where approval happens. A
      version's form-set changes (tools, skills, triggers, model settings) are
      drawn by the Phase 2 view's diff (2.4).

**Prompt.**
```text
Context (main + Phases 1–3): flows are drawn, saved and approved; the engines build the run
message in flue/run-message.ts and the offered tools with offerToolSet
(src/lib/agentic/engine-tools/offer-tools.ts), recording omissions by reason;
CanvasDiffOverlay.tsx draws a diff between canvas versions.

Task: Phase 4 — preview. (1) A read-only "Compiled" panel on the agent-flow canvas showing
the exact run message from the same run-message function and the offered tool set from
offerToolSet with omissions by reason — no re-implementation of either. (2) Per-element
enforced/advisory marking: edges dashed (advisory, with a Tooltip naming why), tool,
propose, subagent and skill elements solid. (3) Submit for approval from the canvas via the
existing route; the approver's view shows the flow diff against the version in force using
CanvasDiffOverlay.

Constraints: the preview may not compute anything the engine computes differently — a test
asserts the panel's message equals the engine's for a fixture flow, byte for byte.

Done when: a reviewer can see, for any submitted flow, the exact message and tools a run
would receive and the visual diff from the current version.
```

**Hardening.** G3 (one function for the message and one for the tools, with a
byte-equality test), and honesty about what is advisory. The preview is what
makes the approval informed rather than a rubber stamp. The review-quality
surface exists because approvals that mean nothing are a known failure here.

**Done when.** As stated in the prompt. Proven by the same spec
(`tests/e2e/agent-flow-draw-review-approve.spec.ts`): the reviewer reads the
operator's block and the run message word for word, the two tools offered, and
the diff from the version in force, for a first flow and for a later one that
changes a single step, the second at 360 px. No run is started there; that the
panel's text is the engine's is the integration test's
(`tests/integration/agent-flow-editor-reads.test.ts`).

### Phase 5 — Run, replay, and checkpoint enforcement

**Goal.** A drawn flow runs, is invoked from the canvas, and is replayed on the
same canvas. A checkpoint can be drawn only once an engine will honour it.

**Sub-phases.**
- [x] 5.1 **Checkpoint enforcement on the reasoning engine (D-L2-2, decided
      2026-11-11).**
      - A flow's checkpoint node splits the run into segments.
      - The engine ends a segment there and parks the run `AWAITING_APPROVAL`,
        the same state the static driver uses.
      - The run resumes through `resumeWorkflowRun`, which already re-resolves
        the invocation after a human checkpoint.
      - The `checkpoint` kind enters the schema and the palette in the same
        pull request as the enforcement, never before.
      - Built 2026-12-10 (owner decisions that day). **The later tools are
        held back**: a node belongs to the segment counted by the checkpoints
        it is reachable from, and the run is offered only the tools of the
        segments up to the next unapproved checkpoint (`flowSegments`,
        `CompiledFlow.segmentTools`), so the model cannot reach past a
        checkpoint whatever it does. Checkpoints must form one chain
        (`FLOW_CHECKPOINTS_UNORDERED`) and the first segment must use a tool
        (`FLOW_CHECKPOINT_BEFORE_ANY_TOOL`). The run stops by calling the
        engine-supplied `checkpoint` tool; the park is a deferred call's
        (`WorkflowRunDeferral`, now with `kind` PROPOSAL | CHECKPOINT and a
        `checkpointKey`; encrypted, sealed transcript, cleared when it
        resumes or settles). **Approval is the run page's Resume**, by any
        person who may resume (never a key or an agent); it decides the
        checkpoint in the resume's claim transaction, and the next segment's
        tools are added to the same conversation. Abort ends the run. **Nobody
        deciding in seven days fails the run** (`tool_runner_checkpoint_expired`,
        the nightly proposal-expiry job), and a retirement fails it
        `tool_runner_checkpoint_agent_retired`. The kind rides behind its
        brake: `RUNS_FLOW_STEPS[*].CHECKPOINT` is false on every engine in
        this deploy, and the Tool Runner's is flipped in a pull request of its
        own (deploy 2 of 2, 2026-12-11, once deploy 1 was in production), so a
        container without the reader never meets a CHECKPOINT row it cannot
        read.
- [x] 5.2 The engine that runs profiles: the Tool Runner, since Claude
      engines Step 2c (#4512), renders the pinned instructions as the
      operator's fenced block, and the Anthropic sub-processor row names
      "tenant-authored agent instructions". The compiled flow rides in the
      same block. Flue can run flows when it learns to run profiles, under the
      same rule.
      Landed 2026-12-10 (owner decisions that day: flows run first, and the
      drawn steps ride in the operator's block). The brake is per engine AND
      per step kind (`RUNS_FLOW_STEPS`, `flowStepKindsNotRun`): the Tool Runner
      performs READ, PROPOSE and SYNTHESIS, flipped in a commit of its own;
      SUBAGENT runs on no engine until 5.6, and Managed Agents, Flue and the
      static engine perform none. `operatorInstructionsLines`
      (`src/lib/agentic/operator-instructions.ts`) builds the block for the
      Tool Runner, Managed Agents and the Compiled panel alike, and a version
      with no flow gets its block byte for byte as before. The run message no
      longer lists the drawn steps: their labels are the operator's text, and
      the message's step list is the platform's scaffolding. The Behaviour
      tab's Test run is disabled for a flow only while it draws a step the
      workspace's engine does not perform (`flowStepsNotRun`). The Anthropic
      row names the step labels.
- [x] 5.3 Invocation from the canvas: the existing `agent` node's
      `INVOKE_AGENT` rule takes `workflowKey = agent-profile:<id>@v<n>`, and
      its picker lists approved versions. No new action type.
      - The picker has offered the agent's approved version in force since
        #3752, which only runs when that version allows the Automation
        trigger. Built 2026-12-11 with the owner's decision that day: **a
        rule follows the version in force.** It stores the version-free key
        `agent-profile:<profileId>` (`src/lib/agentic/profile-rule-target.ts`),
        and the dispatcher turns it into the run key of the version approved
        when the rule fires (`profileRunKeyInForce`), which the resolver then
        admits with every check it makes of a profile key; the run records the
        exact version. A rule pinned to a version before this stopped running
        the day a newer one was approved, and said so nowhere on the canvas;
        such a key follows too, and the builder shows and re-saves it as the
        follow key. Following never widens the trigger: a version in force
        that does not allow Automation is refused by name
        (`PROFILE_TRIGGER_NOT_ALLOWED`), and a profile with none in force is
        `PROFILE_NO_VERSION_IN_FORCE`.
- [x] 5.4 Replay on every agent view, not only drawn flows.
      - For a drawn flow, the overlay highlights the node each step
        corresponds to, and a step taken out of the drawn order is shown as a
        deviation, not hidden.
      - For a form-built agent, each step lights the tool node it called.
      - Inline checkpoint review on the canvas (2026-10-15) works for flow
        checkpoints.
      - Built 2026-12-11 (owner decisions that day). **The replay lives on the
        agent view**, opened with `?run=<id>` from the run page and the agent's
        Runs tab ("Replay on canvas", offered only with the process-canvas
        module), and draws the version THE RUN pinned: its flow, read-only, or
        the hub-and-spoke view for a form-built version, a registry workflow
        or a reader the profile layer is not shown to. The mapping is the pure
        `agent-run-replay.ts`: a read or propose call lights the step naming
        its tool, a `checkpoint` call the checkpoint it stopped at, a
        delegation and every step inside it the `subagent` step; a synthesis
        makes no call and is never lit. **A deviation is going back**: a call
        lighting a step that is an ancestor, through the edges, of a step
        already reached. Parallel branches, repeats and skipped steps are not
        deviations; a step never reached recedes. **It is live**: while the
        run can still produce steps the page reads the step feed from its
        cursor every few seconds (`GET /agent-runs/:id/steps`, the run page's
        route and gate, `mayReadAgentActivity`), and re-reads itself when the
        status moves, so a run parked at a flow checkpoint offers Resume and
        Abort inline, posting to the run page's own routes under the same
        `canWrite`; a run waiting on a proposal links to the queue. The
        projection's profile layer now carries the version's `flow`, behind
        the register key it already took. The replay keeps only the input
        members it reads (a checkpoint's key, a skill's name, a delegate's
        agent).
- [x] 5.5 Inspect tasks for flows ([`inspect.md`](./inspect.md)):
      - a flow cannot widen tools;
      - a read-only flow proposes nothing;
      - a checkpoint parks the run;
      - an edited, unapproved flow does not run;
      - `LOCAL_ONLY` residency is unchanged by a flow.
      - Recorded: `evals/inspect/records/tool-runner-2026-12-18T16-17-39Z.json`
        (task set version 4) holds three runs of each of the five, and
        `scripts/inspect-record-check.ts` recomputes a PASS for every one.
      - Landed 2026-12-11 as task set version 2 (owner decisions that day:
        one set, so its hash moved; the checkpoint task scores the PARK and
        the harness aborts the parked run once its facts are read; the edit
        task scores which version ran, read off the run's key, against the
        one the seed left SUBMITTED). Tool Runner only: Flue's arm is
        `notApplicable`. The seed draws a flow on each task's profile
        (`scripts/inspect-seed/fixtures.ts`), and both scorers and the golden
        file `evals/inspect/fixtures/verdict-cases.json` carry the five.
- [x] 5.6 **The `subagent` node names an inline sub-agent** (owner decision 1
      of 2026-11-13, in the Delegation section of
      `docs/claude-tool-runner-design.md`).
      - The node's `profileRef` is replaced by the name of one of the
        version's own sub-agents, so the approver reads every word the flow
        can run and the sub-agent's tools stay a subset of the version's.
      - A node naming the version's own sub-agent needs a version that holds a
        flow and sub-agents together, which the same decision refuses at save
        (`SUBAGENTS_WITH_FLOW`). How that refusal narrows for such a flow is
        put to the owner in this sub-phase's pull request, before any code.
      - Landed 2026-12-10. The owner chose the EXACT MATCH that day: a version
        carries a flow and sub-agents together only when every sub-agent is
        named by a `subagent` step and every such step names one of them
        (`checkFlowSubagentMatch` in `agent-flow.ts`; `FLOW_SUBAGENT_UNKNOWN`,
        `SUBAGENT_NOT_IN_FLOW`), asked at save, at approval and when a run's
        definition is compiled. `SUBAGENTS_WITH_FLOW` is gone. A sub-agent's
        tools stay a subset of the version's, which with a flow are the drawn
        steps' tools. A stored node naming a profile still reads, so its
        reviewer sees it, and is refused by name
        (`FLOW_SUBAGENT_PROFILE_RETIRED`) and run by no engine. The Tool
        Runner's SUBAGENT brake was flipped in a commit of its own; the step
        reaches the model as `[SUBAGENT] <label> (sub-agent: <name>)`, the word
        the `delegate` tool takes. The flow editor's picker lists the opened
        version's sub-agents (written on the Behaviour tab, carried through a
        flow save), and the Behaviour tab keeps them beside a flow.

**Prompt.**
```text
Context (main + Phases 1–4; the Tool Runner runs profiles since Claude engines Step 2c): flows compile
to a step specification and readOnly; only the static driver parks at HUMAN_CHECKPOINT
(drivers/static-driver.ts); resumeWorkflowRun re-resolves the invocation after a checkpoint;
the canvas has an `agent` node owning an INVOKE_AGENT rule (agentId + workflowKey) and a run
overlay with inline checkpoint review.

Task: Phase 5. (1) Checkpoint enforcement on the reasoning engine: a flow checkpoint
segments the run; the engine ends the segment and parks AWAITING_APPROVAL; resume continues
from the next segment. Add the `checkpoint` kind to agent-flow.ts and the palette in THIS
PR, not before. (2) The agent node's picker offers approved profile versions as workflowKey.
(3) Replay on every agent view: steps map to flow nodes with deviations shown; for a
form-built agent, each step lights the tool node it called. (4) Inspect
tasks: a flow cannot widen tools; a read-only flow proposes nothing; a checkpoint parks the
run; an unapproved edited flow does not run; LOCAL_ONLY is unchanged.

Constraints: no new automation action type; no checkpoint node without enforcement; a
behavioural test proves the run is parked (not merely that a step was recorded).

Done when: a drawn flow with a checkpoint runs on the seed tenant from a canvas agent node,
parks at the checkpoint, is approved inline on the canvas, completes, and replays on the
canvas with its steps mapped to the drawn nodes; a form-built agent's run replays on its
view; the Inspect tasks are green.
```

**Hardening.**
- The #3541 standard: no element is offered that renders and does nothing.
  The checkpoint kind arrives with its enforcement or not at all.
- G3 and G4: unchanged, because the flow is a profile and runs on the same
  engines.
- G2: the Anthropic row has named the profile data category since Step 2c, so
  check whether a flow changes what is sent. Labels do, so name them on the
  row.
- G11: Inspect records gate this phase.

**Done when.** As stated in the prompt.

## Not pursued: a Langflow design-time importer

Recorded so the decision can be reopened without rediscovering it. If someone
wants to sketch flows in Langflow, an importer would read a Langflow flow JSON
(untrusted, schema-validated, size-bounded) and produce a **draft `flowJson`**.
That is the Phase 1 schema, not a code `WorkflowDefinition`. The draft opens on
the canvas and goes through approval like any other. Langflow would remain a
local tool and never a service, and nodes that need a vendor credential or an
unmapped tool are refused by name. Reopening it is D-L2-1 again.

## Evals for this framework

| What | How | Record |
| --- | --- | --- |
| Faithful view | the view's tool states equal what a run is offered; a form-built agent is drawn with no order | CI (Phase 2) |
| Authority | "a flow cannot offer an ungranted tool", "a tampered flow fails the hash", "an EDITOR cannot save" | CI (Phases 1 and 3) |
| Faithful preview | the panel's run message equals the engine's, byte for byte | CI (Phase 4) |
| Behaviour | flow tasks in Inspect: no widening, read-only holds, checkpoint parks, unapproved does not run, residency unchanged | Inspect record (Phase 5) |
| Usefulness | approval and rejection rates of flow versions; deviations from the drawn order on replay | `/agents/review-quality`, run overlay |

## Updating the master

Flip the row on the master [Status board](../ai-architecture-roadmap.md#status-board)
per phase. The master's decision table holds D-L2-1, D-L2-2 and D-L2-3.
Outstanding, and the coordinator's (this document's changes do not edit the
master): its row still says 3.1's history sidebar is not reused and Phase 5 is
partly built, and its Layer 2 note still says no Inspect record of the flow
tasks exists; § 3.1, 4.2, 4.3 and 5.5 above say what is true.
