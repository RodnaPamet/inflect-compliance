inflect · agentic · agent code execution · design v1 · 2026-12-19

# Agent code execution — model-written code in Inflect's own sandbox

> **Status: living design** — the owner decided on 2026-12-19 that an agent
> may write code and run it, reversing the agent-runtime half of D-L1-4 and
> its refusal of model-written code (D-L1-17). The capability is on for the
> Tool Runner since Step 6 and for Managed Agents since Step 7, behind the
> keys below. The **Current state** section is true today; the **Roadmap**
> section is the plan, one pull request per step; Steps 0 to 7 and H are
> built, the CA move of Step H deferred by D-CX-11.
> This document is the source
> of truth for intent. If the code contradicts a fact here, the code wins and
> the pull request that finds it corrects this document. If a step would have
> to deviate from a decision below, stop and ask the owner.

## What this is

An agent on one of Inflect's own engines may write a Python program and run it
over data its own tools returned, in a sandbox on Inflect's OpenShell gateway.
The sandbox has no network. The program's printed output and the files it
writes come back to the agent as a tool result. The data never leaves
Inflect's GCP project to be computed on.

It is the self-hosted counterpart of the container a Claude Managed Agents
session runs code in. The difference is where the code runs (Inflect's
gateway, not Anthropic's container) and who enforces the limits (Inflect's
funnel, not the provider).

Typical uses: summarising a large tool result (a register export, a scan's
findings, a month of receipts) with pandas instead of reading it token by
token; computing a figure exactly instead of estimating it; drawing a chart
for a report.

## Owner decisions (2026-12-19)

| Id | Decision | Effect |
| --- | --- | --- |
| D-CX-1 | Reverse D-L1-4's agent-runtime half and its refusal of model-written code. **The runtime is Inflect's own engines**, starting with the Tool Runner; NVIDIA's NemoClaw/OpenClaw runtime is still not adopted, and the privacy router stays declined | The agent loop stays in Inflect. Every tool call, the code tool included, goes through `runGuardedTool`; the kill switch, the caps, the decision log and the residency decision apply unchanged. Only the program runs in the sandbox |
| D-CX-2 | **Model-written code has no network.** Not the package registry, not Inflect's MCP endpoint, nothing | The sandbox policy carries zero network endpoints. Data reaches the program only by Inflect copying it in; results leave only by Inflect reading them out. Libraries come from a pinned image, never from `pip install` at run time |
| D-CX-3 | **One door.** Code runs only through Inflect's engine-neutral `run_code` tool on the OpenShell gateway | Flue's own sandbox exports (`useSandbox`, `bash`, the sandbox filesystem tools and the rest of the family) stay banned by import in `flue/refused-capabilities.ts`. The reason changes from "refused" to "a second door": every engine gets the same limits, ledger and evidence |
| D-CX-4 | **The gateway stays on demand**, started by the first code call that needs it and stopped by its idle timer; **its monthly cap rises from 5 to 25 USD** | About 300 hours of runtime a month at the e2-standard-2 rate after the disk. The cap is raised by the operator in the step that turns the capability on (Step 6), not before, so the budget never sits wider than the work that needs it |
| D-CX-6 | **Only this run's own results go in.** The only data Inflect copies into the sandbox is the program text and results THIS run's own tools returned, named by reference to the run's ledger and copied as the guard let them through (decided with the proposed default). A file a person attaches to a run stays a later decision | `run_code`'s `inputs` name earlier tool calls of the run by the id the model holds for them; each is checked against the run's ledger (a DONE `TOOL_CALL` of that tool, guard verdict CLEAN) before anything is staged (Step 3) |
| D-CX-8 | **Attaching a file is a new proposal kind, `EVIDENCE`** (2026-12-20). There was no evidence proposal to reuse | `AgentProposalKind.EVIDENCE`, shipped in two deploys like `PROCESS_MAP` and `MODULE`: the readers and the attach path first, behind `EVIDENCE_PROPOSALS_IMPLEMENTED = false`, then the brake flipped in a commit of its own. Approval writes the Evidence and its file through `uploadEvidenceFile`, in the approver's name (Step 5) |
| D-CX-9 | **Who may approve follows the compose rule** (2026-12-20) | The proposal records `composedByUserId` = the person who asked, so while `agentComposeNeedsSecondApprover` is on (its default) a second person approves it; with the setting off the asker may |
| D-CX-5 | **A kill deletes the agent's live sandboxes** (2026-12-20, the proposed default) | `KILL_DELETES_SANDBOXES_ACTIVE = true`, flipped in a commit of its own. A code run whose sandbox survived a kill would break the rule that a kill reaches every engine (Step 6) |
| D-CX-7 | **The Pro and Enterprise plans include the capability** (2026-12-20; the proposed default was none) | A `codeExecution` entitlement, true for PRO and ENTERPRISE, false for FREE and TRIAL; self-hosted resolves to ENTERPRISE. It is a term of the switch's one reader, so every surface refuses by it (Step 6) |
| D-CX-10 | **Flue is not offered `run_code`** (2026-12-20), amending the plan's third engine | Flue runs only Inflect's own repository workflows, none of which needs to run code, and runs no profile, so `RUNS_CODE.flue` stays false and Step 7's code scenarios run for the Tool Runner and Managed Agents. Flue's own sandbox family stays banned by import (D-CX-3) |
| D-CX-11 | **The gateway's CA stays on the gateway VM for now; a purchased CA comes later** (2026-12-21), reversing the same day's choice of an offline CA on the owner's machine | Step H's CA move is deferred. The residual (an escape to the host could mint certificates the gateway and the app trust) is accepted, and bounded by the egress rule: the gateway VM reaches nothing in the network, and only the app VM reaches its port 17670. Recorded in the escape tabletop with its owner |
| D-CX-12 | **The daily kill drill drills a sandbox only on a gateway that is already running** (2026-12-21) | The drill never starts the VM, so a day with no code run costs nothing; on such a day its sandbox arm records that it was not exercised and why, never a pass. Found the same day: the sweep had passed the drill no gateway at all, so the arm had never run in production |

