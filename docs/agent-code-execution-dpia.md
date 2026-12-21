# Data protection impact assessment: agent code execution

This assessment covers one processing operation: an agent on one of Inflect's
own engines writes a Python program and Inflect runs it over results the same
run's tools returned, in a sandbox on Inflect's OpenShell gateway. The design is
[`docs/agent-code-execution-design.md`](agent-code-execution-design.md), whose
owner decisions are D-CX-1 to D-CX-10, and the work is the step issues under
#6552. It was written in Step 7, which the design names as the step that adds
it, after Steps 1 to 6 turned the capability on for the Tool Runner and Step 7
for Managed Agents.

Where a safeguard is enforced by code on `main`, the code is named. The
assessment is signed by the owner's merge of the pull request that carries it
(see [Sign-off](#sign-off)).

Out of scope: what the model provider does with a run's prompt and tool
results, which is assessed with the Anthropic row of
[`docs/sub-processors.md`](sub-processors.md) and is unchanged here (see
[Transfers](#transfers)); and the evidence a person makes of a program's file,
which is ordinary Evidence once a second person approves it (D-CX-8, D-CX-9).

## What is processed, and where

```
the run's own tool results (as the guard released them)
        │  named by the call id the model holds (D-CX-6), checked against the run's ledger
        ▼
Inflect's app ── gRPC over the project's internal network ──► the OpenShell gateway VM
                                                              (same GCP project, europe-west1-b)
        ▲                                                      a sandbox for this run segment:
        │  stdout, stderr (64 KiB each), up to 10 files (5 MiB)  no network, pinned image,
        │  read back, scanned, encrypted at rest                 60 s a call, 15 min a run
        ▼
the run's ledger (WorkflowStep.outputJson, encrypted) and AgentRunCodeArtefact (encrypted)
        │
        ▼
the model, as the tool result of the call (the same path as any read tool's output)
```

## Roles

| Party | Role | Basis |
|---|---|---|
| The customer | Controller of the data in its workspace | DPA §1 and §2, [`docs/data-processing-agreement-template.md`](data-processing-agreement-template.md) |
| Inflect | Processor: it runs the program on the customer's instruction, which is the profile version a person approved naming `run_code`, under the workspace's own switch | DPA §2 |
| Google Cloud | Inflect's existing sub-processor, hosting the gateway VM in the same project and region as the rest of the deployment | The Google Cloud row of [`docs/sub-processors.md`](sub-processors.md) |

## Personal data

**Data subjects.** Whoever the run's own tool results name: the workspace's
staff (control owners, task and finding assignees, a discovered agent's owner
reference), its vendors' contacts and any person named in a register's free
text. The program reads nothing else, so it can name no one the run's tools did
not already return to the model.

**Categories.**

- The program text: written by the model. It can quote values it read.
- The inputs: tool results of this run, copied as the guard let them through
  (`/work/in/<name>.json`), never a database read of their own.
- The output: the program's stdout and stderr and the files it leaves in
  `/work/out`. Computed from the inputs, so it can name the same people.

No special-category data is sought. A register's free text can carry it if the
customer put it there; the program processes it only as a value the run already
read.

## Purpose

To give an agent exact arithmetic over data it already reads: counts, sums,
shares, rankings and comparisons over a register export, a scan's findings or a
month of receipts, and a chart or table a person may then attach as evidence.
It replaces the model estimating a figure from text it read, which is the error
this processing exists to remove.

## Lawful basis

The customer's, as controller, for the data its agents read; Inflect processes
it as instructed. The processing adds no new purpose: every input is a result
the run's tools already returned to the model under the customer's
instruction, and the output goes back to the same run.

## Necessity and minimisation

| Safeguard | Enforced by |
|---|---|
| **Only this run's own results go in** (D-CX-6): each input is named by the call id and checked against the run's ledger (a DONE tool call, a clean guard verdict); anything else is refused `INPUT_NOT_THIS_RUN`, `INPUT_NOT_A_TOOL_RESULT` or `INPUT_FLAGGED_BY_GUARD` before anything is staged | `run-code-tool.ts`; `tests/integration/code-execution-run-code.test.ts`; the code half of the driver conformance suite |
| **No network for the program** (D-CX-2): the code policy carries no network rule, by type | `openshell/code-policy.ts` |
| **Bounded in and out**: program 64 KiB, each input 1 MiB and everything staged 3 MiB, stdout and stderr 64 KiB each, 10 files and 5 MiB back | `openshell/code-staging.ts`, `run-code-tool.ts` |
| **Ephemeral compute**: one sandbox per run segment, deleted when the segment settles or parks, at most 15 minutes old; a kill deletes it (D-CX-5); the daily pass deletes any whose run stopped | `code-execution/session.ts`, `usecases/code-sandbox-reconcile.ts`, the kill sweep in `openshell-sandbox-leases.ts` |
| **Four keys and a brake**: the operator's override or the owner's switch (off by default), a Pro or Enterprise plan, the register's grant, and an approved profile version naming the tool; `CODE_EXECUTION_ACTIVE` stops every call | `agent-switches-policy.ts`, `code-execution/brake.ts` |
| **The output is scanned** like any tool result before the model reads it | `runGuardedTool` in `engine-tools/` |
| **Encrypted at rest**: the step's recorded result and the files | Epic B manifest (`encrypted-fields.ts`) |
| **One door** (D-CX-3): no engine's own sandbox runs code | `flue/refused-capabilities.ts`; the Managed Agents request allowlist refuses any tool that is not `custom` |

## Retention

| Data | Kept |
|---|---|
| The sandbox and its files | Until the segment settles or parks, at most 15 minutes; deleted, never kept |
| The step's recorded result (`WorkflowStep.outputJson`, `codeResult`) | As long as the run's ledger, deleted with the run and purged with the tenant ([`docs/data-retention.md`](data-retention.md), `WorkflowStep`) |
| The files (`AgentRunCodeArtefact`) | Written once; deleted with their run and purged with the tenant (`docs/data-retention.md`) |
| The sandbox lease (`OpenShellSandboxLease`) | Only while the sandbox lives; carries no personal data |

## Transfers

None new. The gateway VM is in the deployment's own GCP project and region. The
program's output reaches the model provider as the tool result of the call,
exactly as a read tool's output does: on the Tool Runner as a Messages call,
and on Managed Agents in the session in the customer's own Anthropic workspace
(or Inflect's, for a workspace that opted into hosting once that is in effect).
Both are covered by the existing Anthropic rows, which already name read-tool
output, so no row changes. Anthropic's own code execution is never offered.

## Sub-processors

No new sub-processor (the design's "Residency and sub-processors"): the gateway VM is covered by the Google Cloud row.

## Risks and mitigations

| Risk | Likelihood | Mitigation |
|---|---|---|
| A program sends data out | Remote | No network rule exists in the code policy, by type, and the sandbox is attached to no credential provider |
| A program reads another run's or workspace's data | Remote | One sandbox per run segment, deleted at its end; inputs only from this run's ledger; capacity 1 per workspace |
| A program's output carries more personal data than the inputs did | None by construction | It can only compute over the inputs; it reads nothing else |
| A prompt-injected row steers the program | Possible | The output is scanned before the model reads it; the program can reach nothing outside the sandbox; a flagged result cannot be named as an input |
| A sandbox survives its run | Unlikely | Deleted at settle and at a kill, and the daily reconciliation deletes any whose run stopped; a lease outliving its sandbox is logged at error |
| A file becomes evidence nobody checked | Low | Only through an `EVIDENCE` proposal a second person approves (D-CX-8, D-CX-9) |

## Gaps

- **A program's output and files are not indexed by person.** They are free
  text and bytes computed over tool results, so a subject access request is
  not answered from them by a search; they are removed with their run and the
  tenant. This is the same position as the run's other recorded tool results
  (`WorkflowStep`, "maybe" personal data in `docs/data-retention.md`), and a
  time-boxed prune of run ledgers, if one is decided there, covers them too.
- **The operator's budget raise (D-CX-4) is an act outside the repository**,
  recorded in `deploy/openshell/README.md` when it is made.

## Sign-off

The signature is the repository owner's merge of the pull request that carries
this text, as for the harness scanner's assessment
([`docs/agentic-harness-scanner-dpia.md`](agentic-harness-scanner-dpia.md)).
This repository names no data protection lead, so the approver of record is the
repository owner.

The assessment is reopened, and signed again the same way, when any of these
changes: what may be copied in (D-CX-6), the program's network (D-CX-2), the
engines that run code (`RUNS_CODE`), where the output goes, or where the
gateway runs.
