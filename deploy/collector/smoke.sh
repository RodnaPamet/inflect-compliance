#!/usr/bin/env bash
#
# Smoke-test one collector image — run by the publish workflow BEFORE the Trivy
# gate and the push, and by ci.yml on any change under deploy/collector/.
#
# WHAT IT PROVES, AND WHY EACH PART IS HERE RATHER THAN TRUSTED
#
# The image is exercised the way the SANDBOX will run it, because every failure
# this file exists to catch was invisible under a plain `docker run`:
#
#   --read-only                 the policy makes the root filesystem read-only,
#                               so anything that writes outside the scratch path
#                               fails only under this flag
#   --tmpfs <scratch>           the ONE read-write path the policy names
#   --user <uid>                the UID the policy pins. `initdb` refuses a UID
#                               with no passwd entry, which the image bakes
#   no network                  a collection's egress is the sandbox policy's
#                               business; the setup must not need the internet,
#                               and `--network none` is how that is proved
#   NO CREDENTIALS              the stronger half of the same claim
#
# It asserts the four stages the wrapper reports, then that powerpipe reached
# the BAKED mod and answered over the FDW.
#
# IT PASSES NO CLOUD CREDENTIALS, DELIBERATELY. The first version set the AWS
# documentation's own example values, which was noise twice over: `--network
# none` means no credential could be used anyway, and a secret-SHAPED string in
# a tracked file is what `tests/guardrails/no-secrets.test.ts` exists to refuse
# — it failed on exactly that line. Removing them was the better fix than an
# allowlist pragma, because it turns a workaround into an assertion: MEASURED
# 2026-12-08 that with no credentials at all the setup still imports 589 foreign
# tables and lists 1,855 benchmarks. So every stage this test covers — initdb,
# postgres, the extension, the server, the foreign schema, the mod — is LOCAL,
# and the only thing that ever needs a cloud identity is a benchmark's own
# queries, which this test does not run.
set -euo pipefail

IMAGE="${1:?usage: smoke.sh <image-ref> [provider]}"
PROVIDER="${2:-aws}"
SCRATCH=/var/tmp/powerpipe
UID_PINNED=65532

# THE PATH A SANDBOX ACTUALLY GIVES THE PROCESS — #6279, measured 2026-12-10 by
# exec'ing `/usr/bin/env` inside a real one.
#
# `docker run` propagates the image's `ENV PATH`, which carries
# /usr/lib/postgresql/15/bin. A sandbox does not: the supervisor builds the
# environment itself and this is what it sets. So every check here inherited a
# PATH the sandbox does not have, and `initdb: command not found` was invisible
# locally while being fatal in production — the fourth defect of that shape
# after #6200, #6208 and #6275.
#
# Used on the full-setup run below rather than as an extra check, so the one
# check that exercises initdb/pg_ctl/postgres exercises them the way a sandbox
# will. The wrapper prepends the Postgres bin itself, so this must still pass.
SANDBOX_PATH=/usr/local/bin:/usr/bin:/bin:/usr/local/games:/usr/games

# The benchmark this product actually runs for the provider, so the test proves
# the image can serve the real request rather than merely loading A mod. These
# are the ids `providerOfBenchmark` parses and the repository's tests use.
case "${PROVIDER}" in
    aws)   BENCHMARK_EXPECTED=aws_compliance.benchmark.soc_2 ;;
    gcp)   BENCHMARK_EXPECTED=gcp_compliance.benchmark.cis_v300 ;;
    azure) BENCHMARK_EXPECTED=azure_compliance.benchmark.cis_v300 ;;
    *)     BENCHMARK_EXPECTED= ;;
esac

say() { printf '[smoke] %s\n' "$*"; }
fail() { printf '[smoke] FAIL: %s\n' "$*" >&2; exit 1; }

say "image ${IMAGE} (provider ${PROVIDER})"

# `--network none`: the setup path must not need the internet. The mod is baked
# and the database is local, so the only thing that ever needs egress is a
# benchmark's own queries — which this test does not run.
# THE TMPFS CARRIES mode/uid/gid, because Docker's defaults are not the shape a
# sandbox provides — #6208, measured 2026-12-09.
#
# Docker copies the MOUNT POINT's mode onto the tmpfs and leaves the owner as
# root. With no directory in the image, Docker created the mount point itself
# and the tmpfs came out `1777 root:root` — writable by any UID, so this check
# passed for a reason the sandbox does not share. With the directory now in the
# image at `0700` owned by the collector, the same default produced
# `700 root:root` and the wrapper could not write it:
#
#     mkdir: cannot create directory '/var/tmp/powerpipe': Permission denied
#     [collector] FATAL (setup): cannot write /var/tmp/powerpipe
#
# So the tmpfs is given the shape the real sandbox has — 0700 owned by the UID
# the policy pins — which is the thing worth simulating. A sandbox has no tmpfs
# here at all: the gateway Landlocks the image's own directory.
OUT=$(docker run --rm \
    --read-only \
    --tmpfs "${SCRATCH}:rw,exec,size=512m,mode=0700,uid=${UID_PINNED},gid=${UID_PINNED}" \
    --user "${UID_PINNED}:${UID_PINNED}" \
    --env "PATH=${SANDBOX_PATH}" \
    --network none \
    "${IMAGE}" powerpipe benchmark list --output json 2> "${RUNNER_TEMP:-/tmp}/smoke.err") \
    || fail "the image exited non-zero; stderr follows:$(printf '\n'; cat "${RUNNER_TEMP:-/tmp}/smoke.err")"

