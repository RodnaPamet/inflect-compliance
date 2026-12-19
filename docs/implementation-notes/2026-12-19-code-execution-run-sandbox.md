# 2026-12-19 — Agent code execution, Step 2: the run's sandbox

**Commit:** see the pull request for branch `claude/code-exec-step2-run-sandbox`.

## Design

`docs/agent-code-execution-design.md`, Step 2. One session per run SEGMENT
(`src/lib/agentic/code-execution/session.ts`), holding at most one sandbox:

```
exec (first) ── read earlier lease (fenced) ── delete it? ── create ── open lease (fenced) ── SANDBOX_CREATED ── exec
exec (later) ── exec in the same sandbox
close(RUN_SETTLED | RUN_PARKED) ── delete by name ── await absence ── close lease ── SANDBOX_DELETED | SANDBOX_DELETE_FAILED
data-lifecycle ── code leases whose run is not RUNNING ── the same delete, reason RECONCILED
```

The transport is a parameter, built by its caller from
`codeSandboxTransportSpec()` (the code policy and the pinned image), because
`grpcSandboxTransport` takes the policy at construction and `createSandbox`
only labels. No engine calls the session; Step 3 wires it.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/code-execution/session.ts` | The session, the shared delete-and-confirm, the transport spec |
| `src/lib/agentic/code-execution/sandbox-ledger.ts` | Owner literal, step label, lifecycle and reason vocabularies, the step shape |
| `src/app-layer/integrations/openshell-sandbox-leases.ts` | Open, read and close a code lease (the table's one writing module) |
| `src/app-layer/usecases/code-sandbox-reconcile.ts` | The daily reconciliation and its transport from the environment |
| `src/app-layer/jobs/executor-registry.ts` | Calls it from `data-lifecycle`, before the tenant purge |
| `prisma/migrations/20261219200000_code_sandbox_lease/` | `providerName` nullable, `runId` (unique), the CHECK |
| `tests/helpers/fake-openshell-gateway.ts` | A stateful gRPC fake built from the vendored contract |

## Decisions

- **The lease names the run, with no foreign key.** The table's rule is that a
  row lives exactly as long as its sandbox; a cascade from a run would drop the
  lease of a sandbox that still exists. Unique on `runId`, so the database
  refuses a second live code sandbox for one run.
- **One CHECK for both directions.** `ownerJob = 'agent-code-execution'` iff
  `runId` is set iff `providerName` is NULL. Every term is a boolean that is
  never NULL, so the CHECK cannot pass on a NULL comparison.
- **Readers before writers, without a second deploy.** An older client types
  `providerName` non-null and would fail on a NULL row. The only writer of one
  is the session, which nothing reaches until Step 3 wires it and Step 6 turns
  the brake, so every container that can read such a row runs this client by
  then. No enum value was added: the lifecycle vocabulary lives in the step's
  encrypted `inputJson`, as the Managed Agents session steps do.
- **The earlier segment's lease is read under the run lease's fence.** Without
  `holdsRunLeaseInTx`, a worker that lost its run could read and delete the
  successor's sandbox. `close()` deletes only the session's own sandbox, and
  sweeps an earlier one only under the same fence.
- **A sandbox that is not confirmed gone keeps its lease.** Absence is confirmed
  by a settled outcome or by `awaitDeleted` resolving; the existing
  `closeSandboxLease` reads only the outcome, so the code path has its own close.
  An unconfirmed delete is `SANDBOX_DELETE_FAILED` (step status FAILED) and is
  the reconciliation's.
- **A retried segment whose earlier sandbox will not go is refused**
  (`PREVIOUS_SANDBOX_NOT_DELETED`) before anything is created: that sandbox may
  hold files the continuation must not see.
- **The reconciliation takes parked and paused runs too.** Whatever continues
  them is a new segment, which never reuses a sandbox. A RUNNING run's sandbox
  is never touched, whoever holds the run.
- **Capacity is not here.** A claim must be taken before the gateway's create
  and held until the lease exists, which is the tool arm's transaction; it is
  listed under Step 3 in the design. So is starting a stopped gateway.
- **A known window.** A crash between the gateway's create answer and the lease
  insert leaves a sandbox no lease names. The transport has no list call, so
  the reconciliation cannot find it; its `inflect.dev/run` label names the run
  for an operator.
- **The fake gateway is a real gRPC server** from the vendored contract, so the
  integration test also shows the code policy (no `network_policies`, `/work`
  the one writable path) and the pinned image reach `CreateSandbox`.
