#!/bin/bash
# The memory gate of the client data import (docs/implementation-notes/2026-12-27-audit-dataset-large-imports.md):
# the BUILT worker, held to a container's memory and one CPU, imports a generated
# file while other jobs run beside it.
#
#   run.sh <name> <mix|wait|people> <csv|xlsx> <rows>   then: node sum.mjs $GATE_DIR/<name>
#
# `wait` runs the import alone; `people` beside the ordinary reads and writes of
# two workspaces, from two minutes before it to one after: node people-sum.mjs $GATE_DIR/<name>.
# Not from 23:45 to 05:30 UTC: imports pause then.
# Needs root (it makes a cgroup v1 group and removes it), `node scripts/build-worker.mjs`,
# a Postgres and a Redis of its own: DATABASE_URL, DATABASE_URL_TEST, DIRECT_DATABASE_URL, REDIS_URL.
#   GATE_DIR       where results and stored files go (about 5 GB while it runs)
#   GATE_LIMIT_MB  1024, production's mem_limit
#   GATE_NODE      the node to run; with GATE_ROOT, a path inside that directory
#   GATE_ROOT      production's base image unpacked (node:24.23-alpine), to run it with musl
#   GATE_MOUNT     another directory it needs there, as when node_modules is of links
set -euo pipefail
NAME=$1 MODE=$2 KIND=$3 ROWS=$4
REPO=$(cd "$(dirname "$0")/../.." && pwd); HERE=$REPO/scripts/dataset-memory
export GATE_OUT=$GATE_DIR/$NAME; FILES=$GATE_DIR/files; rm -rf "$GATE_OUT"; mkdir -p "$GATE_OUT" "$FILES"
LIMIT=$((${GATE_LIMIT_MB:-1024} * 1048576)); SQL=${DATABASE_URL%\?*}
MEM=/sys/fs/cgroup/memory/dataset-memory CPU=/sys/fs/cgroup/cpu/dataset-memory

export GATE_SERVICES_PORT=5988 AI_EMBED_LOCAL_DIMENSIONS=384 AI_EMBED_LOCAL_MODEL=stand-in VECTOR_STORE_BACKEND=pgvector
export AI_EMBED_LOCAL_BASE_URL=http://127.0.0.1:$GATE_SERVICES_PORT DOC_PARSER_BASE_URL=http://127.0.0.1:$GATE_SERVICES_PORT
export SKIP_ENV_VALIDATION=1 STORAGE_PROVIDER=${STORAGE_PROVIDER:-local} FILE_STORAGE_ROOT=$FILES
export DATA_ENCRYPTION_KEY=${DATA_ENCRYPTION_KEY:-$(printf 'measure-only-%.0s' 1 2 3 4)} AUTH_SECRET=${AUTH_SECRET:-$(printf 'measure-only-%.0s' 1 2 3 4)}

mkdir -p $MEM $CPU
echo $LIMIT > $MEM/memory.limit_in_bytes; echo 0 > $MEM/memory.swappiness
echo 100000 > $CPU/cpu.cfs_period_us; echo 100000 > $CPU/cpu.cfs_quota_us
echo 0 > $MEM/memory.max_usage_in_bytes; echo 0 > $MEM/memory.failcnt

worker() (
    echo $BASHPID > $MEM/tasks; echo $BASHPID > $CPU/tasks; cd "$REPO"
    export NODE_ENV=production NODE_OPTIONS="--max-old-space-size=576 --import=$HERE/watch-worker.mjs"
    if [ -n "${GATE_ROOT:-}" ]; then
        exec unshare -m --propagation private bash -c '
            for d in "$1" "$2" /proc /dev $5; do mkdir -p "$3$d"; mount --rbind "$d" "$3$d"; done
            cp /etc/hosts /etc/resolv.conf "$3/etc/"
            exec chroot "$3" /bin/busybox sh -c "cd \"$1\" && exec \"$4\" dist/worker.mjs"
        ' _ "$REPO" "$GATE_DIR" "$GATE_ROOT" "$GATE_NODE" "${GATE_MOUNT:-}"
    fi
    exec "$GATE_NODE" dist/worker.mjs
)

# Every half second: the process as the kernel counts it, and the container as Docker does.
watch() {
    local p; : > "$GATE_OUT/memory.log"
    while p=$(head -1 $MEM/cgroup.procs 2>/dev/null) && [ -n "$p" ]; do
        awk -v t="$(date -u +%T)" -v u="$(cat $MEM/memory.usage_in_bytes)" -v f="$(cat $MEM/memory.failcnt)" '
            FILENAME ~ /status/ && $1 ~ /^(VmHWM|VmRSS|RssAnon|RssFile):/ { s[$1] = int($2 / 1024) }
            FILENAME ~ /stat$/ { v[$1] = $2 } FILENAME ~ /oom_control/ && $1 == "oom_kill" { k = $2 }
            END { m = 1048576; printf "%s hwm=%d rss=%d anon=%d file=%d held=%d docker=%d usage=%d failcnt=%d kills=%d\n", t, s["VmHWM:"], s["VmRSS:"], s["RssAnon:"], s["RssFile:"],
                (u - v["total_active_file"] - v["total_inactive_file"]) / m, (u - v["total_inactive_file"]) / m, u / m, f, k }
        ' /proc/$p/status $MEM/memory.stat $MEM/memory.oom_control >> "$GATE_OUT/memory.log" 2>/dev/null || true
        sleep 0.5
    done
}

tidy() {
    touch "$GATE_OUT/stop"; sleep 3; kill $(jobs -p) 2>/dev/null || true
    while grep -q . $MEM/tasks; do kill -9 $(cat $MEM/cgroup.procs) 2>/dev/null || true; sleep 0.5; done
    rmdir $MEM $CPU || true
}
trap tidy EXIT

node "$HERE/services.mjs" > "$GATE_OUT/services.log" 2>&1 &
npx tsx "$HERE/prepare.ts" "$KIND" "$ROWS" > "$GATE_OUT/prepare.log" 2>&1 || { cat "$GATE_OUT/prepare.log"; exit 1; }
DATASET=$(grep -o '"dataset":"[^"]*' "$GATE_OUT/prepare.log" | cut -d'"' -f4)
if [ "$MODE" = people ]; then
    env -u REDIS_URL npx tsx "$HERE/people.ts" > "$GATE_OUT/people.log" 2>&1 & sleep 120
fi
worker > "$GATE_OUT/worker.log" 2>&1 &
sleep 1; watch &
npx tsx "$HERE/beside.ts" "$MODE" > "$GATE_OUT/beside.log" 2>&1 &
while sleep 2; do
    now=$(psql "$SQL" -Atc "select concat_ws(' ', status, \"rowsChecked\", \"rowsStored\", coalesce(\"failureCode\", '-'), \"endedAt\" - \"startedAt\", coalesce(\"summaryStatus\", '-'), \"nextTryAt\") from \"AuditDataset\" where id = '$DATASET'")
    echo "$(date -u +%T) $now" >> "$GATE_OUT/import.log"
    case "$now" in *READY*|*FAILED*|*REFUSED*|*PARTIAL*) break ;; esac
    grep -q . $MEM/tasks || { echo "THE WORKER IS GONE" >> "$GATE_OUT/import.log"; break; }
done
[ "$MODE" != people ] || sleep 60
df -h "$GATE_DIR" | tail -1 >> "$GATE_OUT/import.log"
psql "$SQL" -Atc "select pg_size_pretty(pg_database_size(current_database()))" >> "$GATE_OUT/import.log"
