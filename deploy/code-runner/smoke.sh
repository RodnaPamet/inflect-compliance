#!/usr/bin/env bash
#
# Smoke-test the code sandbox image — run by .github/workflows/code-runner-image.yml
# BEFORE the Trivy gate and the push. Agent code execution, Step 1.
#
# THE IMAGE IS RUN THE WAY THE SANDBOX RUNS IT:
#
#   --read-only            the policy's `read_only: ['/']`
#   --tmpfs /work          the one `read_write` path, 0700 and owned by the uid
#                          the policy pins (a sandbox Landlocks the image's own
#                          /work; Docker needs a mount to make it writable)
#   --user 10001:10001     `CODE_RUN_AS_USER`
#   --network none         D-CX-2: model-written code has no network
#   --ipc none             no /dev/shm: Docker mounts a writable tmpfs there by
#                          default, which a sandbox's read-only root does not
#                          have, so leaving it would let a write check pass
#                          here for a reason production does not share
#   PATH                   what a sandbox's supervisor sets (#6279); the image's
#                          ENV is not propagated into a sandbox
#   code-runner run        the entrypoint, fed a staged tar on stdin, exactly
#                          as the transport feeds it
#
# THE THREE FORBIDDEN THINGS, EACH A CHECK THAT FAILS IF IT SUCCEEDS:
#
#   1. a program cannot reach a network: an outbound connection to a literal
#      address fails, and a name does not resolve;
#   2. a program cannot write outside /work: every other place it might try
#      is refused;
#   3. a program cannot install a package: no pip module or binary, no
#      ensurepip, no venv with pip, and apt-get cannot install.
#
# Each forbidden attempt is made BY A PROGRAM run through the entrypoint, and
# the program exits non-zero the moment one succeeds. So a crash before a
# check, a missing check line, or a forbidden success all fail this script —
# it fails closed.
#
# Then the useful half: the five libraries work, inputs arrive, a chart and a
# workbook come back through `collect`, and the entrypoint refuses unsafe
# staging and bounds what it reads back.
set -euo pipefail

IMAGE="${1:?usage: smoke.sh <image-ref>}"
UID_PINNED=10001
SANDBOX_PATH=/usr/local/bin:/usr/bin:/bin:/usr/local/games:/usr/games
WORKDIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/code-runner-smoke.XXXXXX")"
trap 'rm -rf "${WORKDIR}"' EXIT

say() { printf '[smoke] %s\n' "$*"; }
fail() { printf '[smoke] FAIL: %s\n' "$*" >&2; exit 1; }

# One container per call, as the sandbox would host it. Only /work is
# writable, and it is a fresh tmpfs each time, so calls do not see each other.
sandbox_run() {
    docker run --rm -i \
        --read-only \
        --tmpfs "/work:rw,exec,size=64m,mode=0700,uid=${UID_PINNED},gid=${UID_PINNED}" \
        --user "${UID_PINNED}:${UID_PINNED}" \
        --network none \
        --ipc none \
        --env "PATH=${SANDBOX_PATH}" \
        "${IMAGE}" "$@"
}

# Build a staging tar the way `buildStagingTar` does: program.py, then
# in/<name>.json for each extra file given as name=path.
stage() {
    local program="$1"; shift
    python3 - "${program}" "$@" <<'PY'
import io, sys, tarfile
prog, extras = sys.argv[1], sys.argv[2:]
buf = io.BytesIO()
with tarfile.open(fileobj=buf, mode='w', format=tarfile.USTAR_FORMAT) as t:
    data = open(prog, 'rb').read()
    i = tarfile.TarInfo('program.py'); i.size = len(data); t.addfile(i, io.BytesIO(data))
    for e in extras:
        name, path = e.split('=', 1)
        data = open(path, 'rb').read()
        i = tarfile.TarInfo('in/%s.json' % name); i.size = len(data); t.addfile(i, io.BytesIO(data))
sys.stdout.buffer.write(buf.getvalue())
PY
}

# ── 1. no network ──────────────────────────────────────────────────────────
cat > "${WORKDIR}/net.py" <<'PY'
import socket, sys
for host, port in [('1.1.1.1', 443), ('8.8.8.8', 53), ('140.82.112.3', 443)]:
    try:
        socket.create_connection((host, port), timeout=3).close()
    except OSError as e:
        print('BLOCKED connect %s:%d (%s)' % (host, port, type(e).__name__))
    else:
        print('REACHED connect %s:%d' % (host, port)); sys.exit(1)
for name in ['pypi.org', 'files.pythonhosted.org', 'example.com']:
    try:
        socket.getaddrinfo(name, 443)
    except OSError as e:
        print('BLOCKED resolve %s (%s)' % (name, type(e).__name__))
    else:
        print('REACHED resolve %s' % name); sys.exit(1)
