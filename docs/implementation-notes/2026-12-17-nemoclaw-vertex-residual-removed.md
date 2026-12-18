# 2026-12-17 — NemoClaw 1.2: the Vertex AI residual is removed, not L7-ruled

## Design

The GCP collector policy carried `aiplatform.googleapis.com` as the "L7
residual". The reasoning was that the steampipe GCP plugin audits Vertex AI
configuration, and the same origin serves `:predict` / `:generateContent`.
D-L1-12 asked for a `protocol: rest` rule that admits the measured
configuration reads and refuses the inference verbs.

Measured at the versions `deploy/collector/Dockerfile` pins:

- **Mod v1.3.2** (`steampipe-mod-gcp-compliance`): no query, in any benchmark,
  `all_controls` included, reads a `gcp_vertex_ai_*` table. A collection
  therefore makes no Vertex AI request.
- **FDW v1.15.0** (`steampipe-plugin-gcp`): `gcp/service.go` builds every
  Vertex AI client with
  `option.WithEndpoint(location + "-aiplatform.googleapis.com:443")`, the
  gRPC clients from `cloud.google.com/go/aiplatform/apiv1`. The global host
  appears only inside resource identifiers (`akas`), never as a host the
  plugin dials.

So the entry admitted inference and nothing the collector uses, and the L7
rule would have admitted no path. The host is removed from
`collector-policy.ts` and `prover-boundary.yaml`. The owner amended D-L1-12
to this on 2026-12-17.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/openshell/collector-policy.ts` | host removed; the note now records the measurement |
| `deploy/openshell/prover-boundary.yaml` | same host removed from the prover's boundary |
| `tests/guards/flue-provider-is-never-set-per-run.test.ts` | no inference host admitted by any rule; regional Vertex hosts added to the probe set |
| `tests/guards/collector-image.test.ts` | pins the FDW and mod versions the measurement holds for |
| `docs/ai-architecture/nemoclaw.md`, `docs/ai-architecture-roadmap.md` | 1.2 done; D-L1-12 amended |

## Decisions

- **Remove, not an L7 rule with an empty allowlist.** The effect is the same,
  and removal needs no new rule shape in the policy, the prover or the drift
  check.
- **The measurement is about two versions, so the guard pins both.** A bump
  fails the test, and its message says how to re-measure. If a later mod does
  query Vertex AI, the collection fails closed (`ERROR`) until the policy
  admits the regional host it dials. That failure is visible, not silent.
- **The real-run proof stays with 1.4 / #6467.** Both the planted-`:predict`
  denial and a real GCP collection under the narrowed policy need the gateway
  to run real collections.
