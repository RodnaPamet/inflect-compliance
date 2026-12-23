# 2026-12-22 — NemoClaw 1.3: the executables are in the containment proof

## Design

A collector's network rule has two halves: the hosts, and the executables that
may dial them. The gateway is sent both (`toGatewayPolicy`, #6157, #6193). The
containment proof was given only the hosts. `toProverPolicyV1` dropped the
executables and did not list them in `UNREPRESENTABLE_FIELDS`, so
`npm run openshell:prove` answered `within_boundary` for a policy without the
term that decides which process may reach a cloud.

The module is written so that this cannot happen: it asserts, at compile time,
that every field of `CollectorSandboxPolicy` is translated or named as lost.
The executables are not a field of that type. They live in
`COLLECTOR_EGRESS_BINARIES`, a leaf constant, so the assertion had nothing to
see.

Version 1 of the prover's policy does have a `binaries` list per rule, and the
prover decides on it. Measured with the checksum-verified
`openshell-prover 0.1.10` (archive sha256 `b69e5165…`), the boundary naming
`/usr/lib/postgresql/15/bin/postgres`:

| Candidate's executables | Verdict |
| --- | --- |
| the same path | `within_boundary` |
| `/usr/bin/curl` | `exceeds_boundary` |
| the same path and `/usr/bin/curl` | `exceeds_boundary` |
| the glob `/usr/**` | `exceeds_boundary` |
| none, or an empty list | `within_boundary`: such a rule admits nothing |
| a string instead of a list of paths | `invalid_input` |

A host outside the boundary is refused in every one of these cases, with or
without executables, on 0.1.6 and on 0.1.10. So the earlier runs did prove the
hosts. What they never looked at is who may dial them.

The translation now carries the list, `prover-boundary.yaml` names it, and the
run ends by checking the check: it plants a second executable, and separately
the Vertex AI host 1.2 removed, and fails unless both answer
`exceeds_boundary`.

Result of the run: AWS 135 endpoints, Azure 2, GCP 37, one executable each, all
`within_boundary`; both planted policies refused.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/openshell/prover-policy.ts` | carries the executables; writes no rule when none is named, as the wire does |
| `deploy/openshell/prover-boundary.yaml` | the boundary's rule names the executable |
| `scripts/openshell-prove.ts` | prints endpoints and executables; plants two policies that must be refused |
| `src/lib/agentic/openshell/gateway-policy.ts` | comment corrected: the prover does have `binaries` |
| `deploy/openshell/README.md` | the "unsatisfiable as written" checklist item is satisfied, and says how |

## Decisions

- **The wire is the reference.** The test compares the proven rule with the one
  `toGatewayPolicy` sends, for all three providers, rather than with a list of
  fields. A term added to the wire outside the policy type then fails it.
- **The boundary is exact, not generous.** The guard holds its executables equal
  to the composed list, in both directions, with no glob. CI cannot run the
  prover (the binary is an operator's download), so a boundary that had drifted
  would show only at the next manual run.

## What this does not prove

- **A named executable's children.** The supervisor admits a process whose
  ancestor is the named one, and the prover models the same. A program that
  Postgres itself starts therefore inherits its reach, still only to the listed
  hosts. The list keeps out a planted process beside Postgres, not one Postgres
  launches. The collector queries as the database's superuser, which could start
  one with `COPY … PROGRAM`; running the queries as an ordinary role would close
  that, and is not done here.
- **Enforcement.** Version 1 has no field for audit against enforce. The run
  names it as unseen every time.
- **The gateway.** The prover reasons about the policy we would send. Whether a
  live gateway refuses the planted process and the planted `:predict` call is
  Phase 1.4, which needs a cloud-posture connection per provider (#6467).
