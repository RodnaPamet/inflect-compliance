#!/usr/bin/env bash
#
# The document parser's nightly window (ragflow.md Phase 1.3; the capacity
# budget's window rule, owner 2026-11-13).
#
#   inflect-parser-window.sh start   # 00:15 UTC: start `docling`, wait for health
#   inflect-parser-window.sh stop    # 01:45 UTC, and hourly as a backstop:
#                                    # remove `docling` (rm --stop), so nothing of
#                                    # it survives the window
#
# Run as root by inflect-parser-start.service / inflect-parser-stop.service,
# which their timers start. Installed 0644 and run through bash, like the
# capacity recorder, by deploy/apply.sh's host config set.
#
# THE SERVICE IS NAMED, NEVER CHOSEN. Every compose call names `docling` and
# the `parser` profile, so a window can start or remove that one container and
# nothing else: `up -d --no-deps docling` touches no other service, and
# `rm --stop --force docling` removes only it. Never `down`, which would take
# the whole stack with it.
#
# START REFUSES OUTSIDE THE WINDOW. The timer fires at 00:15, but a person can
# start the unit by hand, so the script checks the clock itself: before 00:15
# or at/after 01:45 UTC it starts nothing and says so.
#
# PRINTS NAMES AND STATES ONLY. Its output goes to the journal; compose's own
# output (which can echo configuration) is discarded, and what is printed is
# the service name, a health state, a count or a time.
#
set -euo pipefail

ACTION="${1:?start|stop}"
REMOTE_DIR="${PARSER_REMOTE_DIR:-/opt/inflect}"
SERVICE="docling"
PROFILE="parser"
# The window, as HHMM in UTC. Start is inclusive, end exclusive.
WINDOW_START=0015
WINDOW_END=0145
HEALTH_WAIT_SECONDS="${PARSER_HEALTH_WAIT_SECONDS:-600}"

say() { printf 'parser-window: %s\n' "$*"; }

cd "$REMOTE_DIR"

# Both env files, as apply.sh passes them: compose interpolates the whole file
# (the other services' `:?` guards included) before it acts on one service.
compose() {
    docker compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml --profile "$PROFILE" "$@"
}

in_window() {
    local now
    # PARSER_NOW_HHMM is the test seam (tests/guards/parser-window.test.ts),
    # as CAPACITY_NOW is the recorder's; the units never set it.
    now="${PARSER_NOW_HHMM:-$(date -u +%H%M)}"
    [ "$((10#$now))" -ge "$((10#$WINDOW_START))" ] && [ "$((10#$now))" -lt "$((10#$WINDOW_END))" ]
}

# The container compose holds for the service, running or not: 0 or 1 id.
# `awk 'NR == 1'` reads to the end, so the writer never meets a closed pipe
# (`head -n 1` would, and under pipefail that fails the call: see start).
container_id() { compose ps -a -q "$SERVICE" 2>/dev/null | awk 'NR == 1'; }

case "$ACTION" in
start)
    if ! in_window; then
        say "refusing to start ${SERVICE}: the time is outside the 00:15-01:45 window"
        exit 0
    fi
    # The definition must be under the profile, or a plain `up -d` would run it
    # all day. Read from the live file, by service name only.
    # Each list is read WHOLE before it is matched. `config --services |
    # grep -q` was a race under pipefail: grep exits at its first match, the
    # writer dies of SIGPIPE, and the pipeline reports failure whatever grep
    # found, so a defined service could read as undefined and, worse, one
    # defined outside the profile as not.
    with_profile="$(compose config --services 2>/dev/null)" || {
        say "the live compose file did not validate; nothing started"
        exit 1
    }
    without_profile="$(docker compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml config --services 2>/dev/null)" || {
        say "the live compose file did not validate; nothing started"
        exit 1
    }
    if ! grep -qx "$SERVICE" <<<"$with_profile"; then
        say "the live compose file defines no ${SERVICE} service under the ${PROFILE} profile; nothing started"
        exit 1
    fi
    if grep -qx "$SERVICE" <<<"$without_profile"; then
        say "${SERVICE} is defined OUTSIDE the ${PROFILE} profile, so it would run all day; nothing started"
        exit 1
    fi
    say "starting ${SERVICE}"
    compose up -d --no-deps "$SERVICE" >/dev/null 2>&1 || { say "compose could not start ${SERVICE}"; exit 1; }
    id="$(container_id)"
    [ -n "$id" ] || { say "${SERVICE} has no container after start"; exit 1; }
    waited=0
    while :; do
        health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" 2>/dev/null || echo unknown)"
        case "$health" in
            healthy) say "${SERVICE} healthy after ${waited}s"; exit 0 ;;
            unhealthy) break ;;
        esac
        [ "$waited" -lt "$HEALTH_WAIT_SECONDS" ] || break
        sleep 5
        waited=$((waited + 5))
    done
    # A parser that never became healthy holds 3 GB for nothing and would read
    # to the worker as an outage all window. Remove it; tonight's documents wait.
    say "${SERVICE} not healthy after ${waited}s (state: ${health}); removing it"
    compose rm --stop --force "$SERVICE" >/dev/null 2>&1 || true
    exit 1
    ;;
stop)
    id="$(container_id)"
    if [ -z "$id" ]; then
        say "${SERVICE} is not present; nothing to stop"
        exit 0
    fi
    compose rm --stop --force "$SERVICE" >/dev/null 2>&1 || true
    if [ -n "$(container_id)" ]; then
        say "${SERVICE} is STILL present after rm --stop"
        exit 1
    fi
    say "${SERVICE} stopped and removed"
    ;;
*)
    say "unknown action: ${ACTION}"
    exit 2
    ;;
esac
