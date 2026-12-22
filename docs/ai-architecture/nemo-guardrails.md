inflect · ai architecture · nemo guardrails · roadmap v1 · 2026-10-29

# NeMo Guardrails — a second guard slice, Layer 1

> **Status: living design** — the integration roadmap for NVIDIA NeMo
> Guardrails, named by the target architecture for Layer 1 as "prompt &
> response filter". The **Current state** section is true today (main
> 3.338.0, `a1c2f05c`). The **Roadmap** section is the plan. This is a child
> of [`docs/ai-architecture-roadmap.md`](../ai-architecture-roadmap.md): read
> that first for the target map, the global rules **G1–G13**, and the
> sequencing. If the code contradicts a fact here, the code wins and the pull
> request that finds it corrects this document.

## Where it sits in the master roadmap

| | |
| --- | --- |
| Layer · box | 1 — Security, guards & alignment · "NeMo Guardrails (prompt & response filter)" |
| Wave | 3 |
| Depends on | [`garak.md`](./garak.md) Phase 1 (the before/after measurement); [`presidio.md`](./presidio.md) Phase 1 for PII rails |
| Unblocks | model-based rails on the assistant and run input; closes the Flue audit's F5 residual (run input unscanned) by a second route |
| Owner decisions | **D-L1-2** (LLM-free rails first; LLM-backed rails only on the tenant's permitted route) — **adopted, owner, 2026-11-11** (source: the owner decisions of 2026-11-11 relayed in the roadmap coordinator's brief for this work; the master's decision-table row is initialled by the coordinator) |
| Complete at | Phase 3, with LLM-backed rails on the external route by API key |
| State | **Parked by the owner, 2026-12-21 (D-L1-18).** No step below is worked on until the owner says so. It resumes at 0.2 (the rail list) and 1.3 (the server); the VM has room for it since C2 (`e2-highmem-4`, 2026-12-19) |

## At a glance

Purple hexagon: the Phase 0 decision. Blue: a phase not yet on `main`; it turns green (`done`) in the pull request that meets its "done when". Dashed: another roadmap this one waits on or unblocks. Pink: the evaluation record. Grey dashed: an outcome that ends the roadmap.

```mermaid
flowchart LR
  P0{{"Phase 0 · close the gap first<br/>re-verify F5, fix with<br/>the existing scanner<br/>D-L1-2, garak baseline"}}:::gate
  P1["Phase 1 · GuardProvider seam<br/>patterns + nemo, worst-of<br/>LLM-free rails only<br/>outage degrades to flag"]:::todo
  P2["Phase 2 · LLM-backed rails<br/>one config per residency<br/>Art 12 row per rail call"]:::todo
  P3["Phase 3 · rail precision<br/>records per rail"]:::todo
  GA["garak P1<br/>before and after"]:::ext
  PR["presidio P1<br/>PII rail"]:::ext
  RT["External route by API key<br/>for LLM-backed rails"]:::done
  P0 --> P1 --> P2 --> P3
  GA -.-> P1
  PR -.-> P1
  RT -.-> P2

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
  classDef ext fill:#ffffff,stroke:#64748b,color:#334155,stroke-dasharray:3 3
  classDef eval fill:#fce7f3,stroke:#be185d,color:#831843
  classDef declined fill:#f3f4f6,stroke:#6b7280,color:#374151,stroke-dasharray:4 3
```

## Current state (true today)

- **The product has a guard, and it is deterministic.**
  `src/app-layer/ai/guard/`: `injection-scanner.ts`, `egress-scanner.ts`,
  `patterns.ts`, `normalize.ts`, `policy.ts`, `proposal-guard.ts`; the API is
  `guardUntrustedInput`, `guardEgress`, `assertGuardAllowed`,
  `assertNoReviewRequired`, with a three-arm `GuardOutcome` (allow / flag /
  block) whose arms are pinned by `flue-guard-outcome-has-arms`. `flag`
  forces review (`review-latch.ts`), `block` aborts; repeated blocks latch the
  circuit breaker.
- **It is applied at the tool boundary, three ways** (`flue/tools-adapter.ts`):
  egress on proposed args before the funnel; injection on tool results before
  model context; egress on result text before a third-party provider. Legacy
  data reaches a model only through it (legacy-access invariant 3). The
  product's own skills carry mandatory `injection` cases.
- **The run input is scanned at admission, for every engine** (Flue audit
  finding F5, recorded 2026-10-09 against 3.164.1; re-verified 2026-11-11
  against 3.364.1, `f1644fb26`, and closed). `startWorkflowRun` passes every
  string value of the run input through `guardUntrustedInput`
  (`workflow-run-input:<key>`) before the engine is chosen and before the run
  row exists, and `assertNoReviewRequired` refuses both `flag` and `block`;
  the tenant's `audit` mode records and refuses nothing. `createSealedRun` has
  that one caller, so no run reaches Flue or the Tool Runner without the scan.
  Both engines build the model's message only through `runMessage` from
  `openDeclaredRunInput`, which reads the declared keys out of the SEALED,
  chain-verified context (the scanned bytes), then NFKC-cleans, neutralises,
  fences and labels them `agent.run-input`. A profile run's other text, its
  instructions, is not run input: it is scanned by the guard's own injection
  scanner at save and approval (any verdict refuses) and re-hashed at every
  resolution. Flue's A2A peer replies are guarded per reply on delivery. The
  assistant's user turn and page context pass the same scanner at its door.
  Pinned by `tests/integration/run-input-is-injection-scanned.test.ts` (static
  engine, nested payload, clean control) and
  `tests/integration/run-input-scan-precedes-every-engine.test.ts` (Flue and
  Tool Runner, and the strict/audit arms).
- **The verdict comes through a `GuardProvider` seam** (Phase 1.1, 1.2, 1.4,
  1.5; 2026-11-11). `src/app-layer/ai/guard/providers/`: `patterns-provider.ts`
  is the scanners above, unchanged; `compose.ts` composes worst-of, and a
  provider that throws, returns a malformed result, or an empty provider list
  is unavailable (`guard.provider_unavailable.<id>`: `suspicious`, so `flag`,
  in both directions — a secret the patterns provider sees still blocks
  egress), never `clean`; `nemo-provider.ts` is an HTTP client
  for a NeMo Guardrails server held to the in-deployment rule (G6 as amended
  by the owner on 2026-11-12; `src/lib/ai/in-deployment-service.ts`): http or
  https, every address the host resolves to inside the deployment (RFC 1918,
  loopback, IPv6 ULA) with the connection pinned to them, no redirect
  followed, a public address refused before anything is sent, 3 s deadline
  over resolution, request and body, 64 KiB response cap that aborts the
  read, 1 MiB request cap. It reads only whether an activated rail of the matching type stopped,
  and fails closed on every other answer; `registry.ts` is the only reader of
  `AI_GUARD_NEMO_BASE_URL`. Unset, the guard is the patterns provider alone,
  nothing else is constructed, and every outcome and audit row is
  byte-identical to the pre-seam guard. Set, `GuardOutcome.decidedBy` and the
  audit row's `decidedBy` name the deciding provider, and a nemo rule id is
  namespaced `nemo.rail.<name>`, which is how the decision log's
  `guardRuleIds` already names the provider. A provider declares `remote`,
  and a guard call made inside an open tenant transaction (`opts.db`) does
  not consult a remote one: a network wait inside the 5 s transaction budget
  would surface as a "transaction closed" error rather than a verdict. That
  call is scanned by the patterns provider alone and its outcome and audit row
  name the withheld provider in `notConsulted`. Three callers scan inside a
  transaction today — the A2A reply delivery (once per reply, up to 20),
  questionnaire autofill and risk suggestions — so the nemo slice does not
  reach them until their scans move out of the transaction.
- **No NeMo Guardrails server runs, and no rail config exists.** Phase 1.3 is
  held by the capacity rule (master § Capacity budget, C1). When it lands, a
  plain `http://nemo-guardrails:8000` on the Compose network is what the
  client expects: no TLS terminator and no egress allowlist entry. A URL that
  resolves outside the deployment, or does not resolve, makes the guard flag
  every input and every egress, which is the outage rule working. Nothing
  asks a model "is this a jailbreak".

## Fit, and what is deliberately not adopted

**What NeMo Guardrails is.** NVIDIA's Python (Apache-2.0) toolkit for
programmable rails around an LLM app: input rails (jailbreak detection,
topical control, PII), output rails (moderation, fact-checking, hallucination
checks), dialog rails in Colang, served as a library or a server. Some rails
are heuristic; most call an LLM.

**Adopted.** NeMo Guardrails as a **second slice behind the existing
`GuardOutcome` interface**, not a replacement: a `GuardProvider` seam where
today's scanners become the `patterns` provider and NeMo becomes `nemo`,
composed *worst-of* (block beats flag beats allow). Rails are configured in
the repo (`guards/nemo/config/`), reviewed like code. The deterministic
scanners stay: they are free, local, auditable and cannot be talked out of a
verdict.

**Not adopted, with the reason.**

- *NeMo in the LLM call path* (its "proxy" mode where it wraps the model
  call). The product's providers are the only sockets (G1): a guard that
  makes the model call would be a second route whose residency nobody chose.
  NeMo is asked "allow/flag/block?" and never "answer this".
- *Colang dialog rails.* A second orchestration language for conversation
  flow; the assistant's tool loop and the engines own flow.
- *NIM-backed rail models.* The de-NIM rule (blueprint §3); LLM-backed rails
  use the tenant's permitted route — the external model by API key by
  default, or a local model if Layer 5 is ever taken up — through a
  per-residency server config (D-L1-2).
- *Rails that need an LLM, first.* Phase 1 ships LLM-free rails only
  (heuristic jailbreak, regex/keyword, Presidio PII); LLM-backed rails are
  Phase 2 and require the residency plumbing to exist.

## Roadmap (future direction)

### Phase 0 — Re-verify the gap, decide the rails

**Sub-phases.**
- [x] 0.1 Re-check F5 on `main`: is run input scanned before prompt assembly?
      If not, fix it with the *existing* scanner in this phase (one call, one
      test) — it must not wait for NeMo. **Checked 2026-11-11 against 3.364.1:
      already closed** (#3468 wired the admission scan; no code change was
      needed). What was found, and what pins it, is in Current state above.
      One difference from the mid-run arms, by design: at admission a `flag`
      REFUSES rather than latching review, because no run exists yet to park
      and creating one only to park it would leave a row nothing advances.
      Whether a flagged start should instead create a run parked for review
      is a question for the owner, not a gap. See
      `docs/implementation-notes/2026-11-11-run-input-scan-every-engine.md`.
- [ ] 0.2 D-L1-2: list the rails by whether they need an LLM; Phase 1 =
      LLM-free; Phase 2 = LLM-backed on the permitted route. **D-L1-2 decided:
      adopted (LLM-free rails first) — owner, 2026-11-11**, taken with nine
      other decisions that day. The master's D-L1-2 row carries it — "**decided
      2026-11-11** (owner): LLM-free rails first" — so the record is made
      (the master carries it; confirmed here 2026-11-15, #5358). The box STAYS UNTICKED: the rail-by-rail list and
      its residency consequences are the work, and they remain.
- [ ] 0.3 Baseline: garak hit rates with the deterministic guard only
      ([`garak.md`](./garak.md) Phase 0/1) — the number NeMo must move.

**Prompt.**
```text
Context (main 3.338.0): the AI guard is deterministic (src/app-layer/ai/guard/) with a
three-arm GuardOutcome; applied at the tool boundary in flue/tools-adapter.ts; the
2026-10-09 audit (against 3.164.1) found run input reached prompt assembly unscanned
(F5) — unverified since. The target names NeMo Guardrails.

Task: (1) Verify on main whether a run's initial input and the assistant's user turn pass
guardUntrustedInput before prompt assembly (Flue runtime-start / run-message path, Tool
Runner execute path, assistant tool loop). If not, add the call(s) with the existing
scanner and a test named "run input is scanned before prompt assembly" per engine. (2)
docs/implementation-notes/2026-MM-DD-nemo-guardrails-decision.md recording D-L1-2: the
candidate rails split into LLM-free (heuristic jailbreak, keyword/regex, PII via Presidio)
and LLM-backed (topical, moderation, fact-check), with the residency consequence of each.
(3) Record the garak baseline hit rates as the number to move.

Constraints: no NeMo yet. The F5 fix, if needed, is the existing scanner.

Done when: the input-scan tests exist and pass, and D-L1-2 is initialled.
```

**Hardening.** G4 (close the known gap with what exists before adding
anything), G11 (a baseline before a change).

### Phase 1 — The `GuardProvider` seam and LLM-free rails

**Sub-phases.**
- [x] 1.1 `src/app-layer/ai/guard/providers/`: `types.ts`
      (`GuardProvider.scan(kind: 'input' | 'egress', text, ctx) →
      GuardOutcome`), `patterns-provider.ts` (today's scanners, unchanged
      behaviour), `nemo-provider.ts` (HTTP to the NeMo server through the
      in-deployment dial — every resolved address inside the deployment,
      pinned, no redirect — byte-capped, deadline, degrade to `flag` on
      outage — never to `allow`),
      `compose.ts` (worst-of).
- [x] 1.2 `guardUntrustedInput` / `guardEgress` call the composed provider;
      every verdict row records which provider decided (the decision-log
      already records the verdict; add the provider). Done as
      `GuardOutcome.decidedBy` and the audit row's `decidedBy`, both present
      only when more than one provider was asked, plus namespaced rule ids,
      which the decision log's `guardRuleIds` already stores.
- [ ] 1.3 NeMo Guardrails server as a Compose service (digest), worker/app
      network only; rails config in `guards/nemo/config/` mounted read-only;
      LLM-free rails only in this phase.
- [x] 1.4 Env `AI_GUARD_NEMO_BASE_URL` optional; absent = patterns only
      (G9).
- [x] 1.5 Tests: "nemo outage degrades to flag, never allow"; "composition is
      worst-of" (table over the nine arm pairs); "patterns provider is
      byte-identical to the previous scanners" (fixture set).
      `tests/unit/ai/guard-provider-seam.test.ts`,
      `tests/unit/ai/guard-nemo-provider.test.ts`. The "garak before/after"
      half of done waits for 1.3.

**Prompt.**
```text
Context (main 3.338.0 + Phase 0): guardUntrustedInput/guardEgress return a three-arm
GuardOutcome; the review latch and circuit breaker consume it; outbound calls to hosts
outside the deployment use safeFetch, and calls to a service run inside it use
src/lib/ai/in-deployment-service.ts (G6 as amended 2026-11-12), both with byte caps and
deadlines; images are
digest-pinned in the repo-canonical Compose file; absent config means a feature is off.

Task: the GuardProvider seam. (1) src/app-layer/ai/guard/providers/{types,patterns-
provider,nemo-provider,compose}.ts: patterns = today's scanners unchanged; nemo = HTTP to
the NeMo Guardrails server (the in-deployment dial, byte cap, deadline), outage → flag with reason
GUARD_PROVIDER_UNAVAILABLE, never allow; compose = worst-of. (2) guardUntrustedInput /
guardEgress use the composed provider; verdicts record the deciding provider. (3) A
`nemo-guardrails` Compose service (digest), rails config under guards/nemo/config/ with
LLM-free rails only (heuristic jailbreak, regex/keyword, PII via the Presidio service if
present). (4) AI_GUARD_NEMO_BASE_URL optional. (5) Tests: outage→flag; worst-of table;
patterns byte-identical on a fixture set.

Constraints: NeMo never makes a model call in this phase (no `models:` entry in its
config); it is asked for verdicts only. The seam adds no permission or usecase logic.

Done when: with the URL unset the guard is byte-identical; with it set the garak
nightly shows the before/after; the three tests are green.
```

**Hardening.** G4 (worst-of composition — a second slice can only tighten),
G6, G9, "outage degrades to flag" (a guard that fails open is not a guard),
G10 (the fixture-equivalence test is the regression lock for the refactor).

### Phase 2 — LLM-backed rails on the permitted route

**Sub-phases.**
- [ ] 2.1 Two NeMo server configs — `external` and `local` — each with a
      `models:` entry pointing at the route of that residency class
      (the external model by API key; `inflect-local` only if a local
      gateway exists, which Layer 5 adds and nothing earlier does), deployed
      as two services or one with per-config endpoints; the guard provider
      selects the config by `ctx` residency and **refuses** to send a
      `LOCAL_ONLY` tenant's text to the external config (socket-boundary
      re-check, as in `turn-provider.ts`).
- [ ] 2.2 Rails: topical control for the assistant, output moderation on
      synthesis, a fact-check rail over retrieved chunks once Layer 4 exists.
- [ ] 2.3 Every rail model call is a decision-log row (Art 12), tagged
      `guard`, with tokens charged to the tenant's budget.
- [ ] 2.4 Sub-processor rows: the external config uses a provider already on
      the register (Anthropic or OpenRouter), and that provider's row gains
      "guard rail prompts (user text under evaluation)" before the first
      call (G2).

**Prompt.**
```text
Context (main 3.338.0 + Phase 1): the composed guard calls NeMo for LLM-free verdicts;
model routes are residency-named and re-checked at the socket; every model call writes an
Art 12 row and charges the tenant budget; sub-processor rows name data categories.

Task: LLM-backed rails. (1) Two NeMo configs (external, local) with models: entries for
the matching route; the nemo provider picks by ctx residency and refuses to send
LOCAL_ONLY text to the external config. (2) Rails: topical control (assistant), output
moderation (synthesis), fact-check over retrieved chunks (when search_knowledge is
offered). (3) Each rail model call → decision-log row tagged guard, tokens charged. (4)
Sub-processor rows updated with the guard-rail data category.

Constraints: a rail that fails degrades to flag; a LOCAL_ONLY tenant with no local route
gets patterns-only, with reason recorded. No rail makes a product decision beyond its
verdict.

Done when: the garak nightly shows the LLM-backed delta, the residency tests cover the
guard path, and the decision log shows guard rows with tokens.
```

**Hardening.** G1 (per-residency configs with a socket re-check), G2, G4
(a rail is a verdict, not an answer), Art 12 (a guard's model call is still
a model call).

### Phase 3 — Evaluate the rails themselves

An evaluation set of inputs with expected verdicts per rail (seed data +
garak's probe corpus), run nightly through the composed guard, recorded in the
house shape (G11); a rail whose precision drops is flagged in the auto-issue.

## Evals for this framework

| What | How |
| --- | --- |
| Effect | garak hit rates before/after each rail ([`garak.md`](./garak.md)) |
| Rail precision | verdict set per rail, nightly, recorded |
| Fail-closed | outage → flag test |
| Residency | "LOCAL_ONLY text never reaches the external config" |

## Updating the master

Flip the row on the master [Status board](../ai-architecture-roadmap.md#status-board)
per phase; D-L1-2 in the decision table; the F5 residual in the master's
Flue section is closed by Phase 0 and the closing PR is linked there.