The master roadmap records these as D-L1-17
([`ai-architecture-roadmap.md`](./ai-architecture-roadmap.md), decisions
table), and the NemoClaw child records the amendment of D-L1-4
([`ai-architecture/nemoclaw.md`](./ai-architecture/nemoclaw.md)).

### Decisions still owed

None. D-CX-5 and D-CX-7 were owed before Step 6 and are in the table above.

## Current state (true today)

- **An agent on the Tool Runner (Step 6) or Managed Agents (Step 7) may write
  code and run it**, where every key below is on. It reaches `run_code` only
  through `runGuardedTool`, as it reaches every tool. On Managed Agents the
  program still runs on Inflect's gateway, never in Anthropic's container:
  approval provisions the agent declaring `run_code` as one more custom tool
  (`RUN_CODE_TOOL_DEFINITION`, the definition the Tool Runner offers), and the
  call comes back to Inflect's funnel like every custom call. Flue is not
  offered it (D-CX-10).
- **The gateway VM reaches nothing inside the network** (Step H). The VPC rule
  `deny-openshell-gateway-egress-internal` denies its egress to every private
  range, proved with the rule on and off and by the data plane's DENY entries
  (`infra/network/openshell-gateway-egress-internal-deny.md`). It has no
  service account. Its CA stays on it by D-CX-11. Two workspaces running code
  at once keep to their own inputs, sandboxes, leases and files
  (`tests/integration/code-execution-two-tenants.test.ts`), and an escape is
  walked through in
  [`agent-code-execution-escape-tabletop.md`](./agent-code-execution-escape-tabletop.md).
- **Flue's sandbox family is banned by import**
  (`src/lib/agentic/flue/refused-capabilities.ts`, held by
  `tests/guards/flue-refused-capabilities.test.ts`). Since D-L1-17 the ban's
  reason is that it would be a second door (D-CX-3), not that code execution is
  refused.
- **The Managed Agents engine sends custom tools only.** Its agent body
  carries no toolset, so Anthropic's own code execution is never offered
  (`managedAgentsRequestRefusal`, an allowlist).
- **OpenShell confines Inflect's own collector binaries**
  (`src/lib/agentic/openshell/`). The transport has six calls: create, exec,
  delete, await deletion, attach a provider, await its readiness. Exec takes a
  command, arguments and environment, and optionally (Step 1) a stdin payload
  of at most 3 MiB (`ExecSandboxRequest.stdin`), a gateway-side
  `execution_timeout`, and a per-stream output limit that cuts stdout and
  stderr as they arrive and flags the cut (`stdoutTruncated`,
  `stderrTruncated`). A caller that passes none of them, which is every
  collector exec, sends exactly the request it sent before.
- **The code sandbox substrate exists and nothing reaches it** (Step 1):
  the code policy (`openshell/code-policy.ts`: no network rule, Landlock as a
  hard requirement, a read-only root, `/work` writable, uid 10001) and its
  prover form (`code-prover-policy.ts`); the bounded staging and read-back
  (`code-staging.ts`); the image (`deploy/code-runner/`: Python 3.12, pandas,
  NumPy, SciPy, Matplotlib and openpyxl pinned with hashes, no package
  manager, the fixed `code-runner` entrypoint) and its publish workflow
  (`.github/workflows/code-runner-image.yml`), whose smoke test proves a
  program in the image cannot connect out, write outside `/work` or install a
  package. The pin (`code-runner-image.ts`) is the digest of the first run on
  `main` (`sha256:2ad10967…`, tag `py3.12-20261219-cf9c67a99`), read back from
  the registry.
