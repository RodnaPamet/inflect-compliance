#!/bin/bash
# The machine around a run (docs/implementation-notes/2026-12-28-audit-dataset-hardening.md):
# a Postgres of its own with production's memory, CPUs and settings, on a disk held
# to a 99 GB balanced one, continuous backup's receiver with its own command, and a
# STAND-IN for its upload. It runs `run.sh` with the arguments given and removes it all.
#
#   machine.sh <name> <people|wait> <csv|xlsx> <rows>
#   then: node people-sum.mjs $GATE_DIR/<name>, node backup-sum.mjs $GATE_DIR/<name>
#
# Needs root, cgroup v1, a user `postgres`, and what run.sh needs but the database.
# The disk is a loop file held at the ROOT of blkio: cgroup v1 does not hold back
# what a group writes through the page cache, so a limit on Postgres's own group
# holds nothing. Without PgBouncer: the note names its settings.
#   GATE_DIR      also gets the disk's file (12 GB at most); `postgres` must be able to reach it
#   PG_BIN        /usr/lib/postgresql/16/bin
#   DISK_MB_S     168, DISK_OPS 3600: recalled figures of such a disk, not measured
#   SEND_SECONDS  3 and SEND_MB_S 40: how long one log segment takes to the bucket. ASSUMED
# While $GATE_DIR/hold exists nothing is sent, as when the bucket is away.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); OUT=$GATE_DIR/$1
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin} PORT=${PG_PORT:-5499}
DISK=$GATE_DIR/disk.img AT=$GATE_DIR/disk SPOOL=$GATE_DIR/disk/spool SLOT=continuous_backup
MEM=/sys/fs/cgroup/memory/dataset-db CPU=/sys/fs/cgroup/cpu/dataset-db BLKIO=/sys/fs/cgroup/blkio
RECEIVER=dataset-receiver LOOP='' BESIDE=()
sql() { psql "postgresql://test@127.0.0.1:$PORT/postgres" -XqAt -c "$1"; }
as_postgres() { setpriv --reuid=postgres --regid=postgres --init-groups "$@"; }
# held <memory group> <cpu group> <command>: in those groups, as postgres.
held() ( echo $BASHPID > "$1/tasks"; echo $BASHPID > "$2/tasks"; shift 2; exec setpriv --reuid=postgres --regid=postgres --init-groups "$@" )
group() { mkdir -p "$1" "$2"; echo $(($3 * 1048576)) > "$1/memory.limit_in_bytes"; echo 100000 > "$2/cpu.cfs_period_us"; echo "$4" > "$2/cpu.cfs_quota_us"; }

tidy() {
    kill "${BESIDE[@]}" 2> /dev/null || true
    kill $(cat "${MEM%/*}/$RECEIVER/cgroup.procs" 2> /dev/null) 2> /dev/null || true
    as_postgres "$PG_BIN/pg_ctl" -D "$AT/data" -m immediate -w stop > /dev/null || true
    sleep 1; umount "$AT" || true
    if [ -n "$LOOP" ]; then
        for limit in read_bps write_bps read_iops write_iops; do echo "$DEVICE 0" > "$BLKIO/blkio.throttle.${limit}_device"; done
        losetup -d "$LOOP"
    fi
    rm -rf "$DISK" "$AT" "$GATE_DIR/sent.stamp"
    rmdir "$MEM" "$CPU" "${MEM%/*}/$RECEIVER" "${CPU%/*}/$RECEIVER" || true
}
trap tidy EXIT

