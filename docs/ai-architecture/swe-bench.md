inflect · ai architecture · swe-bench · roadmap v1 · 2026-10-29

# SWE-bench — a coding benchmark with no surface here, Validation column

> **Status: living design** — the integration roadmap for SWE-bench, which
> the target architecture places in the Validation column as "testing".
> **Phase 0's decision is taken: declined (D-EV-5, decided by the owner
> 2026-11-11).** The roadmap is complete once the master's decision table and
> status board record it; that edit is the coordinator's and is made
> (§ Updating the master). The **Current state** section is true today (re-verified
> 2026-11-11 at main 3.365.0, `8733323f`). The **Roadmap** section records the
> decision, because the benchmark measures a capability this product does not
> have. **Its premise moved on 2026-12-19:** the owner reversed the refusal of
> model-written code (D-L1-17), in a form SWE-bench still does not measure (Fit,
> below), so D-EV-5 stands. This is a child of
> [`docs/ai-architecture-roadmap.md`](../ai-architecture-roadmap.md). If the
> code contradicts a fact here, the code wins and the pull request that finds
> it corrects this document.

## Where it sits in the master roadmap

| | |
| --- | --- |
| Column · box | Validation · "SWE-bench (testing)" |
| Wave | none (decision only) |
| Depends on | — |
| Unblocks | — |
| Owner decisions | **D-EV-5** decided by the owner 2026-11-11: declined (no capability to measure); the master's decision table does not record it yet |
| Complete at | Phase 0's recorded decision — decided 2026-11-11 (declined); complete when the master records it |

## At a glance

Green: decided or on `main`. Dashed: another roadmap this one points at. Grey dashed: an outcome not taken.

```mermaid
flowchart LR
  P0(["Phase 0 · decided 2026-11-11<br/>D-EV-5"]):::done
  DEC["Declined<br/>no agent writes or runs code"]:::done
  PH["Placeholder<br/>tied to the sandbox refusal<br/>not chosen"]:::declined
  REF["Sandbox refusal<br/>reversed 2026-12-19, D-L1-17<br/>run_code, no network"]:::done
  INS["inspect.md<br/>the agentic evals that apply"]:::ext
  P0 --> DEC
  P0 -.-> PH
  REF -.->|would have to be reversed first| PH
  DEC -.-> INS

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
  classDef ext fill:#ffffff,stroke:#64748b,color:#334155,stroke-dasharray:3 3
  classDef eval fill:#fce7f3,stroke:#be185d,color:#831843
  classDef declined fill:#f3f4f6,stroke:#6b7280,color:#374151,stroke-dasharray:4 3
```

## Current state (true today)

- **SWE-bench measures whether an agent can resolve real GitHub issues by
  editing a repository and passing its tests.** It is a coding-agent
  benchmark; it needs an agent that reads code, edits files and runs a test
  suite in a sandbox.
- **No Inflect agent writes code, edits files or runs anything yet.** The
  engines reach tools only through `runGuardedTool`; the offered tools are the
  MCP read tools and the `propose_*` tools (`src/lib/mcp/tools/`); every write
  is a proposal a human approves. The owner decided on 2026-12-19 that an agent
  may run code (D-L1-17), through Inflect's `run_code` tool, with no network
  (`docs/agent-code-execution-design.md`); none of it is built. Flue's
  `useSandbox`, the bash tool and the sandbox filesystem tools stay banned by
  import as a second door (`flue/refused-capabilities.ts`, 23 exports: 16
  sandbox and shell, 5 filesystem, 2 channel; held by
  `tests/guards/flue-refused-capabilities.test.ts`). The one sandbox in the
  product today — OpenShell, `src/lib/agentic/openshell/` — confines Inflect's
  *own* collector binaries (Powerpipe).
- **The harness scanner reads customers' code and never executes it**
  (Step 3b: "code can show a control is missing, never that one works").

So the capability SWE-bench evaluates is absent: not built, and not what was
decided either (Fit, below).

## Fit, and what is deliberately not adopted

There is no fit today, and this document says so rather than inventing one.
The nearest things that *are* relevant are already covered elsewhere:

- *Agentic tool-use evaluation* — [`inspect.md`](./inspect.md), whose first
  ten tasks are the product's own invariants.
