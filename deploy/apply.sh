#!/usr/bin/env bash
#
# deploy/apply.sh — push the repo-canonical prod Compose set to the VM.
#
# The repo is the source of truth for the production stack's STRUCTURE
# (deploy/docker-compose.prod.yml). Watchtower auto-updates only the app +
# worker IMAGES; every structural change — a new service, a volume mount,
# an env addition — lands in the repo and is applied with this script.
# Drift is detected by deploy/check-drift.sh, never tolerated.
#
# Before #2849 there was no such script and the host file was hand-edited,
# so the repo copy diverged ~148 lines without anything noticing. See
# docs/deployment.md "The production Compose file is repo-canonical".
#
# WHAT IT PUSHES (the canonical set — the compose file is NOT the whole
# deployable unit, because it bind-mounts three repo-owned files):
#
#   deploy/docker-compose.prod.yml  → /opt/inflect/docker-compose.prod.yml
#   deploy/init-roles.sh            → /opt/inflect/init-roles.sh
#   prisma.config.ts                → /opt/inflect/prisma.config.ts
#
# …and the HOST CONFIG set, which lives outside /opt/inflect and belongs to a
# host service rather than to the compose project:
#
#   deploy/ops-agent-config.yaml    → /etc/google-cloud-ops-agent/config.yaml
#   deploy/capacity/recorder/inflect-capacity-record.sh
#                                   → /usr/local/lib/inflect-capacity/inflect-capacity-record.sh
#   deploy/capacity/recorder/inflect-capacity-record.service
#                                   → /etc/systemd/system/inflect-capacity-record.service
#   deploy/capacity/recorder/inflect-capacity-record.timer
#                                   → /etc/systemd/system/inflect-capacity-record.timer
#   deploy/parser/inflect-parser-window.sh
#                                   → /usr/local/lib/inflect-parser/inflect-parser-window.sh
#   deploy/parser/inflect-parser-{start,stop}.{service,timer}
#                                   → /etc/systemd/system/inflect-parser-{start,stop}.{service,timer}
#
# WHY THAT IS A SECOND SET AND NOT A FOURTH ROW OF THE FIRST. Four properties
# differ, and each one would be wrong if the two were merged:
#
#   directory   /etc/… , not ${REMOTE_DIR}, so the entry carries an ABSOLUTE
#               remote path while the canonical set carries a basename.
#   activation  a daemon restart, not `docker compose up -d`. A pushed agent
#               config that nobody reloads changes nothing at all.
#   validation  the agent's own engine parses it (`-in <file>`), which is a
#               real gate: it exits 1 on an unsupported receiver type and on
#               malformed YAML, with the line and column.
#   blast window  NONE. Pushing it recreates no container, so it needs no
#               service window — the opposite of the compose path, which
#               costs a 502 on `app`. Coupling the two would mean a logging
#               fix had to wait for a maintenance window, and a maintenance
#               window had to carry a logging change.
#
# That last one is why HOST_CONFIG_ONLY=1 exists below. The mechanism nobody
# can afford to run is the mechanism that goes unused, and an unused apply
# path is how #2849's 148-line divergence happened in the first place.
#
# The set has FIVE OWNERS: the ops agent (one file), the capacity recorder (a
# script, a service and a timer — capacity budget C1b, 2026-11-13),
# the parser window (a script and two
# service/timer pairs that start the profiled `docling` service at 00:15 UTC
# and remove it at 01:45, with an hourly backstop), the unnamed-image prune
# (#6178) and the dump watch (reports a missed nightly dump).
# Each file's owner is decided by its remote path (`host_config_owner`), and
# each owner brings its own validation and activation: the ops agent is
# validated by its engine, restarted and checked in its compiled config; the
# recorder is checked with `bash -n` and `systemd-analyze verify`, trial-run
# against this host's real cgroups into a throwaway directory, then enabled,
# run once and checked for a row. A file whose path names no owner is refused
# in preflight, so a new owner is a decision rather than a silent copy.
#
# WHAT IT DELIBERATELY DOES NOT PUSH:
#
#   (nothing today — the Caddyfile moved OUT of this list on 2026-10-15, see
#   CADDY_* below and #3589.)
#
# WHAT IT USED TO SAY ABOUT THE CADDYFILE, AND WHY THAT WAS WRONG:
#
#   It said the live copy "serves a SECOND vhost (app.inflect.bg) that the
#   repo copy does not define", so pushing "would delete a live production
#   hostname". The repo copy HAS defined `app.inflect.bg` since somebody
#   reconciled the hostnames, and the comment was not updated. Measured by
#   adapting both with `caddy adapt --adapter caddyfile` inside the running
#   container — which is what Caddy serves, rather than a line diff, because
#   the repo factors shared headers into an `(app_site)` snippet it imports
#   twice while the live copy spells them out per vhost:
#
#       hostnames served, repo copy: app.inflect.bg, inflect.…sslip.io,
#                                    hrm-mcp.…sslip.io,
#                                    legacy-mcp-proving.…sslip.io
#       hostnames served, live copy: the same four
#       adapted configs differ:      yes — the repo ADDS h1/h2/h3, the Next
#                                    cache-control matchers, the 110MB body
#                                    limit and the #1814/#1275 retry settings
#
#   So pushing deletes no hostname. The reason the comment gave was the one
#   thing that was not true, and it outlived the state it described — which is
#   the whole failure mode #3589 is about.
#
#   That measurement is of 2026-10-15. Since 2026-11-12 the repo copy no
#   longer serves `hrm-mcp.…sslip.io` or `orangehrm-lab.…sslip.io`: the
#   OrangeHRM lab was retired (capacity budget C1), so the next
#   CADDY_ONLY push deliberately removes those two hostnames and no other.
#
# WHAT IT NEVER TOUCHES: /opt/inflect/.env and /opt/inflect/.env.prod. Those
# are host-owned secret files. This script reads their KEY NAMES in preflight
# and never their values, and never echoes either.
#
# Usage:
#   DRY_RUN=1 deploy/apply.sh    # validate the repo file locally, no VM at all
#   deploy/apply.sh              # preflight on the VM, then STOP and print the plan
#   CONFIRM=1 deploy/apply.sh    # preflight, then actually apply
#
#   HOST_CONFIG_ONLY=1 CONFIRM=1 deploy/apply.sh
#                                # push ONLY the host config set and reload its
#                                # service. Touches no container, so it needs no
#                                # service window. Still requires CONFIRM=1.
#
#   CADDY_ONLY=1 CONFIRM=1 deploy/apply.sh
#                                # push ONLY the Caddyfile, then `caddy reload`
#                                # and re-check every hostname it serves.
#                                # Recreates NO container — a reload keeps the
#                                # listeners and the issued certificates — so
#                                # this needs no service window either. Rolls
#                                # the file back and reloads again if any
#                                # hostname does not answer. One that DNS_PENDING
#                                # lists and that has no DNS record is not asked.
#
#   CADDY_RETIRE_HOSTS="a.example b.example" CADDY_ONLY=1 CONFIRM=1 deploy/apply.sh
#                                # the same, when the repo copy deliberately
#                                # stops serving hostnames the live copy serves.
#                                # Without it such a push is refused; a lost
#                                # hostname the list does not name is still
#                                # refused with it.
#
#   ROLLBACK=1 deploy/apply.sh   # name the newest compose backup this script
#   ROLLBACK=1 CONFIRM=1 deploy/apply.sh
#                                # kept that differs from the live file, and
#                                # validate it; with CONFIRM=1 put it
#                                # back, `up -d` and health-verify. The compose
#                                # file only: the other canonical files, the
#                                # host config and the Caddyfile keep their own
#                                # backups and are not restored by this.
#
#   APPLY_PUBLIC_LOG=1 …         # any of the above, for a run whose output is a
#                                # PUBLIC log (the `VM apply` workflow: its logs
#                                # are public because the repository is). What
#                                # a tool on the VM prints is reduced to SHAPE
#                                # before it reaches this process's output — see
#                                # `show` below — and gcloud runs with --quiet,
#                                # because a runner cannot answer a prompt.
#
#   IAP_ATTEMPTS=3 IAP_BACKOFF_SECONDS=5 …
#                                # every call to the VM is attempted up to
#                                # IAP_ATTEMPTS times when its IAP connection
#                                # drops (ssh exit 255; scp any failure), with a
#                                # linear backoff, and the run STOPS when it stays
#                                # dropped — never reading the silence as an
#                                # answer. See deploy/lib/iap.sh.
#
# Applying recreates containers. Expect a short 502 window on `app` and a
# Redis restart (AOF-persisted, so queued BullMQ jobs survive). Run it in a
# service window. HOST_CONFIG_ONLY=1 is the exception: it recreates nothing.
#
# Exit: 0 = applied (or preflight-only success), 1 = failed, 2 = refused.
set -euo pipefail

# ── Config (override via env) ────────────────────────────────────────────
VM_NAME="${VM_NAME:-inflect-compliance}"
VM_ZONE="${VM_ZONE:-europe-west1-b}"
REMOTE_DIR="${REMOTE_DIR:-/opt/inflect}"
COMPOSE_BASENAME="${COMPOSE_BASENAME:-docker-compose.prod.yml}"
HEALTH_ORIGINS="${HEALTH_ORIGINS:-https://app.inflect.bg https://app.infleqt.io https://audit.infleqt.io https://inflect.34-140-180-255.sslip.io}"

# Hostnames this repo serves whose DNS record does not exist yet, one per line:
# "<hostname>|<date listed>|<why>". While the VM's resolver answers that such a
# host has NO address record, the push goes ahead and says the host was not
# checked. Without this, one missing record puts the whole Caddyfile back and
# blocks every other edge change. The entry excuses nothing else: once the host
# has an address, or when the lookup fails, it is checked like any other. Take
# the line out when the record exists. Never set from the environment.
DNS_PENDING=(
    "app.infleqt.io|2026-12-29|the owner adds its A record (docs/runbooks/app-domain-move.md)"
    "audit.infleqt.io|2026-12-27|the owner adds its A record (Infleqt Audit 5a, decision 180)"
)

# The two host env files, in interpolation precedence order (later wins).
# `.env` holds POSTGRES_PASSWORD; `.env.prod` holds DATA_ENCRYPTION_KEY and
# REDIS_PASSWORD and is ALSO the file the app/worker containers read via
# `env_file:`. Naming .env.prod for interpolation too is what makes the
# compose-level DATA_ENCRYPTION_KEY agree with the container's by
# construction — see the header of the compose file.
ENV_FILES=(".env" ".env.prod")
ENV_ARGS=""
for f in "${ENV_FILES[@]}"; do ENV_ARGS="${ENV_ARGS} --env-file '${f}'"; done

# The pipelock overlay's own environment file (#5308, owner decision
# 2026-11-14). The overlay loads `.env.pipelock` through `env_file:` and never
# `.env.prod`, so the master encryption key cannot reach that third-party
# container. It is NOT an interpolation file, so it is not in ENV_FILES: the
# overlay interpolates nothing, and putting it there would add its key to every
# other service's interpolation scope for no reason.
#
# WHEN THE OVERLAY IS IN PLAY. Only when this script is pointed at the overlay
# itself — COMPOSE_BASENAME=docker-compose.pipelock.yml, behind the escape hatch
# below. The canonical set never includes it, and no other mode reads it. Then
# the file must exist on the VM before anything is staged, validated or started
# (pipelock_env_preflight): compose answers a missing `env_file:` with an error
# about a path, and the quickest way to make that error go away is to point the
# overlay back at `.env.prod`, which is the decision undone.
PIPELOCK_OVERLAY="docker-compose.pipelock.yml"
PIPELOCK_ENV_FILE=".env.pipelock"
PIPELOCK_IN_SET=0
if [ "$COMPOSE_BASENAME" = "$PIPELOCK_OVERLAY" ]; then PIPELOCK_IN_SET=1; fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
LOCAL_COMPOSE="${SCRIPT_DIR}/${COMPOSE_BASENAME}"
REMOTE_COMPOSE="${REMOTE_DIR}/${COMPOSE_BASENAME}"
TS="$(date +%Y%m%d-%H%M%S)"

log()  { printf '\033[36m[apply]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[apply] WARN:\033[0m %s\n' "$*" >&2; }
err()  { printf '\033[31m[apply] ERROR:\033[0m %s\n' "$*" >&2; }

# ── A public log gets shape, never content ───────────────────────────────
#
# Run from the `VM apply` workflow, this script's stdout and stderr are a
# GitHub Actions log anybody can read. Most of what it prints is built here —
# names, hashes, hostnames, counts — and is safe either way. What is not is
# output it RELAYS from a tool on the VM, and one of those tools reads the
# secrets: `docker compose` interpolates .env and .env.prod, and its errors and
# warnings quote what it read. So under APPLY_PUBLIC_LOG=1 every relayed stream
# goes through `show`, which keeps only lines of a known shape:
#
#   compose      the resource lines compose prints (`Container <name> <state>`,
#                and Network, Volume, Image), each token checked against a
#                narrow character set, and the NAME of a variable a ':?' guard
#                found missing. An error line is reduced to a fixed CLASS from
#                `error_class` (`dependency failed to start`, `no such image`,
#                `manifest unknown`, `pull access denied`, …, else
#                `unclassified`) and the container, service or image name it
#                is about, from the positions `error_subject` knows — never
#                the line's text. Everything else is counted and withheld.
#   diagnostics  error-shaped lines from caddy and the ops agent's engine, whose
#                only input is a file from this repository.
#   none         the count alone.
#
# The filter runs HERE, on the stream before it is printed, so a line it does
# not recognise never reaches stdout or stderr — nothing is left to masking.
# Interactively `show` is `cat`: an operator at a terminal reads everything.
PUBLIC_LOG="${APPLY_PUBLIC_LOG:-0}"
QUIET_FLAG=""
if [ "$PUBLIC_LOG" = "1" ]; then QUIET_FLAG="--quiet"; fi

