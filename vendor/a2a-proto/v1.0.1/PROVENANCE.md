# A2A gRPC contract, vendored at `v1.0.1`

The A2A protocol's normative proto, vendored because the `a2a-grpc` listener
(#6124) serves `lf.a2a.v1.A2AService` from it, plus the five `google.api`
files it imports, which `protobufjs` does not bundle.

| | |
| --- | --- |
| A2A source | `a2aproject/A2A`, path `specification/a2a.proto` |
| A2A tag | `v1.0.1`, tag object sha `3303592588e388e62e0f69f701af531d2f4e3991` |
| googleapis source | `googleapis/googleapis`, path `google/api/` |
| googleapis commit | `b7ee64375aa4341ae9906acad7f5e7b4a848d696` (`master` on 2026-12-06) |
| Retrieved | 2026-12-06 |
| Licence | Apache License 2.0, both — the copy at `.claude/skills/LICENSE-Apache-2.0.txt` |

## Blob shas — checkable without trusting this note

| Blob sha | Bytes | File |
| --- | --- | --- |
| `400cdbad934654e27d7abbae1e145923eb40ac52` | 35,844 | `a2a.proto` |
| `417edd8fa19db17edfdc1037b6d600ddb7ab3aaa` | 1,045 | `google/api/annotations.proto` |
| `332e0d086dc54b3d07df3fb1e4abb3e1ae961086` | 21,460 | `google/api/client.proto` |
| `51f4c7d447ca4ebe16b43b8a55f9ca2f2463b216` | 4,289 | `google/api/field_behavior.proto` |
| `bb3af8e56a05642801721ce3de67c8282cf26053` | 15,059 | `google/api/http.proto` |
| `0fff247bd8fa0961ceb5f6e70abaa4d7db066746` | 3,083 | `google/api/launch_stage.proto` |

These are **git blob** shas, printable from both sides:

```bash
git hash-object vendor/a2a-proto/v1.0.1/a2a.proto
gh api "repos/a2aproject/A2A/contents/specification/a2a.proto?ref=v1.0.1" --jq .sha
gh api "repos/googleapis/googleapis/contents/google/api/http.proto?ref=b7ee64375aa4341ae9906acad7f5e7b4a848d696" --jq .sha
```

`a2a.proto` is byte-identical to `tests/fixtures/a2a/a2a-v1.0.1.proto`, which
the conformance tests read; `tests/guardrails/a2a-proto-matches-its-provenance.test.ts`
holds both to the sha above and every file here to its row.

## Why googleapis at a commit and not the spec's own lock

The spec builds with `buf` and pins `buf.build/googleapis/googleapis` by a
registry commit (`004180b77378443887d3b55cabc00384` in `specification/buf.lock`
at the tag), which names no git commit. The five files are annotation and
option definitions that the service's wire format does not depend on: they
are imported for `google.api.http` (the REST mapping), `field_behavior` and
`method_signature`, none of which changes a message's bytes. So a recent
commit was taken and recorded, rather than an unrecorded one inferred.

## The closure

```
a2a.proto              -> google/api/{annotations,client,field_behavior}.proto,
                          google/protobuf/{empty,struct,timestamp}.proto
annotations.proto      -> google/api/http.proto, google/protobuf/descriptor.proto
client.proto           -> google/api/launch_stage.proto,
                          google/protobuf/{descriptor,duration}.proto
```

`protobufjs` bundles `google/protobuf/*`; `grpc-codec.ts` registers its bundled
`descriptor` by file name, which it ships as JSON but does not register.

## Refreshing at a later release

Change the directory name, re-fetch at the new tag, record the new shas above,
update the test fixture in the same change, and expect the guardrail to fail
until they agree.
