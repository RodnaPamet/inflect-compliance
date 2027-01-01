<!-- Moved out of CLAUDE.md on 2027-01-01 so that the file every session loads
stays small. Read this guide before working in the area it covers; CLAUDE.md
keeps a short summary and a pointer here. -->

# Agent code execution

An agent may write a Python program and run it over its own run's tool
results, in a per-run sandbox on Inflect's OpenShell gateway, with no network
(owner decision D-L1-17, 2026-12-19, reversing the runtime half of D-L1-4 and
its refusal of model-written code). **`docs/agent-code-execution-design.md` is
the source of truth for intent**. Steps 1 to 7 and H are built: the Tool Runner and Managed Agents run code where every key below is on;
the gateway VM reaches nothing inside the network (`deny-openshell-gateway-egress-internal`,
`infra/network/`) and has no service account, and its CA key stays on it until a
purchased CA (D-CX-11, a residual the escape tabletop records);
Flue is not offered it (D-CX-10: it runs only Inflect's own workflows, none
needing code). Step 3 is the `run_code` tool
(`code-execution/run-code-tool.ts`): it rides an invocation's
`codeExecution` binding onto the read surface, so every call is
`offerToolSet` → `runGuardedTool` → `runReadTool` → its arm, and its result is
scanned as a read result is. Its brake `CODE_EXECUTION_ACTIVE`
(`code-execution/brake.ts`) is a plain literal the arm reads first, released
(`true`) by Step 6 in a commit of its own: reverting it is the rollback, and
false refuses every call `CODE_EXECUTION_OFF`. Held by
`tests/guards/code-execution-brake.test.ts`;
it is loadable only where the manifest lists it. Inputs are this run's own guarded results, named by `toolUseId` and
checked against the run's ledger (D-CX-6); capacity (2 deployment-wide, 1 per
workspace, `CODE_SANDBOX_CAPACITY`) is a SECURITY DEFINER claim taken before
the gateway start and the create; files come back into the encrypted
`AgentRunCodeArtefact`, never Evidence. Step 2 is the run's sandbox (`code-execution/session.ts`): one
sandbox per run segment, created on first use and reused, its lease (owner
`agent-code-execution`, naming the run, no provider; CHECK
`OpenShellSandboxLease_code_sandbox_shape`) and `SANDBOX_CREATED` written
before the first exec, deleted and awaited at settle or park, and a new
segment deletes an earlier one's before it creates its own; the daily
`data-lifecycle` pass deletes a code sandbox whose run is no longer RUNNING
(`usecases/code-sandbox-reconcile.ts`). Read an earlier segment's lease only
under the run lease's fence, or a worker that lost the run deletes its
successor's sandbox. Step 1 is the substrate: the transport's exec takes a bounded stdin, a gateway-side
timeout and a per-stream output limit; the code policy
(`openshell/code-policy.ts`) carries no network rule, by TYPE (an empty
tuple); `openshell/code-staging.ts` caps what goes in and comes back before
reading it; the image is `deploy/code-runner/`, published by
`code-runner-image.yml`, and its pin (`code-runner-image.ts`) is the digest
of the image that workflow scanned on `main`, read back from the registry. Three rules bind every step:

- **One door.** Code runs only through Inflect's engine-neutral `run_code`
  tool, called through `runGuardedTool` like every tool. Flue's sandbox family
  stays banned by import in `flue/refused-capabilities.ts` as a second door; do
  not lift an entry to give an engine code execution.
- **No network for the program**, ever: not the package registry, not
  Inflect's MCP endpoint. Data reaches it only by Inflect copying in results
  this run's own tools returned, and leaves only by Inflect reading its output
  back, bounded and scanned.
- **The runtime is Inflect's engines.** NemoClaw's runtime and its privacy
  router stay not adopted; the kill switch, caps, decision log and residency
  apply to a code run unchanged.

**Four keys decide who is offered `run_code`, and each refuses by name**
(Step 4). Rules that are each one careless edit from being undone:

- **One reader, one writer.** `codeExecutionDecisionFor`
  (`agent-switches-policy.ts`) reads the deployment's `AGENT_CODE_EXECUTION`
  in three states (unset leaves it to the workspace, `1`/`true` on for every
  workspace, any other value a veto) and only then the workspace's
  `TenantSecuritySettings.codeExecutionEnabled` (default off). Its one writer
  is `usecases/code-execution-switch.ts` (`PUT …/admin/code-execution`, a
  literal `requirePermission('admin.tenant_lifecycle')`): an OWNER in person,
  never an API key, an agent or a job, audited `CODE_EXECUTION_SWITCH_CHANGED`.
  `tests/guards/code-execution-switch-single-writer.test.ts` refuses a second
  read of the variable or the column, a second writer, and a gated surface
  (grant, profile, admission, the Tool Runner's offer, the arm) that stops
  asking. Off refuses new set-up and every call and KEEPS what exists: a grant,
  an approved version.
- **The plan is a term of the same reader** (Step 6, owner decision D-CX-7,
  2026-12-20). The `codeExecution` entitlement (`PLAN_FEATURES` in
  `lib/billing/entitlements.ts`) is true for PRO and ENTERPRISE only;
  self-hosted is ENTERPRISE. It sits below the operator's veto and above
  everything else, the operator's ON included (`resolveCodeExecutionSwitch`,
  basis `PLAN_EXCLUDES`), so every gated surface refuses by it with no call
  site of its own. The owner's switch refuses turning it on where the plan
  excludes it (409 `CODE_EXECUTION_NOT_ENTITLED`) and always allows off. Do not
  read the plan anywhere else for code execution.