shape_compose() {
    awk '
        function error_class(l) {
            if (l ~ /dependency failed to start|dependency [A-Za-z0-9._-]+ failed to start/) return "dependency failed to start"
            if (l ~ /is unhealthy/) return "container is unhealthy"
            if (l ~ /didn.t complete successfully/) return "one-shot service failed"
            if (l ~ /[Nn]o such image/) return "no such image"
            if (l ~ /manifest unknown|manifest for [^ ]+ not found/) return "manifest unknown"
            if (l ~ /pull access denied|unauthorized|: denied$|: denied[: ]/) return "pull access denied"
            if (l ~ /port is already allocated|address already in use/) return "port is already allocated"
            if (l ~ /no such service/) return "no such service"
            if (l ~ /failed to read [^ ]*\.env|\.env[^ ]*: line [0-9]+/) return "invalid env file"
            if (l ~ /validating [^ ]+: |yaml: |[Aa]dditional propert|is not allowed/) return "invalid config"
            if (l ~ /[Ee]rror|[Ff]ailed|denied|[Ii]nvalid|[Cc]annot|[Uu]nable/) return "unclassified"
            return ""
        }
        function error_subject(l,   i, w) {
            for (i = 1; i + 1 <= NF; i++)
                if ($i ~ /^(Container|Network|Volume|Image)$/ && $(i + 1) ~ /^[A-Za-z0-9._\/:@-]+$/) return $i " " $(i + 1)
            if (match(l, /dependency failed to start: container [A-Za-z0-9._-]+/)) { split(substr(l, RSTART, RLENGTH), w, " "); return "container " w[6] }
            if (match(l, /container [A-Za-z0-9._-]+ is unhealthy/)) { split(substr(l, RSTART, RLENGTH), w, " "); return "container " w[2] }
            if (match(l, /dependency [A-Za-z0-9._-]+ failed to start/)) { split(substr(l, RSTART, RLENGTH), w, " "); return "service " w[2] }
            if (match(l, /service "[A-Za-z0-9._-]+"/)) { split(substr(l, RSTART, RLENGTH), w, "\""); return "service " w[2] }
            if (match(l, /no such service: [A-Za-z0-9._-]+/)) { split(substr(l, RSTART, RLENGTH), w, " "); return "service " w[4] }
            return ""
        }
        { n++ }
        match($0, /required variable [A-Za-z_][A-Za-z0-9_]*/) {
            print "    " substr($0, RSTART, RLENGTH); kept++; next
        }
        match($0, /^ERROR: \(gcloud\.[a-z.-]+\)/) {
            print "    " substr($0, RSTART, RLENGTH) " (its message withheld)"; kept++; next
        }
        {
            c = error_class($0)
            if (c != "") {
                s = error_subject($0)
                print "    " (s != "" ? s "  " : "") "error class: " c; kept++; next
            }
        }
        {
            for (i = 1; i + 1 <= NF; i++) {
                if ($i !~ /^(Container|Network|Volume|Image)$/) continue
                state = (i + 2 <= NF) ? $(i + 2) : ""
                if ($(i + 1) ~ /^[A-Za-z0-9._\/:@-]+$/ && state ~ /^[A-Za-z]*$/) {
                    print "    " $i " " $(i + 1) " " state; kept++; next
                }
            }
        }
        END { if (n > kept) printf "    [%d line(s) withheld: this log is public]\n", n - kept }'
}

shape_diagnostics() {
    awk '
        { n++ }
        /[Ee]rror|[Ii]nvalid|[Uu]nsupported|[Uu]nknown|[Uu]nrecognized|line [0-9]+|column [0-9]+|Valid configuration/ {
            line = $0
            gsub(/[^A-Za-z0-9 ._:\/,()#@=+-]/, "", line)
            print "      " substr(line, 1, 240); kept++; next
        }
        END { if (n > kept) printf "      [%d line(s) withheld: this log is public]\n", n - kept }'
}

shape_none() {
    awk '{ n++ } END { if (n > 0) printf "    [%d line(s) withheld: this log is public]\n", n }'
}

show() {
    if [ "$PUBLIC_LOG" != "1" ]; then cat; return; fi
    case "$1" in
        compose)     shape_compose ;;
        diagnostics) shape_diagnostics ;;
        *)           shape_none ;;
    esac
}

# ── COMPOSE_BASENAME is an allowlist, not a free variable ────────────────
#
# This script's job is ONE file: the repo-canonical prod compose. Left as a
# bare default, `COMPOSE_BASENAME=docker-compose.pipelock.yml deploy/apply.sh`
# would be a supported invocation — and the pipelock overlay bind-mounts a
# signing key that does not exist on the VM, which Docker silently turns into
# an empty DIRECTORY rather than an error. `docker compose config` validates
# syntax, not bind-mount sources, so the preflight below would pass it.
# Refuse by default; make the escape hatch awkward enough to be a decision.
CANONICAL_COMPOSE="docker-compose.prod.yml"
if [ "$COMPOSE_BASENAME" != "$CANONICAL_COMPOSE" ] \
   && [ "${I_KNOW_THIS_IS_NOT_THE_CANONICAL_COMPOSE:-0}" != "1" ]; then
    err "refusing to act on '${COMPOSE_BASENAME}' — the canonical compose is '${CANONICAL_COMPOSE}'."
    err "  Every running container on the prod VM is labelled with that file."
    err "  If you genuinely mean another one, set"
    err "  I_KNOW_THIS_IS_NOT_THE_CANONICAL_COMPOSE=1 and say why in your notes."
    exit 2
fi

[ -f "$LOCAL_COMPOSE" ] || { err "missing $LOCAL_COMPOSE"; exit 1; }

# The canonical set: "<local path>:<remote basename>".
CANONICAL_SET=(
    "${LOCAL_COMPOSE}:${COMPOSE_BASENAME}"
    "${SCRIPT_DIR}/init-roles.sh:init-roles.sh"
    "${REPO_ROOT}/prisma.config.ts:prisma.config.ts"
)

# The host config set: "<local path>:<ABSOLUTE remote path>".
#
# Absolute, because these do not live under ${REMOTE_DIR}. Same shape as
# check-drift.sh's APPLIABLE array on purpose — the two must name the same
# files or a file gets pushed and never watched, which is precisely how the
# Caddyfile became a standing divergence. tests/guards/deploy-canonical-set-is-watched.test.ts
# asserts the agreement in both directions.
HOST_CONFIG_SET=(
    "${SCRIPT_DIR}/ops-agent-config.yaml:/etc/google-cloud-ops-agent/config.yaml"
    "${SCRIPT_DIR}/capacity/recorder/inflect-capacity-record.sh:/usr/local/lib/inflect-capacity/inflect-capacity-record.sh"
    "${SCRIPT_DIR}/capacity/recorder/inflect-capacity-record.service:/etc/systemd/system/inflect-capacity-record.service"
    "${SCRIPT_DIR}/capacity/recorder/inflect-capacity-record.timer:/etc/systemd/system/inflect-capacity-record.timer"
    "${SCRIPT_DIR}/parser/inflect-parser-window.sh:/usr/local/lib/inflect-parser/inflect-parser-window.sh"
    "${SCRIPT_DIR}/parser/inflect-parser-start.service:/etc/systemd/system/inflect-parser-start.service"
    "${SCRIPT_DIR}/parser/inflect-parser-start.timer:/etc/systemd/system/inflect-parser-start.timer"
    "${SCRIPT_DIR}/parser/inflect-parser-stop.service:/etc/systemd/system/inflect-parser-stop.service"
    "${SCRIPT_DIR}/parser/inflect-parser-stop.timer:/etc/systemd/system/inflect-parser-stop.timer"
    "${SCRIPT_DIR}/images/inflect-prune-unnamed.sh:/usr/local/lib/inflect-images/inflect-prune-unnamed.sh"
    "${SCRIPT_DIR}/images/inflect-prune-unnamed.service:/etc/systemd/system/inflect-prune-unnamed.service"
    "${SCRIPT_DIR}/images/inflect-prune-unnamed.timer:/etc/systemd/system/inflect-prune-unnamed.timer"
    "${SCRIPT_DIR}/backup-watch/inflect-db-backup-watch.sh:/usr/local/lib/inflect-backup-watch/inflect-db-backup-watch.sh"
    "${SCRIPT_DIR}/backup-watch/inflect-db-backup-watch.service:/etc/systemd/system/inflect-db-backup-watch.service"
    "${SCRIPT_DIR}/backup-watch/inflect-db-backup-watch.timer:/etc/systemd/system/inflect-db-backup-watch.timer"
)

# The capacity recorder (capacity budget C1b, deploy/capacity/recorder/): a
# oneshot service its timer starts every 10 minutes, writing names and numbers
# to day files under RECORDER_DATA_DIR, which `VM capacity`'s history mode
# reads. Its three files above are pushed 0644 like every host config file:
# the unit runs the script through /bin/bash, so nothing executable is placed.
RECORDER_UNIT="inflect-capacity-record"
RECORDER_SCRIPT="/usr/local/lib/inflect-capacity/inflect-capacity-record.sh"
RECORDER_DATA_DIR="/var/lib/inflect-capacity"

# The parser window (document parsing Phase 1.3, deploy/parser/): two oneshot
# services and their timers. The start timer opens the window at 00:15 UTC, the
# stop timer closes it at 01:45 and again hourly from 02:45 to 23:45 as a
# backstop. Pushed 0644 like the recorder: the units run the script through bash.
PARSER_SCRIPT="/usr/local/lib/inflect-parser/inflect-parser-window.sh"
PARSER_START_UNIT="inflect-parser-start"
PARSER_STOP_UNIT="inflect-parser-stop"
# The profiled compose service the window starts and removes.
PARSER_SERVICE="docling"
PARSER_PROFILE="parser"

# The unnamed-image prune (#6178, deploy/images/): a oneshot service its timer
# starts daily at 11:47 UTC, removing images whose repository and tag are both
# `<none>` that no container uses: the copies an app update leaves behind.
# Pushed 0644 like the recorder: the unit runs the script through bash.
PRUNE_UNIT="inflect-prune-unnamed"
PRUNE_SCRIPT="/usr/local/lib/inflect-images/inflect-prune-unnamed.sh"

# The dump watch (deploy/backup-watch/): a oneshot service its timer starts every
# minute, reporting to Cloud Monitoring whether last night's database dump is in
# the bucket, so that a missed one e-mails a person.
WATCH_UNIT="inflect-db-backup-watch"
WATCH_SCRIPT="/usr/local/lib/inflect-backup-watch/inflect-db-backup-watch.sh"

# ── The Caddyfile ──────────────────────────────────────────────────────────
#
# Its own pair rather than a HOST_CONFIG_SET entry, for a reason the guard
# states: `tests/guards/deploy-canonical-set-is-watched.test.ts` requires every
# HOST_CONFIG_SET remote path to live OUTSIDE ${REMOTE_DIR}, and this one is
# inside it. Its own pair rather than a CANONICAL_SET entry too, because that
# set is activated by `docker compose up -d` and a Caddyfile is not: the file is
# bind-mounted, so a changed file alone recreates nothing and `up -d` would
# report a clean apply over a Caddy still serving the previous config.
#
# What it needs instead is a RELOAD, which is also why it gets a mode of its
# own. `caddy reload` keeps the listeners and the already-issued certificates;
# recreating the container would drop both for the length of a restart, on a
# TLS terminator serving production. So CADDY_ONLY=1 needs no service window,
# and the reload is verified rather than assumed — see caddy_apply.
CADDY_LOCAL="${SCRIPT_DIR}/caddy/Caddyfile"
CADDY_REMOTE="${REMOTE_DIR}/caddy/Caddyfile"
# The container that mounts it. The reload runs INSIDE it, against the path
# Caddy itself is configured with, so a validate that passes here is a validate
# of the file the running process will read.
CADDY_CONTAINER="${CADDY_CONTAINER:-inflect-caddy-1}"
CADDY_CONFIG_IN_CONTAINER="/etc/caddy/Caddyfile"

# The service that reads the host config, and the generated artefact that
# proves the push actually reached it.
#
# `google-cloud-ops-agent` is the umbrella unit; restarting it restarts the
# fluent-bit and otel-collector subagents, which is what re-runs the
# `google_cloud_ops_agent_engine -in <config>` ExecStartPre that COMPILES the
# user config into the collector's own config. Agent 2.72 compiles LOGGING
# into otel.yaml, not into fluent-bit — so otel.yaml is where a pushed change
# becomes observable, and asserting the unit is merely `active` would pass
# over a restart that silently kept the previous pipeline.
OPS_AGENT_UNIT="google-cloud-ops-agent"
OPS_AGENT_ENGINE="/opt/google-cloud-ops-agent/libexec/google_cloud_ops_agent_engine"
OPS_AGENT_COMPILED="/run/google-cloud-ops-agent-opentelemetry-collector/otel.yaml"
# A string the compiled collector config must contain afterwards. It comes from
# the receiver in ops-agent-config.yaml, so it ties the assertion to the file
# being pushed rather than to a constant that would stay true if the push
# silently did nothing.
OPS_AGENT_COMPILED_NEEDLE="/var/lib/docker/containers"

# Both retry a dropped IAP connection and stop the run when it stays dropped
# (deploy/lib/iap.sh), so an unanswered call is never read as an answer. That
# makes every ssh_vm below a call that may run TWICE, and each is written to be
# safe to repeat: reads, validations that leave their staged input in place
# until a separate cleanup, `cp -a` backups taken before the file they copy is
# replaced, `install`, `place_staged` (a move that is a no-op the second time),
# `systemctl restart`, `caddy reload` and `docker compose up -d`.
# shellcheck source=deploy/lib/iap.sh
. "${SCRIPT_DIR}/lib/iap.sh"
ssh_vm() { iap_retry ssh 255 - gcloud compute ssh "$VM_NAME" --zone "$VM_ZONE" --tunnel-through-iap ${QUIET_FLAG:+"$QUIET_FLAG"} --command "$1"; }
# scp_vm <local file> <remote path>
scp_vm() { iap_retry scp any - gcloud compute scp "$1" "${VM_NAME}:$2" --zone "$VM_ZONE" --tunnel-through-iap ${QUIET_FLAG:+"$QUIET_FLAG"}; }