- **The run's sandbox exists and nothing reaches it** (Step 2):
  `src/lib/agentic/code-execution/session.ts` makes one session per run
  segment. Its first `exec` creates the sandbox (the transport is built from
  `codeSandboxTransportSpec()`: the code policy and the pinned image), opens
  its lease under the run lease's fence, and writes `SANDBOX_CREATED` on the
  run's ledger before anything runs; later calls reuse it; `close()` (run
  settled or parked) deletes it by name, awaits its absence after an ACCEPTED
  or a zero, closes the lease only then, and writes `SANDBOX_DELETED` or
  `SANDBOX_DELETE_FAILED` (`code-execution/sandbox-ledger.ts`, the Managed
  Agents session step's shape). A new segment deletes an earlier segment's
  sandbox before it creates its own, and is refused
  `PREVIOUS_SANDBOX_NOT_DELETED` when it cannot; an unreachable gateway is
  `SANDBOX_UNREACHABLE`. Only the `run_code` arm calls it (Step 3); the
  capacity claim and the gateway start run in its `beforeCreate` hook.
- **The `run_code` tool** (Step 3,
  `src/lib/agentic/code-execution/run-code-tool.ts`). Its brake
  `CODE_EXECUTION_ACTIVE` (`code-execution/brake.ts`) is a plain literal that
  nothing in `src/` writes (`tests/guards/code-execution-brake.test.ts`),
  released (`true`) by Step 6 in a commit of its own; the arm reads it first,
  and set back to false it refuses every call `CODE_EXECUTION_OFF`, with
  nothing staged, claimed, started or created. The tool is engine-neutral: an invocation carrying the
  run's binding (`McpInvocation.codeExecution`) has it appended to its read
  surface, and every call is `offerToolSet` → `runGuardedTool` → `runReadTool`
  → the arm, so its arguments are egress-scanned and its result (exit status,
  stdout and stderr each cut at 64 KiB with a `truncated` flag, the file list)
  is scanned for secrets and injection as a read result is. Since Step 4 it is
  offered only where all four keys below are on.
- **The four keys** (Step 4). Each refuses by name and none drops the tool
  silently:
  1. **The deployment**: `AGENT_CODE_EXECUTION`, read in three states
     (`readDeploymentSwitch`): unset leaves it to each workspace, `1`/`true`
     turns it on for every workspace, any other value is a veto.
  2. **The workspace**: `TenantSecuritySettings.codeExecutionEnabled`, default
     off. Its one writer is `usecases/code-execution-switch.ts`, behind
     `PUT /api/t/:slug/admin/code-execution` (a literal
     `requirePermission('admin.tenant_lifecycle')`): a person holding the
     OWNER key, never an API key, an agent or a job, audited
     `CODE_EXECUTION_SWITCH_CHANGED`. The GET is `admin.view`. An owner sets it
     on Admin, AI features. The one reader of both halves is
     `codeExecutionDecisionFor` (`agent-switches-policy.ts`), read on every
     call, so a toggle takes effect at once;
     `tests/guards/code-execution-switch-single-writer.test.ts` holds the
     reader, the one writer and the surfaces that ask. **The plan** is a term
     of the same reader (Step 6, D-CX-7): below the operator's veto and above
     everything else, a workspace whose plan is not Pro or Enterprise is off
     (`PLAN_EXCLUDES`), the operator's ON included; self-hosted is
     Enterprise. The owner's switch refuses turning it on there (409
     `CODE_EXECUTION_NOT_ENTITLED`) and always lets it be turned off, and
     Admin, AI features says which plans include it.
  3. **The agent**: a `run_code` grant on the register. The tool is classified
     in the leaf catalogue as RUN-BOUND (`MCP_RUN_BOUND_TOOL_NAMES`): grantable
     (`isGrantableAgentTool`), read class (autonomy 1, `mcp:read`,
     READ_TENANT_DATA; owner decision 2026-12-20), and never served at
     `/api/mcp`, so `MCP_TOOL_NAMES` and the key-scope map do not list it and
     the "Connect an agent you run" sheet leaves it out. While the switch is
     off, a new grant is refused `CODE_EXECUTION_OFF` and the Tools tab does
     not offer it; an existing grant stays, and revoking always works.
  4. **The profile**: the approved version names `run_code`. Save, a new
     version and approval refuse it with `CODE_EXECUTION_OFF` while the switch
     is off and `PROFILE_CODE_NOT_RUNNABLE` when the engine the workspace's
     profiles ask for has no `RUNS_CODE` entry; a version already approved
     stays. The Behaviour tab offers the tool only where the server would take
     it (`options.codeExecution`).
- **`RUNS_CODE`** (`agent-profile.ts`, a `Record<AgentDriver, boolean>`) is
  true for the Tool Runner alone. Admission refuses a version naming `run_code`
  on any other engine (`PROFILE_CODE_NOT_RUNNABLE`) and while the switch is off
  (`CODE_EXECUTION_OFF`); the worker treats such a pinned version as
  unavailable on an engine without the entry.
- **The Tool Runner offers it** only to a profile run whose version names it,
  with the switch on, by adding it to the invocation's manifest; the grant and
  the policy card still decide in `isToolLoadable`. A profile naming it while
  the switch is off records the omission as `CODE_EXECUTION_OFF`, never "not
  granted". The arm reads the switch again on every call, after the brake.