mkdir -p "$AT" "$OUT"; truncate -s 12G "$DISK"; mkfs.ext4 -q "$DISK"
LOOP=$(losetup -f --show "$DISK"); mount "$LOOP" "$AT"; DEVICE=$(lsblk -dno MAJ:MIN "$LOOP" | tr -d ' ')
install -d -m 700 -o postgres "$AT/data" "$SPOOL"; chmod o+x "$AT"
as_postgres "$PG_BIN/initdb" -D "$AT/data" -U test -A trust -E UTF8 --locale=C.UTF-8 > /dev/null
group "$MEM" "$CPU" 2048 150000
held "$MEM" "$CPU" "$PG_BIN/pg_ctl" -D "$AT/data" -o "-p $PORT -k /tmp" -l "$AT/data/log" -w start > /dev/null
# The backup's own settings and slot (deploy/continuous-backup/continuous-backup.sh).
sql "ALTER SYSTEM SET max_slot_wal_keep_size = '4096MB'"; sql "ALTER SYSTEM SET archive_timeout = '60s'"; sql 'SELECT pg_reload_conf()' > /dev/null
sql 'CREATE ROLE app_user NOLOGIN'; sql 'CREATE ROLE postgres NOLOGIN'; sql 'CREATE DATABASE measured'
export DATABASE_URL="postgresql://test@127.0.0.1:$PORT/measured?schema=public"
export DATABASE_URL_TEST=$DATABASE_URL DIRECT_DATABASE_URL=$DATABASE_URL
(cd "$HERE/../.." && npx prisma migrate deploy > "$OUT.migrate.log" 2>&1)
sql 'CHECKPOINT'

for limit in read_bps write_bps; do echo "$DEVICE $((${DISK_MB_S:-168} * 1000000))" > "$BLKIO/blkio.throttle.${limit}_device"; done
for limit in read_iops write_iops; do echo "$DEVICE ${DISK_OPS:-3600}" > "$BLKIO/blkio.throttle.${limit}_device"; done
sql "SELECT pg_create_physical_replication_slot('$SLOT', true)" > /dev/null
group "${MEM%/*}/$RECEIVER" "${CPU%/*}/$RECEIVER" 256 50000
held "${MEM%/*}/$RECEIVER" "${CPU%/*}/$RECEIVER" pg_receivewal -h 127.0.0.1 -p "$PORT" -U test -w -D "$SPOOL" --slot "$SLOT" --no-loop -Z gzip:1 > /dev/null 2>&1 &

# `send`, every 30 seconds: its heartbeat, then the finished segments one by one.
SENT=$GATE_DIR/sent.stamp; touch "$SENT"
while true; do
    sql "SELECT pg_logical_emit_message(true, '$SLOT', '')" > /dev/null || true
    for segment in "$SPOOL"/*.gz; do
        [ -f "$segment" ] && [ ! -e "$GATE_DIR/hold" ] || continue
        sleep "$(awk -v b="$(stat -c %s "$segment")" -v s="${SEND_SECONDS:-3}" -v r="${SEND_MB_S:-40}" 'BEGIN { print s + b / r / 1e6 }')"
        # The bucket dates a segment when it arrives, and the watch asks that date.
        touch "$SENT"; rm -f "$segment"
    done
    sleep 30
done 2> /dev/null &
BESIDE+=($!)
# What the watch asks, and how long the oldest segment has waited.
while true; do
    oldest=$(find "$SPOOL" -name '*.gz' -printf '%T@\n' 2> /dev/null | sort -n | head -1 | cut -d. -f1); now=$(date +%s)
    echo "$(date -u +%T) $(sql "SELECT concat_ws(' ', (pg_current_wal_lsn() - '0/0')::bigint / 1048576, (pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) / 1048576)::int, wal_status) FROM pg_replication_slots" || echo '- - -') $(du -sm "$SPOOL" | cut -f1) $(find "$SPOOL" -name '*.gz' | wc -l) $((now - ${oldest:-$now})) $((now - $(stat -c %Y "$SENT")))" >> "$OUT.backup.log" || true
    sleep 2
done 2> /dev/null &
BESIDE+=($!)

"$HERE/run.sh" "$@"
# Until everything is sent.
until [ "$(find "$SPOOL" -name '*.gz' | wc -l)" -le 1 ]; do sleep 5; done
mv "$OUT.backup.log" "$OUT/backup.log"; mv "$OUT.migrate.log" "$OUT/migrate.log"
