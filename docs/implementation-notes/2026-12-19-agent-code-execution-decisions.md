# 2026-12-19 — Agent code execution: the reversal, recorded

**Commit:** see the pull request that adds this note (Step 0 of
`docs/agent-code-execution-design.md`).

## Design

The owner asked for the fourth use of the OpenShell gateway named in the
session's analysis of 2026-12-19 — agents that run code, and a self-hosted
alternative to Managed Agents' container that keeps data in Inflect's GCP
project — and reversed the two decisions that stood in its way:

1. D-L1-4's agent-runtime half (2026-11-11: NemoClaw's runtime declined as a
   third engine outside the funnel).
2. The refusal of model-written code, held by `flue/refused-capabilities.ts`
   and stated in the NemoClaw and SWE-bench children.

Four questions were put to the owner and answered the same day, each with the
recommended option: the runtime is Inflect's own engines (not NemoClaw's);
the program has no network; code runs through one door, Inflect's `run_code`
tool; the gateway stays on demand with its monthly cap raised from 5 to 25 USD
when the capability is turned on. The master roadmap records all four as
D-L1-17; the design records them as D-CX-1 to D-CX-4 and proposes defaults for
three follow-ups (D-CX-5 the kill flip, D-CX-6 the data copied in, D-CX-7 the
plans).

This change records the decisions and the design. It builds nothing: the
capability arrives in Steps 1 to 7, one pull request each, and the last switch
(`CODE_EXECUTION_ACTIVE`) is flipped in a commit of its own.

## Files

| File | Role |
| --- | --- |
| `docs/agent-code-execution-design.md` | The design and roadmap (living); source of truth for intent |
| `docs/_status/doc-classification.json` | Classifies the design as living |
| `docs/ai-architecture-roadmap.md` | D-L1-17 added; D-L1-4 and D-EV-5 amended; the Layer 1 current state and the NemoClaw status row updated |
| `docs/ai-architecture/nemoclaw.md` | D-L1-4 marked amended; the diagram, the current state and the "not adopted" list say what was reversed and what was not |
| `docs/ai-architecture/swe-bench.md` | The premise moved; the Fit section re-read; D-EV-5 stands |
| `docs/claude-agent-sdk-design.md` | The control table's refusal row reworded as one door |
| `src/lib/agentic/flue/refused-capabilities.ts` | Same 23 names; reasons now say "a second door", with the decision in the module header |
| `tests/guards/flue-refused-capabilities.test.ts` | Header reworded; assertions unchanged |
| `CLAUDE.md` | A short "Agent code execution" section pointing at the design |

## Decisions

- **The ban on Flue's sandbox family did not shrink.** Reversing "no code"
  could have been read as deleting the list. It was not: the owner chose one
  door, and the list is what keeps Flue from becoming a second one. Only the
  reasons changed, which keeps the guard's population and its planted
  violations exactly as they were.
- **NemoClaw's runtime is still not adopted.** The owner reversed the runtime
  half in Inflect's form: the agent loop stays in Inflect's engines, so the
  funnel, the kill switch, the caps and the decision log need no adapter around
  an engine nobody here controls. The privacy router was not part of the
  request and stays declined.
- **SWE-bench stays declined.** Its child said the reversal would reopen it;
  the re-read found that what was decided (analysis programs over a run's
  results, no network, no repository) is still not what SWE-bench scores.
- **The budget is raised when the capability is turned on, not now.** The
  owner set 25 USD; raising the cap before any code can run would widen a
  guard with nothing behind it, so the design puts the operator's change in
  Step 6 beside the flip.
- **The kill flip is named as owed.** `KILL_DELETES_SANDBOXES_ACTIVE` is false
  and its module says flipping it is an owner decision. A code run whose
  sandbox survives a kill would break the rule that a kill reaches every
  engine, so the design makes the flip a precondition of Step 6 (D-CX-5)
  instead of assuming the reversal covered it.
