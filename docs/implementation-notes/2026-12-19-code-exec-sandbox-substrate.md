# 2026-12-19 — Agent code execution, Step 1: the sandbox substrate

**Commit:** see the pull request that adds this note (PR 1a of Step 1; the
digest pin follows in PR 1b).

## Design

Step 1 of `docs/agent-code-execution-design.md` builds what the later steps
stand on, and nothing an agent can reach: no `run_code` tool, no grant, no
switch, no change to `KILL_DELETES_SANDBOXES_ACTIVE`.

```
SandboxTransport.execSandbox
  + stdin               bytes on ExecSandboxRequest.stdin, ≤ 3 MiB, refused before sending
  + executionTimeoutMs  ExecSandboxRequest.execution_timeout (Duration), ≤ 15 min
  + outputLimitBytes    each stream cut AS IT ARRIVES, drained to the exit event,
                        and the result says so (stdoutTruncated / stderrTruncated)

code-policy.ts          zero network rules (an empty-tuple TYPE), Landlock hard,
                        read-only root, /work writable, uid 10001
code-prover-policy.ts   the prover form: network_policies {}, no egress path
code-staging.ts         stdin tar in (program.py + in/<name>.json), base64 tar out,
                        every cap checked before the bytes it limits
code-runner-image.ts    the pin — deliberately null, unusable by type

deploy/code-runner/     Dockerfile, requirements.txt (hashed), code-runner (the
                        fixed entrypoint: run | collect), smoke.sh
.github/workflows/code-runner-image.yml   build → smoke → Trivy → push, main only
```

A code call is two execs against one sandbox: `code-runner run` reads the
staging tar from stdin, unpacks it under `/work` and `execve`s the program, so
the exec's exit code is the program's; `code-runner collect` writes a tar of
`/work/out` to stdout as base64.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/openshell/transport.ts` | `SandboxExecInput` with the three optional fields, `assertExecInputBounds`, two required truncation flags on the result |
| `src/lib/agentic/openshell/grpc-transport.ts` | Sends `stdin` / `execution_timeout` only when asked; `boundedText` cuts each stream by bytes before decoding |
| `src/lib/agentic/openshell/code-policy.ts` | The code policy, its wire translation, and what "zero rules is zero egress" was verified against |
| `src/lib/agentic/openshell/code-prover-policy.ts` | The `openshell-prover` form |
| `src/lib/agentic/openshell/code-staging.ts` | Limits, staging tar builder, read-back parser |
| `src/lib/agentic/openshell/code-runner-image.ts` | The image repository and the (null) pin |
| `deploy/code-runner/*` | The image, its entrypoint, its smoke test |
| `.github/workflows/code-runner-image.yml` | The publish workflow |
| `.github/workflows/ci.yml` (`Code runner image`) | The per-PR build, smoke test and Trivy gate, behind a `code_runner_image` path filter, as `Collector image` is |
| `tests/unit/agentic/openshell-exec-stdin-and-bounds.test.ts` | The new exec fields on the wire, their absence for the collector, the cut |
| `tests/unit/agentic/code-sandbox-has-no-egress.test.ts` | The policy in all three forms, through the vendored proto |
| `tests/unit/agentic/code-staging-bounds.test.ts` | Staging refusals and read-back caps |
| `tests/guards/code-runner-image.test.ts` | The image, entrypoint, smoke test, workflow and pin agree with the TS side |

## Decisions

- **The output cap lives in the transport, not only in the parser.** The
  transport accumulated stdout into one string, so a program printing without
  end would have been held whole before any parser could measure it. The new
  `outputLimitBytes` cuts each stream as chunks arrive and DRAINS the rest
  rather than cancelling, because the exit event comes last: cancelling would
  turn every loud program into a `SandboxExecIncompleteError` and lose an exit
  code the run did produce. Absent, nothing changes for the collector.
- **The truncation flags are required, not optional.** An absent flag would
  read as "not cut". Every fake transport was updated to say `false`.
- **The read-back tar travels as base64.** The transport decodes stdout as
  UTF-8 text, and raw tar bytes do not survive that. Base64 costs a third more
  bytes and needs no binary mode in the transport.
- **The stdin bound is 3 MiB, and it is not measured.** The gateway is a tonic
  server whose default request limit is 4 MiB, and stdin travels inline in
  `ExecSandboxRequest`. One input is capped at 1 MiB (the design names no
  figure); the staging total is checked separately, so ten inputs cannot
  multiply past the transport.
- **An oversized output file is omitted, never cut.** A PNG or a workbook cut
  at a byte budget is a corrupt file. The image leaves it out and appends an
  empty `.code-runner-truncated` member; the parser independently skips any
  member whose declared size does not fit what is left, and flags it.
- **The parser does not trust the image.** The image is ours, `/work/out` is
  the program's. Every cap is enforced on both sides, and a guard holds the
  two sides' constants equal.
- **The entrypoint runs `python3 -I`, and runs the program with `-I -B`.** A
  program can leave files in `/work`; isolated mode keeps the next call's
  entrypoint and program from importing them, and `-B` writes no bytecode
  into a read-only image.
- **The entrypoint sets the program's environment itself.** A sandbox does not
  inherit the image's `ENV` (#6275), so `MPLCONFIGDIR`, `HOME` and the rest are
  set by the one component certain to run.
- **The uid is 10001, not the collector's 65532.** The workloads share a
  gateway; nothing is gained by one's identity reading as the other's.
- **The smoke test passes `--ipc none`.** Docker mounts a writable tmpfs at
  `/dev/shm` by default; a sandbox's read-only root does not have one, so
  without the flag a write check would pass here for a reason production
  does not share.
- **"Cannot open a socket" is proved as "cannot connect out".** Under
  `--network none` a program may still create a socket descriptor; what it
  cannot do is connect to any address or resolve any name. The smoke test
  asserts the latter, with negative controls: the same checks under
  `--network bridge` and without `--read-only` fail, as they should.
- **Actions are pinned by version tag, not by SHA.** The task asked for SHA
  pins "as the existing workflows do"; no workflow in this repository pins
  by SHA (all use `@vN`), so this one follows the repository's actual
  convention rather than starting a second one in a single file.
- **A per-PR job, not only the publish.** Without `Code runner image` in
  ci.yml the smoke test would first run after merge, on the dispatch. Not
  required (it is behind a path filter, as every image job is), and skipped in
  the merge queue with the other image jobs.
- **Found by running the image:** `collect` crashed on a directory in
  `/work/out` (`os.fdopen` on a directory fd raises). It now `fstat`s the raw
  fd first, and the smoke test leaves a directory there.

## What is not yet shown

- The live gateway's refusal of an outbound connection from a code sandbox.
  `code-policy.ts` records why zero rules means zero egress (measurements on
  0.1.10 in `deploy/openshell/README.md`, the proto, the vendored OpenShell
  skills); a probe from inside a real code sandbox is owed before Step 6.
- What the gateway reports when `execution_timeout` fires (an exit event or a
  status). Unmeasured; callers keep their own abort signal as the second bound.
- `openshell-prover` has not been run against the code policy; the test holds
  the translated form's lack of any egress path.
