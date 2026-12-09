# The cloud-posture collector's sandbox image — #5331, #6157.
#
# WHY THIS IMAGE EXISTS. `sandboxedCollectorExec` execs `powerpipe benchmark run`
# inside an OpenShell sandbox. Until this file there was no image containing
# powerpipe, and `GrpcTransportConfig.template` was declared, threaded into the
# SandboxSpec and set by nothing in `src/` — so every sandbox ran the gateway's
# generic image and the exec would have failed on a missing binary. The policy
# work (#6157) and the egress work (#6151) were both upstream of a workload that
# could not have started.
#
# ═══ WHY POSTGRES IS THE BASE, AND WHY THAT DECIDES `binaries` ═══
#
# Powerpipe is a query runner: it reads a compliance mod's SQL and runs it
# against a Postgres-compatible backend. It never talks to a cloud API itself.
# The cloud calls come from Steampipe, and the owner chose (2026-12-08) the
# `steampipe_postgres` FOREIGN DATA WRAPPER over the steampipe-service model,
# for a reason that is also a supply-chain fact: the service model's plugins are
# distributed from `us-docker.pkg.dev`, which refuses anonymous pulls
# (`403 denied: Unauthenticated request`), while the FDW ships as an ordinary
# GitHub release asset.
#
# The FDW runs INSIDE the Postgres backend. MEASURED on a prototype of this
# image, 2026-12-08, by polling `/proc/net/tcp` for an outbound :443 socket and
# walking `/proc/[0-9]*/fd/*` to the holder:
#
#     MATCH state=02 pid=172 exe=/usr/lib/postgresql/15/bin/postgres
#           cmd=postgres: postgres postgres [local] SELECT
#
# `state=02` is SYN_SENT — the socket caught as it was dialled. The FDW's `.so`
# is mapped into exactly the backends that ran the SELECT and into nothing else,
# and the image contains no plugin process or binary. So the one path a
# `NetworkPolicyRule.binaries` entry must name is
# `/usr/lib/postgresql/15/bin/postgres`, and naming `powerpipe` instead would
# authorise nothing (#6151: a rule with endpoints and no matching binary refuses
# every connection).
#
# ═══ ONE IMAGE PER PROVIDER ═══
#
# `PROVIDER` selects the FDW and the compliance mod. The AWS FDW's shared
# library alone is 807 MB, so a single image carrying all three would exceed
# 3 GB of libraries for a collection that uses one. `collectorSandboxPolicy` is
# already per-provider and `providerOfBenchmark` already derives it, so the
# split follows a seam that exists rather than inventing one.
#
# ═══ EVERY ARTEFACT IS PINNED, AND TWO KINDS OF CHECKSUM ═══
#
# powerpipe's checksum is UPSTREAM-PUBLISHED (`checksums.txt` in its release).
# The FDW releases publish NO checksums, so the three below were recorded by
# this repository on 2026-12-08 from the bytes it fetched. That is a weaker
# claim and it is written down as such: it pins the artefact against silent
# replacement from here on, and it does not attest to what upstream built.
#
# `tests/guards/collector-image.test.ts` holds this instruction set.
FROM postgres:15@sha256:868b5ee219026c0f34c99d696d4494ccb3705cf1a18bed1e0b9de64d9c011ccd

ARG PROVIDER=aws
ARG POWERPIPE_VERSION=v1.9.0
ARG POWERPIPE_SHA256=46a9be507d3fa648aa3fd874493b90299a4d91cc8ef3ca3b91a4ec63f21b9343

# The FDW release per provider, and the sha256 this repository recorded.
ARG FDW_VERSION_aws=v1.38.0
ARG FDW_SHA256_aws=4768c834d30e2c896d9ef6f650393fe969604a5e036d872bb5dc9ac0ab0d7ad1
ARG FDW_VERSION_gcp=v1.15.0
ARG FDW_SHA256_gcp=5aaa9fe1cc69171e151c3783ee16beca99e4c8e0d278a6630d43a702875814fe
ARG FDW_VERSION_azure=v1.19.0
ARG FDW_SHA256_azure=0a85205f7defd640e1c83b2d0cc76a4d8907f1e3f0e0528a623c9da4d058ceb1

# The compliance mod per provider, by GIT TAG — these repositories publish
# tags rather than releases, which is what `powerpipe mod install` resolves.
ARG MOD_VERSION_aws=v1.14.0
ARG MOD_VERSION_gcp=v1.3.2
ARG MOD_VERSION_azure=v2.6.0

# The UID the sandbox policy pins (`COLLECTOR_RUN_AS_USER`). The gateway refuses
# `run_as_user: root` outright, and so does Postgres, so the two agree — but the
# base image's own `postgres` user is 999, and nothing in this image may depend
# on that: everything writable is created at RUNTIME under the scratch
# directory, by whichever UID the sandbox runs as.
ARG COLLECTOR_UID=65532

ENV COLLECTOR_PROVIDER=${PROVIDER} \
    COLLECTOR_SCRATCH=/var/tmp/powerpipe \
    POWERPIPE_REAL=/opt/powerpipe/bin/powerpipe \
    COLLECTOR_MOD_DIR=/opt/collector/mod

