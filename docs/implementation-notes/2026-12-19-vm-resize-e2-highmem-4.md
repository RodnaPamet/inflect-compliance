# 2026-12-19 — The production VM resized to e2-highmem-4 (capacity budget C2)

## Design

The owner decided on 2026-12-19 to resize the production VM, because the 16 GB
host left no room for the Layer 1 guard services (Presidio, NeMo Guardrails).
The VM keeps its image and disk; only the machine type changed:

| | Before | After |
| --- | --- | --- |
| Machine type | `e2-highmem-2` | `e2-highmem-4` |
| vCPU / memory | 2 / 16 GB | 4 / 32 GB |
| Memory line (host minus 1.5 GB) | 14,848 MiB | 31,232 MiB |

Done the same night, after the parser window (00:15-01:45 UTC) closed. The stop
began at 02:13:46 UTC and the start finished at 02:14:59 UTC. Every always-on
container came back by its `restart: unless-stopped` policy and reported
healthy, `/api/readyz` answered 200 on the VM, and the reserved external
address (`inflect-compliance-ip`) is unchanged.

## Cost

The owner's instruction was to commit only the additional 2 vCPU and 16 GB, at
no more than USD 35 a month. The rates were read from the Cloud Billing Catalog
(Compute Engine, EMEA, USD):

| SKU | Rate |
| --- | --- |
| Commitment v1: E2 Cpu in EMEA for 3 Year | $0.010797016 per vCPU-hour |
| Commitment v1: E2 Ram in EMEA for 3 Year | $0.00144724 per GiB-hour |

For 2 vCPU and 16 GiB that is $0.04475 an hour: about $32.67 in a 730-hour
month and $33.29 in a 31-day month, before VAT.

The commitment is `inflect-compliance-e2-3yr-add`: GENERAL_PURPOSE_E2,
europe-west1, 36 months, `vcpu=2, memory=16384`, no auto-renew, 2026-12-19 to
2029-12-19. It was bought only after the resized VM was healthy. The existing
`agrent-inflect-e2-3yr` (4 vCPU / 32 GB, to 2029-09-21) is unchanged. Together
the two commitments cover `agrent` and `inflect-compliance` exactly, as one
covered both before.

## Files

| File | Role |
| --- | --- |
| `tests/guards/deploy-compose-canonical.test.ts` | the memory budget (31,232 MiB) and the host's vCPU count (4) |
| `docs/sizing.md` | the machine type |
| `docs/ai-architecture-roadmap.md` | the host, the line, the capacity budget's status row (C2 met) |
| `deploy/openshell/README.md` | the project's two commitments |

## Decisions

- **The new commitment is a separate one, not a change to the old one.** The
  old commitment cannot be resized. The new one ends three months after it,
  in December 2029.
- **Commitment last.** A commitment cannot be cancelled, so it was bought only
  once the resize had worked. A new commitment starts at midnight Pacific
  time, so the extra capacity billed on demand for about six hours (about
  $0.60).
- **No container limit is raised here.** A larger machine gives no container
  more memory by itself: each one keeps its `mem_limit`. The services that use
  the room (Presidio, NeMo Guardrails) add their own lines in their own pull
  requests, under the new line.
- **The figures measured against the 16 GB host keep their numbers.** Each one
  still says what it measured then; the host paragraph says which host.