# place_staged <staged path> <target path> <expected sha256> [chmod mode]
#
# Move a staged file into place, so that running it twice is the same as once.
# A bare `mv` is not: when the connection drops AFTER the move, the retry finds
# no staged file and fails. So the move happens only while the staged file
# exists, and success is decided by the hash the target then holds, which is
# the property that matters either way. A `mv` (not a copy) because it replaces
# the inode, as these pushes always have.
place_staged() {
    local got
    got="$(ssh_vm "if sudo test -e '$1'; then sudo mv '$1' '$2'; fi
        sudo chown root:root '$2'${4:+ && sudo chmod $4 '$2'}
        sudo sha256sum '$2' 2>/dev/null" | first_sha)" || got=""
    [ -n "$got" ] && [ "$got" = "$3" ] && return 0
    err "$2 did not land on the VM: it should hash ${3:0:12}, and it hashes ${got:-(unreadable)}."
    return 1
}

# The last `<marker> <number>` line of a remote validation's output, or empty.
# A validation that prints its marker AFTER the validator ran is how "it
# rejected the file" is told apart from "it never ran": only the first is a
# verdict about the file.
verdict_of() { awk -v m="$1" '$1 == m && NF == 2 && $2 ~ /^[0-9]+$/ { v = $2 } END { print v }'; }
without_marker() { awk -v m="$1" '$1 != m'; }

# The first `gcloud compute ssh` on a machine with no key GENERATES one, and
# ssh-keygen writes its banner, the key paths, the fingerprint and the randomart
# to STDOUT, which is whatever `$(ssh_vm …)` is capturing at that moment: the
# rollback's backup path, a file's hash. Every run on a GitHub runner is such a
# first run. So the key is made, when absent, by one throwaway ssh whose stdout
# is discarded, before any call whose output is read (called once, below, by
# every mode that reaches the VM).
ssh_key_ready() {
    [ -f "${HOME}/.ssh/google_compute_engine" ] && return 0
    log "no gcloud ssh key on this machine: making one with a throwaway ssh"
    ssh_vm true >/dev/null
}

# The hash a `sha256sum` printed, and nothing else the remote side said: the
# first word of the first line that is exactly 64 hex digits. Empty when there
# is none. It reads to the end rather than `exit` early, so the writer never
# meets a closed pipe, which `pipefail` would turn into a failed assignment.
first_sha() { awk '!found && length($1) == 64 && $1 ~ /^[0-9a-f]+$/ { print $1; found = 1 }'; }

# ── Health-verify ────────────────────────────────────────────────────────
#
# EVERY public origin, because Caddy serves several vhosts and a Caddyfile or
# cert problem can take one down while another answers — checking only the
# sslip.io host would have reported a dead app.inflect.bg as a clean deploy.
# audit.infleqt.io joined the list with its vhost (Infleqt Audit 5a).
# /api/readyz (not /api/livez): livez is dependency-free and stays green
# through a Redis or DB outage, which is exactly the failure a deploy causes.
# A function because both the apply and the rollback end with it. Sets
# HEALTH_FAILED (the origins that did not answer 200) and adds to UNCHECKED,
# or takes out a host it did ask.
UNCHECKED=""
health_verify() {
    local origin host code
    log "health-verifying: ${HEALTH_ORIGINS}"
    HEALTH_FAILED=""
    for origin in $HEALTH_ORIGINS; do
        host="${origin#*://}"; host="${host%%[:/]*}"
        if dns_waiting "$host"; then
            log "  --   ${origin} waits for its DNS record: NOT checked"
            unchecked "$host"
            continue
        fi
        # Its record can appear between caddy_apply's lookup and this one.
        UNCHECKED="$(for waiting in $UNCHECKED; do [ "$waiting" = "$host" ] || printf ' %s' "$waiting"; done)"
        code=""
        for _ in 1 2 3 4 5 6 7 8; do
            # curl prints 000 itself when nothing answered; `|| true` because
            # -f also exits non-zero on a real status such as 503.
            code="$(curl -fsS -o /dev/null -w '%{http_code}' "${origin}/api/readyz" 2>/dev/null || true)"
            [ "$code" = "200" ] && break
            sleep 5
        done
        if [ "$code" = "200" ]; then
            log "  OK   ${origin}/api/readyz → 200"
        else
            err "  FAIL ${origin}/api/readyz → ${code:-000}"
            HEALTH_FAILED="${HEALTH_FAILED} ${origin}"
        fi
    done
}

# ── A hostname that waits for its DNS record ─────────────────────────────

# dns_state <hostname> — what the VM's resolver says, as one line:
#   ADDRESS <address…>   it has an A or an AAAA record
#   NONE                 both questions were ANSWERED, and there is no such record
#   UNKNOWN              anything else: a resolver that failed, refused or timed out
#
# Asked with the caddy container's own nslookup (busybox, in the image the
# compose file names), because `getent` on the VM exits 2 both for "no such
# record" and for a resolver that failed. busybox prints an NXDOMAIN line or
# "Non-authoritative answer:" for a question that was answered, and "No answer"
# for a reply that never came, so NONE needs two answers and no other line.
dns_state() {
    local out
    out="$(ssh_vm "sudo docker exec '${CADDY_CONTAINER}' nslookup '$1' 2>&1 || true")" || out=""
    printf '%s\n' "$out" | tr -d '\r' | awk '
        /^Name:/ { named = 1; next }
        /^Address:/ { if (named) found = found " " $2; next }
        /^Server:/ || /^$/ { next }
        /^Non-authoritative answer:$/ || /: NXDOMAIN$/ { answered++; next }
        { other = 1 }
        END { if (found != "") print "ADDRESS" found; else if (answered == 2 && !other) print "NONE"; else print "UNKNOWN" }'
}

# The DNS_PENDING entry for a hostname, or a failure when it has none.
dns_pending() {
    local entry
    for entry in ${DNS_PENDING[@]+"${DNS_PENDING[@]}"}; do
        [ "${entry%%|*}" = "$1" ] && { printf '%s\n' "${entry#*|}"; return 0; }
    done
    return 1
}

# True only for a listed hostname that has no address record at all.
dns_waiting() { dns_pending "$1" >/dev/null && [ "$(dns_state "$1")" = NONE ]; }

unchecked() { case " $UNCHECKED " in *" $1 "*) ;; *) UNCHECKED="${UNCHECKED} $1" ;; esac; }

# dns_preflight <hostnames after the push> <hostnames served now>
#
# Says which hosts the push will leave unchecked, and refuses a hostname the
# push ADDS that no client could reach: caddy_apply would find it not answering
# and put the whole file back, after the write. A LISTED host's new record is
# compared with the VM too, also when the live file already has the host: any
# machine that answers would pass caddy_apply's check.
dns_preflight() {
    local host state added why vm_ip="" address refused=0
    for host in $1; do
        case " $(echo "$2" | tr '\n' ' ') " in *" $host "*) added=0 ;; *) added=1 ;; esac
        why="$(dns_pending "$host")" || why=""
        [ "$added" = 1 ] || [ -n "$why" ] || continue
        state="$(dns_state "$host")"
        case "$state" in
            NONE)
                if [ -n "$why" ]; then
                    log "    ${host} has no DNS record yet and will be left UNCHECKED (listed ${why%%|*}: ${why#*|})"
                else
                    err "${host} is new and has no DNS record. Add the record first, or list it in"
                    err "  DNS_PENDING in deploy/apply.sh with the reason and the date."
                    refused=1
                fi
                ;;
            ADDRESS*)
                [ -z "$why" ] || log "    ${host} has a DNS record now and is checked like any other: take it out of DNS_PENDING"
                [ -n "$vm_ip" ] || vm_ip="$(ssh_vm "curl -s --max-time 5 -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip' || true" | grep -oE '^[0-9]+(\.[0-9]+){3}$')" || vm_ip="unreadable"
                for address in ${state#ADDRESS}; do
                    [ "$address" != "$vm_ip" ] || continue
                    err "the DNS record of ${host} names ${address}, not this VM (${vm_ip})."
                    refused=1
                done
                ;;
            *)
                if [ "$added" = 1 ]; then
                    err "${host} is new and its DNS record could not be looked up from the VM. That is"
                    err "  UNKNOWN, not \"no record\"."
                    refused=1
                else
                    log "    ${host} could not be looked up from the VM: it is checked like any other"
                fi
                ;;
        esac
    done
    [ "$refused" = 0 ] || { err "  Nothing was changed."; return 1; }
}

# ── The containers no public origin answers for ──────────────────────────
#
# `up -d` prints `Started` for a container that then crashes in a loop (VM apply
# run 51335424309), and health_verify asks the web origins only. These three
# have a healthcheck and no origin, so docker is asked, for up to five minutes:
# `worker` can stay in its start period that long. Still starting at the end is
# NOT YET KNOWN, not a failure. Sets SERVICES_FAILED and SERVICES_STARTING.
CHECKED_SERVICES="worker a2a-grpc collab"

# `<service> <status> <health> <restarts>` per expected service.
services_read() {
    ssh_vm "for s in $1; do
        id=\$(sudo docker ps -aq --filter label=com.docker.compose.project=inflect --filter label=com.docker.compose.oneoff=False --filter label=com.docker.compose.service=\$s | head -n 1)
        if [ -z \"\$id\" ]; then echo \"\$s missing none 0\"; continue; fi
        echo \"\$s \$(sudo docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.RestartCount}}' \"\$id\")\"
    done 2>/dev/null" | tr -d '\r' | awk 'NF == 4 && $1 $2 $3 ~ /^[a-z0-9-]+$/ && $4 ~ /^[0-9]+$/'
}

services_verify() {
    local defined service expected="" first="" now="" look status health restarts was
    SERVICES_FAILED=""
    SERVICES_STARTING=""
    # A restored older file may not define all three. Service names only.
    defined="$(ssh_vm "sudo grep -oE '^  (${CHECKED_SERVICES// /|}):' '${REMOTE_COMPOSE}' || true" | tr -d ' :\r' | tr '\n' ' ')" || defined=""
    for service in $CHECKED_SERVICES; do
        case " ${defined:-$CHECKED_SERVICES} " in *" $service "*) expected="${expected} ${service}" ;; esac
    done
    [ -n "$expected" ] || return 0
    log "checking that these stay up:${expected}"
    for look in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
        now="$(services_read "$expected")" || now=""
        [ -n "$first" ] || first="$now"
        [ "$(printf '%s\n' "$now" | grep -c ' running healthy ')" != "$(echo "$expected" | wc -w)" ] || break
        [ "$look" = 20 ] || sleep 15
    done
    for service in $expected; do
        read -r status health restarts <<<"$(printf '%s\n' "$now" | awk -v s="$service" '$1 == s { print $2, $3, $4 }')"
        was="$(printf '%s\n' "$first" | awk -v s="$service" '$1 == s { print $4 }')"
        if [ -z "$status" ]; then
            err "  FAIL ${service}: docker gave no state for it"
        elif [ "$status" = running ] && [ "$health" = healthy ]; then
            log "  OK   ${service}: running, healthy, ${restarts} restart(s)"
            continue
        elif [ "$status" = running ] && [ "$health" = starting ] && [ "$restarts" = "${was:-$restarts}" ]; then
            warn "  ${service}: running and still starting. NOT YET KNOWN"
            SERVICES_STARTING="${SERVICES_STARTING} ${service}"
            continue
        else
            err "  FAIL ${service}: ${status}, ${health}, ${restarts} restart(s), ${was:-unknown} at the first look"
        fi
        SERVICES_FAILED="${SERVICES_FAILED} ${service}"
    done
}

# `up -d` that fails is recorded, not fatal: the containers it did not reach are
# what the checks after it are for. (A connection that stays dropped still stops
# the run, in deploy/lib/iap.sh.)
UP_FAILED=0
compose_up() {
    log "docker compose up -d"
    ssh_vm "cd '${REMOTE_DIR}' && sudo docker compose ${ENV_ARGS} -f '${COMPOSE_BASENAME}' up -d 2>&1" 2>&1 | show compose || UP_FAILED=1
}

# What compose_up, health_verify and services_verify found wrong, in words.
# Fails when any found something. What nobody could tell is said either way.
report_unhealthy() {
    [ -z "$UNCHECKED" ] || log "NOT checked, waiting for a DNS record:${UNCHECKED}"
    [ -z "$SERVICES_STARTING" ] || warn "NOT YET KNOWN, still starting:${SERVICES_STARTING}. Run the VM check 'containers'"
    [ "$UP_FAILED" = 0 ] || err "docker compose up -d: FAILED. Its message is above."
    [ -z "$HEALTH_FAILED" ] || err "no 200 from /api/readyz on:${HEALTH_FAILED}"
    [ -z "$SERVICES_FAILED" ] || err "not running healthy:${SERVICES_FAILED}. Read its log: sudo docker logs --tail 100 inflect-<service>-1"
    [ -z "${HEALTH_FAILED}${SERVICES_FAILED}" ] && [ "$UP_FAILED" = 0 ]
}