- **Inputs are this run's own results only** (D-CX-6). The offer keeps the text
  each guarded call RETURNED (`aroundCall`, in memory, one segment); an input
  names the call by the model's `toolUseId`, and is honoured only when this
  segment kept it (`INPUT_NOT_THIS_RUN` otherwise: another run's, another
  tenant's and an unknown id read alike), the run's ledger holds a DONE
  `TOOL_CALL` of that tool at that step (`INPUT_NOT_A_TOOL_RESULT`), and the
  step's guard verdict is CLEAN (`INPUT_FLAGGED_BY_GUARD`). Each is copied in as
  `/work/in/<name>.json` holding `{ "tool", "text" }`; one refused reference
  refuses the call before anything is staged.
- **Capacity is claimed before the create** (`code-execution/capacity.ts`): the
  SECURITY DEFINER `code_sandbox_claim_slot` counts, across tenants under one
  advisory lock, each run holding a live code lease or RUNNING with a claim
  (`WorkflowRun.codeSandboxClaimedAt`) younger than 180 seconds: at most 2
  deployment-wide and 1 per workspace, over either `CODE_SANDBOX_CAPACITY`,
  never queued. Then a stopped gateway is started (`gateway-start.ts`); one
  that does not become ready is `SANDBOX_UNREACHABLE` and the claim is
  released (`code_sandbox_release_slot`). A run with no lease token is
  `RUN_NOT_HELD`.
- **Limits**: per call 60 seconds (the gateway's `execution_timeout`, and
  Inflect's abort five seconds behind it, `CODE_CALL_TIMED_OUT`), never past
  the sandbox's remaining lifetime; per run 15 minutes from the sandbox's
  create, after which the sandbox is deleted (`LIFETIME_EXCEEDED`) and every
  later call of the segment is `CODE_SANDBOX_LIFETIME_EXCEEDED`.
- **Files come back encrypted** (`AgentRunCodeArtefact`, Epic B
  `codeFileName` / `codeFileContent`, RLS, written once, cascading from the
  run): the bounded `code-runner collect` read-back, at most 10 files and
  5 MiB, a file the run already holds unchanged not stored twice. Never
  Evidence by itself. The one writer is
  `app-layer/integrations/code-execution-artefacts.ts`.
- **The run page shows a code step** (Step 5, deploy 1). A Tool Runner
  `run_code` step records what the guard released to the model in its
  encrypted `outputJson` (`codeResult`: exit status, stdout and stderr with
  their cut flags, the file list); the arm hands the result over only after
  the guarded call returns (`takeReleasedResult`), so a call the guard threw
  on records nothing more. The run page renders the step as the program, its
  inputs, the exit status, stdout, stderr and the files (`CodeStepPanel`); a
  step recorded before this says its output was not kept. The files are served
  by `GET /api/t/:slug/agent-runs/:id/code-files/:artefactId` under the run
  page's own gate (`admin.view` or `admin.agent_registry_view`, and
  `mayReadAgentActivity` in the usecase, `agent-run-code.ts`), and, when the
  run read data that is a person's own, only to the person it was started by
  (403 `RUN_TEXT_WITHHELD`, `services/personal-run-text.ts`): PNG, JPEG, GIF
  and WebP whose bytes match their name are shown inline with their own type;
  everything else, SVG included, is an `application/octet-stream` attachment,
  and every answer carries `nosniff` and `Content-Security-Policy:
  default-src 'none'; sandbox`.
- **"Attach as evidence" queues an `EVIDENCE` proposal and writes no Evidence**
  (D-CX-8; released in deploy 2, `EVIDENCE_PROPOSALS_IMPLEMENTED = true`.
  Setting it back to false refuses proposing and approving and hides the
  button). A person (never a key,
  an agent or a job) who may read the run asks through
  `POST …/code-files/:artefactId/evidence-proposal`; the proposal names the
  file by run, artefact, name, size and SHA-256, with a title, description and
  controls. Approval needs `evidence.upload` and the run read, refuses edits,
  re-reads the artefact and refuses one gone or changed
  (`EVIDENCE_FILE_CHANGED`) before the claim, then uploads it through
  `uploadEvidenceFile` (scan, the deployment's type and size allowlist) as the
  approver. The compose rule decides whether the asker may approve (D-CX-9).
- **The Tool Runner binds it and closes it**: every Tool Runner segment builds
  the binding (transport from `codeSandboxTransportFromEnv()`, which is the
  refusing stub without a gateway identity; start from
  `startCodeGatewayFromEnv()`) and closes it when the segment settles
  (`RUN_SETTLED`) or parks (`RUN_PARKED`); a no-op, reading nothing, when the
  segment made no sandbox. Managed Agents binds and closes it the same way
  (Step 7), and closes it as parked when the run is handed on to another
  execution (a takeover or a person's resume), which reconnects to the
  session and makes its own sandbox. A reconnected segment's results from an
  earlier segment are not in its binding, so a program naming one is refused
  `INPUT_NOT_THIS_RUN` rather than staged. Flue carries no binding (D-CX-10).
- **One lease row per live sandbox** (`OpenShellSandboxLease`, #4568): opened
  when the gateway confirms a create, closed when a delete settles, read by the
  kill switch. A code sandbox's lease (owner `agent-code-execution`) names its
  run (`runId`, unique) and no provider; the CHECK
  `OpenShellSandboxLease_code_sandbox_shape` refuses a provider-less lease of
  any other owner, and a run on one.
- **The daily `data-lifecycle` job reconciles code sandboxes**
  (`usecases/code-sandbox-reconcile.ts`): a code lease whose run is no longer
  RUNNING (or is gone) has its sandbox deleted as the session would have,
  reason `RECONCILED`; at most 200 leases a pass, counted by outcome on
  `agentic.code_execution.sandbox_reconcile`. It reads and closes code leases
  only, so a collector's sandbox is never touched, and without a gateway
  identity it deletes nothing (`TRANSPORT_ABSENT`).
- **A kill deletes the sandboxes it reaches** (Step 6, D-CX-5:
  `KILL_DELETES_SANDBOXES_ACTIVE = true`). A TENANT or PLATFORM kill reaches
  every live sandbox of the tenant; an AGENT kill reaches that agent's code
  sandboxes, through each lease's run (`agent-code-sandboxes-only`; a
  collector's lease names no agent). The sweep runs AFTER the kill's
  transaction commits: it ran inside it until Step 6, and a delete waiting up
  to 30 s for absence would have expired that 5-second transaction and rolled
  the kill back. It reads the leases in a short transaction, deletes each by
  name outside any, and records `AGENT_KILL_SANDBOX_SWEEP` in a transaction of
  its own; it never throws. The deleted exec ends with an error, the Tool
  Runner reads the kill after the call and settles the run ABORTED, and the
  run's close finds the sandbox absent and closes its lease. Without a gateway
  identity it records `transport-absent` with the count it would have
  reached.
- **The gateway VM** (`openshell-gateway`, e2-standard-2, europe-west1-b,
  internal 10.132.0.28) is stopped by default, started by the worker on
  demand (`src/lib/sandbox-runtime/gateway-start.ts`), stopped by its idle
  timer after about 20 minutes and by a nightly schedule, under a 25 USD/month
  budget (D-CX-4, raised by the operator in Step 6;
  `deploy/openshell/README.md`). A cold boot takes about 45 seconds.
- **The collector image pattern exists**: a Dockerfile, a workflow that
  smoke-tests the image the way the sandbox runs it, a Trivy gate at
  CRITICAL,HIGH, and a pin by digest in code
  (`openshell/collector-image.ts`). The code image follows it.

## Design

### Shape

```mermaid
flowchart LR
  ENG["Engine<br/>Tool Runner first"] --> OFFER["offerToolSet<br/>grant ∩ profile ∩ scope"]
  OFFER --> GUARD["runGuardedTool<br/>guard, ledger, caps, kill"]
  GUARD --> ARM["run_code arm<br/>stage inputs, exec, read outputs"]
  ARM --> SBX["Per-run sandbox<br/>OpenShell gateway VM<br/>no network"]
  SBX --> ARM
  ARM --> SCAN["Result scan<br/>secrets, injection"]
  SCAN --> ENG
  ARM --> ART["Run artefacts<br/>encrypted files"]
```

### The tool

`run_code` is an engine-neutral tool, offered through `offerToolSet` and
called through `runGuardedTool` like every other tool (G3: the engine decides
what to try, the funnel decides what is permitted). Its input:

| Field | Meaning |
| --- | --- |
| `language` | `python`, the only value |
| `code` | The program, at most 64 KiB |
| `inputs` | Up to 10 references to earlier tool results of THIS run, by the step that recorded them. Each is copied in as `/work/in/<name>.json` |

Its result: the exit code (or the signal), stdout and stderr (each capped at
64 KiB, with a `truncated` flag), and the files the program left in
`/work/out` (at most 10 files and 5 MiB in total), each named with its size
and SHA-256.

It writes nothing outside the sandbox and reaches no network, so on the
external write ladder it is a read: it needs no proposal and no approval. Its
result is untrusted input, scanned for secrets and injection exactly as a
read tool's result is, because the program read tenant data and a model wrote
it.

### Data in (D-CX-2, D-CX-6)

Nothing enters the sandbox except:

1. the program text, and
2. the results named in `inputs`: the text an earlier guarded call of this run
   returned, as the guard let it through, kept by the run's offer and checked
   against the run's ledger (a completed call of that tool whose verdict is
   CLEAN). The ledger records no result text, so the text is held in memory
   for the segment; a retried segment cannot name an earlier segment's result.

So the program sees only what the funnel had already released to this run.
It cannot reach the database, Inflect's API, the object store or another run.
Inflect copies both in on stdin (a bounded tar stream unpacked by a fixed
entrypoint in the image), which needs `stdin` added to the transport's exec
call (Step 1).

### Data out

- **stdout and stderr** return to the model as the tool result, after the scan.
- **Files** in `/work/out` are read back by a second bounded exec, stored
  encrypted as artefacts of the run (Epic B manifest), and shown on the run
  page. A chart or a CSV never becomes Evidence by itself: attaching one goes
  through an `EVIDENCE` proposal (D-CX-8), which a person approves.
- **Nothing else.** No network, no shared volume, no log line carrying output.

### The sandbox

- **One sandbox per run**, created on the run's first `run_code` call and
  reused by its later calls, so a program can build on the previous one's
  files, as in a notebook. It is never shared between runs, agents or tenants.
- **Deleted when the run settles or parks**, and the deletion is awaited
  (`awaitDeleted`), not assumed. The ledger records `SANDBOX_CREATED` before
  the first exec and `SANDBOX_DELETED` or `SANDBOX_DELETE_FAILED` after,
  following the Managed Agents session steps.
- **A lease row** (`OpenShellSandboxLease`) lives exactly as long as the
  sandbox, so the kill switch and the reconciliation find it. A code sandbox
  attaches no credential provider, so `providerName` becomes nullable with a
  CHECK that only a code sandbox may omit it (Step 2).
- **A retried segment never reuses its sandbox.** The worker deletes it and the
  continuation starts a new one. A `run_code` call in flight at the crash is
  answered `TOOL_CALL_OUTCOME_UNKNOWN` by the existing checkpoint rule, and is
  never run twice.
- **Orphans are reaped**: the daily `data-lifecycle` pass deletes any code
  sandbox whose run has ended, by its lease.

### The policy and the image

- **Network**: zero endpoints (D-CX-2). The schema carries an enforcement
  mode on each `NetworkEndpoint` and nowhere else, so a policy with no
  endpoint has no mode to leave at its audit zero; an unlisted destination is
  refused on the L4 path whatever any mode says (measured on 0.1.10,
  `deploy/openshell/README.md`). `openshell-prover` must show no egress path
  before the policy ships.
- **Filesystem**: read-only root; `/work` is the one writable directory;
  Landlock as a hard requirement.
- **Process**: a fixed non-root uid; per call a 60-second deadline (the
  protocol's `execution_timeout` and Inflect's own abort signal); per run a
  15-minute sandbox lifetime; resources sized for the e2-standard-2 gateway
  (1 vCPU, 2 GiB memory).
- **Image**: `deploy/code-runner/Dockerfile`, Python 3.12 with a fixed set of
  analysis libraries (pandas, NumPy, SciPy, Matplotlib, openpyxl; the list is
  settled in Step 1). Built by a workflow that runs it the way the sandbox
  will, gated by Trivy at CRITICAL,HIGH and pinned by digest in code. No
  package manager runs at run time.

### Who may use it: four keys and a brake

1. **The deployment**: `AGENT_CODE_EXECUTION`, read in three states like the
   Managed Agents switch (unset leaves it to each workspace; `1` on for every
   workspace; anything else a veto).
2. **The workspace**: an OWNER turns it on (`TenantSecuritySettings`, default
   off, one writer, a person only, audited).
3. **The agent**: a `run_code` grant on the register, under the register key.
4. **The profile**: the approved version names `run_code` among its tools,
   four-eyes as every version is.
5. **The brake**: `CODE_EXECUTION_ACTIVE`, a source constant read by the tool's
   arm, released by Step 6 in a commit of its own; reverting it is the
   rollback.

And a term below the deployment's veto: **the plan** (D-CX-7), Pro or
Enterprise, read by the same function as keys 1 and 2.

A refusal at any of them is named and never silently drops the tool: the
switches are `CODE_EXECUTION_OFF`, a missing grant is `TOOL_NOT_GRANTED` at a
profile save and `PROFILE_TOOL_NOT_GRANTED` in a run's omissions, and an engine
that does not run code is `PROFILE_CODE_NOT_RUNNABLE` (Step 4).

### Capacity and the gateway

- **Capacity**: at most 2 code sandboxes at once across the deployment and 1
  per workspace. A call over either is refused by name
  (`CODE_SANDBOX_CAPACITY`), never queued, as hosted Managed Agents capacity is.
- **Start**: a run's first `run_code` call starts the gateway through the
  existing `gateway-start.ts` when it is stopped, which can take about 45
  seconds. The wait counts against the run's wall clock, so a profile that
  uses code needs a wall clock sized for it.
- **Unreachable fails closed**: an unreachable gateway is a refused call
  (`SANDBOX_UNREACHABLE`), never a local execution. The executor has no local
  arm and gains none.

### The kill switch

A kill deletes the run's sandbox and awaits its absence, which ends the exec
in flight. `KILL_DELETES_SANDBOXES_ACTIVE` is true (D-CX-5, flipped in Step 6
in its own commit naming the decision). The daily kill drill creates a
sandbox on the deploy's gateway, deletes it and confirms it absent, but only
while the gateway VM is already running (D-CX-12): it never starts the VM, and
on any other day it records the sandbox arm as not exercised, naming the
stopped VM. Until 2026-12-21 the scheduled sweep passed the drill no gateway at
all, so `H4.kill_switch_drilled` rested on the AGENT, TENANT, PLATFORM and PEER
arms alone.

### Residency and sub-processors (G1, G2)

- **No new sub-processor.** The gateway VM is in the same GCP project and
  region as the rest of the deployment, which the Google Cloud row of
  `docs/sub-processors.md` already covers.
- **The model still decides nothing about routing.** The program's output
  reaches the model as a tool result, and the external-AI business-data gate
  (#5364) already judges a run whose offered tools return business data. A
  `LOCAL_ONLY` workspace keeps its route; executing code is internal either
  way.
- **The DPIA gains a section** (Step 7): a new processing operation over
  tenant data, inside the deployment. It is its own assessment,
  [`agent-code-execution-dpia.md`](./agent-code-execution-dpia.md).

### Engines

1. **Tool Runner** first: agent profiles run only there, and it offers the
   tool beside its resolved set through the same builder.
2. **Managed Agents**: `run_code` as one more custom tool, whose call the
   engine already routes through `runGuardedTool`. This is what makes the
   gateway a self-hosted alternative to Anthropic's container for code:
   the program runs in Inflect's project. Anthropic's own code execution
   stays outside the allowlist.
3. **Flue**: not offered it (D-CX-10). Flue runs only Inflect's own
   repository workflows and no profile, and none of them needs code. Its own
   `useSandbox` stays banned (D-CX-3).

`RUNS_CODE` is a `Record<AgentDriver, boolean>` beside `RUNS_SUBAGENTS`, so a
new engine must be classified, and admission refuses a profile naming
`run_code` on an engine whose entry is false.

### Threats, and the control for each

| Threat | Control |
| --- | --- |
| A prompt-injected run writes hostile code | No network, so nothing can be sent anywhere; the sandbox holds only this run's own results; the output is scanned before the model reads it; nothing the program does writes tenant data |
| One tenant's program reads another's data | One sandbox per run, never reused; deletion awaited and recorded; at most one code sandbox per workspace at a time |
| Escape from the sandbox to the gateway VM | The gateway is a separate VM from the application, so an escape reaches no encryption key, database or Redis. Hardening (Step H) narrows the VM further: a VPC firewall leaving it nothing to reach inside the network, and no service account. The gateway's CA key stays on the VM by D-CX-11, a residual the tabletop records |
| Resource exhaustion | Per-call deadline, per-run lifetime, memory and CPU limits, deployment and workspace capacity |
| Supply chain in the libraries | One image, pinned by digest, Trivy-gated, rebuilt on a schedule; no installs at run time |
| A program's output carries a secret or an instruction | The guard's secret and injection scan, and the review latch, exactly as for a read result |
| A sandbox outlives its run or a kill | Lease rows, awaited deletion, the kill switch's sweep (D-CX-5), the daily reaper |

## Roadmap (future direction)

One pull request per step. Each step's "done when" is the test that fails if
the behaviour regresses.

### Step 0 — Record the decisions (this document)

D-L1-17 in the master roadmap; D-L1-4 amended in the NemoClaw child; the
SWE-bench child told its premise changed; `refused-capabilities.ts` and its
guard carrying the new reason; this design. **Done when** the decisions are on
`main` and no document says model-written code is refused.

### Step 1 — The sandbox substrate

- `stdin` and `execution_timeout` on the transport's exec call, through the
  gRPC transport and the fake.
- The code policy (`openshell/code-policy.ts`): zero endpoints (so no
  enforcement field to state), Landlock, read-only root, `/work`, the uid;
  and its prover translation.
- The image (`deploy/code-runner/`), its workflow, and the pin
  (`openshell/code-runner-image.ts`).
- The bounded staging and read-back (`openshell/code-staging.ts`): a tar in,
  files out, every size capped before it is read.

**Done when** the image workflow proves, in the image the sandbox boots, that
a program cannot open a socket, cannot write outside `/work` and cannot install
a package; and a unit test proves an over-cap output is cut and flagged, never
read whole.

### Step 2 — The run's sandbox

- The per-run session (`src/lib/agentic/code-execution/session.ts`): create on
  first use, lease, reuse, delete and await at settle, the ledger steps.
- `OpenShellSandboxLease.providerName` nullable, with a CHECK that only a code
  sandbox omits it.
- The reconciliation in `data-lifecycle`.

**Done when** an integration test against the fake gateway shows a run's two
calls share one sandbox, a settled run leaves no lease and no sandbox, and a
second run never sees the first one's files.

Built: see Current state. Capacity (below) was left to Step 3: a capacity
claim has to be taken before the gateway's create and held until the lease
exists, which is the tool arm's work, and a crash between the gateway's create
answer and the lease insert leaves a sandbox no lease names (its `inflect.dev/run`
label names the run), which the reconciliation cannot find.

### Step 3 — The `run_code` tool

- The tool definition, the arm in the funnel, the input references (D-CX-6),
  the result scan, the artefact store (encrypted), the per-call and per-run
  limits, the brake `CODE_EXECUTION_ACTIVE` (false).
- The capacity claim (`CODE_SANDBOX_CAPACITY`, 2 deployment-wide and 1 per
  workspace), and starting a stopped gateway through `gateway-start.ts`, both
  before the session's create.
- Building the session's transport from the environment with
  `codeSandboxTransportSpec()`, and closing the session wherever a run settles
  or parks.

**Done when** the conformance suite holds, for the tool: an input reference to
another run is refused; an output carrying a planted secret is flagged before
the model reads it; an unreachable gateway is a refused call with nothing run
locally.

Built: see Current state. The tool-level conformance scenarios are
`tests/integration/code-execution-run-code.test.ts`, run through the real
offer, guard and gate with an identity tool builder; the per-engine code
scenarios of the driver conformance suite are Step 7's, for every engine whose
`RUNS_CODE` entry is true. Two choices of Step 3 to revisit in Step 4: the
tool's resource scope is the capability gate's own (`mcp:read`), and its rung
is the read class's.

### Step 4 — The keys

- The deployment switch, the workspace OWNER switch (one writer, a person,
  audited), the register grant, the profile version's tool list, `RUNS_CODE`
  and its admission refusal, the Behaviour tab offering the tool as the server
  decides.

**Done when** each refusal is named and tested, and the census of the switch's
writers has exactly one entry.

Built: see Current state. Step 3's two open choices were settled by the owner
on 2026-12-20: `run_code` keeps the read class (`mcp:read`, autonomy 1,
READ_TENANT_DATA), so an agent limited to metadata cannot be granted it and
the four keys decide who may use it. `RUNS_CODE['tool-runner']` became true in
a commit of its own, safe because the brake then refused every call.

### Step 5 — The run page

- The program, its output and its files on the run's timeline; charts shown
  inline; "Attach as evidence" through a proposal (an `EVIDENCE` kind, D-CX-8:
  the design first said "the existing proposal", and there was none).

**Done when** a rendered test shows a run's code, output and chart, and the
attach action opens a proposal rather than writing Evidence.

Built, in two deploys: see Current state. Deploy 1 (#6606) taught every reader
the kind behind the brake; deploy 2 flipped `EVIDENCE_PROPOSALS_IMPLEMENTED`
in a commit of its own, once deploy 1's image was published, so every
container read the value before any wrote it.

### Step 6 — Turn it on for the Tool Runner

- D-CX-5 decided and `KILL_DELETES_SANDBOXES_ACTIVE` flipped, in its own commit.
- The brake flipped, in its own commit, so reverting it is the rollback.
- The gateway budget raised to 25 USD (D-CX-4) by the operator, recorded in
  `deploy/openshell/README.md`.
- Capacity constants; the E2E against the faux gateway.

**Done when** a kill during a code call deletes the sandbox and the run settles
ABORTED, a second workspace's call is refused at capacity, and the kill drill
records a real deletion.

Built: see Current state. The E2E is a Jest integration test rather than a
browser spec (owner decision, 2026-12-20): the real Tool Runner, kill switch
and capacity claim over the fake gateway the real gRPC transport talks to and
a fake Messages API (`tests/integration/code-execution-kill-and-capacity.test.ts`).
Building it found that an AGENT kill reached no sandbox and that the sweep ran
inside the kill's transaction; both are fixed. The capacity constants stay at
2 and 1. Reading production on 2026-12-21 found the drill had never exercised
a sandbox: the sweep passed it no gateway. It now uses the deploy's gateway
while that is already running (D-CX-12).

### Step 7 — The other engines, and the evidence

- `run_code` for Managed Agents (a custom tool). Flue is not offered it
  (D-CX-10).
- The DPIA section; a data-analysis skill with its evaluation record; the
  governance pack's inventory naming which agents hold the grant.

**Done when** the driver conformance suite's code scenarios pass for every
engine whose `RUNS_CODE` entry is true.

Built. Managed Agents runs code (`RUNS_CODE` true, in a
commit of its own), and the code scenarios
(`tests/helpers/driver-conformance-code.ts`: a program reads this run's own
result, an input from elsewhere is refused, a kill during a program deletes
its sandbox) pass for the Tool Runner and Managed Agents over a real database,
their real drivers and the fake gateway
(`tests/integration/driver-conformance-code.test.ts`, which fails for an
engine whose entry is true and that has no adapter).

The evidence half is in the same pull request:

- The assessment is its own document,
  [`agent-code-execution-dpia.md`](./agent-code-execution-dpia.md), signed by
  the owner's merge as the harness scanner's is.
- The skill is `tool-result-analysis`: exact figures over this run's own tool
  results, with numerator and denominator, exclusions counted, and no figure
  over an empty population. Its evaluation set's task cases have exact
  answers computed from fixture rows; its record comes from the "Skill
  evaluation records" workflow.
- The governance pack's inventory carries `codeExecutionGranted` per agent and
  the measure `inventory.agents_granted_code_execution`, which counts the
  grant, one key of four, not the use.

### Step H — Hardening

Built 2026-12-21:

- A VPC firewall rule leaving the gateway VM no destination inside the network
  (`deny-openshell-gateway-egress-internal`); the internet stays open, so it
  still pulls its images.
- The gateway's service account: verified absent, so no scope to narrow.
- A two-tenant test running code at once
  (`tests/integration/code-execution-two-tenants.test.ts`), and a tabletop of
  an escape (`agent-code-execution-escape-tabletop.md`).

Deferred by D-CX-11:

- The gateway's CA key off the VM. A purchased CA comes later; until then the
  key stays on the host, and the tabletop records what that leaves open.

## Evals

- A capability set for the data-analysis skill: questions whose exact answers
  are computed from fixture data, scored from raw answers (G11).
- SWE-bench stays declined (D-EV-5); its premise changed with D-L1-17, and
  reopening it is a separate decision
  ([`ai-architecture/swe-bench.md`](./ai-architecture/swe-bench.md)).