- **A kill deletes the sandboxes it reaches, AFTER the kill commits** (Step 6,
  D-CX-5: `KILL_DELETES_SANDBOXES_ACTIVE = true`, its guard
  `kill-deletes-sandboxes-gate.test.ts`). An AGENT kill reaches that agent's
  code sandboxes through each lease's run (`agent-code-sandboxes-only`); a
  TENANT or PLATFORM kill every live sandbox of the tenant. The sweep
  (`sweepOpenSandboxLeases`) takes a CONTEXT, reads in its own short
  transaction, deletes outside any and records `AGENT_KILL_SANDBOX_SWEEP` in
  another; never move it back into the kill's transaction, whose 5-second
  timeout a 30-second deletion wait would expire, rolling the kill back.
- **`run_code` is RUN-BOUND, not an MCP tool.** It is `MCP_RUN_BOUND_TOOL_NAMES`
  in the leaf catalogue: grantable (`isGrantableAgentTool`, read by the grant
  and the policy card), read class (owner decision 2026-12-20: autonomy 1,
  `mcp:read`, READ_TENANT_DATA), and never in `MCP_TOOL_NAMES` or
  `MCP_TOOL_KEY_SCOPE`, which stay equal to the registries `/api/mcp` serves.
  Do not add it to them: `/api/mcp` would then advertise a tool only a run can
  call, and the connect wizard leaves it out of every snippet for that reason.
- **The engine offers it, never the registry.** The Tool Runner adds it to the
  invocation's manifest only when the profile version names it, `RUNS_CODE`
  holds for the engine and the switch is on; the grant and the card still
  decide in `isToolLoadable`. A profile naming it with the switch off records
  `CODE_EXECUTION_OFF`, never `PROFILE_TOOL_NOT_GRANTED`
  (`McpInvocation.codeExecution.withheld`). The arm asks the switch again on
  every call, after the brake.
- **`RUNS_CODE`** (`agent-profile.ts`, a `Record<AgentDriver, boolean>`) is true
  for the Tool Runner and Managed Agents (Step 7), each flipped in a commit of
  its own so reverting it is the rollback. Save, new version, approval and
  admission refuse a version naming `run_code` on an engine without it
  (`PROFILE_CODE_NOT_RUNNABLE`) and while the switch is off
  (`CODE_EXECUTION_OFF`).
- **On Managed Agents the program still runs on Inflect's gateway.** Approval
  provisions the agent declaring `run_code` as one more custom tool, from
  `RUN_CODE_TOOL_DEFINITION` (the definition the Tool Runner offers, so the two
  cannot drift); the call comes back to the funnel like every custom call, and
  the driver binds and closes the run's sandbox as the Tool Runner does, as
  parked when the run is handed on. Never offer Anthropic's own code execution:
  `managedAgentsRequestRefusal` refuses any tool that is not `custom`.
- **An engine whose `RUNS_CODE` is true passes the code half of the driver
  conformance suite** (`tests/helpers/driver-conformance-code.ts`, run by
  `tests/integration/driver-conformance-code.test.ts`, which fails for such an
  engine with no adapter).
- **The evidence** (Step 7): the processing is assessed in
  `docs/agent-code-execution-dpia.md` (reopened when what may be copied in, the
  network, `RUNS_CODE`, where the output goes or where the gateway runs
  changes); the `tool-result-analysis` skill teaches exact figures with their
  denominator and no figure over an empty population; the governance pack's
  inventory names each agent holding the `run_code` grant
  (`inventory.agents_granted_code_execution`, which counts the key, not the use).

**The run page shows a code step, and a file becomes Evidence only through an
`EVIDENCE` proposal** (Step 5; owner decisions D-CX-8 and D-CX-9, 2026-12-20).
Rules that are each one careless edit from being undone:

- **A `run_code` step records only what the guard released.** It is the one
  Tool Runner step that keeps its result (`outputJson.codeResult`, encrypted):
  the arm stashes each call's result and hands it to the ledger
  (`takeReleasedResult`) only after the guarded call RETURNS, so a result the
  guard threw on is never recorded. Do not record it from the arm itself.
- **A code file is served under the run page's gate, and never as markup.**
  `GET …/agent-runs/:id/code-files/:artefactId` (`admin.view` or
  `admin.agent_registry_view`, then `mayReadAgentActivity` in
  `usecases/agent-run-code.ts`, then the run's own readers, `RUN_TEXT_WITHHELD`)
  shows inline only PNG, JPEG, GIF and WebP
  whose magic bytes match their name (`code-file-kind.ts`); everything else,
  SVG included, is an `octet-stream` attachment, and every answer carries
  `nosniff` and a `sandbox` CSP. Do not add SVG or HTML to the inline list:
  the program, and so the model, wrote the bytes.
- **`EVIDENCE` is a proposal kind of its own, in two deploys.** There was no
  evidence proposal to reuse. `EVIDENCE_PROPOSALS_IMPLEMENTED`
  (`proposal-kind-rollout.ts`) is the brake, released in deploy 2; set back
  to false, it refuses proposing and approving
  (`EVIDENCE_PROPOSALS_NOT_AVAILABLE`), withholds the diff and hides the
  button. A person who may read the run asks
  (`proposeRunCodeEvidence`, never a key, an agent or a job, `composedByUserId`
  = the asker, so the compose rule decides whether they may also approve);
  the payload names the file by run, artefact, name, size and SHA-256.
  Approval (`usecases/evidence-proposal.ts`) needs `evidence.upload` and the
  run read, refuses edits, and re-reads the artefact BEFORE the claim,
  refusing one gone or changed (`EVIDENCE_FILE_CHANGED`), so a refusal leaves
  the proposal pending; then `uploadEvidenceFile` writes it as the approver.
  Nothing else turns a code file into Evidence.