# ── The pipelock overlay's env file: present, or refuse ──────────────────
#
# A no-op unless the overlay is in play (PIPELOCK_IN_SET, set above). Reads
# PRESENCE only — `test -f` as root — and never the file, so nothing of it can
# reach a public log. Returns 2 (refused) when the file is absent and 1 when the
# answer could not be read, which is UNKNOWN, never "present".
pipelock_env_preflight() {
    [ "$PIPELOCK_IN_SET" = "1" ] || return 0
    log "the pipelock overlay is in the applied set: checking ${REMOTE_DIR}/${PIPELOCK_ENV_FILE} exists (presence only)"
    local answer
    answer="$(ssh_vm "if sudo test -f '${REMOTE_DIR}/${PIPELOCK_ENV_FILE}'; then echo 'PIPELOCK_ENV PRESENT'; else echo 'PIPELOCK_ENV ABSENT'; fi" \
        | tr -d '\r' | awk '$1 == "PIPELOCK_ENV" && ($2 == "PRESENT" || $2 == "ABSENT") { v = $2 } END { print v }')" || answer=""
    case "$answer" in
        PRESENT)
            log "  OK   ${PIPELOCK_ENV_FILE} is present"
            return 0
            ;;
        ABSENT)
            err "refusing: ${REMOTE_DIR}/${PIPELOCK_ENV_FILE} does not exist on ${VM_NAME}."
            err "  The pipelock overlay reads its environment from that file and from no other."
            err "  Create it root-owned, mode 0600, from deploy/.env.pipelock.example (read its"
            err "  notes first: some variable names there must be confirmed against the pinned"
            err "  release). Never point the overlay back at .env.prod to get past this: that"
            err "  hands the master encryption key to a third-party container (#5308)."
            return 2
            ;;
        *)
            err "could not tell whether ${REMOTE_DIR}/${PIPELOCK_ENV_FILE} exists on ${VM_NAME}."
            err "  Treat that as UNKNOWN, not present. Check gcloud auth / VM state."
            return 1
            ;;
    esac
}

# ── Host config set: preflight and apply ─────────────────────────────────
#
# Split into two functions because both the full run and HOST_CONFIG_ONLY=1
# need them, and because a preflight that cannot be run without applying is
# not a preflight.