- *Code-reading accuracy of the harness scanner* (does it recognise an Agent
  SDK agent correctly?) — a fixture-based test of the scanner, which belongs
  with the agentic IAM roadmap (`docs/agentic-iam-roadmap.md`), not with a
  coding benchmark.

**The path this paragraph named was taken on 2026-12-19, and does not reach
SWE-bench.** It said the one thing that would make SWE-bench relevant is a
decision to let a model write and run code, made in `refused-capabilities.ts`
with a written reason and through the OpenShell confinement. The owner made
it (D-L1-17): the reason in that file now says Flue's sandbox is a second door,
and code runs through `run_code` in OpenShell. But what was decided is an
analysis program over the run's own tool results, with no network and no
repository: SWE-bench scores an agent that edits a codebase and runs its test
suite, which still has no surface here. So D-EV-5 stands. A capability eval for
what was decided belongs to the design's own Evals section (a data-analysis
set, scored from raw answers), and SWE-bench-style tasks through Inspect
(`inspect_evals` carries an implementation) would need a further decision to
let an agent work on a codebase. None of that is this roadmap's to take.

## Roadmap (future direction)

### Phase 0 — Decide, and record (decided 2026-11-11; master record made)

**The record.** D-EV-5 was decided by the owner on 2026-11-11 (relayed to this
change by the coordinating session; the owner's initials go in the master's
decision table, which this change does not edit):
**declined — no capability to measure.** SWE-bench scores an agent that edits
a repository and runs its tests. No Inflect agent writes or executes code, and
that was a decision held in code (`flue/refused-capabilities.ts` and its guard),
not a gap waiting to be filled. (Reversed for analysis programs on 2026-12-19,
D-L1-17; see Fit.) A placeholder tied to the refusal was the other
option; it was not taken, because a box that cannot start until three other
decisions reverse reads as an unstarted task, which is what this document
exists to prevent. The reasoning, and the three decisions that would have to
change before the benchmark became relevant, are in
`docs/implementation-notes/2026-11-11-ai-roadmap-decision-completions.md`.

**Sub-phases.**
- [x] 0.1 D-EV-5: retire the box from the target diagram's Validation column,
      or keep it as a placeholder tied to the sandbox refusal. *Declined,
      2026-11-11: the box is answered "declined — no capability to measure".*
- [x] 0.2 Record the decision in the master's decision table and mark this
      framework "declined — no capability to measure" or "placeholder".
      *Done 2026-11-15 (#5358). The master's D-EV-5 row reads "**decided
      2026-11-11** (owner): declined", and its status-board row reads
      "**declined** — no capability to measure (D-EV-5, 2026-11-11)" with the
      implementation note linked.*

**Prompt.**
```text
Context (main 3.338.0): no Inflect agent writes or executes code; model-driven sandboxes
are refused by import (src/lib/agentic/flue/refused-capabilities.ts); OpenShell confines
the product's own collector binaries only; the harness scanner reads customer code and
never runs it. SWE-bench is a coding-agent benchmark. The target diagram lists it under
Validation.

Task: a one-page implementation note, docs/implementation-notes/2026-MM-DD-swe-bench-
decision.md, stating why SWE-bench measures an absent and refused capability, what the
nearest relevant evals are (inspect.md tasks; scanner fixture accuracy), and the three
decisions that would have to change before it became relevant. Recommend "declined" or
"placeholder" for D-EV-5.

Constraints: no code. Do not propose enabling code execution.

Done when: D-EV-5 is initialled and the master's status board row reads accordingly.
```

**Hardening.** None to add — the one-door ban has its guard
(`tests/guards/flue-refused-capabilities.test.ts`). This document exists so
that nobody reads the diagram's box as an unstarted task.

## Evals for this framework

Not applicable.

## Updating the master

MADE — the master carries it; confirmed and recorded here 2026-11-15
(#5358). The master reads:

- **Status board**, SWE-bench row, current-state column: "declined — no
  capability to measure (D-EV-5, 2026-11-11)", linking the implementation note.
- **Decisions for the owner**, D-EV-5: "**decided 2026-11-11** (owner):
  declined", in place of the default-if-undecided text.

Once both read so, tick 0.2 and the roadmap is complete. The sandbox refusal
was reversed on 2026-12-19 (D-L1-17), which reopened this document from its Fit
section as it said it would; the re-read found D-EV-5 still holds, and the
master's D-EV-5 row says so.
