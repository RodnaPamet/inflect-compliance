# OpenShell gRPC contract, vendored at `v0.1.10`

The gateway's own protocol definition, vendored because this product needs a
gRPC client to talk to it (#4561) and a client built against a reading of the
contract is a client that can disagree with the gateway silently.

| | |
| --- | --- |
| Source | `ai-openshell/openshell`, path `proto/` |
| Tag | `v0.1.10` |
| Tag object sha | `152c59d3178039e3fbb4a5595f9fff7216a6be92` (a commit, not an annotated tag) |
| Commit date | 2026-11-24T01:16:15Z |
| Retrieved | 2026-12-06 |
| Licence | Apache License 2.0 — read **at this tag** (blob `f13d24c3fa482d61605d600e5ac1248799bd4107`, 11,431 B), and byte-identical to the copy already vendored at `.claude/skills/LICENSE-Apache-2.0.txt` (`sha256:d07c0367…`), so there is one licence copy rather than two that can drift |

## THE PROJECT CHANGED ORGS, AND THE OLD PATH STILL RESOLVES

`v0.1.6` was vendored from `NVIDIA/OpenShell`. That path now **redirects** to
`ai-openshell/openshell`, which is why the Source row above names the new one.
The redirect means a `gh api` against either spelling answers, so a reader
checking these shas with the old URL will still get a match — and will not
notice the move. The new path is recorded here so the next re-vendor starts from
the project's actual home. Upstream completed the same move for its SDKs across
0.1.8 and 0.1.9.

## Blob shas — checkable without trusting this note

| Blob sha | Bytes | File | Package |
| --- | --- | --- | --- |
| `c01e88daf30ee9a569d99d3e61113f47c1bcc762` | 175,955 | `openshell.proto` | `openshell.v1` |
| `491cc73f12de8533094d526b7ac3bdf69e4f3d88` | 26,999 | `sandbox.proto` | `openshell.sandbox.v1` |
| `7506360d672eb82853afce24ec62223414fbcc4a` | 4,892 | `datamodel.proto` | `openshell.datamodel.v1` |
| `a6289694c54cb32dcafc41eaa05c646a7c63e0d2` | 1,627 | `options.proto` | `openshell.options.v1` |

These are **git blob** shas, not content hashes, and that is deliberate: the
same value is printable from both sides without any tooling of ours.

```bash
git hash-object vendor/openshell-proto/v0.1.10/openshell.proto
gh api "repos/ai-openshell/openshell/contents/proto/openshell.proto?ref=152c59d3178039e3fbb4a5595f9fff7216a6be92" --jq .sha
```

All four matched when this was vendored, which is what makes "unmodified" a
verified claim rather than an assurance.

`datamodel.proto` carries the **same blob sha as at v0.1.6** — byte-identical
across four releases. That is a useful control: a re-vendor where every sha
changed would suggest a tooling difference rather than an upstream one.

## What changed from v0.1.6, measured

```
rpcs in service OpenShell      86  ->  94      (+8)
rpc lines in openshell.proto   86  ->  97
services declared in the file   1  ->   3
removed                         0
```

**Two numbers, and the difference matters.** The client-facing service
`openshell.v1.OpenShell` goes 86 to 94. The file's total rpc count goes 86 to
97 because v0.1.10 declares **two new services** beside it — `ServiceDiscovery`
and `SandboxUpdates` — which carry the other three. Counting `rpc` lines in the
file and calling the result the service's method count overstates it by three;
the figure the client cares about, and the one
`openshell-proto-matches-its-provenance` asserts, is the service-scoped 94.

The two new services correspond to the opt-in flags v0.1.10 added
(`--enable-gateway-service-routing`, `--enable-sandbox-updates`), and this
deployment enables neither.

Purely additive: **nothing removed**. The eight additions to `OpenShell` are
secrets management (`CreateSecret`, `GetSecret`, `ListSecrets`, `UpdateSecret`,
`DeleteSecret`, `RevealSecret`), `GetSandboxProviderAccessToken` and
`InlineProviderRefreshSecrets`. None is on the path the transport calls, which
is why this bump is a gateway-side change and a re-vendor rather than a client
rewrite.

## Pinned by the commit the DEPLOYED gateway runs

`deploy/openshell/gateway.toml` pins the images by digest and the guard in
`sandbox-runtime-channels-match-the-runtime` holds every recorded fact to this
release. A contract read from `main` would answer about main — and upstream has
already demonstrated that it re-pushes release tags (`:0.1.5` resolved to
different image content within 72 hours, recorded in the deploy README), so
"the current contract" is not a stable thing to build against.

## Vendored WHOLE, not trimmed to the methods we call

The transport calls six of the service's **94** rpcs. The files are vendored
entire anyway: a trimmed file is our editorial selection, and a reviewer can no
longer check it against upstream by its sha. It also keeps the next method one
import away rather than one re-vendoring away.

## The closure is these four files and the google well-known types

```
openshell.proto  -> datamodel.proto, options.proto, sandbox.proto,
                    google/protobuf/{duration,struct,timestamp}.proto
sandbox.proto    -> datamodel.proto, google/protobuf/{struct,duration}.proto
datamodel.proto  -> options.proto, google/protobuf/timestamp.proto
options.proto    -> google/protobuf/descriptor.proto
```