# `apt-get upgrade`, for the reason deploy/tei-embed/Dockerfile exists: the
# upstream base carries Debian packages with fixes available, and this
# repository's Trivy gate blocks on exactly that class. MEASURED on the first
# build of this image, 2026-12-08: 8 HIGH in `debian 13.8` — openssl 3.5.9-1 and
# zstd 1.5.7, both fixed upstream. Without this line the publish workflow's gate
# could never pass, so the image could never ship.
RUN set -eux; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get upgrade -y; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates curl git postgresql-contrib-15; \
    rm -rf /var/lib/apt/lists/*

# GOSU IS REMOVED, and it carried every CRITICAL finding — measured 2026-12-08:
#
#     usr/local/bin/gosu   CRITICAL 1, HIGH 25   all stdlib v1.24.6
#
# `gosu` exists in the postgres base for ONE purpose: `docker-entrypoint.sh`
# drops from root to the `postgres` user with it. This image clears that
# entrypoint (see below) and the sandbox runs the command as the UID the policy
# pins, so nothing in this image can reach gosu — it is a privilege-dropping
# tool, compiled against an old Go, in an image that never changes privilege.
#
# Deleting it is therefore not a Trivy workaround: the findings were real, the
# binary was unreachable, and a sandbox image is the last place to keep an
# unused setuid-shaped helper. Removing it is checked below rather than assumed,
# because the base could reintroduce it at a new path.
RUN set -eux; \
    rm -f /usr/local/bin/gosu; \
    ! command -v gosu

# powerpipe, under its own prefix. `/usr/local/bin/powerpipe` is the WRAPPER
# below, because the collector execs the bare name `powerpipe` and the FDW needs
# a database running before any query can be answered.
RUN set -eux; \
    cd /tmp; \
    curl -fsSLO "https://github.com/turbot/powerpipe/releases/download/${POWERPIPE_VERSION}/powerpipe.linux.amd64.tar.gz"; \
    echo "${POWERPIPE_SHA256}  powerpipe.linux.amd64.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/powerpipe/bin; \
    tar xzf powerpipe.linux.amd64.tar.gz -C /opt/powerpipe/bin powerpipe; \
    rm -f powerpipe.linux.amd64.tar.gz; \
    /opt/powerpipe/bin/powerpipe --version

# The provider's FDW: a standard Postgres extension — one shared library plus
# the control/SQL pair. Its own `install.sh` is NOT used: it is interactive,
# refuses a mismatched major by prompting, and copying three files is the whole
# of what it does.
RUN set -eux; \
    eval "FDW_VERSION=\${FDW_VERSION_${PROVIDER}}"; \
    eval "FDW_SHA256=\${FDW_SHA256_${PROVIDER}}"; \
    test -n "${FDW_VERSION}" -a -n "${FDW_SHA256}"; \
    ASSET="steampipe_postgres_${PROVIDER}.pg15.linux_amd64.tar.gz"; \
    cd /tmp; \
    curl -fsSLO "https://github.com/turbot/steampipe-plugin-${PROVIDER}/releases/download/${FDW_VERSION}/${ASSET}"; \
    echo "${FDW_SHA256}  ${ASSET}" | sha256sum -c -; \
    tar xzf "${ASSET}"; \
    D="steampipe_postgres_${PROVIDER}.pg15.linux_amd64"; \
    install -m 0644 "${D}/steampipe_postgres_${PROVIDER}.so" "$(pg_config --pkglibdir)/"; \
    install -m 0644 "${D}/steampipe_postgres_${PROVIDER}.control" "$(pg_config --sharedir)/extension/"; \
    install -m 0644 "${D}"/steampipe_postgres_${PROVIDER}--*.sql "$(pg_config --sharedir)/extension/"; \
    rm -rf "${ASSET}" "${D}"

# The compliance mod, baked read-only. Installed at BUILD time so a run needs no
# git and no GitHub: a sandbox whose egress policy allows only the cloud API
# hosts cannot reach github.com, and a mod fetched at run time would make every
# collection depend on that.
RUN set -eux; \
    eval "MOD_VERSION=\${MOD_VERSION_${PROVIDER}}"; \
    test -n "${MOD_VERSION}"; \
    mkdir -p "${COLLECTOR_MOD_DIR}"; \
    cd "${COLLECTOR_MOD_DIR}"; \
    POWERPIPE_INSTALL_DIR=/tmp/pp-install /opt/powerpipe/bin/powerpipe mod init; \
    POWERPIPE_INSTALL_DIR=/tmp/pp-install /opt/powerpipe/bin/powerpipe mod install \
        "github.com/turbot/steampipe-mod-${PROVIDER}-compliance@${MOD_VERSION}"; \
    rm -rf /tmp/pp-install; \
    test -d "${COLLECTOR_MOD_DIR}/.powerpipe/mods/github.com/turbot/steampipe-mod-${PROVIDER}-compliance@${MOD_VERSION}"

RUN set -eux; \
    useradd --uid "${COLLECTOR_UID}" --no-create-home --shell /usr/sbin/nologin collector; \
    getent passwd "${COLLECTOR_UID}"

# AND THE SCRATCH DIRECTORY ITSELF, which the policy grants and nothing created
# — MEASURED 2026-12-09 inside a real sandbox (#6208).
#
# `collectorSandboxPolicy` declares `read_write: [COLLECTOR_SCRATCH_DIR]` beside
# `read_only: ['/']`. That grant is a Landlock rule over a PATH, not a mount, so
# it grants nothing when the path does not exist — and the read-only parent means
# nothing in the sandbox can create it:
#
#     test -d /var/tmp/powerpipe   -> DIR_ABSENT
#     test -w /var/tmp             -> PARENT_WRITABLE      <- the mode bits lie
#     mkdir -p /var/tmp/powerpipe  -> Permission denied    <- Landlock refuses
#
# So the collector had no writable directory at all, and the wrapper's `initdb`
# into it would have failed at its first stage. `test -w` passing while `mkdir`
# is denied is the LSM's signature; probe a writable path by writing to it.
#
# An EMPTY directory, owned by the UID the policy pins and 0700. This is not the
# "baked data directory" the note below refuses — there is no PGDATA here and no
# initdb at build time. It is the mount point the grant needs in order to mean
# anything, and it cannot be created later because of the very read-only root
# this image is built for.
RUN set -eux; \
    install -d -m 0700 -o "${COLLECTOR_UID}" -g collector "${COLLECTOR_SCRATCH}"; \
    test -d "${COLLECTOR_SCRATCH}"; \
    stat -c '%a %u' "${COLLECTOR_SCRATCH}"

COPY powerpipe-wrapper /usr/local/bin/powerpipe
RUN chmod 0755 /usr/local/bin/powerpipe

# THE BASE'S ENTRYPOINT IS CLEARED, and that is not tidying — MEASURED
# 2026-12-08. `postgres:15` ships `docker-entrypoint.sh`, which exists to
# bootstrap a server from environment variables and then `exec "$@"`. Inherited,
# it took the collector's own arguments as its own:
#
#     /usr/local/bin/docker-entrypoint.sh: line 384: exec: benchmark: not found
#
# The gateway hands a sandbox `command: [file, ...args]`, so whatever this image
# declares as its entrypoint is interposed in front of the collector's exec.
# This image is not a Postgres server — the wrapper starts a private one — so the
# inherited bootstrap is wrong as well as in the way. Cleared, `command` runs
# directly, which is also what the wrapper's docblock assumes.
ENTRYPOINT []

# AND A COMMAND IS DECLARED, which is NOT redundant beside the cleared
# entrypoint — it is the other half of it. MEASURED 2026-12-09 against the live
# 0.1.10 gateway: with `Entrypoint=null Cmd=null`, every sandbox booted from
# this image reached
#
#     Sandbox failed to become ready reason=IdentityResolutionFailed
#       create Docker identity resolver container:
#       Docker responded with status code 400: no command specified
#
# and the `ExecSandbox` that followed answered NOT_FOUND. `CreateSandbox`
# returned SUCCESS each time, so the failure arrived one call later, after the
# gateway VM had been started and paid for.
#
# The cause is not the sandbox's own command. The gateway's Docker driver
# resolves the workload identity by creating ITS OWN container from this image,
# with no command, and Docker refuses that outright for an image carrying
# neither. Reproduced directly: `docker create <image>` fails with the gateway's
# exact message, while `docker create <image> /bin/bash -lc …` succeeds. Passing
# a command on the spec does not help — tested through the gateway's own CLI
# with no policy at all, same error — so this cannot be fixed in `src/`.
#
# `/bin/bash` matches what the gateway normalizes an omitted sandbox command to
# ("the portable scratch login shell", openshell.proto SandboxSpec.command), and
# it is never what runs a collection: the gateway hands the sandbox
# `command: [file, ...args]`, which REPLACES `CMD`. So this line is reached only
# by something that asks the image what it would run on its own.
CMD ["/bin/bash"]

# NO USER directive and NO baked data directory. The sandbox decides the UID
# (`process.run_as_user` in the policy) and the root filesystem is read-only
# there, so `initdb` has to run at start-up into the one writable path. A
# `USER 65532` here would be a claim this image cannot keep.
# PATH keeps the base's Postgres bin directory. An earlier version of this
# line replaced the whole PATH to put /usr/local/bin first and dropped
# /usr/lib/postgresql/15/bin with it — so `initdb` was not found and the
# wrapper died at its first stage. /usr/local/bin is already ahead of it in the
# base's own PATH, so there was nothing to fix in the first place.
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/15/bin

# A PASSWD ENTRY FOR THE UID THE POLICY PINS. `initdb` refuses to run as a UID
# with no name: "could not look up effective user ID 65532: user does not
# exist". The sandbox policy pins `process.run_as_user` to this UID
# (`COLLECTOR_RUN_AS_USER`), and the root filesystem is read-only there, so the
# entry cannot be added at run time — it is baked here, for exactly that UID.
#
# A sandbox run as any OTHER non-root UID therefore fails at initdb with that
# message, which is the correct direction: the image and the policy agree on one
# identity, and a disagreement is loud rather than silent.