# Which host service a host config file belongs to, by its remote path. The
# owner decides how the file is validated and how it is activated; a path with
# no owner is refused in preflight.
host_config_owner() {
    case "$1" in
        /etc/google-cloud-ops-agent/*) echo ops-agent ;;
        "${RECORDER_SCRIPT}" | "/etc/systemd/system/${RECORDER_UNIT}".service | "/etc/systemd/system/${RECORDER_UNIT}".timer) echo capacity-recorder ;;
        "${PARSER_SCRIPT}" | "/etc/systemd/system/${PARSER_START_UNIT}".service | "/etc/systemd/system/${PARSER_START_UNIT}".timer \
            | "/etc/systemd/system/${PARSER_STOP_UNIT}".service | "/etc/systemd/system/${PARSER_STOP_UNIT}".timer) echo parser-window ;;
        "${PRUNE_SCRIPT}" | "/etc/systemd/system/${PRUNE_UNIT}".service | "/etc/systemd/system/${PRUNE_UNIT}".timer) echo image-prune ;;
        "${WATCH_SCRIPT}" | "/etc/systemd/system/${WATCH_UNIT}".service | "/etc/systemd/system/${WATCH_UNIT}".timer) echo backup-watch ;;
        *) echo none ;;
    esac
}

host_config_preflight() {
    local entry local_path remote_path base lsha rsha staged rc out verdict recorder=0 parser=0 prune=0 watch=0
    log "host config set (pushed outside ${REMOTE_DIR}, reloads a host service):"
    for entry in "${HOST_CONFIG_SET[@]}"; do
        local_path="${entry%%:*}"; remote_path="${entry#*:}"; base="$(basename "$remote_path")"
        [ -f "$local_path" ] || { err "host config missing from the repo: $local_path"; return 1; }
        case "$(host_config_owner "$remote_path")" in
            ops-agent) ;;
            capacity-recorder) recorder=1 ;;
            parser-window) parser=1 ;;
            image-prune) prune=1 ;;
            backup-watch) watch=1 ;;
            *) err "no host service owns ${remote_path}: name its owner in host_config_owner"; return 1 ;;
        esac

        lsha="$(sha256sum "$local_path" | first_sha)"
        rsha="$(ssh_vm "sudo sha256sum '${remote_path}' 2>/dev/null || true" | first_sha)"
        if [ -z "$rsha" ]; then
            log "    WOULD CREATE ${remote_path} (absent on the VM)"
        elif [ "$lsha" = "$rsha" ]; then
            log "    unchanged  ${remote_path} (${lsha:0:12})"
        else
            log "    WOULD CHANGE ${remote_path}: repo ${lsha:0:12} → VM ${rsha:0:12}"
        fi
        # The recorder's and the parser window's files are validated together,
        # after this loop.
        [ "$(host_config_owner "$remote_path")" = ops-agent ] || continue

        # Validate with the agent's OWN engine, against TEMP output dirs.
        #
        # The engine compiles the user config into a collector config and
        # writes it under -logs/-state. Pointing those at the live runtime
        # directories would overwrite the running collector's config from a
        # preflight, so they are a throwaway mktemp -d that is removed either
        # way. This is the counterpart of `docker compose config -q` for the
        # compose file: proven to exit 1 on an unsupported receiver type and
        # on malformed YAML (reporting line:column), so it can express failure.
        staged="/tmp/${base}.validate.${TS}"
        log "    validating ${base} with ${OPS_AGENT_UNIT}'s own engine"
        scp_vm "$local_path" "${staged}" >/dev/null
        rc=0
        # The engine's output is captured to a file and printed AFTER, rather
        # than piped through `sed` for indentation, because the exit code is the
        # whole point of this step: a pipeline's status is its LAST command's,
        # and `set -o pipefail` is this script's setting, not the remote shell's
        # — so `engine | sed` would report sed's success for a rejected config.
        # On success the output is the MERGED config, which is the host-config
        # counterpart of the compose `up --dry-run` below: it shows what the
        # agent would actually run, including that the built-in pipelines
        # survive the merge.
        #
        # The engine's exit comes back as an `engine-exit <n>` line printed
        # after it ran, so "the engine rejected it" is said only when the engine
        # ran. The staged file is removed by a separate call afterwards, not by
        # this one's trap: a retry of this call must find its input still there.
        out="$(ssh_vm "set -e
            sudo test -x '${OPS_AGENT_ENGINE}'
            T=\$(mktemp -d)
            trap 'sudo rm -rf \"\$T\"' EXIT
            sudo mkdir -p \"\$T/logs\" \"\$T/state\"
            rc=0
            sudo ${OPS_AGENT_ENGINE} -service=otel -in '${staged}' \\
                -logs \"\$T/logs\" -state \"\$T/state\" >\"\$T/out\" 2>&1 || rc=\$?
            sed 's/^/      /' \"\$T/out\"
            echo \"engine-exit \$rc\"" 2>&1)" || rc=$?
        verdict="$(printf '%s\n' "$out" | verdict_of engine-exit)"
        [ -z "$out" ] || printf '%s\n' "$out" | without_marker engine-exit | show diagnostics
        ssh_vm "sudo rm -f '${staged}'" >/dev/null
        if [ -z "$verdict" ]; then
            err "${OPS_AGENT_UNIT}'s engine did not run on the VM (exit ${rc}). This is NOT a"
            err "  verdict on ${base}: nothing was validated, and nothing was changed."
            return 1
        fi
        if [ "$verdict" -ne 0 ]; then
            err "${base} is NOT a valid ${OPS_AGENT_UNIT} config — the engine rejected it."
            err "  Its own message is printed above and names either the unsupported field"
            err "  or the line:column of the YAML error. Nothing was changed."
            return 1
        fi
        log "      config OK"
    done
    if [ "$recorder" = 1 ]; then
        recorder_preflight || return 1
    fi
    if [ "$parser" = 1 ]; then
        parser_window_preflight || return 1
    fi
    if [ "$prune" = 1 ]; then
        script_and_timer_preflight image-prune "the unnamed-image prune" "$PRUNE_SCRIPT" "$PRUNE_UNIT" || return 1
    fi
    if [ "$watch" = 1 ]; then
        script_and_timer_preflight backup-watch "the dump watch" "$WATCH_SCRIPT" "$WATCH_UNIT" || return 1
    fi
}

# script_and_timer_preflight <owner> <what it is called> <script> <unit>
#
# One script and its two units, validated as they will run: `bash -n` parses the
# script and `systemd-analyze verify` loads the units. No trial run: the image
# prune's one job is removal and the dump watch's is a report, and a preflight
# does neither.
script_and_timer_preflight() {
    local entry local_path remote_path staged rc
    staged="/tmp/${4}.validate.${TS}"
    log "    validating ${2} (bash -n, systemd-analyze verify)"
    ssh_vm "rm -rf '${staged}' && mkdir -m 700 '${staged}'" >/dev/null
    for entry in "${HOST_CONFIG_SET[@]}"; do
        local_path="${entry%%:*}"; remote_path="${entry#*:}"
        [ "$(host_config_owner "$remote_path")" = "$1" ] || continue
        scp_vm "$local_path" "${staged}/$(basename "$remote_path")" >/dev/null
    done
    rc=0
    ssh_vm "set -e
        bash -n '${staged}/$(basename "$3")'
        rc=0
        systemd-analyze verify '${staged}/${4}.service' '${staged}/${4}.timer' >'${staged}/verify.out' 2>&1 || rc=\$?
        sed 's/^/      /' '${staged}/verify.out'
        exit \$rc" 2>&1 | show diagnostics || rc=$?
    ssh_vm "sudo rm -rf '${staged}'" >/dev/null
    if [ "$rc" -ne 0 ]; then
        err "${2}: its script or units did NOT validate. The message is above."
        err "  Nothing was changed."
        return 1
    fi
    log "      ${2} OK"
}

# The parser window's script and four units, validated as they will run.
#
# Staged together under their real names: `bash -n` parses the script and
# `systemd-analyze verify` loads the units (a bad calendar spec, an unknown
# section or a timer naming no unit is a non-zero exit). No trial run: the
# script's one job is to start or remove a container, and a preflight starts
# and removes nothing. Whether the live compose file defines the service under
# its profile is asked at activation, after a full apply has pushed it.
parser_window_preflight() {
    local entry local_path remote_path staged rc
    staged="/tmp/inflect-parser-window.validate.${TS}"
    log "    validating the parser window (bash -n, systemd-analyze verify)"
    ssh_vm "rm -rf '${staged}' && mkdir -m 700 '${staged}'" >/dev/null
    for entry in "${HOST_CONFIG_SET[@]}"; do
        local_path="${entry%%:*}"; remote_path="${entry#*:}"
        [ "$(host_config_owner "$remote_path")" = parser-window ] || continue
        scp_vm "$local_path" "${staged}/$(basename "$remote_path")" >/dev/null
    done
    rc=0
    ssh_vm "set -e
        bash -n '${staged}/$(basename "$PARSER_SCRIPT")'
        rc=0
        systemd-analyze verify '${staged}/${PARSER_START_UNIT}.service' '${staged}/${PARSER_START_UNIT}.timer' \
            '${staged}/${PARSER_STOP_UNIT}.service' '${staged}/${PARSER_STOP_UNIT}.timer' >'${staged}/verify.out' 2>&1 || rc=\$?
        sed 's/^/      /' '${staged}/verify.out'
        exit \$rc" 2>&1 | show diagnostics || rc=$?
    ssh_vm "sudo rm -rf '${staged}'" >/dev/null
    if [ "$rc" -ne 0 ]; then
        err "the parser window's script or units did NOT validate. The message is above."
        err "  Nothing was changed."
        return 1
    fi
    log "      parser window OK"
}

# The capacity recorder's three files, validated as they will run.
#
# Staged together in a throwaway directory under their real names, then:
# `bash -n` parses the script; `systemd-analyze verify` loads both units (it
# exits non-zero on an unknown section, a bad calendar spec or a missing
# ExecStart binary); and the STAGED script runs one real pass against this
# host's cgroups and docker, writing into that directory instead of
# ${RECORDER_DATA_DIR}. That last step is the gate that matters: the cgroup
# layout and docker's name format are facts about this host, and a recorder
# that reads neither would write nothing, every ten minutes, and report
# nothing wrong. It must write at least one well-formed row. What is printed
# is counts; the rows themselves are removed with the directory.
recorder_preflight() {
    local entry local_path remote_path staged rc counts rows containers peaks
    staged="/tmp/inflect-capacity-record.validate.${TS}"
    log "    validating the capacity recorder (bash -n, systemd-analyze verify, one trial pass)"
    ssh_vm "rm -rf '${staged}' && mkdir -m 700 '${staged}'" >/dev/null
    for entry in "${HOST_CONFIG_SET[@]}"; do
        local_path="${entry%%:*}"; remote_path="${entry#*:}"
        [ "$(host_config_owner "$remote_path")" = capacity-recorder ] || continue
        scp_vm "$local_path" "${staged}/$(basename "$remote_path")" >/dev/null
    done
    rc=0
    # No trap removing ${staged} here: a retry of this call must find the
    # staged files still in place. They are removed by the calls below.
    ssh_vm "set -e
        bash -n '${staged}/$(basename "$RECORDER_SCRIPT")'
        rc=0
        systemd-analyze verify '${staged}/${RECORDER_UNIT}.service' '${staged}/${RECORDER_UNIT}.timer' >'${staged}/verify.out' 2>&1 || rc=\$?
        sed 's/^/      /' '${staged}/verify.out'
        exit \$rc" 2>&1 | show diagnostics || rc=$?
    if [ "$rc" -ne 0 ]; then
        ssh_vm "sudo rm -rf '${staged}'" >/dev/null
        err "the capacity recorder's script or units did NOT validate. The message is above."
        err "  Nothing was changed."
        return 1
    fi
    # The trial pass. Only three numbers come back: rows written, containers
    # named, and rows carrying a memory.peak. It clears its own output first,
    # so a retry counts one pass rather than two.
    ssh_vm "sudo rm -rf '${staged}' && mkdir -m 700 '${staged}'" >/dev/null
    scp_vm "${SCRIPT_DIR}/capacity/recorder/$(basename "$RECORDER_SCRIPT")" "${staged}/trial.sh" >/dev/null
    counts="$(ssh_vm "sudo rm -rf '${staged}/data'
        sudo env DATA_DIR='${staged}/data' bash '${staged}/trial.sh' >/dev/null 2>&1
        sudo sh -c \"cat '${staged}'/data/capacity-*.tsv 2>/dev/null\" | awk -F'\t' '!/^#/ && NF == 9 { r++; n[\$3] = 1; if (\$6 ~ /^[0-9]+\$/) p++ } END { c = 0; for (k in n) c++; print \"counts\", r + 0, c, p + 0 }'" 2>/dev/null | awk '$1 == "counts" && NF == 4 { print $2, $3, $4 }')" || counts=""
    ssh_vm "sudo rm -rf '${staged}'" >/dev/null
    read -r rows containers peaks <<<"${counts:-0 0 0}"
    if [ "${rows:-0}" -lt 1 ]; then
        err "the capacity recorder's trial pass wrote NO row on this host. Either docker did"
        err "  not answer or no container's cgroup was found where the script looks"
        err "  (system.slice/docker-<id>.scope or docker/<id>). Nothing was changed."
        return 1
    fi
    log "      trial pass OK: ${rows} row(s) for ${containers} container(s), memory.peak on ${peaks}"
}

# Report what a Caddyfile push would change, and refuse a config Caddy rejects.
#
# Two separate checks, and the second is the one the old UNRECONCILED note
# asked for. `caddy validate` proves the file PARSES and adapts; comparing the
# HOSTNAMES of both adapted configs proves the push does not silently stop
# serving something. A validate alone would happily accept a file that drops a
# production vhost.
caddy_preflight() {
    local lsha rsha staged rc out verdict repo_hosts live_hosts gone
    [ -f "$CADDY_LOCAL" ] || { err "Caddyfile missing from the repo: $CADDY_LOCAL"; return 1; }

    log "Caddyfile (pushed to ${CADDY_REMOTE}, activated by reload — no container is recreated):"
    lsha="$(sha256sum "$CADDY_LOCAL" | first_sha)"
    rsha="$(ssh_vm "sudo sha256sum '${CADDY_REMOTE}' 2>/dev/null || true" | first_sha)"
    if [ -z "$rsha" ]; then
        log "    WOULD CREATE ${CADDY_REMOTE} (absent on the VM)"
    elif [ "$lsha" = "$rsha" ]; then
        log "    unchanged  ${CADDY_REMOTE} (${lsha:0:12})"
    else
        log "    WOULD CHANGE ${CADDY_REMOTE}: repo ${lsha:0:12} → VM ${rsha:0:12}"
    fi

    staged="/tmp/Caddyfile.validate.${TS}"
    scp_vm "$CADDY_LOCAL" "${staged}" >/dev/null

    log "    validating with ${CADDY_CONTAINER}'s own caddy binary"
    rc=0
    # Copied INTO the container rather than validated over a bind mount,
    # because the staged file is not mounted anywhere — and `caddy validate`
    # resolves `import` relative to the config, so it has to sit where the real
    # one does for a multi-file config to behave the same way.
    #
    # "caddy rejected it" must mean caddy RAN and rejected it (VM apply run
    # 43604116595 refused an unchanged, already-validated file because this
    # call's ssh had dropped). So caddy's own exit is printed as a
    # `caddy-validate-exit <n>` line by a shell INSIDE the container, after
    # caddy returned: a failed ssh, docker cp or docker exec prints no such line
    # and is reported as not having run. The staged file is removed by a
    # separate call, so a retry of this one still finds it.
    out="$(ssh_vm "set -e
        sudo docker cp '${staged}' '${CADDY_CONTAINER}:/tmp/Caddyfile.candidate'
        sudo docker exec '${CADDY_CONTAINER}' sh -c 'caddy validate --config /tmp/Caddyfile.candidate --adapter caddyfile 2>&1; echo \"caddy-validate-exit \$?\"' \
            | sed 's/^/      /; s/^      caddy-validate-exit /caddy-validate-exit /'" 2>&1)" || rc=$?
    verdict="$(printf '%s\n' "$out" | verdict_of caddy-validate-exit)"
    [ -z "$out" ] || printf '%s\n' "$out" | without_marker caddy-validate-exit | show diagnostics
    ssh_vm "sudo rm -f '${staged}'" >/dev/null
    if [ -z "$verdict" ]; then
        err "caddy validate did not run in ${CADDY_CONTAINER} (exit ${rc}). This is NOT a"
        err "  verdict on the Caddyfile: nothing was validated, and nothing was changed."
        ssh_vm "sudo docker exec '${CADDY_CONTAINER}' rm -f /tmp/Caddyfile.candidate" >/dev/null 2>&1 || true
        return 1
    fi
    if [ "$verdict" -ne 0 ]; then
        err "the repo Caddyfile is NOT valid — caddy rejected it. Its message is above."
        err "  Nothing was changed."
        ssh_vm "sudo docker exec '${CADDY_CONTAINER}' rm -f /tmp/Caddyfile.candidate" >/dev/null 2>&1 || true
        return 1
    fi
    log "      config OK"

    # ── The hostname comparison ────────────────────────────────────────────
    #
    # `caddy adapt` emits the JSON Caddy actually runs. Comparing the hostname
    # sets answers the question the old exclusion reason got wrong: whether
    # pushing would stop serving a name that is served today.
    repo_hosts="$(ssh_vm "sudo docker exec '${CADDY_CONTAINER}' sh -c \"caddy adapt --config /tmp/Caddyfile.candidate --adapter caddyfile 2>/dev/null | grep -oE '\\\"[a-z0-9.-]+\\\\.(bg|io)\\\"' | tr -d '\\\"' | sort -u\"" | tr -d '\r')"
    live_hosts="$(ssh_vm "sudo docker exec '${CADDY_CONTAINER}' sh -c \"caddy adapt --config '${CADDY_CONFIG_IN_CONTAINER}' --adapter caddyfile 2>/dev/null | grep -oE '\\\"[a-z0-9.-]+\\\\.(bg|io)\\\"' | tr -d '\\\"' | sort -u\"" | tr -d '\r')"
    ssh_vm "sudo docker exec '${CADDY_CONTAINER}' rm -f /tmp/Caddyfile.candidate" >/dev/null 2>&1 || true

    if [ -z "$live_hosts" ]; then
        err "could not read the hostnames the LIVE config serves — refusing to push blind."
        err "  An empty answer here is UNKNOWN, not 'serves nothing'."
        return 1
    fi
    log "    hostnames served now : $(echo "$live_hosts" | tr '\n' ' ')"
    log "    hostnames after push : $(echo "$repo_hosts" | tr '\n' ' ')"
    gone="$(comm -23 <(echo "$live_hosts") <(echo "$repo_hosts") | sed '/^$/d' || true)"
    # A hostname is retired on purpose only by NAMING it. CADDY_RETIRE_HOSTS is
    # a space-separated list of the exact names the operator means to stop
    # serving (first used 2026-11-12, retiring the OrangeHRM lab's two vhosts).
    # Anything lost that it does not name is still refused, so the escape hatch
    # cannot hide a hostname nobody meant to drop.
    # shellcheck disable=SC2086  # word-splitting the list is the point
    retire="$(printf '%s\n' ${CADDY_RETIRE_HOSTS:-} | sed '/^$/d' | sort -u)"
    unexpected="$(comm -23 <(echo "$gone") <(echo "$retire") | sed '/^$/d' || true)"
    if [ -n "$unexpected" ]; then
        err "pushing would STOP SERVING: $(echo "$unexpected" | tr '\n' ' ')"
        err "  That is the thing #3589's exclusion reason existed to prevent, and it is"
        err "  checked rather than assumed. Reconcile the repo copy first — or, if"
        err "  retiring a hostname is the point, name it in CADDY_RETIRE_HOSTS."
        return 1
    fi
    if [ -n "$gone" ]; then
        log "    retiring, as CADDY_RETIRE_HOSTS names: $(echo "$gone" | tr '\n' ' ')"
    else
        log "    no hostname is lost"
    fi
    dns_preflight "$repo_hosts" "$live_hosts"
}

# `--force`: without it Caddy ignores a reload of the config it already runs.
# When a host's DNS record appears the file has not changed, and the reload is
# what makes Caddy ask for that host's certificate again.
CADDY_RELOAD="sudo docker exec '${CADDY_CONTAINER}' caddy reload --force --config '${CADDY_CONFIG_IN_CONTAINER}' --adapter caddyfile 2>&1"
# What the closing report says about the edge when caddy_apply failed.
CADDY_OUTCOME="Caddy was not reloaded: it serves what it served before this run."

# caddy_restore <backup> <the hash the live file had before the push>
#
# Put the previous file back, reload, and say whether BOTH happened: a restore
# that fails leaves what the push wrote, perhaps only part of it. It relays a count only, because the
# previous live file is one this repository has never seen.
caddy_restore() {
    local got rc=0
    if [ -z "$2" ]; then
        err "  RESTORE FAILED: there was no earlier file to put back. What the push wrote is still in place."
        CADDY_OUTCOME="THE RESTORE FAILED: there was no earlier file, and what the push wrote is still in place."
        return 0
    fi
    ssh_vm "sudo cp -a '$1' '${CADDY_REMOTE}' && ${CADDY_RELOAD}" 2>&1 | show none || rc=$?
    got="$(ssh_vm "sudo sha256sum '${CADDY_REMOTE}' 2>/dev/null || true" | first_sha)" || got=""
    if [ "$got" = "$2" ] && [ "$rc" -eq 0 ]; then
        log "  restored: the previous file (${2:0:12}) is back and caddy reloaded it"
        CADDY_OUTCOME="The previous file was restored and reloaded: Caddy serves what it served before this run."
    elif [ "$got" = "$2" ]; then
        err "  RESTORE FAILED: the previous file is back, but caddy did not reload it and may still serve the new one."
        CADDY_OUTCOME="THE RESTORE FAILED: the previous file is back, but caddy did not reload it."
    else
        err "  RESTORE FAILED: what the push wrote is still in place. The previous one should be $1."
        CADDY_OUTCOME="THE RESTORE FAILED: what the push wrote is still in place. The previous one should be $1."
    fi
}

# Push the Caddyfile and RELOAD, then prove every hostname still answers.
#
# Rolls back on a file that did not land whole, a failed reload and a hostname
# that stops responding, or cannot be asked. A reload that fails leaves the
# previous config running — Caddy does not accept a bad one — but the FILE would
# then disagree with what is being served, which is drift created by the tool
# whose job is to prevent it.
caddy_apply() {
    local staged backup before rc hosts host code bad
    staged="/tmp/Caddyfile.new.${TS}"
    backup="${CADDY_REMOTE}.bak.${TS}"

    log "backing up ${CADDY_REMOTE} → ${backup}"
    before="$(ssh_vm "sudo sha256sum '${CADDY_REMOTE}' 2>/dev/null || true" | first_sha)"
    ssh_vm "sudo sh -c \"mkdir -p '$(dirname "${CADDY_REMOTE}")' && cp -a '${CADDY_REMOTE}' '${backup}' && chmod 600 '${backup}'\" 2>/dev/null || true"
    # Both empty is a VM with no Caddyfile yet.
    if [ "$(ssh_vm "sudo sha256sum '${backup}' 2>/dev/null || true" | first_sha)" != "$before" ]; then
        err "the backup of ${CADDY_REMOTE} is not a copy of it, so a restore could not work."
        err "  Nothing was pushed."
        return 1
    fi

    log "pushing ${CADDY_REMOTE}"
    # Flattened staging name. `/tmp/${remote_base}.new` would be
    # `/tmp/caddy/Caddyfile.new` for this nested path, and /tmp/caddy does not
    # exist — the mechanical blocker the UNRECONCILED entry named.
    scp_vm "$CADDY_LOCAL" "${staged}"
    if ! place_staged "${staged}" "${CADDY_REMOTE}" "$(sha256sum "$CADDY_LOCAL" | first_sha)"; then
        # A partly written file takes every site down at Caddy's next start.
        err "  restoring ${backup} and reloading again."
        caddy_restore "$backup" "$before"
        return 1
    fi

    log "reloading caddy (keeps listeners and issued certificates)"
    rc=0
    # No `| sed` on the VM: a pipeline's status is its LAST command's and the
    # remote shell sets no pipefail, so `caddy reload | sed` reported sed's
    # success for a rejected reload.
    ssh_vm "${CADDY_RELOAD}" 2>&1 | show diagnostics || rc=$?
    if [ "$rc" -ne 0 ]; then
        err "caddy reload FAILED — restoring ${backup} and reloading again."
        caddy_restore "$backup" "$before"
        return 1
    fi

    # ── Verify, from OUTSIDE ───────────────────────────────────────────────
    #
    # Each hostname is fetched over public HTTPS rather than asked of Caddy's
    # admin API, because the property that matters is that a client can still
    # reach it. Any HTTP status counts as served: these vhosts legitimately
    # answer 200, 302, 401 and 405 depending on what they front, and pinning a
    # code would make this fail on a healthy endpoint. A connection failure
    # gives curl's 000, which is what this is looking for.
    hosts="$(ssh_vm "sudo docker exec '${CADDY_CONTAINER}' sh -c \"caddy adapt --config '${CADDY_CONFIG_IN_CONTAINER}' --adapter caddyfile 2>/dev/null | grep -oE '\\\"[a-z0-9.-]+\\\\.(bg|io)\\\"' | tr -d '\\\"' | sort -u\"" | tr -d '\r')" || hosts=""
    if [ -z "$hosts" ]; then
        err "the hostnames the new file serves could not be read, so none could be asked."
        err "  restoring ${backup} and reloading again."
        caddy_restore "$backup" "$before"
        return 1
    fi
    bad=""
    for host in $hosts; do
        if dns_waiting "$host"; then
            log "    ${host} waits for its DNS record: NOT checked"
            unchecked "$host"
            continue
        fi
        # A hostname this push adds has no certificate until Caddy obtains one
        # after the reload, which takes seconds, so a host that does not answer
        # is asked again before it counts as down (Infleqt Audit 5a).
        for _ in 1 2 3 4 5 6; do
            code="$(ssh_vm "curl -s -o /dev/null -w '%{http_code}' --max-time 20 'https://${host}/' || true" | tr -d '\r')"
            if [ -n "$code" ] && [ "$code" != "000" ]; then break; fi
            sleep 10
        done
        if [ "$code" = "000" ] || [ -z "$code" ]; then
            err "    ${host} -> ${code:-no answer}"
            bad="${bad} ${host}"
        else
            log "    ${host} -> ${code}"
        fi
    done
    if [ -n "$bad" ]; then
        err "these hostnames did not answer after the reload:${bad}"
        err "  restoring ${backup} and reloading again."
        caddy_restore "$backup" "$before"
        return 1
    fi
    if [ -n "$UNCHECKED" ]; then
        log "Caddyfile applied. Every hostname asked answers. NOT checked, waiting for a DNS record:${UNCHECKED}"
    else
        log "Caddyfile applied and every hostname answers."
    fi
}

host_config_apply() {
    local entry local_path remote_path base owner owners=""
    for entry in "${HOST_CONFIG_SET[@]}"; do
        local_path="${entry%%:*}"; remote_path="${entry#*:}"; base="$(basename "$remote_path")"
        case " $owners " in *" $(host_config_owner "$remote_path") "*) ;; *) owners="$owners $(host_config_owner "$remote_path")" ;; esac

        # Back up into ${REMOTE_DIR}, not beside the live file.
        #
        # Two reasons, both about the directory rather than the file. The
        # prune step below walks ${REMOTE_DIR}/*.bak.* and keeps the newest
        # KEEP_BACKUPS, and check-drift.sh fails loudly on anything there
        # readable beyond root — a backup written into /etc/… would inherit
        # neither control and would accumulate, unexamined, forever. And a
        # dead config sitting beside a live one in a directory a daemon owns
        # is a hazard worth not creating, even though this agent names its
        # config as a single file (`-in <path>` in the unit) and so would not
        # read it.
        log "backing up ${remote_path} → ${REMOTE_DIR}/${base}.bak.${TS}"
        ssh_vm "sudo sh -c \"cp -a '${remote_path}' '${REMOTE_DIR}/${base}.bak.${TS}' && chmod 600 '${REMOTE_DIR}/${base}.bak.${TS}'\" 2>/dev/null || true"

        log "pushing ${remote_path}"
        scp_vm "$local_path" "/tmp/${base}.new.${TS}"
        # 644, matching the live mode: no file in this set carries a
        # credential, and each is read by root. The backup above is 600
        # regardless, because a dead copy has no reader to accommodate. The
        # parent is made first: the recorder's script directory does not exist
        # until its first push.
        ssh_vm "sudo install -d -m 755 -o root -g root '$(dirname "$remote_path")'"
        place_staged "/tmp/${base}.new.${TS}" "${remote_path}" "$(sha256sum "$local_path" | first_sha)" 644 || return 1
    done

    # Each owner is activated once, after all its files are in place.
    for owner in $owners; do
        case "$owner" in
            ops-agent) ops_agent_activate || return 1 ;;
            capacity-recorder) recorder_activate || return 1 ;;
            parser-window) parser_window_activate || return 1 ;;
            image-prune) image_prune_activate || return 1 ;;
            backup-watch) backup_watch_activate || return 1 ;;
        esac
    done
}

ops_agent_activate() {
    local entry remote_path="" base compiled
    for entry in "${HOST_CONFIG_SET[@]}"; do
        if [ "$(host_config_owner "${entry#*:}")" = ops-agent ]; then remote_path="${entry#*:}"; break; fi
    done
    [ -n "$remote_path" ] || return 0
    base="$(basename "$remote_path")"
    log "restarting ${OPS_AGENT_UNIT} (no container is touched)"
    if ! ssh_vm "sudo systemctl restart '${OPS_AGENT_UNIT}'"; then
        err "${OPS_AGENT_UNIT} failed to restart after the push. Roll back with:"
        err "  sudo cp -a '${REMOTE_DIR}/${base}.bak.${TS}' '${remote_path}' && sudo systemctl restart ${OPS_AGENT_UNIT}"
        return 1
    fi

    # WIRED IS NOT DELIVERED. `systemctl is-active` goes green for an agent
    # that restarted while keeping its previous pipeline, so assert on the
    # COMPILED collector config instead: the needle comes from the receiver
    # in the file just pushed, so this fails if the push did not take.
    log "verifying the push reached the collector (${OPS_AGENT_COMPILED})"
    # `|| compiled=""` because `set -o pipefail` is on: a transient ssh
    # failure here would otherwise abort the script through the command
    # substitution, AFTER the compose stack has already been applied —
    # killing the run at the one point where its output is what an operator
    # needs. An empty read is UNKNOWN and falls into the failure branch
    # below, which is the safe direction.
    compiled="$(ssh_vm "sudo grep -c -F '${OPS_AGENT_COMPILED_NEEDLE}' '${OPS_AGENT_COMPILED}' 2>/dev/null || echo 0" | tr -d '[:space:]')" \
        || compiled=""
    if [ -z "$compiled" ] || [ "$compiled" = "0" ]; then
        err "${OPS_AGENT_UNIT} restarted but the compiled collector config does not"
        err "  mention '${OPS_AGENT_COMPILED_NEEDLE}'. The push did not take effect."
        err "  Roll back with:"
        err "  sudo cp -a '${REMOTE_DIR}/${base}.bak.${TS}' '${remote_path}' && sudo systemctl restart ${OPS_AGENT_UNIT}"
        return 1
    fi
    log "  OK   the receiver from ${base} is present in the compiled config (${compiled} ref(s))"
}

# Load the recorder's units, enable and start its timer, run one pass now, and
# prove it: the timer enabled and active, that pass's result `success`, and at
# least one row in today's file. A pushed unit nobody reloads is the
# host-config version of an inert deploy.
recorder_activate() {
    local state enabled active result rows
    log "loading ${RECORDER_UNIT}.service and .timer, enabling the timer, running one pass (no container is touched)"
    if ! ssh_vm "sudo systemctl daemon-reload && sudo systemctl enable --now '${RECORDER_UNIT}.timer' \
            && sudo systemctl start '${RECORDER_UNIT}.service'" 2>&1 | show diagnostics; then
        err "${RECORDER_UNIT} did not start after the push. Stop and remove it with the"
        err "  VM apply action retire-capacity-recorder; nothing else depends on it."
        return 1
    fi
    state="$(ssh_vm "systemctl is-enabled '${RECORDER_UNIT}.timer' 2>/dev/null; systemctl is-active '${RECORDER_UNIT}.timer' 2>/dev/null; systemctl show -p Result --value '${RECORDER_UNIT}.service' 2>/dev/null; sudo sh -c \"grep -vc '^#' '${RECORDER_DATA_DIR}'/capacity-\$(date -u +%F).tsv 2>/dev/null || echo 0\"" | tr -d '\r' | tr '\n' ' ')" || state=""
    read -r enabled active result rows <<<"${state:-unknown unknown unknown 0}"
    log "    timer ${enabled:-unknown}/${active:-unknown}, last pass ${result:-unknown}, rows today ${rows:-0}"
    case "${rows:-0}" in '' | *[!0-9]*) rows=0 ;; esac
    if [ "$enabled" != enabled ] || [ "$active" != active ] || [ "$result" != success ] || [ "$rows" -lt 1 ]; then
        err "${RECORDER_UNIT} is installed but not recording. Stop and remove it with the"
        err "  VM apply action retire-capacity-recorder; nothing else depends on it."
        return 1
    fi
    log "  OK   the capacity recorder is enabled and recording"
}

# Load the unnamed-image prune's units and enable its timer, then prove it: the
# timer enabled and active. No pass is run now: the first runs at the timer's
# next 11:47 UTC, and `VM check image-prune` reads what it did.
image_prune_activate() {
    local state enabled active
    log "loading ${PRUNE_UNIT}.service and .timer and enabling the timer (no image is removed now)"
    if ! ssh_vm "sudo systemctl daemon-reload && sudo systemctl enable --now '${PRUNE_UNIT}.timer'" 2>&1 | show diagnostics; then
        err "${PRUNE_UNIT}.timer did not enable. Disable it with:"
        err "  sudo systemctl disable --now ${PRUNE_UNIT}.timer"
        return 1
    fi
    state="$(ssh_vm "systemctl is-enabled '${PRUNE_UNIT}.timer' 2>/dev/null; systemctl is-active '${PRUNE_UNIT}.timer' 2>/dev/null" | tr -d '\r' | tr '\n' ' ')" || state=""
    read -r enabled active <<<"${state:-unknown unknown}"
    log "    timer ${enabled:-unknown}/${active:-unknown}"
    if [ "$enabled" != enabled ] || [ "$active" != active ]; then
        err "${PRUNE_UNIT}.timer is installed but not both enabled and active."
        return 1
    fi
    log "  OK   the unnamed-image prune is enabled"
}

# Load the dump watch's units, enable its timer, run one pass now and prove it:
# the pass fails unless the bucket was read and Cloud Monitoring took the report.
# Its own line is shown: one time and one age.
backup_watch_activate() {
    local state enabled active result
    log "loading ${WATCH_UNIT}.service and .timer, enabling the timer, running one pass (no container is touched)"
    if ! ssh_vm "sudo systemctl daemon-reload && sudo systemctl enable --now '${WATCH_UNIT}.timer' \
            && sudo systemctl start '${WATCH_UNIT}.service'" 2>&1 | show diagnostics; then
        err "${WATCH_UNIT}: one pass did not report. Either the backup bucket could not be read"
        err "  with the key on the VM, or Cloud Monitoring refused the point. Nobody hears of a"
        err "  missed dump until it does. The reason is in: journalctl -u ${WATCH_UNIT}.service"
        return 1
    fi
    state="$(ssh_vm "systemctl is-enabled '${WATCH_UNIT}.timer' 2>/dev/null; systemctl is-active '${WATCH_UNIT}.timer' 2>/dev/null; systemctl show -p Result --value '${WATCH_UNIT}.service' 2>/dev/null" | tr -d '\r' | tr '\n' ' ')" || state=""
    read -r enabled active result <<<"${state:-unknown unknown unknown}"
    log "    timer ${enabled:-unknown}/${active:-unknown}, last pass ${result:-unknown}"
    log "    $(ssh_vm "sudo cat '/var/lib/${WATCH_UNIT}/status' 2>/dev/null" | grep -E '^(newest complete dump|the bucket holds no complete dump)[-A-Za-z0-9:,;() ]*$' | head -n 1 || true)"
    if [ "$enabled" != enabled ] || [ "$active" != active ] || [ "$result" != success ]; then
        err "${WATCH_UNIT} is installed but not both enabled and reporting."
        return 1
    fi
    log "  OK   the dump watch is enabled and reporting"
}

# Enable the parser window's two timers, and prove what they need and what they
# leave. In order, each refusing before the next:
#
#   1. The LIVE compose file defines the service under its profile, and not
#      outside it. A timer that starts a service the file does not define fails
#      every night; one defined outside the profile would already run all day.
#      So the compose file is applied first (`VM apply` apply, then
#      host-config-apply), and this says so when it was not.
#   2. The image is pulled now, so the first window spends no time on 2 GiB.
#   3. The timers are loaded, enabled and started. Starting a TIMER starts no
#      parser: only the 00:15 elapse does.
#   4. Outside the window, the stop is run once, so no parser is left running.
#      Inside it, nothing is stopped: a parse may be under way.
#   5. Both timers enabled and active, and the parser's container count, are
#      read back. Outside the window the count must be 0.
#
# Prints names, states and counts. Compose's own output is discarded.
parser_window_activate() {
    local defs state start_en start_act stop_en stop_act inwin count with_profile without_profile
    local compose_cmd="cd '${REMOTE_DIR}' && sudo docker compose ${ENV_ARGS} -f '${COMPOSE_BASENAME}'"
    log "checking the live compose file defines ${PARSER_SERVICE} under the ${PARSER_PROFILE} profile only"
    defs="$(ssh_vm "${compose_cmd} --profile '${PARSER_PROFILE}' config --services 2>/dev/null | grep -cx '${PARSER_SERVICE}' || true; \
        ${compose_cmd} config --services 2>/dev/null | grep -cx '${PARSER_SERVICE}' || true" | tr -d '\r' | tr '\n' ' ')" || defs=""
    read -r with_profile without_profile <<<"${defs:-x x}"
    if [ "${with_profile:-x}" != 1 ] || [ "${without_profile:-x}" != 0 ]; then
        err "the live compose file does not define ${PARSER_SERVICE} under the ${PARSER_PROFILE} profile alone"
        err "  (with the profile: ${with_profile:-unknown}, without it: ${without_profile:-unknown})."
        err "  Apply the compose file first (VM apply: apply), then re-run host-config-apply."
        err "  The units are in place but NOT enabled, so nothing will start."
        return 1
    fi
    log "pulling the ${PARSER_SERVICE} image (no container is created)"
    if ! ssh_vm "${compose_cmd} --profile '${PARSER_PROFILE}' pull --quiet '${PARSER_SERVICE}' >/dev/null 2>&1"; then
        err "the ${PARSER_SERVICE} image could not be pulled. The timers are NOT enabled."
        return 1
    fi
    log "loading the parser window's units and enabling both timers (no parser is started)"
    if ! ssh_vm "sudo systemctl daemon-reload && sudo systemctl enable --now '${PARSER_START_UNIT}.timer' '${PARSER_STOP_UNIT}.timer'" 2>&1 | show diagnostics; then
        err "the parser window's timers did not enable. Disable them with:"
        err "  sudo systemctl disable --now ${PARSER_START_UNIT}.timer ${PARSER_STOP_UNIT}.timer"
        return 1
    fi
    inwin="$(ssh_vm "h=\$(date -u +%H%M); if [ \$((10#\$h)) -ge 15 ] && [ \$((10#\$h)) -lt 145 ]; then echo in; else echo out; fi" | tr -d '\r')" || inwin=""
    if [ "$inwin" = out ]; then
        log "outside the 00:15-01:45 UTC window: running the stop once"
        ssh_vm "sudo systemctl start '${PARSER_STOP_UNIT}.service'" 2>&1 | show none || true
    else
        log "inside the window (or the clock was unreadable): nothing is stopped"
    fi
    state="$(ssh_vm "systemctl is-enabled '${PARSER_START_UNIT}.timer' 2>/dev/null; systemctl is-active '${PARSER_START_UNIT}.timer' 2>/dev/null; \
        systemctl is-enabled '${PARSER_STOP_UNIT}.timer' 2>/dev/null; systemctl is-active '${PARSER_STOP_UNIT}.timer' 2>/dev/null; \
        sudo docker ps -aq --filter 'label=com.docker.compose.service=${PARSER_SERVICE}' | wc -l" | tr -d '\r' | tr '\n' ' ')" || state=""
    read -r start_en start_act stop_en stop_act count <<<"${state:-unknown unknown unknown unknown x}"
    log "    start timer ${start_en}/${start_act}, stop timer ${stop_en}/${stop_act}, ${PARSER_SERVICE} containers ${count}"
    if [ "$start_en" != enabled ] || [ "$start_act" != active ] || [ "$stop_en" != enabled ] || [ "$stop_act" != active ]; then
        err "the parser window's timers are installed but not both enabled and active."
        return 1
    fi
    if [ "$inwin" = out ] && [ "$count" != 0 ]; then
        err "outside the window, ${PARSER_SERVICE} still has ${count} container(s) after the stop."
        return 1
    fi
    log "  OK   the parser window is enabled"
}

# Every mode below but DRY_RUN reaches the VM, and DRY_RUN never does.
if [ "${DRY_RUN:-0}" != "1" ]; then
    ssh_key_ready
fi

# ── CADDY_ONLY: the other no-service-window path (#3589) ─────────────────
#
# Returns before anything compose-related runs, like HOST_CONFIG_ONLY, so it
# cannot recreate a container even by mistake. It is a separate flag rather
# than a widening of that one because the two activate differently — a systemd
# restart there, a `caddy reload` here — and a single flag covering both would
# make "no service window" depend on which files happened to change.
if [ "${CADDY_ONLY:-0}" = "1" ]; then
    if [ "${DRY_RUN:-0}" = "1" ]; then
        err "CADDY_ONLY=1 and DRY_RUN=1 are mutually exclusive: validating a Caddyfile"
        err "  means running caddy's own binary, which lives in the container on the VM."
        err "  Drop DRY_RUN to preflight against the VM without applying."
        exit 2
    fi
    log "CADDY_ONLY — the Caddyfile only. No container is recreated; caddy is reloaded."
    caddy_preflight || exit 1
    if [ "${CONFIRM:-0}" != "1" ]; then
        log ""
        log "PREFLIGHT ONLY — nothing has been applied. Re-run with CONFIRM=1."
        log "No service window is needed: a reload keeps the listeners and the certs."
        exit 0
    fi
    caddy_apply || exit 1
    log "Caddyfile applied. Verify with deploy/check-drift.sh."
    exit 0
fi

# ── HOST_CONFIG_ONLY: the no-service-window path ─────────────────────────
#
# Returns before anything compose-related runs, so it cannot recreate a
# container even by mistake. It skips the env-file preflight too: these files
# carry no ${VAR} interpolation and no secret, so there is nothing on the host
# for them to depend on.
if [ "${HOST_CONFIG_ONLY:-0}" = "1" ]; then
    if [ "${DRY_RUN:-0}" = "1" ]; then
        err "HOST_CONFIG_ONLY=1 and DRY_RUN=1 are mutually exclusive: validating these"
        err "  files means running the host service's own engine, which only exists on"
        err "  the VM. Drop DRY_RUN to preflight against the VM without applying."
        exit 2
    fi
    log "HOST_CONFIG_ONLY — the host config set only. No container is recreated."
    host_config_preflight || exit 1
    if [ "${CONFIRM:-0}" != "1" ]; then
        log ""
        log "PREFLIGHT ONLY — nothing has been applied. Re-run with CONFIRM=1."
        log "No service window is needed: this path recreates no container."
        exit 0
    fi
    host_config_apply || exit 1
    log "host config applied. Verify with deploy/check-drift.sh."
    exit 0
fi

# ── ROLLBACK: the newest DIFFERENT compose backup, back into service ─────
#
# Every apply keeps `${REMOTE_COMPOSE}.bak.<timestamp>` and prints a one-line
# rollback naming THIS run's timestamp. That line needs a person with a shell on
# the VM; this mode is the same restore for a caller without one (the `VM apply`
# workflow's `rollback`).
#
# It picks the newest backup whose content DIFFERS from the live file, newest by
# the timestamp in its name, which sorts as time. Not simply the newest: every
# CONFIRM apply backs the compose file up, also when it does not change it, so a
# retried apply, or one that pushed only another file, leaves a newest backup
# identical to the live file in front of the one worth restoring. Those are
# skipped and counted. When EVERY backup equals the live file it refuses:
# restoring one would recreate nothing and report a rollback that did not
# happen.
#
# Without CONFIRM=1 it names the backup and validates it with `docker compose
# config` in place (so relative paths resolve as they will). It restores the
# compose file only, as the printed rollback does; the other canonical files,
# the host config and the Caddyfile keep their own backups. The VM then drifts
# from the repo until a revert merges, which check-drift.sh reports.
if [ "${ROLLBACK:-0}" = "1" ]; then
    if [ "${DRY_RUN:-0}" = "1" ] || [ "${CADDY_ONLY:-0}" = "1" ] || [ "${HOST_CONFIG_ONLY:-0}" = "1" ]; then
        err "ROLLBACK=1 restores the compose file and takes no other mode."
        exit 2
    fi
    log "ROLLBACK — the newest backup of ${REMOTE_COMPOSE} that differs from it"
    LSHA="$(ssh_vm "sudo sha256sum '${REMOTE_COMPOSE}' 2>/dev/null || true" | first_sha)"
    # Every backup with its hash, in one call. Only lines of exactly the shape
    # `<64 hex>  <REMOTE_COMPOSE>.bak.<YYYYmmdd-HHMMSS>` are read, so nothing
    # else the remote side prints can become a path; newest first. The awk
    # reads sha256sum's lines, never a backup's content.
    BAK_PREFIX="${REMOTE_COMPOSE}.bak."
    BACKUPS="$(ssh_vm "sudo sh -c 'sha256sum ${BAK_PREFIX}* 2>/dev/null' || true" | tr -d '\r' \
        | awk -v prefix="$BAK_PREFIX" '
            NF == 2 && length($1) == 64 && $1 ~ /^[0-9a-f]+$/ && index($2, prefix) == 1 \
                && substr($2, length(prefix) + 1) ~ /^[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]$/ { print }' \
        | sort -r -k2,2)" || BACKUPS=""
    if [ -z "$BACKUPS" ]; then
        err "no ${COMPOSE_BASENAME}.bak.<timestamp> on the VM — nothing to roll back to."
        exit 1
    fi
    BACKUP=""; BSHA=""; SAME=0
    while read -r sha path; do
        if [ "$sha" = "$LSHA" ]; then SAME=$((SAME + 1)); continue; fi
        BACKUP="$path"; BSHA="$sha"
        break
    done <<<"$BACKUPS"
    log "    live    ${COMPOSE_BASENAME} (${LSHA:0:12})"
    if [ -z "$BACKUP" ]; then
        err "every backup (${SAME}) IS the live file — restoring one would change nothing."
        exit 2
    fi
    log "    backup  $(basename "$BACKUP") (${BSHA:0:12})"
    if [ "$SAME" -gt 0 ]; then
        log "    skipped ${SAME} newer backup(s) identical to the live file (an apply that"
        log "    did not change the compose file still backs it up)"
    fi
    # Once the files bucket has been turned on here, a compose file from before it
    # gives the app no bucket, so every file kept there would be unreadable.
    if ssh_vm "sudo test -f '${REMOTE_DIR}/.env.file-store' && ! sudo grep -qF .env.file-store '${BACKUP}'"; then
        err "this backup is older than the files bucket: with it the app cannot read the files"
        err "kept there. Nothing was changed. To send new files to the disk again, run the"
        err "VM apply action files-bucket-off; to undo another change, merge its revert and apply."
        exit 1
    fi
    pipelock_env_preflight || exit $?
    log "validating the backup on the VM: docker compose config"
    if ! ssh_vm "cd '${REMOTE_DIR}' && sudo docker compose ${ENV_ARGS} -f '$(basename "$BACKUP")' config -q 2>&1" 2>&1 | show compose; then
        err "the backup does not validate against today's env files. Nothing was changed."
        exit 1
    fi
    log "  config OK"
    if [ "${CONFIRM:-0}" != "1" ]; then
        log ""
        log "PREFLIGHT ONLY — nothing has been restored. Re-run with CONFIRM=1, in a"
        log "service window: restoring recreates the containers whose definition changes."
        exit 0
    fi
    log "restoring $(basename "$BACKUP") → ${COMPOSE_BASENAME}"
    ssh_vm "sudo cp -a '${BACKUP}' '${REMOTE_COMPOSE}' && sudo chown root:root '${REMOTE_COMPOSE}'"
    compose_up
    health_verify
    services_verify
    if ! report_unhealthy; then
        err "restored, but what is named above FAILED. The backup is still on the VM."
        exit 1
    fi
    log "rolled back to $(basename "$BACKUP"). The VM now drifts from the repo until a"
    log "revert merges; deploy/check-drift.sh reports it."
    exit 0
fi

# ── DRY_RUN: local only, never reaches the VM ────────────────────────────
#
# WHAT IT PROVES: the compose file is valid YAML and every ${VAR} in it
# resolves. WHAT IT DOES NOT PROVE: that the VM holds the secrets — that is
# the preflight below, and only the preflight can answer it.
#
# The compose file declares `env_file: ./.env.prod`, and `docker compose
# config` errors if that file is absent — a failure that has nothing to do
# with this script's subject but arrives in the same channel as a real
# ':?' guard. Reporting both as one message is how a caller ends up chasing
# a secret that was never missing, so DRY_RUN builds a throwaway project
# directory with an empty .env.prod placeholder and validates THERE, and the
# two failure classes are told apart below.
#
# With no DRY_RUN_ENV_FILE, dummy values are generated for the three
# interpolation variables, so `DRY_RUN=1 deploy/apply.sh` works from a clean
# checkout and is usable in CI.
if [ "${DRY_RUN:-0}" = "1" ]; then
    # Beside the compose file rather than in /tmp, and deliberately: where
    # `docker` is the snap package the CLI has a PRIVATE /tmp, so a project
    # directory under /tmp fails "couldn't find env file" for a file that
    # demonstrably exists. Anywhere docker can read the compose file, it can
    # read a sibling. Gitignored as deploy/.apply-dryrun-*/.
    TMP_PROJECT="$(mktemp -d "${SCRIPT_DIR}/.apply-dryrun-XXXXXX")"
    trap 'rm -rf "$TMP_PROJECT"' EXIT
    cp "$LOCAL_COMPOSE" "${TMP_PROJECT}/${COMPOSE_BASENAME}"
    # Placeholder for the `env_file:` directive only. Never read for values.
    : > "${TMP_PROJECT}/.env.prod"
    # The same for the pipelock overlay, whose `env_file:` is its own file.
    if [ "$PIPELOCK_IN_SET" = "1" ]; then : > "${TMP_PROJECT}/${PIPELOCK_ENV_FILE}"; fi

    if [ -n "${DRY_RUN_ENV_FILE:-}" ]; then
        if [ ! -f "$DRY_RUN_ENV_FILE" ]; then
            err "DRY_RUN_ENV_FILE=$DRY_RUN_ENV_FILE does not exist."
            exit 1
        fi
        INTERP_ENV="$DRY_RUN_ENV_FILE"
        log "DRY_RUN — validating $LOCAL_COMPOSE against $DRY_RUN_ENV_FILE"
    else
        INTERP_ENV="${TMP_PROJECT}/.interp"
        cat > "$INTERP_ENV" <<'DUMMY'
POSTGRES_PASSWORD=dry-run-placeholder
REDIS_PASSWORD=dry-run-placeholder
DATA_ENCRYPTION_KEY=dry-run-placeholder
DUMMY
        log "DRY_RUN — validating $LOCAL_COMPOSE with generated placeholder values"
        log "  (this checks the YAML resolves; it says NOTHING about the VM's secrets)"
    fi

    if OUT="$(docker compose -f "${TMP_PROJECT}/${COMPOSE_BASENAME}" --env-file "$INTERP_ENV" config -q 2>&1)"; then
        log "compose config OK — no VM was contacted."
        exit 0
    fi
    printf '%s\n' "$OUT" >&2
    # Two distinct causes, two distinct messages.
    if printf '%s' "$OUT" | grep -q 'required variable'; then
        err "a ':?' guard fired — the compose file is working as designed, and the"
        err "  variable it names is absent from the env file you passed."
    else
        err "compose config failed for a reason OTHER than a missing variable —"
        err "  read the compose error above; it is about the file, not about secrets."
    fi
    exit 1
fi

# ── Preflight, entirely read-only except for one staged temp file ────────
log "preflight against ${VM_NAME} (${VM_ZONE})"

for entry in "${CANONICAL_SET[@]}"; do
    local_path="${entry%%:*}"
    [ -f "$local_path" ] || { err "canonical file missing from the repo: $local_path"; exit 1; }
done

# 0. The pipelock overlay's own env file, when the overlay is what is applied.
#    Before anything else reads the VM's env files, so its refusal is the one
#    the operator sees.
pipelock_env_preflight || exit $?

# 1. The host env files must exist, and must CARRY the three interpolation
#    variables. We check for the KEY, never the value, and print neither.
ENV_CHECK_CMD="set -e; cd '${REMOTE_DIR}'"
for f in "${ENV_FILES[@]}"; do
    ENV_CHECK_CMD="${ENV_CHECK_CMD}; test -f '${f}' || { echo \"MISSING_ENV_FILE ${f}\"; exit 9; }"
done
ENV_CHECK_CMD="${ENV_CHECK_CMD}; for k in POSTGRES_PASSWORD REDIS_PASSWORD DATA_ENCRYPTION_KEY; do"
ENV_CHECK_CMD="${ENV_CHECK_CMD} if sudo grep -qE \"^\${k}=.\" ${ENV_FILES[*]}; then echo \"PRESENT \${k}\"; else echo \"ABSENT \${k}\"; fi; done"
# NODE_OPTIONS, counted (capacity budget C1). The canonical file states it in
# `environment:` for app and worker, which overrides `env_file:`, so a line in
# .env.prod stops reaching them. A count, never the line.
ENV_CHECK_CMD="${ENV_CHECK_CMD}; echo \"COUNT NODE_OPTIONS \$(sudo grep -c '^NODE_OPTIONS=' .env.prod || true)\""

log "checking the host env files carry the three interpolation variables (key names only)"
ENV_REPORT="$(ssh_vm "$ENV_CHECK_CMD")" || {
    err "could not read the env files on ${VM_NAME}. Check gcloud auth / VM state."
    exit 1
}
# Only the lines the command above writes, so nothing else the remote shell
# says can ride along into a public log.
printf '%s\n' "$ENV_REPORT" | grep -E '^((PRESENT|ABSENT|MISSING_ENV_FILE) [A-Za-z0-9_.]+|COUNT [A-Z_]+ [0-9]+)$' | sed 's/^/    /' || true
NODE_OPTIONS_LINES="$(printf '%s\n' "$ENV_REPORT" | awk '$1 == "COUNT" && $2 == "NODE_OPTIONS" { print $3 }')"
if [ -n "$NODE_OPTIONS_LINES" ] && [ "$NODE_OPTIONS_LINES" != "0" ]; then
    warn ".env.prod sets NODE_OPTIONS (${NODE_OPTIONS_LINES} line(s)). The canonical file's"
    warn "  environment: for app and worker overrides it, so it no longer reaches them."
    warn "  Fold any flag it carried into deploy/docker-compose.prod.yml in a PR first."
fi

if printf '%s' "$ENV_REPORT" | grep -q '^ABSENT '; then
    err "an interpolation variable is absent from ${REMOTE_DIR}/{${ENV_FILES[0]},${ENV_FILES[1]}}."
    err ""
    err "  This is the fail-fast working, not a script bug — the compose file holds no"
    err "  literals, so a variable it cannot resolve is a deploy that must not start."
    err ""
    err "  REDIS_PASSWORD in particular has never existed as a standalone key on this"
    err "  host: Redis auth reaches the app inside REDIS_URL. The compose file needs it"
    err "  by itself for --requirepass and REDISCLI_AUTH. An operator adds it to"
    err "  ${REMOTE_DIR}/.env.prod, set to the credential already embedded in REDIS_URL"
    err "  (verified identical to the live --requirepass on 2026-09-24). Do that by hand;"
    err "  this script does not write secret files."
    exit 1
fi

# 2. Stage the new compose beside the live one and validate it THERE, so the
#    relative bind-mount and env_file paths resolve exactly as they will at
#    `up` time. Nothing live is touched: the live file still has its name.
STAGED="${REMOTE_COMPOSE}.new.${TS}"
log "staging ${LOCAL_COMPOSE} → ${VM_NAME}:${STAGED}"
LOCAL_COMPOSE_SHA="$(sha256sum "$LOCAL_COMPOSE" | first_sha)"
scp_vm "$LOCAL_COMPOSE" "/tmp/${COMPOSE_BASENAME}.new.${TS}"
place_staged "/tmp/${COMPOSE_BASENAME}.new.${TS}" "${STAGED}" "$LOCAL_COMPOSE_SHA" || exit 1

cleanup_staged() { ssh_vm "sudo rm -f '${STAGED}'" >/dev/null 2>&1 || true; }

log "validating on the VM: docker compose config (this is where a ':?' guard fires)"
if ! ssh_vm "cd '${REMOTE_DIR}' && sudo docker compose ${ENV_ARGS} -f '$(basename "$STAGED")' config -q 2>&1" 2>&1 | show compose; then
    err "docker compose config FAILED on the VM. Nothing was changed — the live file"
    err "  still has its own name and every container is untouched."
    cleanup_staged
    exit 1
fi
log "  config OK — every \${VAR} resolved"

# 3. Show what `up -d` would actually do. Compose's own --dry-run simulates
#    the API calls, so this names the containers that would be recreated
#    without creating any. Advisory: an older compose without --dry-run just
#    warns rather than blocking the apply.
#
#    One error here is the simulation's, not the apply's. The dry run resolves
#    each image at its registry (`Image <ref> Pulled` means the registry
#    answered for that tag) but downloads nothing, and the simulated container
#    create then inspects the image LOCALLY. So a service whose image is new to
#    the VM reads `Container <name> Error` with the class `no such image`
#    (reproduced with compose v5.6.1, and the shape `VM apply` run 43761627105
#    printed for postgres on 2026-11-15). A real `up -d` pulls first. An image
#    the registry does not have fails at its `Image` line instead, as
#    `manifest unknown` or `pull access denied`, and no note is printed for it.
log "simulating the apply (docker compose up -d --dry-run)"
if dry_run_out="$(ssh_vm "cd '${REMOTE_DIR}' && sudo docker compose ${ENV_ARGS} -f '$(basename "$STAGED")' up -d --dry-run 2>&1 | sed 's/^/    /'" 2>&1 | show compose)"; then
    printf '%s\n' "$dry_run_out"
    if printf '%s\n' "$dry_run_out" | grep -qi 'no such image'; then
        log "  note: 'no such image' under --dry-run is the simulation's: it resolves an image at"
        log "  its registry but downloads nothing, so an image new to this VM is not there to"
        log "  inspect. The real apply pulls it first. Check its Image line above reads Pulled."
    fi
else
    printf '%s\n' "$dry_run_out"
    warn "up --dry-run was not usable on this host — continuing without the simulation."
fi

# 4. The other canonical files: report whether each would change.
log "other canonical files (pushed alongside the compose file):"
for entry in "${CANONICAL_SET[@]:1}"; do
    local_path="${entry%%:*}"; remote_base="${entry##*:}"
    lsha="$(sha256sum "$local_path" | first_sha)"
    rsha="$(ssh_vm "sudo sha256sum '${REMOTE_DIR}/${remote_base}' 2>/dev/null || true" | first_sha)"
    if [ "$lsha" = "$rsha" ]; then
        log "    unchanged  ${remote_base} (${lsha:0:12})"
    else
        log "    WOULD CHANGE ${remote_base}: repo ${lsha:0:12} → VM ${rsha:0:12}"
    fi
done

# 5. The host config set: report, and validate with the owning service's engine.
if ! host_config_preflight; then
    cleanup_staged
    exit 1
fi

# 5b. The Caddyfile: report, validate with caddy's own binary, and refuse a
#     push that would stop serving a hostname that is served today.
if ! caddy_preflight; then
    cleanup_staged
    exit 1
fi

if [ "${CONFIRM:-0}" != "1" ]; then
    log ""
    log "PREFLIGHT ONLY — nothing has been applied."
    log "The staged file has been removed. Re-run with CONFIRM=1 to apply, in a"
    log "service window: applying recreates containers (expect a short 502 on app)."
    cleanup_staged
    exit 0
fi

# ── Apply ────────────────────────────────────────────────────────────────
log "backing up ${REMOTE_COMPOSE} → ${REMOTE_COMPOSE}.bak.${TS}"
# `cp -a` preserves the SOURCE's mode, so a backup of a 600 file is already
# 600 — but only if the source is. Backups written by any other path, and the
# ones already on the VM, were 644: #2889 found 7 `.env.prod.bak.*` world
# readable, each a complete credential set, three of whose secrets were still
# live five months later.
#
# Chmod is applied EXPLICITLY rather than trusted from `cp -a`, because the
# property that matters — a dead copy of a config file is readable only by
# root — should not depend on the live file's mode being right at the moment
# the copy is taken.
ssh_vm "sudo cp -a '${REMOTE_COMPOSE}' '${REMOTE_COMPOSE}.bak.${TS}' && sudo chmod 600 '${REMOTE_COMPOSE}.bak.${TS}'"

log "installing the validated file"
place_staged "${STAGED}" "${REMOTE_COMPOSE}" "$LOCAL_COMPOSE_SHA" || exit 1

for entry in "${CANONICAL_SET[@]:1}"; do
    local_path="${entry%%:*}"; remote_base="${entry##*:}"
    log "pushing ${remote_base}"
    ssh_vm "sudo sh -c \"cp -a '${REMOTE_DIR}/${remote_base}' '${REMOTE_DIR}/${remote_base}.bak.${TS}' && chmod 600 '${REMOTE_DIR}/${remote_base}.bak.${TS}'\" 2>/dev/null || true"
    scp_vm "$local_path" "/tmp/${remote_base}.new.${TS}"
    place_staged "/tmp/${remote_base}.new.${TS}" "${REMOTE_DIR}/${remote_base}" "$(sha256sum "$local_path" | first_sha)" || exit 1
done

# The host config set, before the prune below so the backup it writes is
# covered by the same retention.
#
# A failure here does NOT abort the deploy. The compose file has already been
# pushed by this point, so returning early would leave the VM holding a
# compose file that was never applied — drift created by the tool whose job is
# to prevent it. It is recorded instead and reported with the health result at
# the end, which is also where an operator is already looking.
HOST_CONFIG_FAILED=0
host_config_apply || HOST_CONFIG_FAILED=1

# The Caddyfile, on the same terms and for the same reason: the compose file is
# already pushed by this point, so a failure here is recorded and reported with
# the health result rather than aborting into a half-applied VM. `caddy_apply`
# puts its own backup back and reports whether that worked (CADDY_OUTCOME).
CADDY_FAILED=0
caddy_apply || CADDY_FAILED=1

# ── Prune ──────────────────────────────────────────────────────────────────
#
# Keep the last KEEP_BACKUPS per basename, delete the rest (#2889).
#
# Unbounded retention of dead config buys nothing. The rollback command this
# script prints names THIS run's timestamp, so the only backup an operator is
# ever told to use is the newest one; older copies are reachable only by
# someone who goes looking, and each `.env.prod.bak.*` is a complete
# credential set that ages into a set nobody remembers rotating.
#
# `shred` rather than `rm`: these are credential files on a VM whose disk is a
# GCE persistent disk, and the cost of overwriting a handful of small files is
# nothing next to leaving them recoverable.
#
# Candidates are listed with `find`, not `ls *.bak.*`: a shell glob does not
# match a leading dot, so `.env.prod.bak.*` — the files named above as the
# reason for pruning at all — were never pruned (#5308). The per-base `ls`
# below is safe, because its pattern starts with the base's own leading dot.
# tests/unit/deploy-apply-backup-prune.test.ts runs this block.
KEEP_BACKUPS="${KEEP_BACKUPS:-5}"
log "pruning backups, keeping the newest ${KEEP_BACKUPS} per file"
ssh_vm "sudo sh -c '
  cd \"${REMOTE_DIR}\" 2>/dev/null || exit 0
  for base in \$(find . -maxdepth 1 -type f -name \"*.bak.*\" 2>/dev/null | sed -e \"s|^\\./||\" -e \"s/\\.bak\\..*//\" | sort -u); do
    ls -1t \"\$base\".bak.* 2>/dev/null | tail -n +\$((${KEEP_BACKUPS} + 1)) | while read -r old; do
      shred -u \"\$old\" 2>/dev/null || rm -f \"\$old\"
    done
  done
'"

compose_up
health_verify
services_verify

ROLLBACK="gcloud compute ssh ${VM_NAME} --zone ${VM_ZONE} --tunnel-through-iap --command \"sudo cp -a '${REMOTE_COMPOSE}.bak.${TS}' '${REMOTE_COMPOSE}' && cd '${REMOTE_DIR}' && sudo docker compose${ENV_ARGS} -f '${COMPOSE_BASENAME}' up -d\""

# Every part that failed is named before the one exit, so none hides another.
FAILED=0
log "── result ──"
if report_unhealthy; then
    log "containers and origins: none failed"
else
    FAILED=1
    err "  A rollback helps only if THIS run's compose change caused it; an origin that"
    err "  did not answer before the run will not answer after one. To roll back:"
    printf '  %s\n' "$ROLLBACK" >&2
    err "  or ROLLBACK=1 CONFIRM=1 deploy/apply.sh (the VM apply workflow's 'rollback'),"
    err "  which restores the newest backup that differs from the live file: this"
    err "  run's, when this run changed the compose file."
fi

if [ "$HOST_CONFIG_FAILED" = "1" ]; then
    FAILED=1
    err "host config: FAILED. Read the host-config errors above: what is broken is"
    err "  whatever that service does (for the ops agent: log export, silently)."
    err "  Fix the file and re-run with HOST_CONFIG_ONLY=1 CONFIRM=1 — no service"
    err "  window is needed for that path."
else
    log "host config: applied"
fi

if [ "$CADDY_FAILED" = "1" ]; then
    FAILED=1
    err "Caddyfile: FAILED, so the repo copy has not landed. ${CADDY_OUTCOME}"
    err "  Fix the file and re-run with CADDY_ONLY=1 CONFIRM=1 — no service window is"
    err "  needed for that path."
else
    log "Caddyfile: applied"
fi

[ "$FAILED" = "0" ] || exit 1

log "deploy OK. Verify with deploy/check-drift.sh. Rollback command if needed later:"
printf '  %s\n' "$ROLLBACK"
