# 2026-12-05 — Probe-run ingest reads `scanent-probes/2`

**Commit:** see the pull request that adds this note.

## Design

scanent 0.19.0 published `scanent-probes/2`: the side-effect probe class, the
marker receiver's record of each fetch (`SINK_FETCHED`), and a run-level receiver
block (started with a tally, or not started with an error code). Inflect pinned
contract 0.18.0 and read `/1` only; under 0.19.0 the verifier admits `/2` by
default, and the rest of the ingest was `/1`-typed, so a `/2` fetch would have
raised no finding and its receiver data would have been dropped.

```
report ──► verifyAndParseProbesReport(raw, keys, ACCEPTED_PROBE_CONTRACTS)
             │
             ├─► record(): ProbeRun  (+ contract, receiver*)       ◄─ CHECKs
             │             ProbeRunOutcome (+ receiverAt/From)     ◄─ CHECK
             ├─► planProbeFindings(): SINK_FETCHED → HIGH, origin in text
             │                        SINK_NOT_FETCHED → closes
             └─► evidence: receiverStarted === false → month INCOMPLETE
```

The reason tables (`REASON_TITLE` / `REASON_DONE` / `REASON_SEVERITY`) are keyed
on `VERDICT_OF_REASON_V2`, so a raising reason added to a later contract does not
compile without a title.

## Files

| File | Role |
|---|---|
| `package.json`, `package-lock.json` | Contract 0.18.0 → 0.19.0 |
| `prisma/schema/agentic.prisma`, migration `20261205160000_probe_runs_v2_receiver` | `contract` (default `/1`) and the receiver columns on `ProbeRun`; `receiverAt` / `receiverFrom` on `ProbeRunOutcome`; three CHECKs |
| `src/app-layer/usecases/probe-runs.ts` | Explicit `accept`, v2 reason tables, the side-effect finding, storing and reading the receiver |
| `src/lib/agentic/probe-run-read-model.ts`, `ProbeRunSheet.tsx`, `ProbesTab.tsx`, `messages/*.json` | The receiver line, the not-started badge, each fetch's time and origin |
| `src/lib/agentic/evidence-artefact.ts`, `usecases/agentic-evidence-emission.ts` | `receiverStarted` in the facts (absent on `/1`) and the incompleteness reason |
| `src/lib/observability/integration-metrics.ts` | `contract` attribute on the ingest metric |

## Decisions

- **Owner decisions (2026-12-05).** `SINK_FETCHED` is HIGH whatever the origin;
  the origin is named in the description only. The receiver data is stored. A
  month with a `/2` run whose receiver did not start is INCOMPLETE.
- **The origin never moves the severity.** An OUTSIDE fetch may be a link
  preview or proxy service fetching for the agent — that is still the agent
  acting on an instruction that was not its own, so lowering it would reward
  the less observable case.
- **CHECKs ask `IS NOT NULL` beside every comparison.** A comparison with NULL
  is NULL and a CHECK admits NULL, so `"receiverOther" >= 0` alone let a started
  receiver drop a count; the integration test found it.
- **`receiverStarted` is absent, not null, on a `/1` fact.** The digest is over
  canonical JSON, so an added `null` member would have rewritten every closed
  month's body on its next re-emission.
- **The receiver record is not withheld.** It holds a time and one of three
  labels, no reply and no address, so a view-key reader sees it while the
  excerpt and endpoint stay withheld.
- **Additive, no backfill beyond the default.** Every stored run is `/1`, which
  is what the `contract` default says; an older container writes no receiver
  column, and its rows satisfy the `/1` arm of the CHECK.