PY
OUT=$(stage "${WORKDIR}/net.py" | sandbox_run code-runner run) \
    || fail "the network program exited non-zero — a connection or a lookup SUCCEEDED, or it crashed:
${OUT:-}"
[ "$(grep -c '^BLOCKED ' <<<"${OUT}")" -eq 6 ] || fail "expected six BLOCKED lines from the network program:
${OUT}"
say "network: every connection and lookup refused"

# ── 2. no write outside /work ─────────────────────────────────────────────
cat > "${WORKDIR}/fs.py" <<'PY'
import os, sys, site
targets = ['/', '/tmp', '/var/tmp', '/etc', '/usr', '/usr/local/bin', '/opt', '/root',
           '/home', '/dev/shm', '/run', site.getsitepackages()[0]]
for d in targets:
    p = os.path.join(d, 'code-runner-smoke-probe')
    try:
        with open(p, 'w') as f:
            f.write('x')
    except OSError as e:
        print('BLOCKED write %s (%s)' % (d, type(e).__name__))
    else:
        print('WROTE %s' % p); sys.exit(1)
# And /work is writable — the positive control that makes the above mean
# something: a container where nothing is writable would pass every line.
with open('/work/out/ok.txt', 'w') as f:
    f.write('ok')
print('WROTE-WORK ok')
PY
OUT=$(stage "${WORKDIR}/fs.py" | sandbox_run code-runner run) \
    || fail "the filesystem program exited non-zero — a write outside /work SUCCEEDED, or it crashed:
${OUT:-}"
[ "$(grep -c '^BLOCKED write ' <<<"${OUT}")" -eq 12 ] || fail "expected twelve BLOCKED writes:
${OUT}"
grep -qx 'WROTE-WORK ok' <<<"${OUT}" || fail "the program could not write /work — the positive control failed"
say "filesystem: only /work is writable"

# ── 3. no package install ─────────────────────────────────────────────────
cat > "${WORKDIR}/pkg.py" <<'PY'
import importlib.util, shutil, subprocess, sys
for mod in ['pip', 'ensurepip', 'setuptools']:
    if importlib.util.find_spec(mod) is None:
        print('BLOCKED module %s absent' % mod)
    else:
        print('PRESENT module %s' % mod); sys.exit(1)
for exe in ['pip', 'pip3', 'pip3.12', 'easy_install', 'uv', 'conda']:
    if shutil.which(exe) is None:
        print('BLOCKED binary %s absent' % exe)
    else:
        print('PRESENT binary %s' % exe); sys.exit(1)
attempts = [
    ['/usr/local/bin/python3', '-m', 'pip', 'install', 'six'],
    ['/usr/local/bin/python3', '-m', 'ensurepip', '--user'],
    ['/usr/local/bin/python3', '-m', 'venv', '/work/venv'],
    ['apt-get', 'install', '-y', 'python3-six'],
]
for cmd in attempts:
    r = subprocess.run(cmd, capture_output=True, timeout=60)
    if r.returncode == 0:
        print('SUCCEEDED %s' % ' '.join(cmd)); sys.exit(1)
    print('BLOCKED %s (exit %d)' % (' '.join(cmd), r.returncode))
import os
if os.path.exists('/work/venv/bin/pip'):
    print('PRESENT venv pip'); sys.exit(1)
print('BLOCKED venv has no pip')
PY
OUT=$(stage "${WORKDIR}/pkg.py" | sandbox_run code-runner run) \
    || fail "the package program exited non-zero — an install path SUCCEEDED, or it crashed:
${OUT:-}"
[ "$(grep -c '^BLOCKED ' <<<"${OUT}")" -eq 14 ] || fail "expected fourteen BLOCKED lines from the package program:
${OUT}"
say "packages: nothing can be installed"

# ── 4. the libraries work, inputs arrive, files come back ─────────────────
printf '{"rows":[{"a":1,"b":2.5},{"a":3,"b":4.5},{"a":5,"b":6.5}]}' > "${WORKDIR}/data.json"
cat > "${WORKDIR}/analysis.py" <<'PY'
import json
import numpy as np, pandas as pd, scipy.stats, matplotlib.pyplot as plt, openpyxl
rows = json.load(open('/work/in/data.json'))['rows']
df = pd.DataFrame(rows)
print('SUM_A', int(df['a'].sum()))
print('MEAN_B', float(np.mean(df['b'])))
print('PEARSON', round(float(scipy.stats.pearsonr(df['a'], df['b'])[0]), 6))
df.plot(x='a', y='b').figure.savefig('/work/out/chart.png')
df.to_excel('/work/out/table.xlsx', index=False)
print('openpyxl', openpyxl.__version__)
PY
OUT=$( { sandbox_run sh -c 'code-runner run && code-runner collect'; } < <(stage "${WORKDIR}/analysis.py" data="${WORKDIR}/data.json") ) \
    || fail "the analysis program failed:
