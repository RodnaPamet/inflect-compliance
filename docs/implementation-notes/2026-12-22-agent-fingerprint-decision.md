# 2026-12-22 — What the behaviour fingerprint finds, and what it misses

**Commit:** `feat(agents): judge an agent's day against its median and its own peak`

Morpheus roadmap Phase 0.2, the measurement that was still open when Phase 1's
detector shipped (`docs/implementation-notes/2026-11-11-agent-behaviour-fingerprint.md`),
and the change to the detector that it led to.

## Design

**The question.** Does a per-agent daily baseline separate an agent that
triples its reads from the same agent's normal days, and how many normal days
does it flag?

**What was measured, and on what.** The seed tenant's ledger holds no
`AgentBehaviourWindow` row, so there was no recorded activity to analyse. Two
measurements stand in for it:

1. The real nightly pass on a real database.
   `tests/integration/agent-behaviour-fingerprint.test.ts` seeds 30 days of one
   agent, about 120 reads a day. No baseline day is flagged. The day its reads
   triple opens a finding and latches the breaker, and the second tenant gets
   nothing.
2. The scorer over **synthetic** agents: eight shapes of agent, 60 agents of
   each, 365 days each. Counts are drawn from a log-normal spread (the
   percentage in the table) with Poisson noise. Model calls follow reads, and
   tokens are model calls times a per-call mean with a 30% spread. Every ninth
   day after day 60 was also scored with its reads tripled, once against the
   baseline as it stood and once with one earlier day of that baseline
   multiplied by eight. The shapes are assumptions. No customer's agent was
   read.

**The features** are the eight that shipped. Each is a count over the columns in
`FINGERPRINT_SOURCE_COLUMNS`:

| Feature | From |
| --- | --- |
| `readCalls`, `proposeCalls`, `orchestrateCalls` | `AgentBehaviourWindow`, summed over the day |
| `activeHours` | hours of the day with a window row |
| `proposals`, `guardFlags` | `AgentProposal`, counted; flags are `FLAGGED` or `QUARANTINED` |
| `modelCalls`, `tokens` | `AiDecisionLog`, counted; tokens in plus tokens out |

**The result.** "Before" is the mean and σ that shipped on 2026-11-11, "after"
is what this change ships. Findings and latches are on normal days, per agent
per year, so both are false alarms. "Tripled day found" is out of 100.

| Agent (reads a day, spread) | False findings, before → after | Of those, latch tier | Tripled day found | Tripled day found with one earlier 8× day |
| --- | --- | --- | --- | --- |
| Nightly job, steady (40, 15%) | 5.7 → 2.2 | 0.1 → 0.2 | 97 → 90 | 3 → 85 |
| Office hours, weekdays only (60, 35%) | 6.6 → 3.2 | 0.3 → 0.4 | 67 → 54 | 7 → 44 |
| Office hours, light weekends (60 and 6, 35%) | 6.3 → 3.2 | 0.1 → 0.2 | 39 → 31 | 18 → 29 |
| Growing 1.5% a day (from 30, 25%) | 17.9 → 8.7 | 0.7 → 1.0 | 94 → 83 | 6 → 75 |
| On demand, bursty (50, 90%) | 25.8 → 14.0 | 5.8 → 6.7 | 38 → 26 | 19 → 22 |
| Quiet (4, 50%) | 3.0 → 2.2 | 0.1 → 0.5 | 11 → 11 | 6 → 11 |
| Month end (20, last three days 120, 25%) | 41.3 → 38.4 | 35.0 → 35.1 | 78 → 69 | 17 → 61 |
| Weekly digest (15, Mondays 100, 25%) | 49.2 → 20.8 | 40.4 → 18.7 | 70 → 24 | 20 → 21 |

**What changed in the scorer** (`src/lib/agentic/behaviour-fingerprint.ts`).
The centre is the median and the spread is 1.4826 × MAD, with the floor that was
already there. A feature drives an anomaly only when the day is also 1.5 times
the second-highest of the last 62 baseline days. The thresholds (z 4 for a
finding, z 8 for a latch), the 14 and 28 day windows and the per-feature absolute
deltas are unchanged.

**The threshold for Morpheus.** Reconsider it only if Layer 5 is taken up, and
then when either is true:

- one tenant's nightly pass takes more than 60 seconds, half its 120-second
  transaction limit. Measured with 90 baseline days per agent, on a 4-core
  machine with its database beside it: 100 agents in 1.1 s, 500 in 4.7 s and
  2,000 in 22 s, about 11 ms an agent. 60 seconds is roughly 5,400 agents in one
  tenant, and the pass stops at 2,000 (`FINGERPRINT_MAX_AGENTS`);
- a signal is wanted that daily counts cannot carry, such as the order of
  calls. The weekly and month-end rows above are not that: they need a
  calendar, not a GPU.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/behaviour-fingerprint.ts` | median and MAD, the new-peak condition |
| `src/app-layer/usecases/agent-behaviour-fingerprint-read.ts` | reads `median` and `spread` from a stored driver, and `mean` and `sd` from one stored before |
| `src/components/agentic/BehaviourAnomalyWhy.tsx`, `messages/*.json` | the "why" line says the agent's usual day |
| `tests/unit/agentic/agent-behaviour-fingerprint-detector.test.ts` | one spike hides nothing; an ordinary busy day is not a new peak |

## Decisions

- **Median and MAD alone would have been worse.** They remove the masking and
  roughly double the false findings, because a MAD describes the middle of the
  days and not their tail. The new-peak condition is what brings false findings
  below the old figure.
- **The second-highest day, not the highest.** With the highest, one 8× day
  hides everything below 12× for two months, which is the masking this change
  removes. Two such days in the window do hide a tripled one. A test states it.
- **It finds fewer tripled days on an agent with no spike behind it** (90
  rather than 97 on a steady one). That is the price of the new-peak condition,
  and it buys fewer than half the false findings.
- **An agent that is busy one day a week, or at month end, is not served.** Its
  first busy day is judged anomalous, so it never enters the baseline, and every
  later one is judged against a baseline without it. Accepting the behaviour as
  normal restarts the learning and the same thing happens again. Letting
  accepted days count was tried, and it moved the figures without curing them.
  A weekday or month-day comparison is the likely cure and was not built.
- **The latch key should stay off for such agents, and for bursty ones.** At
  latch tier the false alarms are 7 to 35 a year there, against less than one on
  a steady or office-hours agent. The latch is a deployment-wide key, off by
  default, so this is a condition on turning it on. Raising the latch to z 12
  was measured: it nearly removes false latches on steady agents and does not
  help the periodic ones, so it stays at 8.
- **Persistence before a latch, which the roadmap's design asked for, is not
  built.** One day at latch tier latches. It would cost a day's delay on a real
  anomaly, and it is worth deciding when somebody turns the latch on.
- **The old rows keep their meaning.** A stored driver from before this change
  names a mean and a σ. The reader shows them in the same sentence, where
  "usual" and "spread" are true of either.
