# The code sandbox's image — agent code execution, Step 1
# (docs/agent-code-execution-design.md, decisions D-CX-2 and D-CX-3).
#
# An agent's Python program runs in an OpenShell sandbox booted from this
# image, with NO network (D-CX-2). So everything the program can use is here,
# fixed at build time, and nothing can be added at run time:
#
#   - Python 3.12 and five analysis libraries with their dependency closure,
#     every artefact checked against a sha256 in requirements.txt;
#   - NO package manager: pip, setuptools, wheel and ensurepip are removed
#     after the install, and the smoke test proves `pip install` and
#     `ensurepip` fail;
#   - one fixed entrypoint, /usr/local/bin/code-runner, which stages the
#     program and its inputs from stdin and reads /work/out back, every size
#     capped before it is read;
#   - one writable directory, /work, owned by the uid the policy pins.
#
# The shape is deploy/collector/Dockerfile's, and so are the lessons that cost
# that image a sandbox each (#6200, #6208, #6275): a declared CMD, the
# writable path created in the image, and nothing depending on ENV arriving.
#
# `tests/guards/code-runner-image.test.ts` holds this file, the entrypoint and
# the policy (`src/lib/agentic/openshell/code-policy.ts`) in agreement.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

# The uid the sandbox policy pins (`CODE_RUN_AS_USER`). Not the collector's.
ARG CODE_UID=10001

# `apt-get upgrade`, for the reason the collector and TEI images carry it: the
# base's Debian packages lag their fixes, and the Trivy gate blocks on exactly
# that class. Nothing is installed: the base already has what the libraries
# need, and every package added is surface a hostile program could use.
RUN set -eux; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get upgrade -y; \
    rm -rf /var/lib/apt/lists/*

# The libraries. `--require-hashes` fails the build on any artefact whose bytes
# differ from requirements.txt, and `--only-binary :all:` means no sdist is
# ever built, so no build backend runs code fetched at build time.
# `--no-deps` because the file IS the closure: a dependency missing from it
# fails the import check below rather than being fetched unpinned.
COPY requirements.txt /tmp/requirements.txt
RUN set -eux; \
    python3 -m pip install --no-cache-dir --no-compile --require-hashes \
        --only-binary ':all:' --no-deps -r /tmp/requirements.txt; \
    rm -f /tmp/requirements.txt; \
    python3 -c 'import pandas, numpy, scipy, matplotlib, openpyxl; print(pandas.__version__, numpy.__version__, scipy.__version__, matplotlib.__version__, openpyxl.__version__)'

# Compile the libraries' bytecode NOW, because the root filesystem is read-only
# in a sandbox and the program runs with `-B`: without this every import would
# compile from source, every call.
RUN set -eux; \
    python3 -m compileall -q /usr/local/lib/python3.12

# NO PACKAGE MANAGER AT RUN TIME. pip, setuptools and wheel are uninstalled,
# then ensurepip's bundled wheels are deleted, so neither `pip install` nor
# `python -m ensurepip` nor `python -m venv --with-pip` can put a package in
# reach of a program. Checked here, and again by the smoke test as the
# sandbox runs the image.
RUN set -eux; \
    python3 -m pip uninstall -y pip setuptools wheel || python3 -m pip uninstall -y pip; \
    rm -rf /usr/local/lib/python3.12/ensurepip; \
    rm -f /usr/local/bin/pip /usr/local/bin/pip3 /usr/local/bin/pip3.12; \
    ! python3 -c 'import pip' 2>/dev/null; \
    ! python3 -c 'import ensurepip' 2>/dev/null; \
    ! command -v pip; \
    ! command -v pip3

# A PASSWD ENTRY FOR THE UID THE POLICY PINS, and /work owned by it.
#
# The root filesystem is read-only in a sandbox, so neither can be made at run
# time. `/work` must EXIST in the image: the policy's `read_write: ['/work']` is
# a Landlock rule over a path, and grants nothing when the path is absent —
# measured on the collector's scratch directory, 2026-12-09 (#6208).
RUN set -eux; \
    useradd --uid "${CODE_UID}" --no-create-home --home-dir /work --shell /usr/sbin/nologin coderunner; \
    install -d -m 0700 -o "${CODE_UID}" -g coderunner /work; \
    stat -c '%a %u' /work

COPY code-runner /usr/local/bin/code-runner
RUN set -eux; \
    chmod 0755 /usr/local/bin/code-runner; \
    head -1 /usr/local/bin/code-runner | grep -qx '#!/usr/local/bin/python3 -I'

# The base's entrypoint is cleared and a command is declared, for the two
# reasons deploy/collector/Dockerfile records: the gateway hands a sandbox
# `command: [file, ...args]`, so an inherited entrypoint would be interposed in
# front of every exec; and the gateway's Docker driver creates an identity
# resolver container with NO command, which Docker refuses for an image that
# declares none (#6200). `/bin/bash` is what the gateway normalizes an omitted
# sandbox command to, and it never runs a program: an exec replaces it.
ENTRYPOINT []
CMD ["/bin/bash"]

# NO USER directive: the sandbox decides the uid (`process.run_as_user`), and
# a USER here would be a claim this image cannot keep.
