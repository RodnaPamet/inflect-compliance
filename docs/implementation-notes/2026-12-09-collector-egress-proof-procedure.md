# 2026-12-09 — the ready-to-run procedure for the collector's egress proof

**Commit:** `(this PR)` docs(openshell): a ready-to-run procedure for the collector egress proof

Refs #6157, #6151, #5331.

## Design

#6157's last box is *"only then is the 135-endpoint allowlist meaningful end to
end"*. Three of its four boxes closed offline (#6175 translated the policy into
the proto's shape, a round-trip test holds it against the vendored proto, #6193
named the measured dialer), and the fourth cannot: it is a measurement against
a running gateway, which needs a sitting.

The owner's instruction was to make that sitting short — the same move a peer
made for 0.1b, where writing the procedure out in advance turned a three-day
question into one window. So this ships the procedure, not the measurement.

The design is in `deploy/openshell/README.md` → *"Proving the collector's egress
allowlist"* and is not repeated here. What is here is why it took the shape it
did.

## Files

| File | Role |
|---|---|
| `scripts/openshell-egress-proof.ts` | emits the three policy variants, in both vocabularies, from the product's own composition |
| `tests/guards/collector-egress-proof.test.ts` | holds the control variant equal to what `transportFromEnv` sends, and each variant to exactly one changed term |
| `deploy/openshell/README.md` | the procedure, the discriminator fixed in advance, the three traps |
| `package.json` | `npm run openshell:egress-proof` |

## Decisions

- **It drives nothing, deliberately.** Adding `--run` to build the transport
  from `SANDBOX_RUNTIME_*` and create the sandbox was the obvious next step and
  is the one thing that could waste the window it exists to save: a gRPC driver
  written with no gateway to exercise it against is unexercised code on the
  critical path of a scarce resource. Everything shipped is exercisable offline
  and in CI; the sitting drives the gateway with its own CLI or the product's
  collector path, both of which already work.

- **The control variant is asserted EQUAL to what the product sends**, rather
  than being a careful copy of it. A procedure that drifts from the product
  spends the window proving something about a policy nobody ships, and prose
  cannot notice that it has drifted. The guard compares
  `egressProofPolicies(id).control` with
  `toGatewayPolicy(collectorSandboxPolicy(id))` for every provider.

- **Each negative control differs by exactly ONE term, held by a test.** This is
  the lesson #6151 paid for: the three policies that issue was filed with
  differed in `enforcement` while *also* all lacking `binaries`, so every one
  denied uniformly and the variable under test was not the variable that decided
  the outcome. A variant differing in two places cannot attribute what it
  observes.

- **Both vocabularies are emitted, and neither is called the policy.** The
  product sends the proto's field names over gRPC (`filesystem`,
  `NETWORK_ENFORCEMENT_MODE_ENFORCE`); a person authoring YAML for the CLI
  writes different ones for the same policy (`filesystem_policy`, `enforce`).
  Pasting one into the other surface drops what it does not recognise, silently
  — which is precisely how #6157 happened. The guard holds the two to the same
  endpoint and binary sets.

- **No `sandbox create` invocation is written out.** No sitting has recorded its
  flags in this repository, and I will not guess a flag in a document whose
  whole purpose is that it can be followed without thinking. The README names
  what the run must CARRY — the variant's policy, the collector image by digest,
  and a benchmark *run* rather than `benchmark list` — and points at
  `--help` for the spelling.

- **The probe's credentials are invalid on purpose, and generated at the
  sitting.** The dial happens before the service refuses them, so an
  `InvalidClientTokenId` answer means the connection was ALLOWED — which removes
  the AWS-principal blocker (#5542) from this proof entirely. They are not
  committed: `deploy/collector/smoke.sh` already paid for that, where AWS's own
  documentation values tripped `no-secrets`.

- **The discriminator is the gateway log, never the query's exit status.** With
  invalid credentials the query fails identically in all three runs. This is the
  same shape as the 405 that nearly inverted 0.1b: two different mechanisms both
  rendering as a failure, separated only by the supervisor's own line.

## The change class was self-assessed wrong, and the gate caught it

The first PR body said **STANDARD**, reasoning that nothing here is deployed or
read at runtime. `Change class` failed it: `deploy/` is in `SIGNIFICANT_PATHS`
(#5245 — the approval matrix gives `infra/` and `deploy/` a second approver),
and this PR edits `deploy/openshell/README.md`.

**The rule is path-based deliberately, and that is the point.** "It is only
prose in a deploy directory" is precisely the judgement a author is worst placed
to make about their own diff, which is why the classifier does not ask for one.
The analysis the class requires was already in the body; what was wrong was the
label on it, and the fix was to write the real class and answer the policy's own
rollback question (there is no migration, so reverting the app image strands
nothing).

Two mechanical notes for next time, both costing a cycle here:

- the required heading is **`Rollback plan`**, not `Rollback` — the check
  matches the heading text, and `## Rollback` does not satisfy it;
- `ci.yml`'s `pull_request` trigger declares no `types:`, so it defaults to
  `opened, synchronize, reopened` — **editing a PR body does not re-run the
  check**, and `gh run rerun` replays the original event payload with the OLD
  body. A push is what makes the gate re-read it.