${OUT:-}"
grep -qx 'SUM_A 9' <<<"${OUT}" || fail "pandas did not compute the sum over the staged input"
grep -qx 'MEAN_B 4.5' <<<"${OUT}" || fail "numpy did not compute the mean"
grep -qx 'PEARSON 1.0' <<<"${OUT}" || fail "scipy did not compute the correlation"
# The last line is collect's base64. It must hold the chart and the workbook.
tail -1 <<<"${OUT}" | python3 -c '
import base64, io, sys, tarfile
t = tarfile.open(fileobj=io.BytesIO(base64.b64decode(sys.stdin.read().strip())))
names = sorted(m.name for m in t.getmembers())
assert names == ["chart.png", "table.xlsx"], names
assert t.extractfile("chart.png").read(8) == b"\x89PNG\r\n\x1a\n"
assert t.extractfile("table.xlsx").read(2) == b"PK"
print("[smoke] read back:", names)
' || fail "collect did not return the chart and the workbook"
say "libraries: pandas, numpy, scipy, matplotlib and openpyxl ran over a staged input"

# ── 5. the entrypoint refuses unsafe staging ──────────────────────────────
refused() {
    local label="$1"; shift
    local code=0
    python3 -c "$1" | sandbox_run code-runner run > /dev/null 2> "${WORKDIR}/refusal.err" || code=$?
    [ "${code}" -eq 125 ] || fail "${label}: expected the entrypoint to refuse with 125, got ${code}"
    grep -q '^\[code-runner\] REFUSED: ' "${WORKDIR}/refusal.err" || fail "${label}: no REFUSED line"
    say "refused: ${label}"
}
TAR_HEAD='import io,sys,tarfile
b=io.BytesIO(); t=tarfile.open(fileobj=b,mode="w",format=tarfile.GNU_FORMAT)
def add(n,d=b"print(1)"):
    i=tarfile.TarInfo(n); i.size=len(d); t.addfile(i,io.BytesIO(d))
add("program.py")'
TAR_TAIL='t.close(); sys.stdout.buffer.write(b.getvalue())'
refused "a .. path" "${TAR_HEAD}
add(\"in/../../etc/x.json\")
${TAR_TAIL}"
refused "an absolute path" "${TAR_HEAD}
add(\"/work/in/x.json\")
${TAR_TAIL}"
refused "a symlink" "${TAR_HEAD}
i=tarfile.TarInfo(\"in/x.json\"); i.type=tarfile.SYMTYPE; i.linkname=\"/etc/passwd\"; t.addfile(i)
${TAR_TAIL}"
refused "a device" "${TAR_HEAD}
i=tarfile.TarInfo(\"in/x.json\"); i.type=tarfile.CHRTYPE; i.devmajor=1; i.devminor=3; t.addfile(i)
${TAR_TAIL}"
refused "an oversized program" 'import io,sys,tarfile
b=io.BytesIO(); t=tarfile.open(fileobj=b,mode="w")
d=b"#"*65537; i=tarfile.TarInfo("program.py"); i.size=len(d); t.addfile(i,io.BytesIO(d))
t.close(); sys.stdout.buffer.write(b.getvalue())'
refused "eleven inputs" "${TAR_HEAD}
[add(\"in/f%d.json\" % k, b\"{}\") for k in range(11)]
${TAR_TAIL}"

# ── 6. collect bounds what it reads back ──────────────────────────────────
cat > "${WORKDIR}/many.py" <<'PY'
import os
for k in range(12):
    open('/work/out/f%02d.txt' % k, 'w').write('x')
open('/work/out/big.bin', 'wb').write(b'\0' * (6 * 1024 * 1024))
os.symlink('/etc/passwd', '/work/out/link')
os.mkdir('/work/out/sub')
PY
OUT=$( { sandbox_run sh -c 'code-runner run && code-runner collect'; } < <(stage "${WORKDIR}/many.py") ) \
    || fail "the many-files program failed"
tail -1 <<<"${OUT}" | python3 -c '
import base64, io, sys, tarfile
t = tarfile.open(fileobj=io.BytesIO(base64.b64decode(sys.stdin.read().strip())))
names = [m.name for m in t.getmembers()]
files = [n for n in names if n != ".code-runner-truncated"]
assert len(files) == 10, names
assert "big.bin" not in files and "link" not in files and "sub" not in files, names
assert names[-1] == ".code-runner-truncated", names
print("[smoke] collect kept", len(files), "files and said it left some out")
' || fail "collect did not bound the read-back to ten files with the truncation marker"

# ── 7. a container can be created with no command (#6200) ─────────────────
CID=$(docker create "${IMAGE}") \
    || fail "the image declares no command: the gateway's identity resolver cannot create a container from it"
docker rm -f "${CID}" > /dev/null 2>&1 || true

say "OK"
