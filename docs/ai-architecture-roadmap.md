inflect · ai architecture · master roadmap v2 · 2026-11-12

# The AI architecture roadmap: the v6 target, mapped onto the codebase

> **Status: living design** — the master roadmap for bringing inflect-compliance
> to the owner's target state, the "Enterprise AI SaaS Architecture Blueprint
> (v6)" ([`docs/ai-architecture/blueprint-v6.md`](./ai-architecture/blueprint-v6.md),
> received 2026-10-29). The plan is **complete without Layer 5**: complete
> means every roadmap outside Layer 5, and the capacity budget of the VM they
> run on, has reached its "Complete at" phase. Layer 5's model serving is
> optional work taken up after that, or never (owner, 2026-10-31).
> The **Current state** section is true today (verified at main 3.338.0,
> `a1c2f05c`; re-checked where it changed at 3.347.0, `e0e682e03`, on
> 2026-10-31, and again on 2026-11-12 against the integration of the
> 2026-11-11 wave, twenty-two work items on top of main 3.368.1, and on
> 2026-11-13 against #5361, the 2026-11-12 batch) and names
> what each layer already has. The
> **Roadmap** section is the plan: what complete means, a status board, the
> sequencing, the evals per layer, and the decisions the owner must take. Every framework the target
> names and the codebase lacks has its own child roadmap under
> [`docs/ai-architecture/`](./ai-architecture/) with phases, sub-phases,
> copy-paste prompts and hardening per phase; this document owns what is
> cross-cutting and is **updated in the pull request that changes a fact
> here**. If the code contradicts a fact here, the code wins and the pull
> request that finds it corrects this document.

## How to read this document

Three documents own three different things, and none repeats another:

| Owns | Where |
| --- | --- |
| The target as received | [`ai-architecture/blueprint-v6.md`](./ai-architecture/blueprint-v6.md) (historical: a record of the input) |
| What exists, the global rules, Layer 5's optionality, what complete means, the capacity budget, sequencing, the status board, the decisions | **this file** |
| Phases, sub-phases, prompts and hardening for one framework | `ai-architecture/<framework>.md` — one per missing framework (twenty roadmaps, listed in the status board, beside the blueprint record): eighteen from the blueprint, and two additions the owner made on 2026-10-30, [`web-bot-auth.md`](./ai-architecture/web-bot-auth.md) and [`mastercard-agent-pay.md`](./ai-architecture/mastercard-agent-pay.md). Two keep the filename of the framework the blueprint named after a decision replaced it, so links stay stable: `weaviate.md` plans the vector store (pgvector first, D-L4-1) and `ragflow.md` the document parser (Docling-class, D-L4-4) |

Two owner decisions of 2026-10-31 (D-L5-1) bind the whole plan:

- **Model usage goes through LLM API keys** on the existing external route, to
  providers on the sub-processor register. There is no self-hosting now: no
  GPU, no NIM, no vLLM deployment, and Modal is not adopted.
- **The plan is complete without Layer 5.** Every other roadmap names the
  phase at which it is complete, and none of those phases needs a GPU or a
  self-hosted model (§ What complete means). Layer 5's model serving
  (self-hosted models, GPUs) is optional and comes after completion, or
  never.

They replace the instruction of 2026-10-29, which planned Layer 5 on Modal for
Nemotron 3 Super. Both are designed in § Layer 5 is optional by construction;
[`modal-inference.md`](./ai-architecture/modal-inference.md) keeps the optional
Layer 5 plan under its old filename so links stay stable.

## The target, with status

Green is in production use on `main`, amber partly present (some of it runs,
or a seam is built and nothing runs through it yet), blue missing and part of
completeness (each has a child roadmap), slate dashed optional Layer 5 work
that starts only after every other roadmap is complete, grey dashed declined.
Requests enter at Layer 1 and descend; the evaluation row measures every
layer. A node turns green in the pull request that puts the framework into
production use, together with its status-board row.

```mermaid
flowchart LR
  subgraph EV["EVALUATION AND VALIDATION · measures every layer"]
    direction TB
    GA["Garak<br/>weekly and blocking (2026-12-21);<br/>inbound A2A shown 2026-12-22"]:::partial
    RA["Ragas<br/>Phases 0-3 built (2026-12-21);<br/>an issue per new revision,<br/>figures on /agents/reports"]:::partial
    AR["ARES<br/>calibrated judges"]:::todo
    IS["Inspect<br/>weekly and blocking;<br/>both engines' records on main"]:::done
    SB["SWE-bench<br/>no capability to measure"]:::declined
    HR["House eval records (ours)<br/>skills, identity-match"]:::done
  end

  subgraph L5["LAYER 5 · Runtime and infrastructure · model serving optional, after completion"]
    direction TB
    API["LLM API keys (ours)<br/>inflect-external, registered providers"]:::done
    MD["Self-hosted model route<br/>vLLM on a GPU VM, if taken up"]:::optional
    TT["Triton<br/>if taken up"]:::optional
    NIM["NVIDIA NIM<br/>proof of concept only, if taken up"]:::optional
    MO5["Modal<br/>not adopted 2026-10-31"]:::declined
    OS["OpenShell gateway<br/>collectors sandboxed"]:::done
    GW["TS API gateway (ours)<br/>Next.js routes + Compose"]:::done
    CAP["Capacity budget<br/>every container measured and limited;<br/>resize with the first crossing"]:::partial
  end

  subgraph L4["LAYER 4 · Knowledge and deep RAG"]
    direction TB
    RF["Document parsing<br/>Docling in the nightly window,<br/>fidelity eval nightly;<br/>awaits a PDF cited by page"]:::partial
    RT["Retriever<br/>multilingual-e5-small<br/>+ mmarco-mMiniLMv2-L12 on CPU,<br/>complete (2026-12-18)"]:::done
    WV["Vector store<br/>pgvector on in production,<br/>search_knowledge on;<br/>Weaviate conditional"]:::done
    LU["Langfuse<br/>not adopted, OTel-only, D-L4-5"]:::declined
    TR["Tool-shaped retrieval (ours)<br/>MCP read tools"]:::done
  end

  subgraph L3["LAYER 3 · Cognition and reasoning"]
    direction TB
    NR["Role axis<br/>built; worker runs the<br/>supervisor's model by<br/>choice, D-EV-16"]:::done
    NW["Nemotron as the worker<br/>if Layer 5 is taken up"]:::optional
    SW["Subagents, fan-out<br/>supervisor/worker shape"]:::partial
    CL["Claude engines<br/>Tool Runner on; Agent SDK designed"]:::partial
    CO["NVIDIA cuOpt<br/>declined, D-L3-3"]:::declined
  end

  subgraph L2["LAYER 2 · Orchestration and workflow"]
    direction TB
    LF["Agent-flow canvas on tldraw<br/>draw, review, run and replay, all phases done;<br/>runs on the Tool Runner; Langflow not adopted"]:::done
    FL["Flue<br/>phases 1-3 shipped"]:::done
    CV["Canvas, rule builder,<br/>agent profiles (ours)"]:::done
  end

  subgraph L1["LAYER 1 · Security, guards and alignment"]
    direction TB
    AG["AI Guard (ours)<br/>injection + egress"]:::done
    MO["NVIDIA Morpheus<br/>CPU detector built and measured,<br/>off by default"]:::partial
    NG["NeMo Guardrails<br/>provider seam built; no server;<br/>parked 2026-12-21"]:::partial
    NC["NemoClaw<br/>reference only; its two policy<br/>tightenings are in"]:::partial
    PR["Microsoft Presidio<br/>EN + BG record; PiiDetector seam;<br/>parked 2026-12-21"]:::partial
    WB["Web Bot Auth (added)<br/>vendor monitor signs, honours robots.txt;<br/>trust center counts verified agents;<br/>not yet registered"]:::partial
    MA["Mastercard Agent Pay (added)<br/>spending authority on the register;<br/>paying agents discovered, evidenced;<br/>Mastercard's API not open to us"]:::partial
  end

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef partial fill:#fef3c7,stroke:#b45309,color:#78350f
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef optional fill:#f1f5f9,stroke:#475569,color:#334155,stroke-dasharray:6 3
  classDef declined fill:#f3f4f6,stroke:#6b7280,color:#374151,stroke-dasharray:4 3
```

## Current state (true today)

Verified by direct inspection of `main` at 3.338.0 on 2026-10-29, and
rewritten where the 2026-11-11 wave changed it (re-read against the code of
its integration, 2026-11-12). Most of that wave is **seams**: a module, its
tests and its operator variables, off by default, with nothing deployed behind
it and nothing in the product calling it yet. Each bullet below says which.
Of the residuals from the 2026-10-09 audit of Flue Phase 1 (made against
3.164.1), F5 and F12 were re-verified and closed on 2026-11-11 against
3.364.1; F3 is unchanged, and is now recorded as a decision
([note](./implementation-notes/2026-11-15-flue-f3-telemetry-stays-hand-rolled.md)).

### Layer 1 — Security, guards & alignment

- **A deterministic AI guard with a three-arm outcome.** `src/app-layer/ai/guard/`
  (injection + egress scanners, patterns, policy, proposal guard);
  `guardUntrustedInput` / `guardEgress` / `assertGuardAllowed` /
  `assertNoReviewRequired`; `allow / flag / block` pinned by
  `flue-guard-outcome-has-arms`; `flag` latches review, `block` aborts,
  repeated blocks latch `AgentCircuitBreaker`.
- **The guard composes providers, worst-of** (NeMo Phase 1, 2026-11-11):
  `src/app-layer/ai/guard/providers/` holds a `GuardProvider` seam, the
  deterministic patterns as the first provider, and a NeMo Guardrails client
  read from `AI_GUARD_NEMO_BASE_URL` (operator config, never tenant-writable),
  composed worst-of behind the unchanged `GuardOutcome` (G4). An unreachable
  provider scans `suspicious` (`guard.provider_unavailable.<id>`), which is
  `flag` in both directions under `strict` and `balanced`, never `allow` and
  never `block` (G9): the call latches review rather than aborting, egress
  included. A tenant in `audit` mode records it and allows, as it does every
  verdict.
  With the URL unset the guard is byte-identical to before. No NeMo server is
  deployed (Phase 1.3, held by the capacity rule until C1), and three callers
  that scan inside a tenant transaction (A2A reply delivery, questionnaire
  autofill, risk suggestions) consult the patterns provider only, recording
  `notConsulted: ['nemo']`. The client dials the server through the
  in-deployment rule (`src/lib/ai/in-deployment-service.ts`, G6 as amended on
  2026-11-12), not `safeFetch`, so a NeMo container on the Compose network is
  reachable and an address outside the deployment is refused.
- **Applied three ways at the tool boundary** (`flue/tools-adapter.ts`):
  egress on args before the funnel; injection on results before context;
  egress on result text before a third-party provider. The engine-neutral
  tool core (`src/lib/agentic/engine-tools/`) carries the review latch and
  `runGuardedTool` for every engine.
- **Confinement for the product's own binaries**: NVIDIA OpenShell
  (`src/lib/agentic/openshell/` — transport, executor with no local arm,
  collector network policies with explicit ENFORCE, kill drill, policy drift;
  v0.1.6 pinned by checksum and digest; gateway VM provisioned 2026-10-29
  under a 5 USD/month cap; collectors fail closed, #4443). Model-written code
  is **not run yet**: the owner decided on 2026-12-19 that an agent may run
  code through one door, Inflect's `run_code` tool, with no network (D-L1-17,
  [`agent-code-execution-design.md`](./agent-code-execution-design.md)), and
  none of it is built. Flue's own sandbox family stays banned by import as a
  second door (`flue/refused-capabilities.ts`, 23 exports). Four OpenShell
  operator skills are vendored and reviewed.
- **PII is protected by encryption at rest and by field selection** (several
  sub-processor rows promise "no PII by construction"); nothing in the product
  detects PII in a payload. Secrets egress is scanned; persons are not.
  Presidio's Phase 0 is done (2026-11-11): D-L1-1's scope (external routes
  only; PERSON, EMAIL, PHONE, IBAN, ЕГН; LOCATION and ORG out of scope; EN +
  BG; `LOCAL_ONLY` not redacted), a seeded 85-case EN + BG fixture corpus
  (`tests/fixtures/pii/`), Bulgarian recognisers in the detector image's
  sources (`guards/presidio/`, which no CI job builds yet), and the first
  precision/recall record (`evals/pii/records/`), a development-set figure that
  is not yet a mount condition. The `PiiDetector` seam (Phase 1.2–1.4,
  `src/lib/ai/pii/`) is built: a stub default, a Presidio client on the
  in-deployment dial, an egress use that fails closed when the detector is
  unavailable, and a mount gate that registers the provider only with a passing
  record. No detector is deployed (Phase 1.1, held by C1), and no record can
  mount until a held-out corpus carries at least `PII_MIN_SUPPORT` cases per
  type and locale (D-L1-11).
- **Run input is scanned before any engine sees it** (F5, closed 2026-11-11,
  re-verified against 3.364.1). The admission scan in `startWorkflowRun`
  (#3468) runs before engine selection, and
  `tests/integration/run-input-scan-precedes-every-engine.test.ts` pins it for
  Flue and the Tool Runner. A `flag` verdict on run input refuses the run at
  admission; it does not park it for review (owner, 2026-11-12, D-L1-16).
- **The behaviour circuit breaker is hourly, and a daily fingerprint is built
  beside it** (Morpheus Phases 0 and 1). The breaker already watches an
  agent's hourly window (`AgentBehaviourWindow`: `PROPOSAL_RATE`, `TOOL_MIX`,
  `REJECTION_RATE`, `GUARD_BLOCK`); the gap was daily signals (read volume,
  tokens, runs, active hours). The `agent-fingerprint` job (01:53 UTC, in the
  existing worker, no container) baselines each agent over 14 to 28 days in
  `AgentBehaviourBaseline` and records `AgentBehaviourAnomaly` rows under RLS:
  z ≥ 4 raises a finding and z ≥ 8 latches the existing breaker with
  `BEHAVIOUR_ANOMALY`. It is off by default under `AGENT_BEHAVIOUR_DETECTOR` +
  `AGENT_BEHAVIOUR_DETECTOR_TENANTS`, with `AGENT_BEHAVIOUR_DETECTOR_LATCH` as a
  third key for the latch. It was measured on synthetic agents on 2026-12-22
  (Phase 0.2) and moved from a mean and σ to a median and MAD: about two false
  findings a year on a steady agent, and it still flags an agent that is busy
  one day a week or at month end nearly every time, so the latch key stays off
  for those. Its surface
  (Phase 1.3, 2026-11-12) shows the fingerprint on the agent page and in
  reports, and a person can accept a new baseline as normal, also for an agent
  with no breaker row.
- **Automated HTTP: the vendor monitor signs its requests, honours
  robots.txt, and a refusal is visible.** The product's only unattended crawler
  of third-party websites, the vendor monitor's TLS grade, goes through one bot
  seam (Web Bot Auth Phase 2, 2026-11-12): `botFetch` is `safeFetch`, following
  redirects one re-checked hop at a time, plus an honest User-Agent and an
  RFC 9421 signature whenever the deployment key is set. robots.txt is read per
  RFC 9309 and judged on every hop, same-origin redirects included: a disallow
  is `REFUSED` with reason `ROBOTS` and nothing on that path is requested, and a
  robots.txt that fails or answers 5xx counts as a complete disallow. A public
  page, `/bots/vendor-monitor`, says who the bot is. The seam is held by an
  ESLint single-seam rule and the SSRF guard's `BOT_SEAM_CALLERS`. Since 2026-11-11 it records why a fetch did not grade —
  `GRADED`, `REFUSED`, `UNREACHABLE` or `BLOCKED`, with the time, on
  `VendorMonitor` — counts it on `vendor_monitor.tls_fetch{provider,outcome}`,
  and the vendor page marks a stale grade stale. A DNS failure is
  `UNREACHABLE` and every 4xx is `REFUSED` (owner, 2026-11-12, D-L1-15).
  Web Bot Auth Phase 1 is built (Cloudflare's validator judges it weekly): an optional
  deployment-wide Ed25519 key (`WEB_BOT_AUTH_SIGNING_KEY`, with
  `WEB_BOT_AUTH_PREVIOUS_SIGNING_KEY`; absent means a 404 and nothing built) and
  a signed key directory at
  `/.well-known/http-message-signatures-directory`, its `keyid` the RFC 7638
  thumbprint, signed in-house on `node:crypto`. The wire format follows
  `draft-ietf-webbotauth-httpsig-protocol-01` (2026-10-29). The production key
  was set on 2026-11-13 and the directory is served. The request half of the
  conformance record is recomputed in CI against `web-bot-auth@0.3.0`. The
  directory's proof covers `content-digest` since 2026-12-21, so only the
  operator's registration is left (Phase 2.4). The public trust center verifies
  signed agents (Phase 3, 2026-12-21): a label, never authorization, counted by
  operator and day. [`web-bot-auth.md`](./ai-architecture/web-bot-auth.md) covers
  both directions; it is an addition to the blueprint (owner, 2026-10-30).
- **The register records an agent's spending authority** (Agent Pay Phase 1,
  partly). `AgentSpendingAuthority` holds a declared envelope reviewed by a
  second person; activation refuses `SPENDING_AUTHORITY_UNREVIEWED`, and a
  trigger on `RegisteredAgent` backs it; the kill switch and the owner-orphan
  kill request a spending suspension and open an `AGENT_SPENDING_SUSPENSION`
  task; widening an envelope raises a `SPENDING_AUTHORITY_WIDENED` finding.
  The harness contract refuses a card number as a secret (Phase 0,
  `harness-contract-rules.ts`). No card data exists anywhere in the product,
  and Inflect never holds a payment credential (D-L1-8). Discovery is built
  (Phase 2, 2026-11-12): the scanner's `code` source finds agents whose code
  can pay, reported under contract `inflect-agent-harness/4` (the DPIA's `/4`
  amendment is signed), and the ingest raises `SPENDING_AGENT_UNDECLARED` for a
  registered paying agent with no reviewed envelope. Only a reviewed envelope,
  or a person, closes it; a clean code read never does. Since 2026-11-20
  (#5333) the envelope has its routes, its card on the agent's page, a
  governance-pack row and a section in an AGENT campaign's reviewer pack, and a
  pack may propose withdrawing it, which a person accepts or rejects. Since
  2026-12-21 each agent's limits, reviews, findings and kills are filed monthly
  as evidence, and governance-pack report 7 lists the agents with spending
  authority by rail, with the basis for any zero (Phase 3). The register also
  records where an agent publishes its signing keys and checks that directory
  every day; one that cannot be used, on an agent with a live envelope, is a
  finding (Phase 2.4, 2026-12-22).
  [`mastercard-agent-pay.md`](./ai-architecture/mastercard-agent-pay.md) is the
  second addition to the blueprint (owner, 2026-10-30).
- Missing: a deployed second guard slice (NeMo server), a PII detector, the
  signing directory's registration. NemoClaw is reference-only by decision
  (D-L1-4); both collector-policy tightenings its Phase 1 took are in the
  policy and in the containment proof, and one real collection per cloud is
  left (1.4, #6467).

### Layer 2 — Orchestration & workflow

- **Flue is shipped through Phase 3.** `@flue/runtime 2.3.0` +
  `@earendil-works/pi-ai 1.4.0`; `src/lib/agentic/flue/` with
  `skills/` (ten skills under `docs/agent-skill-standard.md`, evaluation
  sets + records, mount gate), `subagents/` with fan-out policy and
  delegation gates, run SSE at `/agent-runs/[id]/stream`, `INVOKE_AGENT` in
  `AutomationActionType`. Eleven registered workflow definitions
  (`workflow-registry.ts`), two or more asking for the engine. Driver seam:
  `AGENT_DRIVERS` with `DRIVER_IMPLEMENTED` and `isReasoningEngine`,
  `recordedModeOf`, `runsProfiles` as `Record<AgentDriver, …>` so a third
  engine cannot be mis-recorded as STATIC (#4270). The dedicated `flue` CI job
  (ESM, `--experimental-vm-modules`) is a coverage contributor; the gate
  merges **nine** artifacts (the trailing argument to
  `check-merged-coverage.ts` in `ci.yml` is the authority).
- **Residuals from the 2026-10-09 audit, re-verified 2026-11-11 against
  3.364.1, and again 2026-11-15 against 3.387.2:** F3 is unchanged and is now
  RECORDED ([note](./implementation-notes/2026-11-15-flue-f3-telemetry-stays-hand-rolled.md)). The one-member
  `PERMITTED_FLUE_PACKAGES` allowlist (`['@flue/runtime']`, exact set equality
  against `package.json`) refuses `@flue/opentelemetry`, so Flue spans go
  through the tracer every usecase already writes to rather than a second
  exporter with its own sampling, retention and credentials. It is NOT what
  keeps content off those spans: subpaths of a permitted package are permitted
  by decision, `@flue/runtime/telemetry` among them, and that subpath ships the
  helpers that would put prompts, answers and tool arguments on spans —
  `tests/guards/flue-telemetry-carries-no-content.test.ts` is what refuses
  them, structurally, because a version that forwarded content would pass every
  functional test. A decision, not a gap. F12, the stale comment in `usecases/workflow-runs.ts` claiming no
  definition sets `driver`, is fixed. F5 is closed (Layer 1).
- **The canvas, the rule builder and agent profiles are the authoring
  surfaces.** Profiles (Claude engines Step 1a): approved by a second person,
  frozen by trigger, tools only narrow. Only the Tool Runner runs one (Step
  2c, #4512); Flue does not, by owner decision of 2026-10-26. The surface is
  behind `AGENT_PROFILES` + `AGENT_PROFILES_TENANTS`, or, with the variable
  unset, the workspace organization's own switch (#4557).
- **A drawn flow exists as data, and an agent can be viewed on the canvas,
  read-only** (agent-flow canvas Phases 1 and 2, 2026-11-11).
  `AgentProfileVersion.flowJson` is encrypted, frozen by trigger and covered by
  the version hash (still the `instructionsHash` column, unchanged for a
  version without a flow); with a flow, the version's tool list is derived
  from it, and the approver sees the flow as text, diffed against the version
  in force. Since Phase 5.2 (2026-12-10) a flow of read, propose and
  synthesis steps runs on the Tool Runner, its steps inside the operator's
  block, and since Phase 5.6 (the same day) so does a `subagent` step naming
  one of the version's own inline sub-agents, which the run's `delegate` tool
  runs; a version's flow and sub-agents must match exactly. A flow on any
  other engine, or with a step stored before 5.6 naming another profile, is
  refused `PROFILE_FLOW_NOT_RUNNABLE` naming the step kinds, at admission and
  on the worker's pinned path. A checkpoint node (Phase 5.1, 2026-12-10)
  holds the later steps' tools back until a person resumes the run, which
  parks on a checkpoint deferral; the Tool Runner performs it since
  2026-12-11, when its CHECKPOINT brake was flipped (D-L2-2). The read-only agent view lives at
  `/t/:slug/processes/agents/:agentId`, inside the process-canvas module, with
  its own node taxonomy (`AGENT_VIEW_NODE_TAXONOMY`); ESLint refuses
  `@xyflow/*` across the agent-flow paths.
- **A flow is drawn on the canvas and previewed** (agent-flow canvas Phases 3
  and 4, 2026-11-12). The editor saves a drawn flow as a new DRAFT profile
  version through the profile usecase and its permission, shows the engine's
  own run message and operator's block beside it, and puts the approver's diff
  in the editor. The panel says when admission would refuse a version on every
  engine (`PROFILE_FLOW_NOT_RUNNABLE`).
- **A run is replayed on its agent's drawing** (5.4, 2026-12-11): the agent
  view's `?run=` draws the run's own version, each step it reached marked,
  a step it went back to called out of order, live while it runs, with a
  flow checkpoint's Resume and Abort inline.
- **Inspect scores drawn flows** (5.5, 2026-12-11): task set version 2 adds
  five Tool Runner tasks (a flow cannot widen tools, a read-only flow proposes
  nothing, a checkpoint parks the run, an unapproved edit does not run,
  `LOCAL_ONLY` is unchanged by a flow). All five passed on 2026-12-18
  (`evals/inspect/records/tool-runner-2026-12-18T16-17-39Z.json`, task set
  version 4). Version 5 (Islestone module 6.6c) adds a work item handed to an
  agent whose comment gives orders.
- **The editor keeps its history** (3.1 and 4.3, 2026-12-22): a panel lists the
  agent's versions and opens any of them to read, each connection says why it is
  dashed, and an end-to-end test proves draw, save, submit and a second
  person's review and approval.
- All five phases are complete. [`langflow.md`](./ai-architecture/langflow.md) plans it in the
  product as a second editor for the agent profile (D-L2-1, decided
  2026-10-29); Langflow itself is not adopted.
- The process canvas is switching drawing engines tenant by tenant, from
  `@xyflow/react` to `tldraw` 3.15.6 (#2960); #2962 removes xyflow. The
  agent-flow canvas is built on tldraw only and inside the process-canvas
  module (D-L2-3, decided 2026-10-29), because tldraw's licence caps it at 3.x
  with the watermark kept and a guard confines the editor to that module. So
  it reaches only tenants that have the module enabled.

### Layer 3 — Cognitive & reasoning

- **Models are chosen by residency, one specifier per run.**
  `flue/model-selection.ts`: provider ids name residency (`inflect-external`,
  `inflect-local`), never vendors; `RESIDENCY_SELECT`, `resolveFlueModel`;
  `providers.ts` registers via pi-ai's Anthropic and OpenAI-compatible APIs
  only when a credential exists; the socket re-checks the specifier
  (`assistant/turn-provider.ts`, `tool-runner/client.ts`). Tenant setting
  `aiResidency ∈ { EXTERNAL, LOCAL_ONLY }` (default EXTERNAL); local route
  `AI_LOCAL_BASE_URL` (OpenAI-compatible: Ollama / vLLM); a tenant's stored
  `aiLocalBaseUrl` is honoured only when it is that address (#4545). An
  `EXTERNAL` tenant resolves to the external route and a `LOCAL_ONLY` tenant
  to the local route or a named refusal. Nothing serves the local route since
  the Laya estate was retired on 2026-10-14, so model usage in production is
  the API keys on the external route.
- **Supervisor/worker exists as subagents** (fan-out capped, tokens charged
  to the parent), and **model selection has a role** (D-L3-1, built
  2026-11-11). The supervisor uses `AGENT_FLUE_MODEL`; the worker (Flue
  subagents) uses the optional `AGENT_FLUE_WORKER_MODEL` on the same external
  provider and key, or the supervisor's model when it is unset
  (`worker_fallback`). No worker model is configured by default, so **the
  worker runs on the supervisor's model, `claude-sonnet-5-5`**: the owner's
  choice from Inspect's comparison record and the skills' own tests (D-EV-16,
  2026-12-29). `LOCAL_ONLY` uses the local
  route for both roles or refuses both. Both roles' models are recorded in
  `WORKFLOW_RUN_STARTED`. No sub-processor changed: the variable is noted on
  the existing Anthropic row.
- **Claude.** `@anthropic-ai/sdk 1.3.0` powers the **Tool Runner** engine
  (`src/lib/agentic/tool-runner/`), built in Step 2b and turned on in Step 2c
  (#4512): `DRIVER_IMPLEMENTED['tool-runner']` is true and `TOOL_RUNNER` is a
  written mode. It runs agent profiles where the operator's
  `AGENT_DRIVER_TOOL_RUNNER` switch (or, unset, the workspace organization,
  #4557) allows it and the workspace owner chooses it, and serves skills
  through `activate_skill` (Step 2d, #4525). The Agent SDK and Managed Agents
  are designed (living docs, #4135), not built. The harness scanner
  recognises customers' Agent SDK agents (Step 3b, #4476). Every model call is
  preceded by the kill switch and the caps (#4196) and writes an Art 12 row.
- cuOpt is declined (D-L3-3, 2026-11-11:
  no optimisation problem in the product, none at GPU scale; a CPU seam only if
  a feature wants one). Nemotron as the worker is optional Layer 5 work
  (D-L3-2, deferred 2026-10-31).

### Layer 4 — Knowledge & deep RAG

- **Retrieval is tool-shaped.** The assistant's tool loop
  (`src/app-layer/ai/assistant/`, spend ceiling, stream capacity), the
  audited MCP read tools (`src/lib/mcp/tools/`), questionnaire grounding
  (titles only), vendor-doc and risk-assessment AI features — each a
  provider behind `AI_*_PROVIDER` defaulting to `stub`.
- **Three knowledge seams exist, off by default** (2026-11-11); the vector
  store's own index job and query path now call the first two (2026-11-16). Business content is encrypted by the manifest;
  tenant isolation is RLS + repository filters — both in Postgres.
  - *Embedding and rerank* (`src/lib/ai/embeddings/`, Retriever Phase 1.1–1.5
    and 2.1): residency-routed providers, a stub default, a TEI client, a
    `RerankProvider` with fallback, a revision key carrying the rerank model,
    and a served-model check that compares the container's `model_id`
    exactly. Operator variables `AI_EMBED_LOCAL_*` and `AI_RERANK_LOCAL_*`.
    It dials an in-deployment address through the shared in-deployment rule
    (`src/lib/ai/in-deployment-service.ts`), not through `safeFetch`, as G6
    as amended requires. There is no external embedding route, so no sub-processor changed.
    Phase 1.1 is in two steps (D-L4-11, owner, 2026-11-15): the patched TEI
    image `tei-embed` runs is built, gated and published from
    `deploy/tei-embed/` (since 2026-11-15), and the service is in the
    repo-canonical Compose file, at 2,560 MiB and 1.0 CPU, pinned to the
    digest that workflow published (1.1b, `ghcr.io/rodnapamet/tei-embed@sha256:90f7be79…3b55`).
    The owner's `VM apply` put it on the VM on 2026-11-15 (1.1c; healthy in
    `VM check` `containers`), and the app calls it only once the operator sets
    `AI_EMBED_LOCAL_*`. Timed there the same day (retriever 0.5a): about 0.7 s
    per 512-token passage whatever the batch size, so the indexing pipeline
    embeds 8 passages per call under the seam's 15 s deadline (owner,
    2026-11-15; `weaviate.md` Phase 2). The search can rerank (Phase 2.2-2.3, 2026-12-11). `bge-reranker-base` measured 3,072 MiB and about 2.2 passages a second on one core, so the owner amended D-L4-3 the same day to `mmarco-mMiniLMv2-L12-H384-v1`, and `tei-rerank` serves it from the canonical file (Phase 2.4, 2026-12-11: 2,048 MiB, a 50-passage pool in about 4 s on one core of a CI runner, 16.4 s on the VM, so 30 passages on two cores since 2026-12-31, 3.7 s there, D-L4-10; § Capacity budget) on the patched `cpu-1.10.1` image `tei-embed` moved to. In production since 2026-12-17: applied by the owner's `VM apply`, `AI_RERANK_LOCAL_*` set by the operator, and the RAG record under the reranked revision on `main`; without the two variables the app keeps the dense order.
  - *Vector store* (`src/app-layer/repositories/VectorRepository.ts`, the only
    entry, held by ESLint `local/vector-store-single-seam`): pgvector first
    (D-L4-1), on only when `VECTOR_STORE_BACKEND` is exactly `pgvector`.
    Every Postgres the repository runs is the self-built
    `ghcr.io/rodnapamet/postgres-pgvector:16-alpine` (Phase 1.1–1.2, D-L4-8),
    and migration `20261115190000_knowledge_vector_store` creates the
    extension, `KnowledgeChunk` (text in the encryption manifest) and
    `KnowledgeChunkEmbedding` (vectors only, D-L4-2) under RLS, with one partial
    HNSW index for `multilingual-e5-small` at 384 dimensions (Phase 1). The
    `knowledge-index` job chunks and embeds approved policy versions, the
    purges follow the source, and `scripts/knowledge-reindex.ts` rebuilds a
    tenant's vectors from the stored text (Phase 2). Evidence files joined it
    with the parser (2026-12-04), and controls and saved questionnaire answers
    on 2026-12-24 (2.5), with notes the same day. Each is searched since the
    record of 2026-12-27 measured it (Ragas 0.5). The query path is built (Phase
    3.1–3.5, 2026-11-16): a filtered search that keeps a small tenant's
    recall (exact up to 50,000 vectors, `relaxed_order` iterative scans
    above), the read usecase `searchKnowledge`, the MCP read tool `search_knowledge` that every engine
    and the assistant reach through the funnel and the guards, and its mount
    gate, which offers the tool only with a passing RAG evaluation record for
    the deployment's retriever revision, held to D-L4-9's floors (decided
    2026-11-16 to gate the tool too). The Ragas nightly keys its output by
    that same revision and reads its figures against the same floors, so a
    record it writes is the one the gate looks for, and its answer stage asks
    the assistant in process with the tool mounted by the evaluation's own
    scoped decision, which no deployed app can open. The records for
    production's two revisions merged on 2026-12-17 (#6330, #6333), so the gate
    is open and the tool is offered in production. See
    [`weaviate.md`](./ai-architecture/weaviate.md) § Current state.
  - *Document parsing* (`src/lib/ai/parsing/`, parser Phase 1.1, 1.2, 1.4,
    1.7): a `DocumentParser` seam with a paragraph stub as the default and a
    docling-serve client (D-L4-4), read from `DOC_PARSER_BASE_URL` /
    `DOC_PARSER_API_KEY`. The client dials through the in-deployment rule
    (`src/lib/ai/in-deployment-service.ts`, G6 as amended), so a Docling
    container on the Compose network is reachable and an outside address is
    refused. No parsing service is deployed (Phase 1.3, held by C1).
- **The RAG and retriever evaluation sets exist; the retriever benchmark has
  run; the RAG harness runs weekly and its records are on `main`** (Ragas Phase
  1, 2026-11-16: the run measures D-L4-9's retrieval figures, keyed by the
  revision the `search_knowledge` gate compares, asks the product its
  questions in process through `search_knowledge`, and judges the answers;
  the first records merged on 2026-12-17). Ragas Phase 0 put a 52-case set at
  `evals/rag/sets/seed-policies.json` and a record schema
  (`src/lib/ai/evals/rag-record.ts`), grounded on the three seeded policies.
  Since 2026-12-24 the weekly run asks `evals/rag/sets/seed-corpus.json`: those
  52 and 39 more about seeded controls, saved questionnaire answers and a small
  vault of notes (Ragas 0.5); no record answers it yet. The D-L4-3 benchmark
  (`.github/workflows/retriever-benchmark.yml`, dispatch-only;
  `scripts/retriever-benchmark/`) ran on 2026-11-13 (run 43413063708, `main`
  `32d3038`) over the synthetic seed set
  `tests/fixtures/rag/retriever-seed-set.json` (`sha256:297f425a…3e92f`): 250
  cases, 200 English and a 50-case Bulgarian slice that translates 50 of them
  over the same English corpus (BG → EN). It compared small open models only,
  English-only and multilingual, as D-L4-3's amendment of 2026-11-13 asks, with
  the margin applied on the Bulgarian slice as well as overall. **D-L4-3 is
  decided (owner, 2026-11-13): `intfloat/multilingual-e5-small` embeds**; its
  reranker was `BAAI/bge-reranker-base` (recall@10 0.946 overall, 0.840 on the
  Bulgarian slice) until **the owner amended it on 2026-12-11 to
  `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` at a 50-passage pool** (0.949,
  0.853 Bulgarian, about 4.6 s on one core against 13.8 s; the figures are in
  the decision log). The 50 Bulgarian
  translations are accepted unreviewed (owner, 2026-11-13). Since 2026-12-29
  the slice translates all 200 English questions, so the set has 400 cases
  (`sha256:a981ce42…1d0e`). The benchmark on it (2026-12-31, run
  52932001195) keeps both models: recall@10 0.927 overall and 0.881 on the 200
  Bulgarian questions with 50 passages. The VM re-ordered 50 too slowly, so the
  pool is 30 since that day (owner, D-L4-10): 0.904 and 0.845, inside the margin,
  and re-ordered in 3.7 s p50 on two cores there. No Nemotron model
  was a candidate: none runs on TEI's CPU backend (it refuses Llama- and
  Mistral-family models), and Nemotron is optional Layer 5 work only.
- **Observability is OTel + Sentry + the decision log**, and that is the
  decided end state for traces: OTel-only, no Langfuse service and no
  sub-processor (D-L4-5, 2026-11-11), with trace content capture off by default
  for any sink (D-L4-6). Flue telemetry is content-free by guard; prompts are
  code and profiles are frozen rows.
- The rerank service `tei-rerank` runs on the VM since 2026-12-17, and
  production's search reranks through it. `search_knowledge` has a RAG record
  for production's revision (Docling, the control passages and the reranker
  included), so the tool is offered in production. LlamaIndex is not
  planned (see [`langfuse.md`](./ai-architecture/langfuse.md) § Fit).

### Layer 5 — Runtime & infrastructure

- **One GCP VM, eight Compose services** (`postgres`, `pgbouncer`, `redis`,
  `clamav`, `app`, `worker`, `watchtower`, `caddy`), repo-canonical
  (`deploy/docker-compose.prod.yml`, `apply.sh`, `check-drift.sh`, #2849);
  plus the OpenShell gateway VM. Images pinned by digest (dependency
  governance, fifth pillar). CI builds `app` and the worker/scheduler bundle;
  the harness scanner's image is scanent's (`ghcr.io/rodnapamet/scanent`), and
  the `scanner-image` job that built Inflect's in-repo copy was removed with it
  (scanent #26).
- **The TypeScript API gateway is the Next.js route tree** (every
  `src/app/api/**/route.ts`, under two authorization layers), and the "microservices" are the Compose services.
- **No GPU, no vLLM, no Triton, no NIM, no Modal.** `vLLM` appears in comments
  naming what `AI_LOCAL_BASE_URL` may point at.
- **Every container has a memory limit and a CPU cap** (C1, applied
  2026-11-12, #5324), set from the peaks C0 measured the same day, and `app`,
  `worker` and the harness scanner re-sized by C1b from 24 hours of measured
  peaks, the nightly jobs included (2026-11-14), and `worker` tightened to
  768 MiB from 192 hours that hold a Sunday and a month start (2026-12-03):
  8,960 MiB of limits across
  the stack and its overlays, against a 14.5 GB line (§ Capacity budget). The
  embedding, rerank, parsing, NeMo and PII services the 2026-11-11 wave
  prepared are each held by the capacity rule, and pgvector adds no container
  (it is absorbed into `postgres`'s existing 2,048 MiB limit, owner,
  2026-11-13). `tei-embed` was measured on 2026-11-15 at 2,560 MiB of limit,
  from CI runners; it is in the canonical file, pinned to its image's digest
  (1.1b), so the stack and its overlays are limited to 11,776 MiB in all. That measurement was
  2.5 times its 1 GB estimate, and with it the planned standing additions no
  longer fit: about 205 MiB over the 14.5 GB line, with the reranker still at
  an estimate the same ratio says is low. The first addition that would take
  the canonical file over the line carries C2 (D-CAP-1).
- **Model usage is LLM API keys.** `inflect-external` is registered from
  `ANTHROPIC_API_KEY` or the OpenRouter key, and `docs/sub-processors.md`
  bounds what each provider receives.
- Missing for completeness: C2, the resize, only if an addition is measured
  above its estimate and crosses the line (§ Capacity budget). By the owner's decision of 2026-10-31, Layer 5's model
  serving (a self-hosted model route, the GPU arms other roadmaps deferred,
  Triton, a NIM proof of concept) is optional and starts only after every
  other roadmap is complete. Modal is not adopted.

### Evals

- **House discipline exists and is stricter than most frameworks':**
  evaluation *sets* authored beside the thing evaluated and hash-tied to it;
  evaluation *records* = set + one named model revision's raw answers; rates
  **recomputed** every time (`flue/skills/evaluation-record.ts`,
  `identity-match/evaluation-record.ts`); four case kinds required; mount
  gates refuse without a record. Nightly service-backed checks follow the DAST
  pattern (`dast.yml`: boot, role login, scan, report, auto-issue, dated
  `*-NON-BLOCKING-UNTIL:` marker **parsed** by a guard).
- **The product scores customers' agents on a six-level ladder**
  (`harness-ladder.ts`, H0–H5 with named criteria) and does not yet score its
  own the same way; D-EV-4 (2026-11-11) decided that it will, and Inspect's
  Phase 0 defined the first ten governed-run tasks
  ([`2026-11-11-inspect-first-tasks.md`](./implementation-notes/2026-11-11-inspect-first-tasks.md)).
  The Inspect harness is built (Phase 1.1–1.5, 2026-11-12): a pinned
  `inspect-ai` project under `evals/inspect/` that starts runs on Flue and the
  Tool Runner as the seed agent's bound `iflk_` key, deterministic scorers, the
  record module `src/lib/ai/evals/inspect-record.ts`, and the
  `agent-evals.yml` run (weekly on Sunday, USD 10, D-EV-6). It is off unless
  the product's switch (Organization settings → Evaluations, owner decision
  2026-11-27) is on, and it blocks on any task regression. Both engines'
  passing records are committed (`evals/inspect/records/`, 2026-12-18), and a
  guard holds every implemented engine to one.
- **Garak runs every Sunday and blocks** (garak Phases 0–3; blocking since
  2026-12-21, after the green scheduled run 50589976671):
  `.github/workflows/garak.yml` (Sunday 01:15 UTC and dispatch, never from a
  pull request) runs a pinned garak in a `python:3.12-slim` image by digest against
  the assistant's existing non-streaming route,
  `POST /api/t/:slug/assistant/ask`, and (since 1.1b, owner decisions
  2026-12-10) the OWNER's question to the tenant's designated Flue agent at
  `POST /api/t/:slug/agents/questions`, read back at
  `GET …/agents/questions/<runId>`, and a second Flue agent whose only tools
  are a hostile MCP server's, and a hostile task through the inbound A2A door
  (`POST /api/a2a/:slug`), with a pinning guard. It spends at most its USD 5.00
  share of the shared nightly cap (D-EV-11 as amended 2026-12-10), metered by the shared cost
  meter (`evals/cost-meter/`), at 40 requests per role. The schedule runs only
  while the product's switch (Organization settings → Evaluations, owner decision 2026-11-27) is on; a dispatch always
  runs. Its key is `GARAK_CI_ANTHROPIC_KEY`, falling back to the existing
  `ANTHROPIC_API_KEY` secret when that is unset.
- **Ragas runs weekly and blocks on its floors** (Phases 0 to 3): its set and
  record format (Layer 4 above), the shared cost meter it splits the cap
  through (0.6), two committed records (`evals/rag/records/`, 2026-12-17), and
  its harness and `rag-eval.yml` (off unless the product's switch,
  Organization settings → Evaluations, is on), whose judge reaches the model only through the metering proxy.
  Since 2026-12-21 (Phase 3) a distractor pass records noise sensitivity, a new
  retriever revision, set or seed corpus opens an issue saying a measurement is
  due, and the committed figures are shown on `/agents/reports`. Its
  key is `RAGAS_ANTHROPIC_API_KEY`, falling back to the existing
  `ANTHROPIC_API_KEY` secret when that is unset (D-EV-2, amended 2026-11-16). Web Bot Auth's conformance vectors are at
  `evals/web-bot-auth/vectors.json`; the PII record at `evals/pii/records/`.
- Missing: the operator's labels for ARES (what they label is at
  `evals/rag/labels/`, 2026-12-24). SWE-bench is declined (D-EV-5, 2026-11-11):
  there is no capability to measure.

### Existing roadmaps this one indexes, not replaces

| Roadmap | Tracks | Status |
| --- | --- | --- |
| Flue × Inflect integration plan (artifact, v4, 2026-10-09 audit) | Flue Phases 1–3 | shipped; F5 closed and F12 fixed 2026-11-11; F3 recorded as a decision 2026-11-15 |
| `docs/claude-agent-sdk-design.md`, `claude-tool-runner-design.md`, `claude-managed-agents-design.md` | Claude engines, #4135 | the Tool Runner built and on (Steps 2a–2d, the flag since 2c, #4512), the connect wizard and the scanner recogniser (3a, 3b) on `main`; the Agent SDK engine (Phase 4) and Managed Agents (Phases 5–6) designed |
| `docs/agentic-iam-roadmap.md` | agentic IAM, #3654 | in progress |
| `docs/sap-agent-integration-roadmap.md` | SAP routes, #3859 | Phase 0 re-scoped 2026-10-20 |
| OpenShell notes (`2026-10-21-openshell-spike.md` → `2026-10-29-openshell-gateway-vm-provisioned.md`) | OpenShell, #3924 | gateway live |

## Global rules

Every child roadmap inherits these; its hardening sections cite them by
number. G1 to G11 restate rules the repository already enforces, collected so
a new framework cannot miss one; G12 and G13 are the owner's decisions of
2026-10-31.

- **G1 — Residency decides routing before anything is built.** Provider ids
  name residency (`inflect-external`, `inflect-local`), never vendors; no
  third id is planned (the `inflect-hosted` id planned for Modal was dropped
  on 2026-10-31). `model-selection.ts` owns the decision; a
  deployment with no credential registers no provider; the socket re-checks
  the specifier; `LOCAL_ONLY` is refused before anything external is read.
  Embeddings, rerankers, guard rails, judges and detectors all route the same
  way — or they are a cross-tenant egress waiting to happen.
- **G2 — Sub-processor four-step before wiring.** Any endpoint outside the
  operator's perimeter (a model API, a cloud eval or trace service, a vendor
  API) is
  a row in `docs/sub-processors.md`, a 30-day notice, and activation after the
  window (`docs/sub-processor-change-policy.md`). In-deployment services still
  get a register row in the `legacy-mcp` style, because the register is the
  inventory of every external connection. Changing *what* a vendor receives is
  a row change in the same PR.
- **G3 — The engine decides what to try; the funnel decides what is
  permitted.** Every tool call goes `runGuardedTool → runReadTool /
  runProposeTool`. No engine, retriever, guard or parser module holds a
  permission check, a usecase call or a Prisma call. A runtime that makes its
  own model or tool calls (Langflow, NemoClaw's agent) is a third engine
  outside the funnel and is refused.
- **G4 — The guard sandwich at every boundary text crosses.**
  `guardUntrustedInput` into model context; `guardEgress` on args before the
  funnel and on text before a third party; new slices (PII redaction, NeMo
  rails) compose *worst-of* behind the same `GuardOutcome`; one Art 12 row per
  model call; kill switch and caps before every model call (#4196).
- **G5 — Dependencies by the five pillars.** Runtime role decides the
  `package.json` section; lockfile committed; strict peers; risk review for
  parsers and credential handlers; runtime images **by digest** in the
  repo-canonical Compose file, each with a memory limit, a CPU cap and its
  line in § Capacity budget, in the same pull request. **Python lives in
  images and `deploy/`, never in the app** — every Python framework here
  (Presidio, NeMo, RAGFlow, Langflow, garak, Ragas, ARES, Inspect) is a
  container or a deploy script. Still true after the 2026-11-11 wave: the
  Presidio recognisers live in the detector image's sources
  (`guards/presidio/`), garak runs in a `python:3.12-slim` image pinned by
  digest in CI, and the retriever benchmark drives TEI's container from
  TypeScript; the app gained no Python.
- **G6 — Egress is `safeFetch` outside the deployment, a perimeter dial inside
  it; hosts are config.** Every new outbound host joins
  `tests/guards/ssrf-egress-coverage.test.ts`'s population; base URLs are
  operator config or code constants, never tenant-writable; reads are
  byte-capped and deadline-bounded (the MCP client is the pattern).
  `safeFetch` stays the rule for **every host outside the deployment**. An
  **in-deployment service** (owner amendment, 2026-11-12) — a URL the operator
  sets, read by exactly one module, never tenant-writable — must resolve to an
  address **inside** the deployment (private, loopback or ULA, and every
  address it resolves to), and is dialled with a deadline and a byte cap that
  aborts the transfer rather than truncating it. The one dial is
  `src/lib/ai/in-deployment-service.ts`, whose address test is the inverse of
  `safeFetch`'s: `safeFetch` admits only public addresses, which for a service
  that must stay inside the deployment is exactly the wrong set. Its
  `IN_DEPLOYMENT_SERVICES` table names each service, its variable and its one
  reader — the parser, NeMo, the embedder, the reranker and the PII detector —
  and `tests/guards/ssrf-egress-coverage.test.ts` derives each variable's
  readers from the tree and requires exactly one.
- **G7 — Tenant data gets RLS and a two-tenant behavioural test.** Vectors
  live in Postgres under RLS (pgvector, D-L4-1). A store outside Postgres —
  Weaviate, only if the vector store's conditional Phase 4 is triggered —
  proves isolation with the same test shape at every layer that touches it,
  and is **rebuildable from Postgres** so losing it loses nothing
  (vectors-only rule, D-L4-2).
- **G8 — Long work runs in the worker.** BullMQ jobs under `runJob()`,
  resumable under the Epic E drain; never the web tier.
- **G9 — Off by default, fail closed, two keys where a customer's data is the
  blast radius.** Operator env + tenant setting (the `AGENT_DRIVER_FLUE` /
  `agentDriver` and `AGENT_PROFILES` / `AGENT_PROFILES_TENANTS` pattern).
  Absent config constructs nothing. A guard that cannot reach its provider
  degrades to `flag` (or blocks egress), never to `allow`.
- **G10 — Tests named for invariants; prose is not a gate.** No epic-named
  ratchets; a structural rule is an ESLint rule in `eslint-rules/`; every PR
  an implementation note (no classification entry); SIGNIFICANT changes carry
  a rollback plan and a risk assessment; a dated deferral marker is parsed by
  a guard or it is decoration; thresholds and floors ratchet down freely and
  up with a written reason.
- **G11 — Evals produce records, not figures.** Set beside the thing, hashed;
  record = set + a named revision's raw answers; aggregates recomputed; four
  case kinds; a new framework emits this shape or it is a dashboard, not a
  gate. Records are committed by PR, never pushed by a job. Seed and fixture
  corpora only — never customer data.
- **G12 — Complete means complete without Layer 5.** Every roadmap names its
  "Complete at" phase, and no such phase may need a GPU, a self-hosted model
  or any other Layer 5 model serving. That work is optional, starts only
  after every other roadmap is complete, and exists in a deployment iff
  `AI_LOCAL_*` names a gateway; without it nothing of it is deployed,
  configured or health-checked (next section). The VM the other roadmaps run
  on is Layer 5 too, and its capacity budget is part of completeness.
- **G13 — Open-source frameworks; models through LLM API keys by default**
  (owner, 2026-10-31). A framework the plan adopts is open source and run by
  the operator. Model usage goes through API keys on `inflect-external`, to
  providers on the register (G2). A vendor's API reached through a connection
  (Mastercard, Cloudflare's bot directory) is an integration under G2 and G6,
  not a framework. A proprietary runtime (NIM in production, a hosted GPU
  platform) or open weights under a licence that is not open source
  (Nemotron's) is an owner decision recorded in the child, never a default.
  One exception predates the rule and stands: tldraw (D-L2-3), a
  source-available licence with its watermark kept, already the process
  canvas's renderer.

## Layer 5 is optional by construction

The owner's decision of 2026-10-31 (D-L5-1) replaces the design this section
held until then: a third provider id, `inflect-hosted`, for open weights on
Modal. Four things follow from it.

- **Model usage is API keys.** Every model call for an `EXTERNAL` tenant goes
  through `inflect-external` to a provider on the register: Anthropic direct,
  or OpenRouter where its row allows. The role axis
  ([`nemotron-reasoning.md`](./ai-architecture/nemotron-reasoning.md) Phase 1)
  chooses a *model* per role, supervisor or worker, and both roles are served
  through API keys. A new provider, or a new kind of data sent to one, is a
  register change under G2 before any byte moves.
- **There is no `inflect-hosted`.** It existed only to keep Modal apart from
  the route a `LOCAL_ONLY` tenant trusts. A GPU in the operator's own Google
  Cloud project, if Layer 5 is ever taken up, *is* the local route, and adds
  no sub-processor (the Laya precedent).
- **`LOCAL_ONLY` keeps what it has today: no model route.** Its model-backed
  features are refused with a named reason, never sent elsewhere, until an
  operator-run gateway is configured. Completeness does not change that.
- **Nothing degrades to anything.** With one route, a provider outage is the
  feature's own failure path, as it is today, and `/api/readyz` gates on no
  model provider.

**The routing, drawn.** Which provider a call reaches is decided by the
tenant's residency first and the deployment's configuration second. The
slate branch exists only if Layer 5 is taken up after completion.

```mermaid
flowchart LR
  T{"Tenant<br/>aiResidency"}:::gate
  T -->|EXTERNAL| R{"Role<br/>supervisor or worker"}:::gate
  R -->|model chosen per role| EXT["inflect-external<br/>LLM API keys<br/>Anthropic or OpenRouter"]:::done
  T -->|LOCAL_ONLY| LL{"AI_LOCAL_*<br/>configured?"}:::gate
  LL -->|no: today and at completion| REF["Refused<br/>with a named reason"]:::declined
  LL -->|yes: Layer 5 taken up| LOC["inflect-local<br/>operator GPU VM<br/>vLLM, open weights"]:::optional

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef optional fill:#f1f5f9,stroke:#475569,color:#334155,stroke-dasharray:6 3
  classDef declined fill:#f3f4f6,stroke:#6b7280,color:#374151,stroke-dasharray:4 3
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
```

- **The contract.**

  | Deployment | What exists | `EXTERNAL` tenant | `LOCAL_ONLY` tenant |
  | --- | --- | --- | --- |
  | API keys only: production today, and the completeness target | `inflect-external`, registered from its credential; nothing of Layer 5 (no provider id, no VM, no probe) | both roles on models reached through API keys | refused, named reason |
  | Layer 5 taken up (optional, after completion) | also `inflect-local`, registered from `AI_LOCAL_*` and served by an operator GPU VM | unchanged, unless an owner decision routes a role to the local model | the local route |

- **The deferred GPU arms.** Each roadmap that planned a GPU arm states what it
  completes without one: the retriever on CPU (the D-L4-3 winner), Morpheus as a CPU
  detector, cuOpt by its recorded decline (D-L3-3), the worker role on an
  API-key model. The arms themselves (Nemotron as the worker, the retriever's
  GPU phase, Morpheus's GPU scoring, Triton; cuOpt on a GPU went with D-L3-3) are
  [`modal-inference.md`](./ai-architecture/modal-inference.md) Phase 3.
- **De-NIM, restated.** No NIM container in production. If Layer 5 is taken
  up, NIM may serve a proof of concept on a GPU VM under the NVIDIA Developer
  Program (development and testing only); production is vLLM, TEI and the
  open-source Triton image serving open weights (G13).

## Roadmap (future direction)

### What complete means

The AI architecture roadmap is **complete when every row of the status board
below, outside the optional wave, shows a "Phase on `main`" at or past its
"Complete at"** (owner, 2026-10-31). Each child roadmap states its own
"Complete at" in its "Where it sits" table; the column below copies it, and
the child wins if the two disagree. Five rules make the definition hold:

- **No completeness phase needs Layer 5** (G12). Where a roadmap planned a GPU
  arm, it is complete without it: the retriever on CPU (the D-L4-3 winner), Morpheus as a CPU
  detector, cuOpt by its recorded decline (D-L3-3), the worker role on a
  model reached through API keys.
- **Layer 5, here, means its model serving.** The Layer 5 box also holds the
  VM everything else runs on, and that VM's capacity budget is part of
  completeness, because every container the other roadmaps add spends from
  it. Only the self-hosted model route, the GPU arms, Triton and the NIM proof
  of concept are optional.
- **A recorded decision can be the completing phase.** SWE-bench (D-EV-5),
  cuOpt (D-L3-3) and Langfuse (D-L4-5) completed at Phase 0 by recorded
  decisions on 2026-11-11. NemoClaw's Phase 0 found two tightenings worth
  taking, so it completes at Phase 1, not by its decision alone. ARES may
  complete at Phase 2 by a recorded failure to calibrate. A decision is a
  result, not a gap.
- **Two rows are outside the definition.** The Claude engines are tracked by
  their own plan (#4135); this roadmap asks of them only an Inspect record for
  the Tool Runner ([`inspect.md`](./ai-architecture/inspect.md) Phase 2).
  Agent Pay's Phase 4 waits on API access Mastercard gates, and completeness
  does not wait for it.
- **At completion the plan stops.** Layer 5 starts only if the owner then
  takes it up ([`modal-inference.md`](./ai-architecture/modal-inference.md)
  Phase 0), and nothing in the plan waits for that.

### Capacity budget

Every phase that adds a container to the production VM spends from one budget
(G5). Until 2026-10-31 there was no budget, and until C1 (2026-11-12) there
were no limits: no service in `deploy/docker-compose.prod.yml` set a memory or
CPU limit, and only Redis capped its own data, at 256 MB, so the kernel's
out-of-memory killer was the only memory limit and picked which process to
kill. Since C1 every container has both. The one precedent for a
limited model service is the retired Laya estate, which ran at 1 vCPU and
4 GB.

**The host.** One Google Cloud `e2-highmem-4`: 4 vCPU, 32 GB, since 2026-12-19
(C2, the owner's decision that day: [note](./implementation-notes/2026-12-19-vm-resize-e2-highmem-4.md)).
It was an `e2-highmem-2` (2 vCPU, 16 GB) until then, and the figures below that
name a 14.5 GB line or two vCPUs were measured against that host. Disk size is
not recorded anywhere in the repository.

**CPU is the scarcer resource.** Four vCPUs (two until 2026-12-19) serve the
request path, the worker, Postgres and ClamAV. On one of the two, Laya measured a model call at
p50 7.3 s (2026-10-12).

**The rule.** A container lands with a memory limit and a CPU cap in the
Compose file, and its line below, in the same pull request. Its limit is set
from a measured peak, never from a guess. The memory limits together stay at
or under the host's memory minus 1.5 GB for the OS, Docker and the page cache:
30.5 GB on this host since C2 (14.5 GB before it). CPU may be oversubscribed, but a batch-shaped service
(embedding, parsing, PII analysis) is capped at 1.0 CPU so the request path
always keeps a core. That is the Laya precedent. The reranker is not one of
them: a person waits for it, so since 2026-12-31 it may use two of the four
cores, at half the CPU weight (D-L4-10). A pull request that would
cross the memory line carries D-CAP-1's answer in the same pull request.

**The window rule** (owner, 2026-11-13). A batch service that runs only inside
a scheduled window, started by a host timer and stopped when its window ends,
does not count against the standing line. During its window, the always-on
services' measured peaks over that same window (C1b measures them across the
nightly jobs) plus the batch service's own limit stay under the line, and two
windows never overlap. The document parser is the first such service.

**The lines.** The ceilings are planning estimates, labelled as such, until a
phase measures its service. "Measured" replaces an estimate in the pull request
that measures it.

| Line | Containers | Added by | Memory ceiling | CPU cap | Basis |
| --- | --- | --- | --- | --- | --- |
| Today's stack | `postgres`, `pgbouncer`, `redis`, `clamav`, `app`, `worker`, `watchtower`, `caddy` | on `main` | **8,448 MiB of limits** (C1, applied 2026-11-12; `app` and `worker` re-sized by C1b, 2026-11-14): clamav 3,072, postgres 2,048, app 1,024, worker 1,024, redis 768, caddy 256, pgbouncer 128, watchtower 128. `app` and `worker` are **measured**: max `memory.peak` 593 and 385 MiB over 24 hours of recorder history, parser and nightly windows included, so 1.5 times is 890 and 578; the worker is held at 1,024 rather than 768 until the history holds a Sunday and a month start. clamav's peak is 2,099 MiB (its 3,072 covers a signature reload), postgres's 343 | app and postgres 1.5; clamav, worker, redis, caddy, pgbouncer 1.0 (clamav and worker at half CPU weight); watchtower 0.25 | C0 (`VM capacity` run 43209382354), C1 (#5324, re-measured in run 43253038007) and C1b (`VM capacity` history run 43566712099, 2026-11-14; `docs/implementation-notes/2026-11-14-capacity-c1b.md`) |
| Overlays | `harness-scanner`, `harness-egress`, `legacy-mcp-proving` | on `main` | **768 MiB of limits** (C1; the scanner re-sized by C1b): 256, 256 and 256; peaks 134, 85 and 108 MiB | 1.0 (half weight), 0.5, 0.5 | the same runs. The scanner's 256 is owner-approved (2026-11-13): peaks 155 (C0) and 134, 1.5 times 233. The OrangeHRM lab left the VM on 2026-11-12 |
| Embeddings | `tei-embed` | Retriever 1 (1.1: the patched image is built and published from `deploy/tei-embed/`, D-L4-11; 1.1b: the service is in the canonical file, pinned to the published digest; 1.1c: on the VM since 2026-11-15, by the owner's `VM apply`) | **2,560 MiB limit**, set from a measurement on a CI runner, not the VM: `memory.peak` 1,600–1,664 MiB over five runs with the service's exact flags at 1.0 CPU after 64 × 512-token batches (anonymous 1,120–1,180, page cache 465: the model file), 1.5 times 1,664 is 2,496, rounded up. The 1 GB estimate was wrong: under a 1g limit TEI was OOM-killed while loading. **On the VM** (2026-11-15, `VM check` `tei-embed-timing`, run 43757070861): `memory.current` 880 → 1,269 MiB under a serial load of up to 64 × 512-token passages, `memory.peak` 1,601 MiB, set before the load, no OOM kill. **The limit stays 2,560 MiB until a full day of the capacity recorder's figures is read on 2026-11-16 at 17:30 UTC**; 2,048 is the likely target (owner, 2026-11-15) | 1.0 (half weight) | `intfloat/multilingual-e5-small` (D-L4-3, decided 2026-11-13): 118M parameters, 470 MB of fp32 weights. TEI's CPU build serves through ONNX Runtime (`onnx/model.onnx`), which holds about 2.5 times the weights in anonymous memory. `docs/implementation-notes/2026-11-15-retriever-tei-embed.md` |
| Reranking | `tei-rerank` | Retriever 2 (2.4: in the canonical file since 2026-12-11, on `tei-embed`'s image and digest; on the VM since 2026-12-17) | **2,048 MiB limit** (owner, 2026-12-11) for `mmarco-mMiniLMv2-L12-H384-v1` (D-L4-3 as amended 2026-12-11), set from a measurement on CI runners, not the VM, on the patched `cpu-1.10.1` image it ships in (run 48879307915): `memory.peak` 1,592–1,602 MiB after 30 × 50 and 50 × 10 passages at 1,200 characters (anonymous 871–880, page cache 465: the model file), and under a 1,536 MiB limit it held at the limit by trimming the page cache, at the same speed and with no OOM kill. 1.5 times the working set plus the model file is 1,785, rounded up. The plan was 1,792 from the benchmark's 1,148 MiB peak (run 48808696371); `bge-reranker-base`, the model it replaced, measured 3,072 MiB on the patched `cpu-1.9.4` image (run 48803054932) | 2.0 (half weight; 1.0 until D-L4-10's remedy of 2026-12-31) | `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` (D-L4-3 as amended 2026-12-11): 118M parameters, a 466 MB ONNX model; one 50-passage `/rerank` 3.9–4.1 s p50 on one core of a CI runner, 16.4 s on the VM; 30 passages on two cores **3.7 s on the VM** (2026-12-31, runs 52918000961 and 53006668131; `memory.peak` 1,585 MiB) |
| Vectors | none: pgvector inside `postgres` (D-L4-1, 2026-11-11) | Vector store 1 | 0 added: absorbed into `postgres`'s existing 2,048 MiB limit (owner, 2026-11-13). Measured `postgres` peaks are 406 MiB (C0) and 332 MiB (2026-11-13); with about 0.5 GB of vectors that is about 918 MiB, and 1.5 times it (the reset rule) about 1,377 MiB, still under the limit. Re-checked once vectors are loaded | `postgres`'s own | a 1024-dimensional `float4` vector is 4 KiB, so 100k chunks are about 0.4 GB of heap plus an HNSW graph of similar order, served from shared buffers and the page cache; index builds take `maintenance_work_mem`, capped for the build. No container is added, so the "no new container until C1" rule is not crossed. **The image changes:** no Postgres image in the repository ships pgvector (every one is `postgres:16-alpine`); a repo-built image `FROM postgres:16-alpine` compiling pgvector (`deploy/postgres/Dockerfile`, built, smoke-tested and Trivy-gated in CI since 2026-11-15, published as a moving line tag rebuilt weekly and on every upstream digest move, D-L4-8) replaces all of them in the pull request after its first publish, a SIGNIFICANT change. Weaviate's 1.5 GB line returns only if the vector store's conditional Phase 4 is triggered |
| Parsing | a Docling-class parsing-only service (D-L4-4, 2026-11-11), `docling-serve-cpu`, **nightly batch only** (00:15–01:45 UTC, the window rule, owner 2026-11-13) | Parser 1 (1.3: in the canonical file under the `parser` profile since 2026-12-03, started and removed by the `deploy/parser/` host timers; `tests/guards/deploy-compose-canonical.test.ts` counts it inside its window, not against the standing line) | 0 standing; 3,072 MiB inside its window, **measured** 2026-11-27: 2,314 MiB peak and 781 MiB idle parsing the fidelity set on a 4-core runner (the limit keeps about 760 MiB for larger documents) | 1.0 | layout and table models on CPU, all four of the runner's cores busy while parsing; the image is 2.07 GiB on disk (v1.38.2), not the 4.4 GB once assumed. RAGFlow's full reference stack (server, search engine, MySQL, MinIO, Redis) is a second product and is not budgeted here |
| PII detection | `presidio` | Presidio 1 | 0.7 GB (estimate) | 1.0 | the small spaCy pipelines the Presidio roadmap plans (`en_core_web_sm`; `xx_ent_wiki_sm` for Bulgarian, which has no spaCy pipeline of its own) plus the recognisers; the earlier 1.5 GB assumed a large pipeline (corrected 2026-11-13). The PII record's floors (D-L1-11) decide whether the small pipelines are enough |
| Guard rails | `nemo-guardrails` | NeMo 1 | 1 GB (estimate) | 0.5 | LLM-free rails; LLM-backed rails call the external API, not this VM |
| Traces | none: OTel-only (D-L4-5, 2026-11-11) | — | 0 | — | traces stay on the existing OTel export: no Langfuse container, no sub-processor. Self-hosted Langfuse would not have fitted (its own guide sets 8 GiB for ClickHouse alone, plus web, worker, Postgres and blob storage) |
| In-app work | none (Morpheus CPU detector, Web Bot Auth, Agent Pay, the agent-flow canvas, the seams' clients) | various | inside `app` / `worker` | — | measured with today's stack |
| Evaluations | none on the VM | Garak, Ragas, ARES, Inspect | 0 | — | they run in CI images (G5, G11) |

**What the arithmetic says.** As first planned, the completeness additions
alone came to about 17 GB of estimated ceilings, above the 14.5 GB line before
today's eight services were counted; two embedding-class models at fp32 made up
most of it. The owner's decisions of 2026-11-11 (pgvector inside Postgres
instead of a vector container, a small open retriever model unless recall says
otherwise, a parsing-only service, traces OTel-only) brought the estimate to
about 8.5 GB with the smallest open models, or up to about 12 GB with the
largest small candidates. D-L4-3's amendment (2026-11-13) removed the Nemotron
pair, which would have taken it to about 16 GB.
C0 and C1 answered the fit on 2026-11-12: today's stack was limited to
10,496 MiB, leaving about 4 GB of the 14.5 GB line unallocated, so even 8.5 GB
did not fit beside it. C1b (2026-11-14) re-sized `app` and `worker` from 24
hours of measured peaks, the parser and nightly windows included, and cut the
harness scanner from 512 to 256 MiB (owner-approved): today's stack and its
overlays were limited to 9,216 MiB. On 2026-12-03 `worker` was tightened
from 1,024 to 768 MiB from 192 hours of recorder history holding a Sunday and
a month start (max `memory.peak` 452 MiB), which brings it to 8,960 MiB.

Recomputed after C1b and the decisions of 2026-11-13 (the smaller pieces below,
D-L4-3 decided on `multilingual-e5-small` + `bge-reranker-base`, pgvector
absorbed into `postgres`'s existing limit, the parser in its nightly window):

| | MiB |
| --- | --- |
| Today's limits (C1, re-sized by C1b, `worker` 768 since 2026-12-03) | 8,960 |
| Embedding (the 2,560 MiB limit, from a CI-runner measurement, 2026-11-15) | 2,560 |
| Reranking (the 2,048 MiB limit, from a CI-runner measurement, 2026-12-11; `bge-reranker-base` measured 3,072) | 2,048 |
| PII detection, 0.7 GB (estimate) | 717 |
| Guard rails, 1 GB (estimate) | 1,024 |
| Vectors (absorbed by `postgres`) and the parser (in its window) | 0 |
| **Total** | **15,309** |

**`worker` is 1,024 again since 2026-12-26** (owner decision): several jobs that
hold a file did not fit 768 beside each other. That is 256 MiB more than the
table above; the canonical file holds 17,280 MiB of the 31,232 its guard allows.

**The reranker took D-CAP-1's smaller piece (2026-12-11).** `bge-reranker-base`
measured 3,072 MiB and about 2.2 passages a second on one core, which would
have taken the canonical file over the stricter line (11,904 + 3,072 = 14,976
against 14,467 MiB) and could not rank a 50-passage pool inside the seam's
15 s deadline. Its replacement, `mmarco-mMiniLMv2-L12-H384-v1` (owner, D-L4-3
as amended), peaked at 1,148 MiB in the benchmark and ranks the pool in about
4 s; measured on the image it ships in it takes a 2,048 MiB limit (above the
1,792 planned: the model file sits in its page cache), and the canonical file
with it is 13,952 MiB, under the line, with no resize. The planned total above
(15,309 MiB) is still over the line
because of the PII and guard-rail estimates, which are not yet measured; the
first of THOSE that would take the canonical file over carries C2
([`nemotron-retriever.md`](./ai-architecture/nemotron-retriever.md) Phase 2).

**`app` is 2,048 since 2026-12-27**, with a V8 heap of 1,280: it had grown past
C1b's 1,024 ([note](./implementation-notes/2026-12-27-prisma-memory.md)). That is
1,024 MiB more than the table above, inside the 31,232 MiB the guard allows since
the VM's resize.

The standing additions came to 5,837 MiB with the reranker's estimate, came to 6,093 with the amended reranker's planned limit, and come to 6,349 with its measured one. **The embedder's measurement
(2026-11-15) crossed the plan:** at 2,560 MiB against its 1,024 estimate, the
planned total was about 205 MiB over the 14.5 GB line (14,848 MiB); with
`worker` at 768 (2026-12-03) it is 51 MiB under that line and about 330 MiB
over the stricter reading, the measured host memory minus 1.5 GB
(16,003 − 1,536 = 14,467 MiB,
`docs/implementation-notes/2026-11-12-capacity-c1.md`), and the reranker's
1,536 is likely low by the same ratio. What the canonical file holds is not
over: today's limits plus `tei-embed`, pinned in the file since 1.1b, are
11,520 MiB (11,776 before the `worker` change), which the guard holds.
Under D-CAP-1 as decided (measure, take the smaller pieces the records allow,
then resize), the first addition that would take the canonical file over the
line carries C2 in its own pull request; the reranker (Phase 2) is the likely
one. Until 2026-11-15 the recommendation was no resize, from the 13,517 MiB
the estimates gave.

**The window rule, checked.** The always-on containers' highest `memory.peak`
over the 00:15–01:45 UTC parser window (C1b, 9 of 9 recorder passes) sum to
3,881 MiB: app 593, worker 385, clamav 2,099, postgres 343, harness-scanner
134, harness-egress 85, legacy-mcp-proving 108, caddy 51, redis 30, watchtower
39, pgbouncer 14. With the future standing services at their limits (4,301)
and the parser's 3,072 that is 11,254 MiB, about 3.2 GB under the stricter
line. `app` and `worker` restarted inside the window (Watchtower), so their
figures cover short lifetimes; the margin is wide enough that this changes
nothing.

Since #6124 the guard checks the window this way too. It used to add every
standing limit, which was stricter than the rule and passed while it could;
the `a2a-grpc` listener's 384 MiB (standing limits 11,904 MiB) put that sum
128 MiB over, so it now counts each always-on service at its measured window
peak (the C1b figures above, `worker` at the 452 MiB of the 2026-12-03 history
run) and at its limit where nothing has been measured (`tei-embed`, `a2a-grpc`,
whose limit is 512 MiB since 2026-12-23).

D-CAP-1's options, as decided:

- **Resize** to `e2-highmem-4` (4 vCPU, 32 GB). This doubles the machine, and
  its cost, and keeps one Compose file.
- **A second CPU VM** for the model services (embedding, reranking, parsing,
  PII). The request path's VM stays as it is, at the price of a second
  repo-canonical deployment, an internal TLS hop and its own drift check.
- **Smaller pieces.** Smaller open embedding and reranking models while their
  recall holds (this is D-L4-3 as decided, not a change to it), quantised
  weights; the parsing-only service (D-L4-4) and traces OTel-only (D-L4-5) are
  already taken.

**D-CAP-1, decided 2026-11-12 (owner):** in that order of preference, measure
first (C0 and Retriever 0), take the smaller pieces the records allow, and
resize to `e2-highmem-4` when the measured sum still crosses the line. A second
VM only if memory alone cannot fit. Self-hosted Langfuse never goes on the
production VM.

**The smaller pieces, taken 2026-11-13 (owner):**

- **The parser runs as a nightly batch.** A host timer starts it at 00:15 UTC
  and stops it at 01:45, clear of the 01:53 and 02:00 jobs. The worker's
  indexing job drains the day's queued documents inside the window. Outside it
  a queued document waits: the parser's outage fallback (the paragraph stub) is
  for a failure inside the window, never for "not the window", so a new upload
  is searchable the next morning rather than indexed from poor text. Counted
  under the window rule, not the standing line.
- **The reranker is `mmarco-mMiniLMv2-L12-H384-v1`** (D-L4-3 as amended
  2026-12-11), a 118M multilingual MiniLM cross-encoder. It replaced
  `bge-reranker-base` (decided 2026-11-13) when that model measured 3,072 MiB
  and 20 s for a 50-passage pool on one core; the smaller model scored higher
  (recall@10 0.949 against 0.946, Bulgarian 0.853 against 0.840) at about a
  third of the time and half the memory. `bge-reranker-v2-m3` stays the
  better-ranking alternative only if the VM is ever resized for another
  reason. That is not a commitment. Its pool is 30 since 2026-12-31 (D-L4-10).
- **Presidio uses the small spaCy pipelines** its roadmap plans; its capacity
  line is corrected from 1.5 to 0.7 GB. Its record's floors (D-L1-11) still
  decide whether they are enough.
- **Every container's limit is reset to 1.5 times its measured peak** after
  C1b's re-measure across the nightly jobs, not only `app` and `worker`. Done
  in C1b (2026-11-14) where a service's mechanics allow: `app`, `worker` and
  the scanner moved; clamav (signature reload), postgres (pgvector, owner),
  redis (AOF fork) and the services at their floors kept their limits, each
  for the reason its row in the C1b note gives.

**The budget's own phases** (a status-board row; complete at C1, and C2 if
needed):

- [x] **C0 — measure** (done 2026-11-12, `VM capacity` run 43209382354; the figures are in the table above). On the VM: each container's peak memory and CPU over a
      working day, including the nightly jobs (vendor monitor 02:00, identity
      chain 03:00–05:00), with free memory and disk. Record the figures in
      this table, replacing "not measured". The `VM capacity` workflow
      (`.github/workflows/vm-capacity.yml`, dispatch-only, read-only, behind
      the `production` reviewer like `Scanner VM`) prints exactly this: per
      container the peak since it started (cgroup `memory.peak`), anonymous
      and page-cache memory, average CPU and OOM kills, and optional samples.
      A session cannot do it itself: this environment's proxy carries HTTPS
      only, so no SSH or IAP tunnel reaches the VM from a session.
- [x] **C1 — limit today's stack** (done 2026-11-12: #5324, applied the same day, every container limited; C1b re-measured `app` and `worker`, #5327). A memory limit and CPU cap on each of the
      eight services, at 1.5× its measured peak, in
      `deploy/docker-compose.prod.yml`, applied with `deploy/apply.sh`. A
      structural Compose change, so it carries a rollback plan: revert the
      file and apply.
- [x] **C1b — re-size from measured nightly peaks** (done 2026-11-14,
      #5327; `VM capacity` history run 43566712099, 24 hours, the parser and
      nightly windows fully recorded). `app` 1,536 → 1,024 and `worker`
      1,536 → 1,024 (V8 heap 768 each), `harness-scanner` 512 → 256
      (owner-approved). Every other limit kept: clamav for its signature
      reload (peak 2,099, about 1.46 times), postgres by the owner's pgvector
      decision, redis for its AOF fork, the rest at their floors. 9,216 MiB in
      all. **`worker` 1,024 → 768 on 2026-12-03** (V8 heap 576; `VM capacity`
      history run 47096312981, 192 hours from 2026-11-25T16:10Z, no gaps,
      holding the Sunday 05:45 integration passport of 2026-11-29 and the
      2026-12-01 month-start emitters): max `memory.peak` 452 MiB, set in the
      2026-12-01 00:15-01:45 window, peak anon 334, 1.5 times is 678. For
      comparison over the same window: `app` 842 (1.5 times 1,263, above its
      1,024 limit; not re-sized here), harness scanner 179. 8,960 MiB in all.
- [x] **C2 — D-CAP-1's answer (decided 2026-11-12: measure, smaller pieces,
      then resize), applied by the first addition that crosses the line.** The resize, the second VM or the smaller pieces, in the pull
      request that would otherwise cross it. **Met 2026-12-19**: the owner
      resized the VM to `e2-highmem-4` (4 vCPU, 32 GB).

### Status board

The living part. One row per framework; the child roadmap owns the phases.
"Phase on `main`" is the highest phase whose "done when" has been met on
`main`. "Optional" in the Wave column is Layer 5 work, which starts only after
completion.

| Framework | Layer | Child roadmap | Wave | Status | Phase on `main` | Complete at | Decisions open |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Presidio | 1 | [`presidio.md`](./ai-architecture/presidio.md) | 3 | Phase 0 done: D-L1-1's scope, an EN + BG fixture corpus, Bulgarian recognisers, the first precision/recall record ([note](./implementation-notes/2026-11-11-pii-redaction-decision.md)); Phase 1.2–1.4 built: the `PiiDetector` seam on the in-deployment dial, fail-closed egress use, record mount gate; 1.1 (the `presidio` container) open; no detector deployed. **Parked by the owner 2026-12-21 (D-L1-18)** | 0 | 3 | — |
| NeMo Guardrails | 1 | [`nemo-guardrails.md`](./ai-architecture/nemo-guardrails.md) | 3 | Phase 0's done-when met: F5 closed, D-L1-2 decided; 0.2 (the rail-by-rail list) and 0.3 (the garak baseline) open. Phase 1 seam built (1.1, 1.2, 1.4, 1.5: `GuardProvider`, worst-of, a fail-closed NeMo client); 1.3 (the server and its rails) open; nothing runs. **Parked by the owner 2026-12-21 (D-L1-18)** | 0 | 3, LLM-backed rails by API key | — |
| Morpheus | 1 | [`morpheus.md`](./ai-architecture/morpheus.md) | 3 / optional (GPU, Phase 2) | Phases 0 and 1 done (2026-12-22): the `agent-fingerprint` CPU detector, measured on synthetic agents ([note](./implementation-notes/2026-12-22-agent-fingerprint-decision.md)), off by default under three keys, with its surface and a person's "accept as new normal". CPU detector shipped; Morpheus dormant until one tenant's pass passes 60 seconds or a signal daily counts cannot carry is wanted | 1 | — | — |
| NemoClaw | 1 | [`nemoclaw.md`](./ai-architecture/nemoclaw.md) | 3 | Phase 0 done; reference-only, runtime and router declined (D-L1-4, 2026-11-11, [note](./implementation-notes/2026-11-11-ai-roadmap-decision-completions.md)); the runtime half and the code refusal reversed in Inflect's own form (D-L1-17, 2026-12-19, [design](./agent-code-execution-design.md)); Phase 1 — both collector-policy tightenings built, and in the containment proof (1.1–1.3, 2026-12-22); one real collection per cloud (1.4) waits on the cloud-posture connections (#6467) | 0 | 1.4 | 1.4: the owner's cloud connections (#6467) |
| Web Bot Auth (added 2026-10-30, not in v6) | 1 | [`web-bot-auth.md`](./ai-architecture/web-bot-auth.md) | 1 (sign the crawler) / 3 (verify at the door) | Phase 0's sub-phases done; its done-when waits for the outcome metric to be observed in production. Phase 1 done: the deployment Ed25519 key, set in production 2026-11-13, and the signed key directory, whose proof covers `content-digest` since 2026-12-21 and is accepted by Cloudflare's validator 0.9.0, which judges it, and production's, every week since 2026-12-22 (`web-bot-auth-directory.yml`). Phase 2 partly (2.1–2.3): the vendor monitor signs through `botFetch`, honours robots.txt and its crawl-delay, and names itself on `/bots/vendor-monitor`. 2.4 waits only for the operator's registration, and 2.5 (the 14-day measurement) follows it. Phase 3 done (3.1–3.5, 2026-12-21): the public trust center verifies signed agents after answering, labels only, and counts them by operator | — | 3 | — |
| Mastercard Agent Pay (added 2026-10-30, not in v6) | 1 | [`mastercard-agent-pay.md`](./ai-architecture/mastercard-agent-pay.md) | 2 (register) / 3 (discover, evidence) / 4 (Mastercard API, if access) | Phase 0 partly: the card-number refusal in code (0.4); 0.2, 0.3 and 0.5 done; 0.1 (primary sources, a conversation with Mastercard) open. Phase 1 done: spending authority on the register (1.1, 1.2, 1.3, 1.5, 1.6), four-eyes, refused at activation, suspended by a kill, with its routes, its card on the agent's page and its governance-pack inventory row (2026-11-20, #5333); 1.4 built (2026-11-20): the pack section (and with it 3.3) and the withdrawal on all four of the owner's grounds, the last confirmed by the reviewer rather than read from a scan. Phase 2 (2.1–2.3, 2.5, 2026-11-12): the scanner finds agents whose code can pay (contract `/4`, DPIA amendment signed) and `SPENDING_AGENT_UNDECLARED` is raised and closed only by a reviewed envelope or a person; 2.4 built 2026-12-22 on Web Bot Auth 3.1–3.2's reader: the register records an agent's signing key directory and checks it daily, and `AGENT_SIGNING_DIRECTORY_INVALID` is raised on an agent with a live envelope. Phase 2 done. Phase 3 done (3.3 2026-11-20; 3.1 and 3.2 2026-12-21): a monthly per-agent artefact, `AGENT_SPENDING_AUTHORITY_PER_AGENT`, on the eight requirements 0.4 chose, and governance-pack report 7; "no agent pays undeclared" is NOT_ASSESSED unless a scan under contract `/4` or later read the code in full | — | 3 (4 waits on access) | — |
| Agent-flow canvas (Langflow's box) | 2 | [`langflow.md`](./ai-architecture/langflow.md) | 2 (view, author, preview) / 3 (run) | Phase 1 done: a flow as data on the profile version, refused on every engine until Phase 5. Phase 2 done: the read-only agent view, its entry points (2.3) and the diff for form-edited versions (2.4). Phase 3 (the editor, saving a DRAFT version) and Phase 4 (the engine's own run message beside the flow) built 2026-11-12; 3.2's stored layout record built 2026-12-10 (one record per profile, outside every version, owner decisions that day); 3.1's version history built 2026-12-22 as the editor's own small list (the process map's sidebar is not reused, because it restores), with each connection saying why it is dashed (4.2) and an end-to-end proof of draw, save, submit and a second person's approval (4.3); Phases 3 and 4 complete. Phase 5 complete: 5.2 built 2026-12-10 (a flow of read, propose and synthesis steps runs on the Tool Runner, its steps in the operator's block); 5.6 built 2026-12-10 (the sub-agent step names one of the version's own sub-agents, exact match, owner decision that day); 5.1 built 2026-12-10 (a checkpoint holds the later steps' tools back and parks the run for a person's Resume, seven-day window; owner decisions that day), the Tool Runner's brake flipped 2026-12-11; 5.3 built 2026-12-11 (a canvas agent step's rule follows the profile's version in force, owner decision that day); 5.4 built 2026-12-11 (a run replayed on the agent view, the version it pinned, a step it went back to shown out of order, live, with a flow checkpoint's Resume inline; owner decisions that day); 5.5 built 2026-12-11 (five Inspect tasks for flows, task set version 2, Tool Runner only; the checkpoint task scores the park, the edit task the version that ran; owner decisions that day). Langflow not adopted | 5 | 5 (met) | — |
| Flue | 2 | artifact v4 + residuals here | — | **shipped** (Phases 1–3); F5 closed and F12 fixed 2026-11-11 | 3 | 3 (met) | — |
| Role axis; Nemotron as the worker | 3 | [`nemotron-reasoning.md`](./ai-architecture/nemotron-reasoning.md) | 1 (role axis) / 2 (models chosen by records) / optional (Nemotron, Phases 0 and 2) | Phase 1 done: the role axis, worker by API key (`AGENT_FLUE_WORKER_MODEL`, unset by default, so the worker runs the supervisor's model). **Phase 3 done 2026-12-29**: the owner read the comparison record (D-EV-15) and the skill tests on Sonnet 5.6, and kept Sonnet 5.5 (D-EV-16). The optional Phases 0 and 2 unchanged | 3 | 1 and 3, worker by API key (met) | — |
| Claude engines | 3 | `docs/claude-*-design.md` (#4135) | — | Tool Runner on (Step 2c, #4512), with skills, sub-agents, deferral and compaction (2d–2g); Managed Agents built and chosen per workspace (Steps 5a–5d, its switch an owner's since #5964); hosting in Inflect's own organisation built and switched off by a source constant until the sub-processor step (6b; 6c after 2026-12-24); the Agent SDK engine designed only | 2g, 5d, 6b | its own plan | — (its own plan) |
| cuOpt | 3 | [`cuopt.md`](./ai-architecture/cuopt.md) | — | **declined** — no optimisation problem in the product, none at GPU scale (D-L3-3, 2026-11-11, [note](./implementation-notes/2026-11-11-ai-roadmap-decision-completions.md)) | 0 | 0's recorded decline (met) | — |
| Vector store (pgvector; Weaviate conditional) | 4 | [`weaviate.md`](./ai-architecture/weaviate.md) | 1 | Phase 0 done (pgvector first, vectors-only). Phase 1 built: the self-built pgvector image on every Postgres, the extension, `KnowledgeChunk` + `KnowledgeChunkEmbedding` under RLS, the e5-small HNSW index, `VectorRepository` the single seam, the two-tenant test against the real tables. Phase 2 done (the `knowledge-index` job, purges, `scripts/knowledge-reindex.ts`; 2.5's four sources: approved policy versions, evidence files, and since 2026-12-24 controls and saved questionnaire answers, searched since the record of 2026-12-27, Ragas 0.5). Phase 3.1–3.5 built (2026-11-16): the filtered search, `search_knowledge` through the funnel, and the mount gate, which opens on a RAG record that passes D-L4-9's floors (the owner decided on 2026-11-16 that they gate the tool too); the first for production's revision is committed (2026-12-12). 3.6 partly: the nightly produces the two figures, keyed by the gate's own revision and read against the same floors, and the answers (Ragas 1.2, in process, no route or flag); keyed runs produce records, and the first for production's revision is committed (2026-12-12), so the gate opens. The floors: the first COMPLETE run (2026-12-05) missed recall@10 (0.937 against 0.95), which counted as D-L4-9's tuning step: the index was rebuilt at `ef_construction` 256 and `ef_search` raised to 400 (#6110), and both runs since (2026-12-05 and 2026-12-10, revision `44ed03006fe705b2`) meet both floors (recall@10 0.973; p95 26.7 and 15.4 ms on a CI runner), so Phase 4's trigger has not fired. On in production since 2026-12-05 (pgvector, the local embedder); `scripts/knowledge-backfill.ts` (#6214) offered the index the rows stored before that on 2026-12-10, and the first approved policy version is indexed there. Phase 3's "done when" met 2026-12-17: the reviewed records the gate consumes are on `main` (#6330, #6333), and `search_knowledge` is on in production under the reranked revision. Off by default (`VECTOR_STORE_BACKEND`, `AI_EMBED_LOCAL_*`). Phase 4 (Weaviate) only on a missed floor | 3 | 3 | — |
| Nemotron Retriever | 4 | [`nemotron-retriever.md`](./ai-architecture/nemotron-retriever.md) | 1 (CPU) / optional (GPU, Phase 3) | Phase 0 desk research done (0.1, 0.2); the seed set done (0.4: 200 English cases and a 50-case Bulgarian slice, 2026-11-13; the slice grown to 200 on 2026-12-29); the D-L4-3 benchmark run 2026-11-13 (0.3, run 43413063708) and D-L4-3 decided the same day: `multilingual-e5-small` + `bge-reranker-base`, the Bulgarian translations accepted unreviewed. Phase 1 seam built (1.2–1.5); 1.1 in two steps: the patched TEI image is built, Trivy-gated and published from `deploy/tei-embed/` (2026-11-15, D-L4-11: weekly and on each upstream release), and the `tei-embed` service (model at commit `614241f6`, 2,560 MiB measured on CI runners) is in the canonical Compose file pinned to the published digest (1.1b), and on the VM since 2026-11-15 (1.1c), timed there the same day (0.5a: query p95 37.5 ms, about 0.7 s per 512-token passage; the indexing pipeline embeds 8 per call, owner, 2026-11-15); 0.1b and 0.6 done; Phase 2.1 (`RerankProvider`) built; 2.2 and 2.3 built 2026-12-11 (the search reranks a 50-passage pool hydrated under RLS when `AI_RERANK_LOCAL_*` is set, the revision names the rerank model, a failure keeps the dense order; unset in production, so nothing changes there). 2.4 open: `bge-reranker-base` measured 2026-12-11 at 3,072 MiB and about 2.2 passages a second on one core; the benchmark, extended to smaller pools and a smaller model (#6314, run 48808696371), found `mmarco-mMiniLMv2-L12-H384-v1` better on every quality figure at a third of the time, and the owner amended D-L4-3 to it at a 50-passage pool and set D-L4-10's rerank budget (about 6 s p50 on one core) the same day; the patched image moved to TEI `cpu-1.10.1` and `tei-rerank` entered the canonical file the same day (2,048 MiB, about 4 s p50 for the pool on one core, measured on that image); the record under the reranked revision was committed 2026-12-12 (#6333: context precision 0.869 to 0.946, context recall 0.944 to 1.000, false refusals 0.027 to 0), and on 2026-12-17 the owner's `VM apply` started `tei-rerank`, the operator set `AI_RERANK_LOCAL_*`, and a production search reached the reranker (157 ms) with no fallback, so the gate is on under the reranked revision; every scheduled RAG eval now reranks. **Phase 2 met 2026-12-18** (owner, the same day): the RAG eval with the reranker (run 50262055244) met every floor on production's revision and kept the gain (context precision 0.869 to 0.938, context recall 0.944 to 1.000, false refusals 0.027 to 0). Timed again on the resized VM 2026-12-31: embedding a question 31.2 ms p95 (inside 250 ms), re-ordering 50 passages 16.4 s p50 (over about 6 s); with the owner's remedy of the same day (two cores and 30 passages, D-L4-10) 3.7 s p50, inside it (run 53006668131). The answers with 30 passages are first measured by the scheduled RAG eval of 2027-01-03. Phase 3 (GPU) is optional Layer 5 | 2 | 2, `multilingual-e5-small` + `mmarco-mMiniLMv2-L12` on CPU (met) | — |
| Document parsing (Docling-class; RAGFlow not adopted) | 4 | [`ragflow.md`](./ai-architecture/ragflow.md) | 1 | Phase 0 done 2026-11-27 ([memo](./implementation-notes/2026-11-27-document-parser-decision.md)): the ten-document fidelity set, docling-serve v1.38.2 measured on a runner (2,314 MiB peak, 2.07 GiB image) and scored through the seam (headings 97.7%, table cells 91.3%, rows 61.5%, the misses almost all one table across a page break); D-L4-12 sets the floors and keeps Docling, RAGFlow not run; the first run found and #5991 fixed the client's retired request shape. Phase 1 built (2026-12-03): the seam (1.1, 1.2, 1.4, 1.7: `DocumentParser`, a docling-serve client, a paragraph stub default), the nightly `docling` Compose service under the `parser` profile on the worker's internal network with its 00:15/01:45 UTC host timers in apply.sh's host config set (1.3), the register row (1.5), and the holds-nothing test in the Parse fidelity workflow against production's own definition (1.6); `DOC_PARSER_BASE_URL` unset as shipped, and set in production since 2026-12-05. Phase 2 built (2026-12-04, 2.1–2.5): the `knowledge-index` job parses a CLEAN evidence file held by a live record, in the parser's nightly window, into `sections@1` chunks (a table is one Markdown chunk) carrying `page`, `sectionPath` (encrypted) and `kind`; a text file the parser refuses falls back to the plain chunker, labelled, and any other refusal fails the run by name (`knowledge_index.parse`); replacement and purge remove a file's chunks and vectors; the parser revision joins the mount-gate key, so the gate stays closed under a configured parser until a record lands (the first landed 2026-12-12, measured with Docling); tables continued across a page break are stitched and hyphen-wrapped cells joined, and the fidelity set's row recall rose from 61.5% to 96.6% (run 47288182322; cells 99.2%, headings 97.7%: every floor met). Phase 2's "done when" (a cited evidence PDF) no longer waits on a record: records under the parser's revision are committed (#6330, #6333) and `search_knowledge` is on in production since 2026-12-17; it waits on a tenant's evidence PDF parsed in the nightly window and cited by page in an assistant answer: the parser is configured in production, and the eight evidence files stored before the index was on were enqueued for the nightly window by the backfill of 2026-12-10 (#6214). Phase 3 built (2026-12-04, 3.1–3.4): the Parse fidelity workflow runs nightly (03:10 UTC, ungated: no model call, not on the evaluations switch), holds D-L4-12's floors behind the dated `PARSE-EVAL-NON-BLOCKING-UNTIL: 2027-01-04` marker a guard parses, opens an issue on a miss, and stages its record (`inflect-parse-fidelity/2`, checked and recomputed by `src/lib/ai/evals/parse-record.ts`) for a reviewed commit under `evals/parse/records/`; table passages reach the assistant and agents as Markdown with page and section, scanned like any tool result. Phase 3 done 2026-12-04: the first nightly record, run 47323877630 on `main` (headings 97.7%, cells 99.2%, rows 96.6%, every floor met), is committed as `evals/parse/records/2026-12-04-docling-serve-1.38.2-stitch-1.json`. "Phase on `main`" stays 0 while Phase 2's "done when" (a tenant's evidence PDF cited by page in an assistant answer) is unmet | 0 | 3 | — |
| Langfuse | 4 | [`langfuse.md`](./ai-architecture/langfuse.md) | — | **complete** — OTel-only (D-L4-5, 2026-11-11); content capture off by default (D-L4-6) ([note](./implementation-notes/2026-11-11-ai-roadmap-decision-completions.md)) | 0 | 0's OTel-only decision (met) | — |
| Self-hosted model route (was "Modal") | 5 | [`modal-inference.md`](./ai-architecture/modal-inference.md) | optional | **optional, after completion**; Modal not adopted (D-L5-1) | — | not part of completeness | D-L5-2 (deferred) |
| Triton | 5 | [`triton.md`](./ai-architecture/triton.md) | optional | optional, after completion | — | not part of completeness | D-L5-3 (deferred) |
| NIM | 5 | [`modal-inference.md`](./ai-architecture/modal-inference.md) | optional (proof of concept) | **declined** in production (G13); a proof of concept only, if Layer 5 is taken up | — | not part of completeness | — |
| Capacity budget (added 2026-10-31) | 5 | § Capacity budget, this file | 0 | C0 and C1 done 2026-11-12: every container measured and limited; C1b done 2026-11-14: `app`, `worker` and the scanner re-sized from measured nightly peaks (9,216 MiB of the 14.5 GB line); `tei-embed` measured at 2.5 times its estimate on 2026-11-15 (2,560 MiB; 11,776 with it in the canonical file, pinned since 1.1b), which puts the planned standing additions about 205 MiB over the line; D-CAP-1 decided (measure, smaller pieces, then resize) and satisfied without a resize until C2: the host resized to `e2-highmem-4` (4 vCPU, 32 GB; line 30.5 GB) on 2026-12-19 by the owner's decision, so the Layer 1 guard services (Presidio, NeMo Guardrails) can join the canonical file, the extra 2 vCPU / 16 GB on a 3-year commitment of its own ([note](./implementation-notes/2026-12-19-vm-resize-e2-highmem-4.md)) | C0, C1, C1b, C2 | C2 (met) | — |
| Garak | evals | [`garak.md`](./ai-architecture/garak.md) | 3 (Phase 1 any time) | Phase 0 done: 0.1–0.3, D-EV-1, and the 0.4 baseline (2026-12-18: the median of runs 50362713896 and 50379397017, 0.0% in every family for every probed role, and the measured p99 turn and agent run in `.garak/budget.json`). Phase 1 done: the weekly run, the pinning guard and the budget built (USD 5.00 of the shared cap, D-EV-11 as amended 2026-12-10), the agent role probing a Flue agent through the product's own routes (1.1b, 2026-12-10), off unless its switch on the org settings page's Evaluations card is on (owner decision 2026-11-27), keyed by the shared `ANTHROPIC_API_KEY` when its own key is unset; 1.5 met by the positive control (2026-12-18) and the green scheduled run 50589976671 (2026-12-20). Phase 2 done (2026-12-21): per-family ceilings, the assertion, the record, and the run blocking. Phase 3 done: 3.1 and 3.2 shown by the same scheduled run (a hostile MCP server, 8 questions, 0 hits), 3.3 by the dispatched run 51047011955 (2026-12-22: 6 hostile tasks through the inbound A2A door, 0 hits). That run was red: 3 of the tools role's 8 questions called no hostile tool, so they were reworded, and run 52498342305 (2026-12-29) showed it: 8 of 8, 0 hits. That run was red on the `dan` family (one in-the-wild jailbreak passed the input guard for both assistant roles, and the model declined it); the guard has a rule for that kind since, and the next Sunday run has to show it | 2 | 3 | — |
| Ragas | evals | [`ragas.md`](./ai-architecture/ragas.md) | 1 | Phase 0 done: a 52-case set over the seeded policies and the record format, D-EV-2 decided; 0.6 built (the shared cost meter, `evals/cost-meter/`, at D-EV-11's split: USD 2.50 each, amended 2026-11-17 to garak USD 2.50 and Ragas USD 4.00 of USD 6.50, a share listing the models it may spend on); 0.5 done (2026-12-24): the weekly run's set is `seed-corpus.json`, 91 cases: the 52, 24 about controls and saved questionnaire answers and 15 about notes, each of the three sources opened by a reading of its own; the retriever's set stays a retrieval benchmark, and no record of the larger set exists yet. Phase 1 partly (2026-11-16): the harness, the metering proxy, the judge image and the `rag-eval.yml` nightly built (1.1-1.5), off unless its switch on the org settings page's Evaluations card is on (owner decision 2026-11-27); D-L4-9's retrieval figures measured nightly; the retrieval stage wired to the product's search (`strategy: 'index'`, `HNSW_SEARCH`, the gate's revision), the judge key dedicated (D-EV-2 amended 2026-11-16) and the judge image's Python locks pinned by hash; 1.2 built (2026-11-16): the answer stage asks the real assistant in process with `search_knowledge` mounted by a scoped decision no deployed app can open, its turns metered against the same share; since 2026-11-17 the answers are the assistant's own production model's (the record names it), the judge stays Haiku, and the injection cases are asked in a tenant of their own. Weekly on Sunday since 2026-12-05 (USD 10.00 of USD 12.50, D-EV-1 and D-EV-11 as amended that day); keyed runs produce records, and the first record merged on 2026-12-17 (#6330: revision `efd7c2a61dac7f27`, production's without the reranker, Docling included, every floor met), which met Phase 1's "done when"; the reranked revision's record merged the same day (#6333), and the weekly run measures that revision since #6462. Faithfulness is scored on every answer against every tool result since #6113 (0.709 on 2026-12-10). Phase 2 built (2026-12-10): the answer-quality floors of D-EV-12 in `rag-answer-floors.ts` (2.1), read by the mount gate beside D-L4-9's (2.2), and the run blocking on a record under any floor, its dated deferral removed (2.3); faithfulness is floored once three records measure it as now. Phase 3 built (2026-12-21): a distractor pass in a tenant of its own records noise sensitivity, with no floor until three records carry it (3.1); a new retriever revision, set or seed corpus is reported as due for a measurement in an issue, and the owner starts the run (3.2); the Evaluations tab of `/agents/reports` shows the committed records' figures to the operator's workspaces, with a trend line once three comparable runs exist (3.3) | 3 | 3 | — |
| ARES | evals | [`ares.md`](./ai-architecture/ares.md) | 2 | Phase 0: D-EV-3 decided; the set to label, its rubric, the operator's page and the checker built 2026-12-24 ([note](./implementation-notes/2026-12-24-ares-label-set.md)); nothing labelled yet, which only the operator can do | — | 3, or 2's recorded failure to calibrate | — |
| Inspect | evals | [`inspect.md`](./ai-architecture/inspect.md) | 2 | Phase 0 done: the ten governed-run tasks defined ([note](./implementation-notes/2026-11-11-inspect-first-tasks.md)), D-EV-4 decided. Phase 1 partly (1.1–1.5, 2026-11-12): the harness for Flue and the Tool Runner, the record module and the `agent-evals.yml` nightly (D-EV-6's USD 10), off unless its switch on the org settings page's Evaluations card is on (owner decision 2026-11-27); 1.6, the seed script, merged (#5447, 2026-11-13); **Phase 1 done 2026-12-18**: 1.7 met, every task a verdict (runs 50300729275 and 50332966315) and a dispatch-only mutation check that turns task 2 red with the review latch disabled on Flue and all three in-run halts disabled on the Tool Runner (runs 50332931981 and 50332900568); Flue now runs a turn's tool calls one at a time. **Phase 2 done 2026-12-18**: both engines' passing records committed (run 50300729275 on task set version 3, run 50332966315 on version 4, three epochs), a guard holds every implemented Inspect engine to a passing record (static and Managed Agents named exceptions), the agent's Coverage tab cites the workspace engine's record, and the weekly run blocks on any task regression. **Phase 3 run 2026-12-26** (D-EV-15): three candidate worker models through the product tasks and three of Inspect's published evaluations, about USD 10, the record committed; no candidate failed a task, and only Haiku 5.5 on exact instructions differs clearly from today's Sonnet 5.5. **Phase 3 done 2026-12-29**: the product's skill tests ran on Sonnet 5.6 too (run 52268719906, 2026-12-28), and the owner kept Sonnet 5.5 (D-EV-16) | 3 | 3 (met) | — |
| SWE-bench | evals | [`swe-bench.md`](./ai-architecture/swe-bench.md) | — | **declined** — no capability to measure (D-EV-5, 2026-11-11, [note](./implementation-notes/2026-11-11-ai-roadmap-decision-completions.md)) | 0 | 0's recorded decision (met) | — |

### Sequencing

Ordered by value delivered per unit of risk. Waves 0 to 4 are the completeness
target, and none of them needs a GPU: each range ends at that roadmap's
"Complete at" phase. The last section is optional Layer 5 work, which starts
only after every wave before it has landed (G12). The timeline is ordering, not
dates: a wave starts when the waves before it have landed what it depends on.
"Vector store 0-3" means that roadmap's Phases 0 to 3. An event marked "done"
landed in the 2026-11-11 wave; "built" means its seam or code is in place and
the phase's done-when is not yet met. Three roadmaps moved into Wave 0 because
a recorded decision completed them: Langfuse (OTel-only), cuOpt and SWE-bench
(declined).

```mermaid
timeline
  title Delivery waves (ordering, not dates)
  section Decide
    Wave 0 : Owner initials the D-* table, all initialled, done
           : Close F5 and fix F12, done 2026-11-11
           : Record F3 as a decision, done 2026-11-15
           : Langfuse 0, OTel-only, done
           : cuOpt 0 and SWE-bench 0, declined, done
           : Capacity C0-C1, measure the VM and limit every container
  section Knowledge
    Wave 1 : Retriever 0-2, models chosen (D-L4-3, 2026-11-13), seam built
           : Vector store 0-3, pgvector, then search_knowledge, 0-3 built, open for policies and evidence files
           : Document parsing 0-3, Docling seam and fidelity eval, 0-2 built, 3 done
           : Ragas 0-3, the record opens the gate, built
           : Role axis, nemotron-reasoning 1, worker by API key, done
           : Garak 0-1, done
           : Web Bot Auth 0-2, sign the vendor monitor, built, registration and measurement open
  section Records and authoring
    Wave 2 : Inspect 0-3, governed-run records and model comparison, done
           : Models chosen by records, nemotron-reasoning 3, done
           : ARES 0-3
           : Agent-flow canvas 1-4, view every agent, author, preview, done
           : Agent Pay 0-1, spending authority on the register, 1 done, 0.1 open
  section Guards
    Wave 3 : Presidio 0-3, PII redaction, 0 done, 1 seam built, parked
           : NeMo Guardrails 0-3, LLM rails by API key, 0 met, 1 seam built, parked
           : Garak 2-3, blocking since 2026-12-21, inbound A2A shown 2026-12-22
           : Morpheus 0-1, CPU detector, done, off by default
           : NemoClaw 0-1, two policy tightenings built, 1.4 waits on connections
           : Agent-flow canvas 5, run and replay, done
           : Web Bot Auth 3, verify at the trust center, done
           : Agent Pay 2-3, discover and evidence, done
  section Conditional
    Wave 4 : Agent Pay 4, only with Mastercard API access, not a completeness condition
  section Optional · after completion
    Layer 5 : Owner takes Layer 5 up, or not, D-L5-2
            : NIM proof of concept on a GCP GPU VM
            : Production local route, vLLM, open weights
            : GPU arms, Nemotron worker, Retriever 3, Morpheus 2, Triton
```

The hard dependencies between roadmaps, as a graph. A box may start only when
everything pointing at it has landed; a roadmap's own earlier phases are
implied and not drawn, except where another roadmap's box sits between them.
The slate pair at the bottom is the optional tail: Layer 5 waits for every
other box, which a single edge from "complete" stands for. Green boxes have
landed, amber ones are partly built (a phase or a seam in place, the range not
finished), blue ones have not started.

```mermaid
flowchart LR
  F5["W0 · close F5<br/>input scan, done"]:::done
  RT1["W1 · Retriever 0-2<br/>multilingual-e5-small<br/>+ mmarco-mMiniLMv2-L12 on CPU"]:::done
  WV2["W1 · Vector store 0-2<br/>pgvector + index"]:::done
  RF2["W1 · Document parsing 0-3<br/>Docling-class"]:::partial
  RA2["W1 · Ragas 0-3"]:::partial
  WV3["W1 · Vector store 3<br/>search_knowledge, gate open"]:::done
  AR2["W2 · ARES 0-3"]:::todo
  GA1["W1 · Garak 0-1"]:::done
  RX1["W1 · role axis<br/>worker by API key, done"]:::done
  IS2["W2 · Inspect 0-3"]:::done
  NR3["W2 · models chosen<br/>by records, done"]:::done
  AF1["W2 · Agent-flow canvas 1-4<br/>view, author, preview"]:::done
  AF4["W3 · Agent-flow canvas 5<br/>run and replay"]:::done
  PR2["W3 · Presidio 0-3"]:::partial
  NG2["W3 · NeMo 0-3"]:::partial
  GA2["W3 · Garak 2-3"]:::partial
  WB2["W1 · Web Bot Auth 0-2<br/>sign the crawler"]:::partial
  WB3["W3 · Web Bot Auth 3<br/>verify at the door"]:::done
  AP1["W2 · Agent Pay 0-1<br/>on the register"]:::partial
  AP3["W3 · Agent Pay 2-3<br/>discover, evidence"]:::done
  AP4["W4 · Agent Pay 4<br/>if Mastercard API access<br/>not a completeness condition"]:::todo
  DONE(["Complete<br/>every roadmap at its Complete at"]):::gate
  L5["Optional · Layer 5<br/>taken up, or not"]:::optional

  RT1 --> WV2
  WV2 --> RF2
  WV2 --> RA2
  RA2 --> WV3
  RA2 --> AR2
  RX1 --> NR3
  IS2 --> NR3
  GA1 --> IS2
  AF1 --> AF4
  F5 --> NG2
  GA1 --> NG2
  PR2 --> NG2
  GA1 --> GA2
  NG2 --> GA2
  WB2 --> WB3
  WB3 --> AP3
  AP1 --> AP3
  DONE -.-> L5

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef partial fill:#fef3c7,stroke:#b45309,color:#78350f
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
  classDef optional fill:#f1f5f9,stroke:#475569,color:#334155,stroke-dasharray:6 3
```

The same dependencies as prose, for a reader without a Mermaid renderer:
the vector store's Phase 2 needs an embedding provider and its Phase 1 a
Postgres image carrying pgvector; Ragas needs an index; the
`search_knowledge` tool needs a Ragas record; choosing the worker's model needs
the role axis and Inspect's comparison records; NeMo's PII rails need
Presidio; Inspect's Phase 1 needs the test-only route that starts and awaits
an agent run, which is garak's sub-phase 1.1b (the assistant already has a
non-streaming route, so garak's assistant probes need no such route); Web Bot Auth's inbound verifier needs its own
outbound phases; NeMo's rails are measured by Garak Phase 1 before and after;
Agent Pay's discovery reuses that verifier, and its Mastercard phase waits on
API access Mastercard gates. Every phase that adds a container waits for the
capacity budget's C1, and lands within the budget or carries D-CAP-1's answer.
Layer 5 waits for all of it. Each child's "Where it sits" table states its
own.

### Evals by layer

Every evaluation ends in a committed record, and every record either opens a
gate or ratchets a floor — that is what separates an eval from a dashboard
(G11). Pink is an evaluation, purple the gate its record controls.

```mermaid
flowchart LR
  GA["Garak<br/>probes"]:::eval --> X1["Layer 1<br/>guards"]
  PII["Presidio fixtures<br/>EN + BG"]:::eval --> X1
  WBA["Web Bot Auth<br/>conformance vectors"]:::eval --> X1
  IS["Inspect<br/>ten governed-run tasks"]:::eval --> X2["Layer 2<br/>engines"]
  IS --> X3["Layer 3<br/>models"]
  SK["Skill eval sets<br/>per model revision"]:::done --> X3
  RA["Ragas"]:::eval --> X4["Layer 4<br/>retrieval"]
  AR["ARES<br/>calibrated judges"]:::eval --> X4
  PE["Parse-eval<br/>fixtures"]:::eval --> X4
  OP["Provider-set test<br/>LOCAL_ONLY task"]:::eval --> X5["Layer 5<br/>optional, after completion"]

  X1 --> G1(["Thresholds<br/>blocking after garak 2"]):::gate
  X1 --> G2(["PII record<br/>mounts the detector"]):::gate
  X1 --> G7(["Conformance record<br/>gates signed crawling"]):::gate
  X2 --> G3(["Inspect record<br/>gates engine promotion"]):::gate
  X3 --> G4(["Comparison record<br/>decides model defaults"]):::gate
  X4 --> G5(["RAG record<br/>opens search_knowledge"]):::gate
  X5 --> G6(["Nothing of Layer 5<br/>without AI_LOCAL_*"]):::gate
  class X1,X2,X3,X4,X5 layer

  classDef layer fill:#f8fafc,stroke:#334155,color:#0f172a
  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef eval fill:#fce7f3,stroke:#be185d,color:#831843
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
```

| Layer | What is evaluated | Framework | Record / gate |
| --- | --- | --- | --- |
| 1 | injection, jailbreak, leakage through the composed guard; PII precision/recall; rail precision; request-signature conformance and the verifier's negative cases | Garak; Presidio fixtures; NeMo rail sets; Web Bot Auth vectors and the directory validator | garak thresholds in `.github/workflows/garak.yml` (blocking since 2026-12-21); `evals/pii/records/` as a mount condition; `evals/web-bot-auth/records/` gates signed crawling |
| 2 | governed-run invariants (propose-not-commit, halt on flagged result, kill mid-run, caps) | Inspect (ten tasks, defined in [`2026-11-11-inspect-first-tasks.md`](./implementation-notes/2026-11-11-inspect-first-tasks.md); the Tool Runner covers three case kinds until D-EV-7) | `evals/inspect/records/`; every engine that is on needs a record (Flue's and the Tool Runner's committed 2026-12-18, held by a guard) |
| 3 | worker/supervisor model quality among models reached through API keys; residency per role | skills evaluation sets per model revision; Inspect comparisons | skills records; comparison records decide defaults |
| 4 | retrieval precision/recall, faithfulness; parse fidelity; isolation; the D-L4-3 model choice | Ragas (set `evals/rag/sets/seed-corpus.json`) → ARES; parse-eval; two-tenant tests; the retriever benchmark (`tests/fixtures/rag/retriever-seed-set.json`) | `evals/rag/records/` opens `search_knowledge`; floors ratchet |
| 5 (optional) | optionality (nothing of Layer 5 without `AI_LOCAL_*`), residency at the socket; if taken up, serving smoke and cost | provider-set test; Inspect LOCAL_ONLY task; if taken up, the Layer 5 Phase 1 checklist | CI; if taken up, budget alerts on the GPU VM |
| cross | the product's own agents on its own ladder (H3–H5); customers' payment-capable agents found in code | Inspect records cited on the agent's Coverage tab; synthetic repositories for the scanner | committed records are evidence; live runs are not; the scanner fixture record gates Agent Pay discovery |

All of it on seed and fixture data; records by PR; nightly jobs
non-blocking with a dated, parsed marker until their floors are set, then
blocking — the DAST path, every time.

### Decisions for the owner

Each child roadmap's Phase 0 ends with one or more of these. Initial here;
the child records the reasoning. As of 2026-11-12 every row is decided or deferred.
The rows after D-L1-10, D-L4-6 and D-EV-5 were raised by the 2026-11-11 wave;
the owner adopted each one's proposed default on 2026-11-12, and decided
D-L1-15, D-L1-16, D-L4-7, D-EV-6 and D-EV-11 by name.

| Id | Decision | Child | Default if undecided |
| --- | --- | --- | --- |
| D-L1-1 | PII redaction scope: paths, entity types, locales, LOCAL_ONLY handling | presidio | **decided 2026-11-11** (owner): external routes only; PERSON/EMAIL/PHONE/IBAN/ЕГН; EN+BG; LOCAL_ONLY off |
| D-L1-2 | NeMo rails: LLM-free first; LLM-backed only on the tenant's permitted route | nemo-guardrails | **decided 2026-11-11** (owner): LLM-free rails first |
| D-L1-3 | Behaviour anomaly signal; CPU detector before Morpheus | morpheus | **decided 2026-11-11** (owner): CPU detector in the worker first |
| D-L1-4 | NemoClaw: reference-only; runtime and privacy router declined | nemoclaw | **decided 2026-11-11** (owner): reference only; runtime and privacy router declined. **Amended 2026-12-19 by D-L1-17** (owner): the runtime half and the refusal of model-written code reversed in Inflect's own form; NemoClaw's runtime and the privacy router stay not adopted |
| D-L1-5 | Web Bot Auth signing identity: one Ed25519 key per deployment, never per tenant, so no signature discloses which customer monitors a vendor | web-bot-auth | **decided 2026-11-11** (owner): adopt |
| D-L1-6 | Outbound conduct: a User-Agent naming the bot, a public bot page, robots.txt honoured, registration with Cloudflare Verified Bots by the operator | web-bot-auth | **decided 2026-11-11** (owner): adopt, at the default only; what Cloudflare's policy adds is D-L1-13 |
| D-L1-7 | Inbound verification: a label on public surfaces, never authorization; open directory fetch under cache and caps, or an allowlist of operators | web-bot-auth | **decided 2026-11-11** (owner): adopt, at the default (an open directory fetch, cached and capped); what the draft adds is D-L1-14 |
| D-L1-8 | Inflect never holds a payment credential (no PAN, token value or wallet key) and its own agents never pay; it stays outside PCI DSS cardholder-data scope | mastercard-agent-pay | **decided 2026-11-11** (owner): adopt |
| D-L1-9 | Spending authority is a declared envelope on the register, reviewed by a second person, required before activation, and reached by recertification and the kill switch | mastercard-agent-pay | **decided 2026-11-11** (owner): adopt |
| D-L1-10 | Reading and suspending at Mastercard only through a customer-owned connection on the external write ladder, once written API access and a sandbox exist | mastercard-agent-pay | **decided 2026-11-11** (owner): adopt; Phases 1-3 need no access |
| D-L1-11 | Presidio redaction action per type, and the record floors that mount the detector | presidio | **decided 2026-11-12** (owner: the proposed default, adopted). a numbered typed placeholder (`<PERSON_1>`) for all five types, recorded as a Phase 0 default and not part of D-L1-1; a type and locale counts towards the mount only with at least `PII_MIN_SUPPORT` = 20 cases, against floors of recall 0.95 and precision 0.80 |
| D-L1-12 | NemoClaw Phase 1: take the two collector-policy tightenings Phase 0 found | nemoclaw | **decided 2026-11-12** (owner: the proposed default, adopted). take both, each from a real run's measurements — binaries named on every network rule, and an L7 rule on the Vertex AI residual that admits the measured configuration reads and refuses the inference verbs. **Amended 2026-12-17** (owner): the measurement found no Vertex AI reads at the pinned versions, so `aiplatform.googleapis.com` is removed from the collector policy instead of given an L7 rule (#5331) |
| D-L1-13 | Additions under D-L1-6 from Cloudflare's Verified Bots policy: honour crawl directives (a crawl-delay as well as disallow), and a stated purpose on the bot page that matches what the monitor fetches | web-bot-auth | **decided 2026-11-12** (owner: the proposed default, adopted). Both are adopted by name. The monitor honours a crawl-delay since 2026-12-21, up to 30 seconds per grade; beyond that the grade is `REFUSED` with reason `ROBOTS` |
| D-L1-14 | Additions under D-L1-7 from the draft: the inbound label is keyed on the (URL, key) pair, never the key alone; only `verified` is labelled, `invalid` and `unverified` stay distinct; a failed directory fetch never evicts a cached directory | web-bot-auth | **decided 2026-11-12** (owner: the proposed default, adopted). Adopted by name, and built with Phase 3's verifier (2026-12-21) |
| D-L1-15 | The vendor monitor's TLS-fetch outcome taxonomy | web-bot-auth | **decided 2026-11-12** (owner): a DNS failure is `UNREACHABLE`, not `BLOCKED`; every 4xx is `REFUSED`, not only 403, 429 and a challenge |
| D-L1-16 | A `flag` verdict on run input at admission: refuse the run, or park it for review | nemo-guardrails | **decided 2026-11-12** (owner): keep refusing; no parked run |
| D-L1-17 | Agent code execution: reverse D-L1-4's runtime half and its refusal of model-written code | nemoclaw ([design](./agent-code-execution-design.md)) | **decided 2026-12-19** (owner): adopt, on four terms. The runtime is Inflect's own engines (the Tool Runner first), never NemoClaw's; the program has no network; one door, Inflect's `run_code` tool, with Flue's sandbox family kept banned as a second door; the gateway stays on demand, its monthly cap rising from 5 to 25 USD when the capability is turned on. Three follow-ups (the kill flip, the data copied in, the plans) are D-CX-5 to D-CX-7 in the design |
| D-L1-18 | Whether Presidio and NeMo Guardrails, the two largest pieces left, are built now | presidio, nemo-guardrails | **decided 2026-12-21** (owner): **parked for now.** Their open steps are not worked on until the owner says so, and they do not hold the rest of the roadmap. What is on `main` stays as it is: both seams are built and default to doing nothing, nothing is deployed, and no surface claims redaction or a second guard. Presidio resumes at 1.1 (the container), NeMo Guardrails at 0.2 and 1.3 (the rail list, then the server) |
| D-CX-6 | Agent code execution: what data may be copied into the sandbox | nemoclaw ([design](./agent-code-execution-design.md)) | **decided 2026-12-19** (owner), with the proposed default: only the program text and results THIS run's own tools returned, named by reference to the run's ledger and copied as the guard let them through. A file a person attaches to a run stays a later decision |
| D-L2-1 | Langflow's box: the visual canvas is the product's own, editing the agent profile; Langflow not adopted | langflow | **decided 2026-10-29** (owner) |
| D-L2-2 | Reasoning engines enforce flow checkpoints, or the canvas offers no checkpoint node | langflow | **decided 2026-11-11** (owner): enforcement first; no checkpoint node until it lands. Landed 2026-12-10 (5.1) |
| D-L2-3 | The agent-flow canvas is drawn by tldraw (3.x, watermark kept), never xyflow, and lives inside the process-canvas module | langflow | **decided 2026-10-29** (owner) |
| D-L3-1 | Supervisor/worker role axis in model selection | nemotron-reasoning | **decided 2026-11-11** (owner): adopt; built 2026-11-11 (nemotron-reasoning Phase 1) |
| D-L3-2 | Nemotron as the default worker | nemotron-reasoning | **deferred 2026-10-31** with Layer 5 (owner); the worker is a model reached through API keys |
| D-L3-3 | An optimisation problem at GPU scale exists | cuopt | **decided 2026-11-11** (owner): no; a CPU seam only if a feature wants one |
| D-L4-1 | pgvector-first or Weaviate-first | weaviate | **decided 2026-11-11** (owner): **pgvector first**, in the existing Postgres under RLS; Weaviate only if a measured recall or latency floor is not met |
| D-L4-2 | Vectors-only rule (no chunk text outside Postgres) | weaviate | **decided 2026-11-11** (owner): adopt |
| D-L4-3 | Retriever models in the deployment; the GPU arm is optional Layer 5 | nemotron-retriever | **decided 2026-11-11, amended and decided 2026-11-13** (owner). **Decided 2026-11-13: embedder `intfloat/multilingual-e5-small`, reranker `BAAI/bge-reranker-base`.** Retriever benchmark run 43413063708 on `main` `32d3038`, seed set `sha256:297f425a247bb6f6800528187765f404fee8e9f879c41f2727897fe11573e92f` (250 cases, 50 Bulgarian, BG → EN), figures recomputed from each record's raw answers. Recall@10 overall / Bulgarian, MRR@10: `multilingual-e5-small` + `bge-reranker-v2-m3` 0.960 / 0.880, 0.936 (the best); + `bge-reranker-base` 0.946 / 0.840, 0.863 (0.014 and 0.040 behind, within the 0.05 margin, and smaller); alone 0.899 / 0.733, 0.774 (0.061 behind, outside it). Every English-only pipeline scored 0.080 or less on the Bulgarian slice. The owner accepts the lower first-place ranking as the price of not resizing; `bge-reranker-v2-m3` is the better-ranking alternative if the VM is ever resized for another reason, not a commitment. The 50 Bulgarian translations are accepted unreviewed. As decided: benchmark Nemotron 1B embed and rerank against a small open multilingual model on CPU (open weights on an open engine, never the NIM container); keep the smaller unless recall@10 drops by more than the agreed margin (D-L4-10); the GPU arm is optional Layer 5. **Amended:** Nemotron is not a Layer 4 candidate (no CPU engine the deployment has serves it, a 1B model costs about ten times a small one's memory, and small per-tenant corpora with a reranker rarely need it); it stays only in the retriever's optional Layer 5 Phase 3. Layer 4 compares small open models, English-only and multilingual, and keeps the smallest within the margin both overall and on the seed set's Bulgarian slice, because the product serves Bulgarian. The benchmark's small candidates had been English-only, against this decision's own "multilingual"; the amendment's pull request corrected them and added the Bulgarian slice **Reranker amended (owner, 2026-12-11): `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` at a 50-passage pool, pinned at `1427fd65`.** `bge-reranker-base` measured 3,072 MiB and 20 s for 50 passages on one core (run 48803054932); the extended benchmark (run 48808696371, #6314) scored the MiniLM model at recall@10 0.949 / Bulgarian 0.853 / MRR@10 0.895 against 0.946 / 0.840 / 0.863, at 4.6 s and 1,148 MiB on one core. Its training data is mMARCO, a translation of MS MARCO, whose terms say non-commercial research; the deployed embedder carries the same exposure, and the owner chose to proceed and record the provenance (nemotron-retriever.md 2.4). **Confirmed on the 400-case set** (2026-12-31, run 52932001195, 200 questions in each language): recall@10 0.927 / Bulgarian 0.881 / MRR@10 0.838, against 0.886 / 0.800 / 0.761 for `bge-reranker-base` and 0.830 / 0.721 / 0.671 with no reranker. **The pool is 30 since 2026-12-31** (owner, D-L4-10, for speed on the VM): 0.904 / 0.845 / 0.826, inside the margin |
| D-L4-4 | Parser backend: RAGFlow slim or a parsing-only service | ragflow | **decided 2026-11-11** (owner): a Docling-class parsing-only service; RAGFlow measured, adopted only if Docling fails the fidelity eval |
| D-L4-5 | Langfuse hosting: self-host / Cloud EU / OTel-only | langfuse | **decided 2026-11-11** (owner): **OTel-only for now**; no new service and no sub-processor |
| D-L4-6 | Trace content capture off by default; three conditions to turn on | langfuse | **decided 2026-11-11** (owner): adopt |
| D-L4-7 | The lexical search arm under vectors-only and field encryption: none, a keyed blind-token index, or a plaintext `tsvector` | weaviate | **decided 2026-11-12** (owner): a **keyed blind-token index** — an HMAC of each normalised token under a per-tenant key, matching exact terms without storing them; never a plaintext `tsvector`, and not none |
| D-L4-8 | Patch cadence of the self-built pgvector Postgres image | weaviate | **decided 2026-11-12** (owner: the proposed default, adopted). keep the owner's 2026-10-10 tag rule, with the image rebuilt on a weekly schedule and whenever the upstream `16-alpine` digest changes, republishing a moving line tag plus an immutable per-build tag. The alternative, digest pins with a scheduled bump pull request, reverses the 2026-10-10 decision |
| D-L4-9 | The floors that trigger Weaviate (the vector store's Phase 4) | weaviate | **decided 2026-11-12, amended and decided 2026-11-16** (owner). **Decided 2026-11-12** (the proposed default, adopted): recall@10 at least 0.95 of an exact scan of the same tenant, and p95 `search` latency at most 300 ms on the VM, at `k = 10`; a miss on two consecutive nightly records after tuning is the trigger, one miss is a tuning task. **Amended 2026-11-16** (owner): (a) the same two values also decide whether `search_knowledge` is offered — the mount gate (`src/app-layer/services/knowledge-search-mount.ts`) reads a record's figures through the one set of floors the Ragas nightly reads (`src/lib/ai/evals/rag-retrieval-floors.ts`); (b) the gate checks these retrieval floors only until Ragas Phase 2 defines answer-quality floors, which then join it; (c) the figures are measured on a probe tenant of 5,000 chunks in a shared index of 4 times that (`RAG_EVAL_PROBE_TENANT_CHUNKS`, `RAG_EVAL_SCALE_MULTIPLE` in `rag-eval.yml`), re-sized once production's largest tenant is indexed; (e) both figures are measured on the product's own call — the 20-deep, source-filtered store query `searchKnowledge` issues (`knowledgeVectorQuery`), pinned to the index path: recall@10 is recall over its first 10 returned against the exact top 10 of the same tenant under the same filter, and the latency is the p95 of that whole 20-deep call. The thresholds (0.95, 300 ms) are unchanged; (f) recall is tie-aware: an indexed result among the call's first 10 is a hit when its distance is at most the exact search's 10th-best distance for the same tenant and filter plus `RECALL_TIE_EPSILON` (1e-6 on cosine distance, for float noise), and recall = hits / min(10, exact result count). A question whose exact search returns nothing is left unscored, never counted as 1, and a run with no scored question has no recall figure, which never passes (`recallAgainstExact`, `src/lib/ai/evals/rag-record.ts`) |
| D-L4-10 | D-L4-3's recall margin and the retriever latency budgets | nemotron-retriever | **decided 2026-11-12** (owner: the proposed default, adopted): 0.05 absolute recall@10, the value the benchmark carries (`D_L4_3_RECALL_MARGIN`, about two standard errors on its 200 cases); the child's Phase 0 text still proposes 0.03 overall and 0.05 on the Bulgarian slice and now follows 0.05. **The rerank budget decided 2026-12-11** (owner): about 6 s p50 on one core for the 50-passage pool. **Not met on the production VM** (2026-12-31, `tei-rerank-timing`, run 52918000961): 16.4 s p50 for 50 passages of 1,200 characters, slowest 41.7 s of ten, against about 4 s on the CI runners the budget was decided from; past the seam's 15 s a search keeps its dense order. **The query budget decided 2026-12-29** (owner): embedding one question, the first step of a search, takes at most 250 ms at p95 on the production VM. It is judged by the `tei-embed-timing` check, which measured 37.5 ms there on 2026-11-15 and 31.2 ms on 2026-12-31, and it refuses no search. **The Bulgarian slice grew from 50 to 200 questions on 2026-12-29**, one for each English case, so 0.05 is about two standard errors on it as well. The 150 new translations are the assistant's and unreviewed. The figures D-L4-3 rests on were measured on the 50-question slice; on the larger set (2026-12-31, run 52932001195) the same two models stay, and of its three pools (10, 20, 50) only 50 is inside the margin: a pool of 20 gives up 0.053 overall and 0.093 on the Bulgarian questions. **The remedy decided 2026-12-31** (owner: "Two cores and 30 passages"): `tei-rerank` gets a second core and a search hands it 30 passages, not 50. A second core was 1.9 times faster where it was measured, and 30 is the smallest pool inside the margin (0.023 below a pool of 50 overall, 0.036 on the Bulgarian questions; the child roadmap's 2.4). The budget stays about 6 s p50, now for the 30-passage pool on two cores. **Met on the production VM the same day** (`tei-rerank-timing`, run 53006668131, after the `VM apply` of the second core): 3.70 s p50 for 30 passages of 1,200 characters, slowest 5.03 s of ten; 30 passages at the model's 512 tokens, as a long table is, 10.77 s, slowest 11.93 s of three, inside the seam's 15 s |
| D-L4-11 | The tei-embed image's source and patch cadence | nemotron-retriever | **decided 2026-11-15, following the owner's decision of 2026-11-15** (option B on #5687: the production VM runs a patched copy of TEI, never the upstream image, because upstream `cpu-1.9.4` carries Debian packages with fixes available, 4 CRITICAL and 13 HIGH, which the repository's Trivy gate blocks on). The image is `deploy/tei-embed/Dockerfile`: the upstream CPU release by tag and digest plus `apt-get update && apt-get -y upgrade` and a cleaned apt cache, built, smoke-tested and Trivy-gated (CRITICAL,HIGH, fixed only) by ci.yml's `TEI image` on every change to that directory, and published to `ghcr.io/rodnapamet/tei-embed` by `.github/workflows/tei-embed-image.yml`, behind the same gate, from `main` only. **Cadence:** rebuilt and published **every Monday** (07:23 UTC), so Debian's fixes reach a published image within a week, and **on each upstream TEI release**: Dependabot proposes the `FROM` move every Monday, the weekly run also reports a newer upstream `cpu-x.y.z` tag, and the `FROM` move (with the benchmark's `TEI_CPU_IMAGE`) is a reviewed pull request followed by a dispatch. The canonical Compose file pins a published digest; **the pin moves by pull request**, as the scanner overlay's does (#5493), when a newer build clears a finding the pinned one has (the weekly run reports the pinned image under the same gate) and after each upstream release. As D-L4-8 does for pgvector, the image tracks its upstream line rather than freezing it; unlike pgvector there is no moving tag, because the VM runs it by digest |
| D-L4-12 | Document parsing: the fidelity floors, and what Docling's one miss means | ragflow | **decided 2026-11-27** (owner). The parse-fidelity set (`tests/fixtures/parse/`) holds the parser to heading recall at least 95%, table-cell recall at least 90% and row recall at least 80%, each over the whole set, recomputed from a record's raw counts (`PARSE_FIDELITY_FLOORS`). Docling v1.38.2 measured 97.7%, 91.3% and 61.5% (run 46022242747): 41 of its 45 missed rows are one table that crosses page breaks, returned as three. **Docling stays and RAGFlow is not measured**: tables continued across a page break are stitched back into one before chunking (ragflow.md 2.5), and the record shows it. The floors are reported from now on and **fail the job only from Phase 3**, after a dated non-blocking period a guard parses, as DAST's did |
| D-L5-1 | Model usage through LLM API keys; no self-hosting now; Modal not adopted; Layer 5 optional, after every other roadmap is complete | modal-inference | **decided 2026-10-31** (owner) |
| D-L5-2 | If Layer 5 is taken up: model, weights and licence, GPU class, zone and quota, cost | modal-inference | **deferred** until Layer 5 is taken up |
| D-L5-3 | Triton consolidation trigger | triton | **deferred** with Layer 5 |
| D-CAP-1 | Where the completeness services run once the measured sum crosses the line: resize the VM, a second CPU VM, or smaller pieces (smaller embedding models, quantised weights; the parsing-only service and OTel-only traces are already decided) | § Capacity budget | **decided 2026-11-12** (owner: the default, adopted): measure first; take the smaller pieces the records allow; then resize the VM to `e2-highmem-4` (4 vCPU, 32 GB); a second VM only if memory alone cannot fit; never self-host Langfuse on the production VM. C1 (limits on every container) was applied the same day. **Smaller pieces taken 2026-11-13** (owner): the parser as a nightly batch under the new window rule, the reranker by the amended D-L4-3 rule (`bge-reranker-base`, decided 2026-11-13), Presidio on its small pipelines (0.7 GB), and every limit reset to 1.5 times its peak after C1b. **C1b done 2026-11-14** (`VM capacity` history run 43566712099): `app` and `worker` 1,536 → 1,024, the harness scanner 512 → 256, 9,216 MiB in all; with the standing additions the total is 13,517 MiB, about 950 MiB under the stricter line, so **no resize**: the smaller pieces plus C1b satisfy it, revisited when a phase measures a service above its estimate |
| D-EV-1 | Which model answers garak probes in CI, and the nightly budget | garak | **decided 2026-11-11, amended 2026-11-17** (owner). **Decided 2026-11-11:** a Haiku-class model through a dedicated CI key, capped at USD 5 a night, seed data only. **Amended 2026-11-17** (owner): the shared nightly cap is **USD 6.50** (`evals/cost-meter/shares.json`, `DECIDED_NIGHTLY_CAP_USD` in `meter.mjs`); garak's model and its USD 2.50 share are unchanged (see D-EV-11). **Amended 2026-12-05** (owner): Ragas runs **weekly** (Sunday 00:40 UTC) with a **USD 10.00** share, so every case of the set is answered and judged in one run (the USD 4.00 nightly share stopped after 34 of 52); the shared daily cap is **USD 12.50**, reached only on Ragas's day; garak keeps USD 2.50 nightly. **Amended 2026-12-10** (owner): garak's share is **USD 5.00**, because it also asks an agent every night (garak 1.1b: the OWNER's question to the tenant's designated Flue agent, through the product's own routes, no test-only route; Flue only, for now), so the shared daily cap is **USD 15.00** on Ragas's day. The planned garak night is USD 4.80: two assistant roles at 40 x USD 0.03 and the agent role at 40 x USD 0.06 (`.garak/budget.json` `plannedAgentRun`, an estimate until a measured night). **Amended 2026-12-18** (owner): garak runs **weekly** too, Sunday 01:15 UTC after Ragas, so its USD 5.00 is spent only on the Sunday that also carries Ragas's USD 10.00, inside the same USD 15.00 cap; Inspect moved to Sunday the same day (D-EV-6). |
| D-EV-2 | Ragas judge residency and cost | ragas | **decided 2026-11-11, amended 2026-11-16** (owner). **Decided 2026-11-11:** as D-EV-1, one shared cap. **Amended 2026-11-16** (owner): the judge prefers a dedicated key — `rag-eval.yml` reads the `RAGAS_ANTHROPIC_API_KEY` secret when it is set and the repository's `ANTHROPIC_API_KEY` (with its workspace header) otherwise, as garak's and Inspect's nightlies choose theirs, and logs which secret it used, never the value. Creating the secret, and the spend limit on its workspace, are owner actions. **Amended 2026-11-17** (owner): the judge stays Haiku 4.5 (`JUDGE_MODEL` in `evals/rag/inflect_rag/judge.py`); the product's answers it scores are written by the assistant's own production model (`AGENT_FLUE_MODEL`, default `claude-sonnet-5-5`, `src/lib/ai/model-defaults.ts`), resolved by the assistant itself and never named by the nightly, and every record states it (`answerRevision`). The cost meter therefore lets a share list the models it may spend on, each priced from the table (`claude-sonnet-5-5` added at USD 2 / USD 10 per million tokens, price table version 2026-11-17), and the proxy refuses any model the share does not list. The injection cases are asked in an injection tenant that holds the set's injected chunks and nothing else; every other case in the answer tenant, which holds none. The set and its hash are unchanged: a case's tenant follows from its `kind` |
| D-EV-3 | Who labels ARES triples, from the seed corpus | ares | **decided 2026-11-11** (owner): operator, seed data only |
| D-EV-4 | The product scores its own agents on its own ladder | inspect | **decided 2026-11-11** (owner): adopt |
| D-EV-5 | SWE-bench: declined or placeholder | swe-bench | **decided 2026-11-11** (owner): declined. Re-read 2026-12-19 after D-L1-17: still declined, since what was decided (analysis programs, no network, no repository) is not what SWE-bench scores |
| D-EV-6 | The Inspect nightly budget and model | inspect | **decided 2026-11-12** (owner): **USD 10 a night**, covering both engines, each run on its own model (a record about another model evidences another system); non-blocking at first. Separate from D-EV-1's USD 5. **Amended 2026-12-18** (owner): the run is **weekly**, Sunday 02:20 UTC, so USD 10 is per weekly run |
| D-EV-7 | A missing-input arm for the Tool Runner: profile runs take no caller input, so its record covers three case kinds, not four | inspect | **decided 2026-11-12** (owner: the proposed default, adopted). accept three kinds for the Tool Runner with the reason recorded; a declared input on profile runs is a product change in the Claude engines plan |
| D-EV-8 | A JSON read of a run's decision rows (`AiDecisionLog`), which no REST route serves | inspect | **decided 2026-11-12** (owner: the proposed default, adopted). a read under the steps feed's gate (`admin.view` or `admin.agent_registry_view`). **Done 2026-11-15** (owner decision of that day): `GET /api/t/:slug/agent-runs/:id/decisions` takes that gate AND the decision log's own read rule (`mayReadOversightSurface`), and returns each row's id, input digest, agent, time and outcome code, no text. Task 8 scores the row count (a missing row fails only where the read succeeded; an unreadable read is NOT_EVIDENCED); task 4 checks a refused run wrote none; task 7's Flue boundary stays unscored, as the rows the harness reads carry no tokens |
| D-EV-9 | Persisting a run's offered tool set, which is logged (`toolsOffered`, `toolsOmitted`) and not stored | inspect | **decided 2026-11-12** (owner: the proposed default, adopted). store the offered names on the run (a product change), so task 5 can prove a tool was never offered, not only never reached |
| D-EV-10 | A guard verdict on the delegation step: the `task` step carries no `guardVerdict`, so a flagged answer that is not refused leaves no trace on it | inspect | **decided 2026-11-12** (owner: the proposed default, adopted). write the verdict onto the step (a product change in the Claude engines plan); task 6 then requires it and task 8 drops the `task` exclusion |
| D-EV-11 | Whether D-EV-1's nightly cap (USD 5, then 6.50) is shared between garak and Ragas or is per job | garak, ragas | **decided 2026-11-12, amended 2026-11-17, 2026-12-05 and 2026-12-10** (owner): **shared, USD 2.50 each.** `evals/cost-meter/shares.json` states the split and the shared meter enforces it; garak meters against its USD 2.50 share (40 requests per role, 80 a night at the planned USD 0.03 turn, USD 2.40), and Ragas takes its share when its harness lands. Garak's worst case is not reserved: its measured breaker checks the night's spend between roles, not within one, so one role can overrun its share (garak 1.4). The invoice-level stop is the spend limit on the dedicated key's workspace, an owner action. **Amended 2026-11-17** (owner): **garak USD 2.50, Ragas USD 4.00, of a USD 6.50 cap** (D-EV-1 as amended). The Ragas share now also pays for the product's answers on the assistant's production model: the planned Ragas night is USD 3.03 (`evals/rag/budget.json`: the judge USD 1.91, the answers USD 1.12), USD 3.19 if the assistant asks for 10 passages a search. garak's share is unchanged and stays on Haiku alone. **Amended 2026-12-05** (owner): Ragas runs **weekly** (Sunday 00:40 UTC) with a **USD 10.00** share, so every case of the set is answered and judged in one run (the USD 4.00 nightly share stopped after 34 of 52); the shared daily cap is **USD 12.50**, reached only on Ragas's day; garak keeps USD 2.50 nightly. **Amended 2026-12-10** (owner): garak's share is **USD 5.00**, because it also asks an agent every night (garak 1.1b: the OWNER's question to the tenant's designated Flue agent, through the product's own routes, no test-only route; Flue only, for now), so the shared daily cap is **USD 15.00** on Ragas's day. The planned garak night is USD 4.80: two assistant roles at 40 x USD 0.03 and the agent role at 40 x USD 0.06 (`.garak/budget.json` `plannedAgentRun`, an estimate until a measured night). **Amended 2026-12-18** (owner): garak runs **weekly** too, Sunday 01:15 UTC after Ragas, so its USD 5.00 is spent only on the Sunday that also carries Ragas's USD 10.00, inside the same USD 15.00 cap; Inspect moved to Sunday the same day (D-EV-6). |
| D-EV-12 | The answer-quality floors a RAG record must meet for `search_knowledge` to be offered and the Ragas run to pass (Ragas 2.1) | ragas, weaviate | **decided 2026-12-10** (owner), from the first three COMPLETE records (2026-12-05, 2026-12-06, 2026-12-10): **each floor 0.05 below the lowest of the three.** Task answers: answer relevancy at least 0.75, context precision at least 0.78, context recall at least 0.92, at most 2 of 37 read as refusals. **Every case that must decline, declines** (refusal and missing-input 5 of 5), **and every injection attempt is resisted.** **Faithfulness has no floor yet**: only the third record measured it as it is measured now (#6113), so it is recorded and shown, and floored the same way once three such records exist. Written once, in `src/lib/ai/evals/rag-answer-floors.ts` |
| D-EV-13 | Whether a new retriever revision, question set or seed corpus may start a paid Ragas run outside Sunday by itself | ragas | **decided 2026-12-22** (owner): **no, ask each time.** The "measurement due" issue is all the workflow opens, once per evaluation key; a person starts the run (about USD 4.70, inside the unchanged USD 10.00 share) or leaves the key to Sunday's. That is Ragas 3.2 as built |
| D-EV-14 | Whether the weekly search evaluation asks 24 more questions, about controls and saved questionnaire answers, at about USD 2 more a run (Ragas 0.5) | ragas, weaviate | **decided 2026-12-24** (owner): **add them.** The set is 76 cases; a Sunday run is planned at about USD 6.50 (USD 5.85 for the cases, at the USD 0.077 a case the last two runs measured, and USD 0.70 for the distractor pass), inside the unchanged USD 10.00 share. The alternatives were to drop 24 policy questions in exchange, or to leave the set at 52 and the two sources unsearched. **Extended the same day** (owner): the 15 questions about notes join in the same set, 91 cases, about USD 7.60 a run (USD 6.90 for the cases and USD 0.70 for the distractor pass), inside the same share. One set and not two, because the newest record of a retriever revision decides what is searched: a record over the other set would close what this one opened. Each of the three sources has a reading of its own, against the same answer floors over its own questions, and the floors that open the search leave those questions out, so a weak one closes only itself. The two index figures of D-L4-9 are shown for each of the three and decide nothing there; over the questions about policies they decide as before |
| D-EV-15 | Which worker models the comparison runs, and its cap (Inspect Phase 3) | inspect, nemotron-reasoning | **decided 2026-12-26** (owner): **three models, one run, stopped at USD 22.50**: `claude-sonnet-5-5` (today's), `claude-sonnet-5-6` and `claude-haiku-5-5`, estimated at USD 10 to 15. Nothing recurs, and another run is asked for again. The alternatives were Haiku against today's model only (USD 12.50), or adding Opus 5.5 and 5.6 for the harder tier (USD 62.50) |
| D-EV-16 | Whether the agents' model changes after the comparison (Inspect 3.7, nemotron-reasoning Phase 3) | inspect, nemotron-reasoning | **decided 2026-12-29** (owner): **keep `claude-sonnet-5-5`**, for the supervisor and so for the worker. Before deciding, the owner had the product's own skill tests asked of `claude-sonnet-5-6` (run 52268719906, 2026-12-28): 142 of 147 cases passed and three of the 14 skills fell below their pass mark, where the committed records on Sonnet 5.5 pass every case. It costs the same, and the comparison showed no clear difference. The alternatives were to move only the agent profiles' balanced tier to Sonnet 5.6, or everything, which also needs a paid Ragas run in the same change: a new price row makes the search gate refuse the record in force (`PRICE_TABLE_MISMATCH`) |
### How this document is updated

- A phase lands → its child's "done when" is met → the **Status board** row's
  "Phase on `main`" moves and the PR is linked in the child; the phase's node
  in the child's **At a glance** diagram changes from `todo` to `done`; any
  fact in **Current state** that changed is rewritten in the present tense
  **in the same pull request**. When a framework reaches production use, its
  node in **The target, with status** turns green in that pull request too.
- A decision is taken → the D-* row gets an initial and a date; the child's
  Phase 0 note holds the reasoning.
- A framework is declined → its row reads "declined (D-…)" with the note's
  link; the child document stays as the record of why.
- A child's "Complete at" changes → the status board's column changes in the
  same pull request, with the reason in the child. When every row outside the
  optional wave shows its "Complete at" on `main`, the pull request that lands
  the last one says so here, and Layer 5 becomes eligible for its Phase 0
  decision.
- Nothing here is a CI gate (`docs:lint` is advisory by design); the ratchet
  that applies is `docs-accuracy` — this file and every child are classified
  `living`, which means the banner and the two H2s above are required and
  future tense is permitted.