ERR=$(cat "${RUNNER_TEMP:-/tmp}/smoke.err")

# The wrapper's own stages, in order. Each is a sentence it prints, and a
# missing one means the stage was skipped rather than that it passed.
for stage in "initdb into" "starting postgres" "creating the ${PROVIDER} foreign schema" "foreign tables available"; do
    grep -qF "${stage}" <<<"${ERR}" || fail "the wrapper never reported: ${stage}"
done

# A COUNT, not the word: "foreign tables available: 0" contains the sentence.
TABLES=$(sed -n 's/.*foreign tables available: \([0-9]\+\).*/\1/p' <<<"${ERR}" | head -1)
[ -n "${TABLES}" ] || fail "could not read the foreign-table count from the wrapper's output"
[ "${TABLES}" -gt 100 ] || fail "only ${TABLES} foreign tables were imported — the FDW or ltree is wrong"
say "foreign tables: ${TABLES}"

# STDOUT must be the JSON the collector parses, with nothing of the wrapper's
# in it. This is the assertion that catches a wrapper that logs to stdout.
# The key is `qualified_name`, not `name` — the first version of this check
# read `name`, got five empty strings and failed a working image. Written down
# because "the JSON has a name field" is the kind of assumption that makes a
# smoke test assert nothing.
python3 -c '
import json, sys
provider = sys.argv[1]
want = sys.argv[2] if len(sys.argv) > 2 else ""
d = json.load(sys.stdin)
if not isinstance(d, list) or not d:
    raise SystemExit("stdout was not a non-empty JSON array")
qn = {x.get("qualified_name", "") for x in d}
mods = {x.get("mod_name", "") for x in d}
if provider + "_compliance" not in mods:
    raise SystemExit("the %s_compliance mod is not loaded; mods: %s" % (provider, sorted(mods)))
if want and want not in qn:
    raise SystemExit("the benchmark the collector runs is missing: " + want)
print("[smoke] benchmarks on stdout: %d, mods: %s" % (len(qn), sorted(mods)))
' "${PROVIDER}" "${BENCHMARK_EXPECTED:-}" <<<"${OUT}" || fail "stdout was not the clean JSON the collector parses"

# The real binary is still reachable under its own name, as the wrapper's
# docblock promises.
docker run --rm --network none "${IMAGE}" /opt/powerpipe/bin/powerpipe --version > /dev/null \
    || fail "the real powerpipe binary is not runnable at /opt/powerpipe/bin/powerpipe"

# A CONTAINER CAN BE CREATED WITH NO COMMAND — #6200.
#
# Every check above hands the image an explicit command, which is why none of
# them could see that the image declared NONE of its own. With `ENTRYPOINT []`
# and no `CMD`, `docker create <image>` fails "no command specified", and the
# gateway's Docker driver hits exactly that when it creates its identity
# resolver container: every sandbox then failed `IdentityResolutionFailed` and
# the exec after it answered NOT_FOUND. Measured against the live 0.1.10
# gateway on 2026-12-09.
#
# So this check passes NO command, deliberately. It is the only one here that
# can fail for that reason, and the container is never started.
CID=$(docker create "${IMAGE}") \
    || fail "the image declares no command: a container cannot be created from it without one (#6200)"
docker rm -f "${CID}" > /dev/null 2>&1 || true

# THE SCRATCH DIRECTORY EXISTS AND IS WRITABLE BY THE UID THE POLICY PINS — #6208.
#
# Every other check here runs as ROOT on a WRITABLE root filesystem, where
# ${SCRATCH} is created on demand by whatever needs it. That is why none of them
# could see that the image shipped without it. In a sandbox the root filesystem
# is read-only and the policy's `read_write` grant is a Landlock rule over a
# PATH: it grants nothing when the path is absent, and the read-only parent means
# nothing inside the sandbox can create it. Measured 2026-12-09 in a real
# sandbox — the directory was absent, `test -w /var/tmp` PASSED, and
# `mkdir -p ${SCRATCH}` was denied.
#
# So this runs as ${UID_PINNED} and WRITES. `test -w` is what lied under the LSM,
# and it would lie here too the moment the directory's owner is wrong.
docker run --rm --network none --user "${UID_PINNED}" "${IMAGE}" \
    sh -c "test -d '${SCRATCH}' && touch '${SCRATCH}/.smoke' && rm -f '${SCRATCH}/.smoke'" \
    || fail "${SCRATCH} is missing, or not writable by uid ${UID_PINNED} — the sandbox's one writable path (#6208)"

say "OK"
