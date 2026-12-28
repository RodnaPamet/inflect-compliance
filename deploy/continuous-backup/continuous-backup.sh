#!/usr/bin/env bash
#
# CONTINUOUS BACKUP: the database's changes and the uploaded files, off the VM
# within minutes. OFF until somebody runs the `continuous-backup-on` action of
# the `VM apply` workflow. Nothing else installs it, and until then nothing of
# it exists on the VM.
#
#   continuous-backup.sh preflight | on | off     the switch, run from vm-apply
#   continuous-backup.sh receive | send | files | base | watch
#                                                 what the installed units run
#
# HOW IT WORKS. Postgres writes every change to its log (WAL) in 16 MB segments.
#   receive  `pg_receivewal`, a throwaway container on the running database's
#            own network and image, streams that log to a spool directory on the
#            VM through a replication slot. The slot makes Postgres keep what
#            the receiver has not taken yet, so a stopped receiver loses nothing
#            until the slot's cap is reached.
#   send     every 30 seconds: finished segments go to the bucket, create-only,
#            and leave the spool only once the bucket reports the same size and
#            hash. It also writes one tiny change to the database's log, so a
#            quiet database still finishes a segment every minute. That makes
#            "the newest segment is old" mean a fault, never a quiet night.
#   files    every 5 minutes: new uploaded files go to the bucket, create-only.
#   base     weekly, and at switch-on: a whole copy of the database directory,
#            which the segments after it are replayed onto.
#   watch    every minute: asks the BUCKET how old its newest segment is, and
#            the database how much is unsent, and reports it (see `watch`).
#
# NO DATABASE RESTART. `archive_mode` would need one; a slot does not.
# `archive_timeout` and `max_slot_wal_keep_size` take effect on a reload, and
# the `wal_level`, sender and slot limits it needs are Postgres's defaults.
#
# THE BUCKET KEY can read and add, never delete or overwrite. It is the nightly
# dump's. The dump is separate and is not touched.
#
# THE LOGS OF THE SWITCH ARE PUBLIC, because the repository is. This prints
# names, counts, sizes, ages and settings: never a row, a file name, a key or a
# tool's error text.
#
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUCKET="${CB_BUCKET:-inflect-db-backups-hazel}"
# Not the nightly dump's `inflect/`, so neither ever lists the other's objects.
PREFIX="${CB_PREFIX:-continuous}"
KEY_FILE="${CB_KEY_FILE:-/etc/inflect-db-backup/sa-key.json}"
STATE="${CB_STATE:-/var/lib/inflect-continuous-backup}"
LIB="${CB_LIB:-/usr/local/lib/inflect-continuous-backup}"
UNIT_DIR="${CB_UNIT_DIR:-/etc/systemd/system}"
MEMINFO="${CB_MEMINFO:-/proc/meminfo}"

SPOOL="$STATE/spool"
SLOT=continuous_backup
# Not `inflect-…`: the container health reporter watches that prefix.
RECEIVER=continuous-backup-wal
U=inflect-continuous-backup
SERVICES=("$U-receive.service")
TIMERS=("$U-send.timer" "$U-files.timer" "$U-base.timer" "$U-watch.timer")
UNITS=("${SERVICES[@]}" "$U-send.service" "$U-files.service" "$U-base.service" "$U-watch.service" "${TIMERS[@]}")

# How soon a part-filled segment is finished.
ARCHIVE_TIMEOUT_S="${CB_ARCHIVE_TIMEOUT_S:-60}"
# The most log Postgres keeps for a receiver that is not taking it. Past this
# the slot is given up and the chain has a gap; production's disk comes first.
SLOT_CAP_MB=4096
# The most the spool holds when the bucket cannot be reached. Past this the
# receiver stops and the slot takes over, up to its own cap.
SPOOL_CAP_MB="${CB_SPOOL_CAP_MB:-2048}"
MIN_FREE_MB="${CB_MIN_FREE_MB:-10240}"
# A copy of every file is started afresh this often, see `files`.
FILES_PERIOD_DAYS=14
MIN_RETENTION_DAYS=30

# What the watch calls a fault.
MAX_SEGMENT_AGE_S="${CB_MAX_SEGMENT_AGE_S:-600}"
MAX_UNSENT_MB=1024
MAX_BASE_AGE_S=$((8 * 86400))
MAX_FILES_AGE_S=1800
MAX_WATCH_AGE_S=900

FAILED=0
pass() { echo "PASS  $*"; }
info() { echo "INFO  $*"; }
fail() { echo "FAIL  $*"; FAILED=1; }
die() { echo "FAIL  $*"; exit 1; }
now() { date -u +%s; }

# ── the database ──────────────────────────────────────────────────────────────

find_pg() {
    PG="$(docker ps -qf label=com.docker.compose.project=inflect -f label=com.docker.compose.service=postgres | head -n 1)"
    [ -n "$PG" ] || { echo "production's postgres container is not running" >&2; return 1; }
    PG_USER="$(docker exec "$PG" printenv POSTGRES_USER)"
}
# One statement, unaligned. An error's text can quote a value, so it is dropped.
sql() { docker exec -i "$PG" psql -X -q -At -v ON_ERROR_STOP=1 -U "$PG_USER" -d postgres 2>/dev/null <<<"$1"; }

# ── the bucket ────────────────────────────────────────────────────────────────

open_gcloud() {
    export CLOUDSDK_CONFIG="$STATE/gcloud"
    export CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE="$KEY_FILE"
    export CLOUDSDK_CORE_DISABLE_PROMPTS=1 CLOUDSDK_CORE_DISABLE_FILE_LOGGING=1
    # A composite upload deletes its parts, which this key may not do, and the
    # result has no MD5 to compare.
    export CLOUDSDK_STORAGE_PARALLEL_COMPOSITE_UPLOAD_ENABLED=False
}
md5_of() { openssl md5 -binary "$1" | base64; }
remote_id() { gcloud storage objects describe "$1" --format='value(size,md5_hash)' 2>/dev/null | tr '\t' ' '; }

# Puts one local file in the bucket, create-only, and succeeds only once the
# bucket holds exactly it. A segment received twice can be compressed into
# different bytes, so on a mismatch the CONTENTS are compared.
put() {
    local held
    gcloud storage cp --quiet --if-generation-match=0 --content-type=application/octet-stream "$1" "$2" >/dev/null 2>&1 || true
    held="$(remote_id "$2")" && [ -n "$held" ] || return 1
    [ "$held" = "$(stat -c %s "$1") $(md5_of "$1")" ] && return 0
    case "$1" in *.gz) ;; *) return 1 ;; esac
    [ "$(gcloud storage cat "$2" 2>/dev/null | gzip -dc 2>/dev/null | md5sum)" = "$(gzip -dc "$1" | md5sum)" ]
}

# Written by `on`: which database this chain belongs to, and where its files are.
load_config() {
    [ -r "$STATE/config" ] || die "continuous backup is OFF"
    # shellcheck disable=SC1091
    . "$STATE/config"
    ROOT="gs://$BUCKET/$PREFIX/$SYSTEM_ID"
    open_gcloud
}

# ── what the units run ────────────────────────────────────────────────────────

receive() {
    load_config
    find_pg
    # Another database under the same name must never extend this one's chain.
    [ "$(sql 'SELECT system_identifier FROM pg_control_system()')" = "$SYSTEM_ID" ] || die "this is not the database continuous backup was turned on for"
    docker rm -f "$RECEIVER" >/dev/null 2>&1 || true
    install -d -m 700 -o "$(docker exec "$PG" id -u postgres)" "$SPOOL"
    # After a restart Postgres does not look at archive_timeout until its
    # checkpointer next wakes, up to five minutes later. A reload wakes it, and
    # this runs again after every restart because the connection dropped.
    sql 'SELECT pg_reload_conf()' >/dev/null || die "the database did not answer"
    # The running database's own image and network, so it needs no port, no
    # password (the image trusts replication on its loopback) and no version of
    # its own. --no-loop: it exits when the connection drops, and systemd starts
    # it again against whichever container is the database then.
    exec docker run --rm --name "$RECEIVER" \
        --network "container:$PG" --user postgres --cap-drop ALL --security-opt no-new-privileges \
        --read-only --memory 256m --cpus 0.5 --log-driver none \
        -v "$SPOOL:/spool" --entrypoint pg_receivewal "$(docker inspect -f '{{.Image}}' "$PG")" \
        -h 127.0.0.1 -U "$PG_USER" -w -D /spool --slot "$SLOT" --no-loop -Z gzip:1
}

spool_mb() { du -sm "$SPOOL" 2>/dev/null | awk '{ print $1 }'; }

send() {
    local f name sent=0 left=0 mb
    load_config
    exec 8>"$STATE/send.lock"
    flock -w 300 8 || die "another send is still running"
    # The heartbeat: a transaction that changes no table. Its commit is also
    # what lets a restore stop at any chosen time on a quiet database. If the
    # database is stopped, what is already in the spool is still sent.
    { find_pg && sql "SELECT pg_logical_emit_message(true, '$SLOT', '')" >/dev/null; } 2>/dev/null \
        || echo "send: no heartbeat, the database did not answer"
    # In order, and stopping at the first failure: the chain in the bucket then
    # never has a hole that a later segment hides. `.partial` is not finished.
    for f in "$SPOOL"/*.gz "$SPOOL"/*.history; do
        [ -f "$f" ] || continue
        name="${f##*/}"
        if [ "$left" -gt 0 ] || ! put "$f" "$ROOT/wal/${name:0:16}/$name"; then left=$((left + 1)); continue; fi
        rm -f "${SPOOL:?}/${name:?}"
        sent=$((sent + 1))
    done
    mb="$(spool_mb || true)"
    if [ "${mb:-0}" -gt "$SPOOL_CAP_MB" ]; then
        systemctl stop "$U-receive.service"
        echo "send: the spool holds ${mb} MB, so the receiver is stopped until the bucket takes it"
    elif [ "$left" -eq 0 ] && ! systemctl is-active --quiet "$U-receive.service"; then
        systemctl start --no-block "$U-receive.service" || true
    fi
    echo "send: $sent sent, $left waiting"
    # The watch watches the backup; this watches the watch.
    if [ -f "$STATE/watch.stamp" ] && [ $(($(now) - $(stat -c %Y "$STATE/watch.stamp"))) -gt "$MAX_WATCH_AGE_S" ]; then
        echo "send: the watch has not run for $((MAX_WATCH_AGE_S / 60)) minutes"
        report 0 || true
    fi
    [ "$left" -eq 0 ]
}

# The bucket deletes every object 30 days after it was written. A copy made
# once would therefore vanish while its file is still in use. So a new full copy
# is started every 14 days, in its own directory: whenever one copy expires, a
# newer complete one exists with at least two weeks left.
files() {
    local period
    load_config
    period=$(($(now) / 86400 / FILES_PERIOD_DAYS))
    # `.tmp.<uuid>` at the end: a file still being written, renamed when it is
    # whole. Only there, because a person may name a file `report.tmp.xlsx`.
    # `.parts-`: the pieces of a large file still being sent (`local-provider.ts`), joined
    # into one file and removed when the last has come. Copied, they would double
    # that file here, and keep one the sender cancelled for 30 days; one removed
    # while the copy read it would fail the copy.
    gcloud storage rsync --quiet --recursive --no-clobber --exclude='.*\.tmp\.[0-9a-f-]{36}$|(.*/)?\.parts-.*' \
        "$UPLOADS_DIR" "$ROOT/files/$period" >/dev/null 2>&1 || die "files: the copy did not finish"
    if [ "$(cat "$STATE/files.period" 2>/dev/null)" != "$period" ]; then
        date -u +%FT%TZ >"$STATE/files.complete"
        # Same name, another time: already recorded, so an existing one will do.
        put "$STATE/files.complete" "$ROOT/files/$period.complete" || [ -n "$(remote_id "$ROOT/files/$period.complete")" ] \
            || die "files: could not record that the copy is complete"
        echo "$period" >"$STATE/files.period"
    fi
    touch "$STATE/files.stamp"
    echo "files: copied"
}

base() {
    local stamp object first last want bytes
    load_config
    find_pg
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    object="$ROOT/base/$stamp.tar.gz"
    # Before and after, so the range covers every segment the copy needs.
    first="$(sql 'SELECT pg_walfile_name(pg_current_wal_lsn())')"
    : >"$STATE/base.md5"
    : >"$STATE/base.size"
    # Streamed, so it needs no room on the disk. A stream cut short still
    # becomes an object, so what counts as a backup is the `.ok` beside it.
    docker exec "$PG" pg_basebackup -U "$PG_USER" -w -D - -Ft -X none -Z client-gzip:6 -c fast 2>/dev/null \
        | tee >(openssl md5 -binary | base64 >"$STATE/base.md5") >(wc -c | tr -d ' ' >"$STATE/base.size") \
        | gcloud storage cp --quiet --if-generation-match=0 --content-type=application/octet-stream - "$object" >/dev/null 2>&1 \
        || die "base: the copy of the database did not finish"
    last="$(sql 'SELECT pg_walfile_name(pg_current_wal_lsn())')"
    bytes="$(sql 'SELECT sum(pg_database_size(oid)) FROM pg_database')"
    for _ in 1 2 3 4 5; do [ -s "$STATE/base.md5" ] && [ -s "$STATE/base.size" ] && break; sleep 1; done
    want="$(cat "$STATE/base.size") $(cat "$STATE/base.md5")"
    [ "$(remote_id "$object")" = "$want" ] || die "base: the bucket does not hold what was sent"
    printf 'finished=%s\nfirst=%s\nlast=%s\nsize=%s\nmd5=%s\ndatabytes=%s\n' "$(now)" "$first" "$last" "${want% *}" "${want#* }" "$bytes" >"$STATE/base.ok"
    put "$STATE/base.ok" "$ROOT/base/$stamp.ok" || die "base: could not record that the copy is complete"
    touch "$STATE/base.stamp"
    echo "base: copied, $((${want% *} / 1048576)) MB compressed"
}

# ── the watch ─────────────────────────────────────────────────────────────────

# Reports 1 (well) or 0 (a fault) as one more `docker/container_health` series.
# That metric has a deployed alert policy which e-mails a person when any series
# is below 1 for five minutes (infra/alerts/policies/container-health.json), so
# this reaches somebody with no console step. Succeeds only when Cloud
# Monitoring took the point.
report() {
    local md="http://metadata.google.internal/computeMetadata/v1" h="Metadata-Flavor: Google" token iid zone
    token="$(curl -s -m 10 -H "$h" "$md/instance/service-accounts/default/token" | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')"
    iid="$(curl -s -m 10 -H "$h" "$md/instance/id")"
    zone="$(curl -s -m 10 -H "$h" "$md/instance/zone" | awk -F/ '{ print $NF }')"
    [ -n "$token" ] && [ -n "$iid" ] && [ -n "$zone" ] || return 1
    # The token goes in on stdin, never on the command line.
    [ "$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H @- -H 'Content-Type: application/json' \
        -d "{\"timeSeries\":[{\"metric\":{\"type\":\"custom.googleapis.com/docker/container_health\",\"labels\":{\"container\":\"inflect-continuous-backup\"}},\"resource\":{\"type\":\"gce_instance\",\"labels\":{\"instance_id\":\"$iid\",\"zone\":\"$zone\",\"project_id\":\"hazel-design-419410\"}},\"points\":[{\"interval\":{\"endTime\":\"$(date -u +%FT%TZ)\"},\"value\":{\"int64Value\":\"$1\"}}]}]}" \
        "https://monitoring.googleapis.com/v3/projects/hazel-design-419410/timeSeries" <<<"Authorization: Bearer $token")" = 200 ]
}

age_of() { if [ -f "$1" ]; then echo $(($(now) - $(stat -c %Y "$1"))); else echo none; fi; }
seconds() { if [ "$1" = none ]; then echo none; else echo "$1 seconds old"; fi; }
over() { [ "$1" = none ] || [ "$1" -gt "$2" ]; }

# Prints the state and leaves it in $STATE/status, which the `continuous-backup`
# VM check shows. Exits non-zero on a fault, after reporting it.
watch() {
    local slot="" segment="" status unsent age=none log dir listing="" faults=() value=1
    load_config
    if find_pg 2>/dev/null; then
        # The slot's state, the unsent megabytes, and the log group being written.
        slot="$(sql "SELECT wal_status || ' ' || coalesce((pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) / 1048576)::int::text, 'none') || ' ' || left(pg_walfile_name(pg_current_wal_lsn()), 16) FROM pg_replication_slots WHERE slot_name = '$SLOT'")" || slot=""
    fi
    read -r status unsent log <<<"${slot:-missing none none}"
    case "$status" in
        reserved | extended) ;;
        missing) faults+=("the replication slot is missing, or the database did not answer") ;;
        *) faults+=("the replication slot is $status: the chain has a gap or is about to, so run continuous-backup-on again") ;;
    esac
    ! over "$unsent" "$MAX_UNSENT_MB" || faults+=("the database holds more than ${MAX_UNSENT_MB} MB the receiver has not taken")
    # Asked of the bucket, not of what this machine believes it sent. The
    # newest segment can be in the group before the one being written.
    if [ "$log" != none ]; then
        for dir in "$log" "$(printf '%s%08X' "${log:0:8}" $((16#${log:8:8} - 1)))"; do
            listing="$(gcloud storage objects list "$ROOT/wal/$dir/*" --format='value(name.basename(),creation_time)' 2>/dev/null | sort | tail -n 1)" || listing=""
            [ -z "$listing" ] || break
        done
        if [ -n "$listing" ]; then
            segment="$(date -u -d "$(awk '{ print $2 }' <<<"$listing")" +%s 2>/dev/null || true)"
            [ -z "$segment" ] || age=$(($(now) - segment))
        fi
    fi
    ! over "$age" "$MAX_SEGMENT_AGE_S" || faults+=("no change has reached the bucket for more than $((MAX_SEGMENT_AGE_S / 60)) minutes")
    ! over "$(age_of "$STATE/base.stamp")" "$MAX_BASE_AGE_S" || faults+=("the whole copy of the database is more than $((MAX_BASE_AGE_S / 86400)) days old")
    ! over "$(age_of "$STATE/files.stamp")" "$MAX_FILES_AGE_S" || faults+=("the uploaded files have not been copied for more than $((MAX_FILES_AGE_S / 60)) minutes")

    {
        echo "newest change in the bucket: $(seconds "$age")"
        echo "newest whole copy of the database: $(seconds "$(age_of "$STATE/base.stamp")")"
        echo "last complete copy of the uploaded files: $(seconds "$(age_of "$STATE/files.stamp")")"
        echo "replication slot: $status, $unsent MB not taken"
        echo "spool: $(find "$SPOOL" -name '*.gz' 2>/dev/null | wc -l) finished segments, $(spool_mb || true) MB"
        if [ "${#faults[@]}" -eq 0 ]; then echo "verdict: OK"; else printf 'FAULT: %s\n' "${faults[@]}"; fi
    } >"$STATE/status.new"
    mv "$STATE/status.new" "$STATE/status"
    cat "$STATE/status"
    [ "${#faults[@]}" -eq 0 ] || value=0
    touch "$STATE/watch.stamp"
    report "$value" || { echo "FAULT: the alert metric was not accepted, so nobody would be told"; return 1; }
    [ "$value" -eq 1 ]
}

# ── the switch ────────────────────────────────────────────────────────────────

is_on() { [ -r "$STATE/config" ] && systemctl is-enabled --quiet "$U-receive.service" 2>/dev/null; }

uploads_dir() {
    local app
    app="$(docker ps -qf label=com.docker.compose.project=inflect -f label=com.docker.compose.service=app | head -n 1)"
    [ -n "$app" ] && docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/uploads"}}{{.Source}}{{end}}{{end}}' "$app"
}

# Read-only. Sets PG and UPLOADS.
preflight() {
    local row level senders slots free="" dir mem rules age tool
    if is_on; then info "continuous backup is ON"; else info "continuous backup is OFF"; fi
    find_pg || die "production's postgres container is not running"

    row="$(sql "SELECT current_setting('server_version_num')::int / 10000 || ' ' || current_setting('wal_level') || ' ' || current_setting('max_wal_senders')::int - (SELECT count(*) FROM pg_stat_replication) || ' ' || current_setting('max_replication_slots')::int - (SELECT count(*) FROM pg_replication_slots WHERE slot_name <> '$SLOT')")" || die "the database did not answer"
    read -r row level senders slots <<<"$row"
    if [ "$row" -ge 15 ]; then pass "Postgres $row"; else fail "Postgres $row: 15 or newer is needed to resume from the slot"; fi
    case "$level" in replica | logical) pass "wal_level is $level" ;; *) fail "wal_level is $level, and changing it needs a restart" ;; esac
    if [ "$senders" -ge 2 ] && [ "$slots" -ge 1 ]; then pass "$senders senders and $slots slots are free"; else fail "$senders senders and $slots slots are free; 2 and 1 are needed"; fi
    # A value somebody else set would be overwritten by `on` and reset by `off`.
    row="$(sql "SELECT count(*) FROM pg_settings WHERE name IN ('archive_timeout', 'max_slot_wal_keep_size') AND (context <> 'sighup' OR pending_restart OR source <> 'default')")"
    if is_on || [ "$row" = 0 ]; then pass "the two settings it changes need no restart and are not set by anything else"; else fail "archive_timeout or max_slot_wal_keep_size is already set by something else"; fi
    if docker exec "$PG" psql "host=127.0.0.1 user=$PG_USER replication=yes" -X -w -At -c IDENTIFY_SYSTEM >/dev/null 2>&1; then
        pass "the database admits replication on its own loopback"
    else
        fail "the database refuses replication on its own loopback (pg_hba.conf)"
    fi
    for tool in pg_receivewal pg_basebackup; do
        docker exec "$PG" sh -c "command -v $tool" >/dev/null 2>&1 || fail "the database's image has no $tool"
    done

    UPLOADS="$(uploads_dir || true)"
    if [ -n "$UPLOADS" ] && [ -d "$UPLOADS" ]; then
        pass "uploaded files: $(find "$UPLOADS" -type f | wc -l) files, $(du -sm "$UPLOADS" | awk '{ print $1 }') MB"
    else
        fail "the uploaded files' volume was not found"
    fi

    for dir in /var/lib "$(docker info -f '{{.DockerRootDir}}')"; do
        free="$(df -Pm "$dir" | awk 'NR == 2 { print $4 }')"
        [ "$free" -ge "$MIN_FREE_MB" ] || break
    done
    if [ "$free" -ge "$MIN_FREE_MB" ]; then
        pass "$free MB of disk free, $MIN_FREE_MB MB wanted"
    else
        fail "$free MB of disk free, $MIN_FREE_MB MB wanted: up to $SLOT_CAP_MB MB of log and $SPOOL_CAP_MB MB of spool can pile up while the bucket is out of reach"
    fi
    mem="$(awk '/^MemAvailable:/ { print int($2 / 1024) }' "$MEMINFO")"
    if [ "$mem" -ge 1024 ]; then pass "$mem MB of memory available"; else fail "$mem MB of memory available, 1024 MB wanted"; fi

    # In a scratch configuration, so that a preflight leaves nothing behind.
    TMP="$(mktemp -d)"
    trap 'rm -rf "${TMP:?}"' EXIT
    open_gcloud
    export CLOUDSDK_CONFIG="$TMP"
    if [ ! -r "$KEY_FILE" ] || ! command -v gcloud >/dev/null; then
        fail "the backup key or gcloud is missing on the VM"
    elif gcloud storage ls "gs://$BUCKET/" >/dev/null 2>&1; then
        pass "the backup key can list the bucket (whether it may add under $PREFIX/ is known only when \`on\` tries)"
    else
        fail "the backup key could not list the bucket"
    fi
    # The key may be allowed the objects and not the bucket's own settings.
    if rules="$(gcloud storage buckets describe "gs://$BUCKET" --format='json(lifecycle_config)' 2>/dev/null)"; then
        rules="$(tr -d ' \n' <<<"$rules")"
        info "bucket lifecycle: ${rules:-none}"
        for age in $(grep -oE '"age":[0-9]+' <<<"$rules" | grep -oE '[0-9]+' || true); do
            [ "$age" -ge "$MIN_RETENTION_DAYS" ] || fail "a lifecycle rule acts after $age days; $MIN_RETENTION_DAYS are needed, so that a whole copy of the files and of the database always remains"
        done
    else
        info "bucket lifecycle: UNKNOWN, this key may not read it. 30 days is documented, and $MIN_RETENTION_DAYS are needed"
    fi

    if systemctl is-active --quiet container-health-reporter.timer \
        && curl -s -m 10 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token | grep -q access_token; then
        pass "the alert path is in place: the health reporter runs and the VM can report a metric"
    else
        fail "the alert path is not in place, so a stopped backup would reach nobody"
    fi
    if ! is_on && { [ -e "$STATE" ] || [ "$(sql "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '$SLOT'")" != 0 ]; }; then
        fail "part of an earlier switch-on is still here; run continuous-backup-off first"
    fi
    [ "$FAILED" -eq 0 ] || die "the preflight did not pass"
    echo "PREFLIGHT PASSED"
}

# Starts one unit and waits for it. Its own output is in the journal.
run_unit() { systemctl start "$U-$1.service" || die "NOT TRUE: $2. The log is in the journal of $U-$1.service"; pass "$2"; }

undo() {
    local rc=$?
    trap - EXIT
    rm -rf "${TMP:?}"
    if [ "$rc" -ne 0 ]; then
        echo "UNDO  the switch-on did not finish, so it is turned off again"
        (off) || true
    fi
    exit "$rc"
}

on() {
    local unit tries=0
    preflight
    if ! is_on; then
        # Half on is worse than off: it holds the database's log and protects
        # nothing. A repair of a running one is left running.
        trap undo EXIT
        trap 'exit 1' HUP INT TERM PIPE
    fi
    install -d -m 700 "$STATE"
    printf 'SYSTEM_ID=%s\nUPLOADS_DIR=%q\n' "$(sql 'SELECT system_identifier FROM pg_control_system()')" "$UPLOADS" >"$STATE/config"

    # The cap before the slot, so there is never an uncapped slot.
    sql "ALTER SYSTEM SET max_slot_wal_keep_size = '${SLOT_CAP_MB}MB'" || die "could not cap the slot"
    sql "ALTER SYSTEM SET archive_timeout = '${ARCHIVE_TIMEOUT_S}s'" || die "could not set archive_timeout"
    sql 'SELECT pg_reload_conf()' >/dev/null
    until [ "$(sql "SELECT count(*) FROM pg_settings WHERE (name, setting) IN (('archive_timeout', '$ARCHIVE_TIMEOUT_S'), ('max_slot_wal_keep_size', '$SLOT_CAP_MB')) AND NOT pending_restart")" = 2 ]; do
        tries=$((tries + 1))
        [ "$tries" -lt 20 ] || die "the settings did not take effect on a reload"
        sleep 0.5
    done
    pass "archive_timeout and max_slot_wal_keep_size are set, by a reload; nothing was restarted"

    if [ "$(sql "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '$SLOT' AND wal_status = 'lost'")" != 0 ]; then
        # What waits is still good up to the hole, so it goes first. Then the
        # spool is emptied: the receiver resumes from what it finds there, and
        # Postgres no longer has what follows it.
        systemctl stop "$U-send.timer" || true
        run_unit send "what was already received is in the bucket"
        systemctl stop "$U-receive.service" || true
        find "${SPOOL:?}" -type f -delete
        drop_slot || die "the slot Postgres had given up could not be dropped"
        info "Postgres had given up the slot, so the chain starts again here"
    fi
    if [ "$(sql "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '$SLOT'")" = 0 ]; then
        sql "SELECT pg_create_physical_replication_slot('$SLOT', true)" >/dev/null || die "could not create the replication slot"
    fi
    pass "the replication slot exists"

    install -d -m 755 "$LIB"
    install -m 644 "$HERE/continuous-backup.sh" "$LIB/continuous-backup.sh"
    for unit in "${UNITS[@]}"; do install -m 644 "$HERE/$unit" "$UNIT_DIR/$unit"; done
    systemctl daemon-reload
    systemctl enable "${SERVICES[@]}" "${TIMERS[@]}" >/dev/null 2>&1 || die "the units could not be enabled"
    systemctl restart "$U-receive.service" || die "the receiver could not be started"
    tries=0
    until [ "$(sql "SELECT active FROM pg_replication_slots WHERE slot_name = '$SLOT'")" = t ]; do
        tries=$((tries + 1))
        [ "$tries" -lt 60 ] || die "the receiver did not connect"
        sleep 1
    done
    pass "the receiver is streaming the database's changes"

    # Finish a segment now rather than in a minute, and see it in the bucket.
    sql "SELECT pg_logical_emit_message(true, '$SLOT', '')" >/dev/null
    sql 'SELECT pg_switch_wal()' >/dev/null
    tries=0
    until compgen -G "$SPOOL/*.gz" >/dev/null; do
        tries=$((tries + 1))
        [ "$tries" -lt 60 ] || die "the receiver finished no segment"
        sleep 1
    done
    run_unit send "the first changes are in the bucket, checked by size and hash"
    run_unit base "a whole copy of the database is in the bucket"
    run_unit files "a copy of every uploaded file is in the bucket"
    systemctl start "${TIMERS[@]}" || die "the timers could not be started"
    run_unit watch "the watch finds no fault, and Cloud Monitoring took its report"
    sed 's/^/INFO  /' "$STATE/status"
    echo "CONTINUOUS BACKUP IS ON"
}

drop_slot() {
    local tries=0
    while [ "$(sql "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '$SLOT'")" != 0 ]; do
        # Refused while the receiver's connection is still closing.
        sql "SELECT pg_drop_replication_slot('$SLOT')" >/dev/null || true
        tries=$((tries + 1))
        [ "$tries" -lt 20 ] || return 1
        sleep 0.5
    done
}

off() {
    local unit left
    find_pg || die "production's postgres container is not running, so the replication slot cannot be dropped. Nothing was changed"
    systemctl disable --now "${TIMERS[@]}" "${SERVICES[@]}" >/dev/null 2>&1 || true
    systemctl stop "$U-send.service" "$U-files.service" "$U-base.service" "$U-watch.service" >/dev/null 2>&1 || true
    docker rm -f "$RECEIVER" >/dev/null 2>&1 || true
    pass "its units are stopped"
    # One left behind makes Postgres keep log for a receiver that is gone.
    drop_slot || die "the replication slot could not be dropped; run continuous-backup-off again. Until then Postgres keeps up to $SLOT_CAP_MB MB of log for it"
    sql 'ALTER SYSTEM RESET archive_timeout' || die "archive_timeout could not be reset"
    sql 'ALTER SYSTEM RESET max_slot_wal_keep_size' || die "max_slot_wal_keep_size could not be reset"
    sql 'SELECT pg_reload_conf()' >/dev/null
    pass "the replication slot is gone and both settings are back to their defaults, by a reload"
    left="$(find "$SPOOL" -name '*.gz' 2>/dev/null | wc -l || true)"
    [ "$left" -eq 0 ] || info "$left finished segments had not been sent; they go with the spool, and the nightly dump is unaffected"
    for unit in "${UNITS[@]}"; do rm -f "${UNIT_DIR:?}/${unit:?}"; done
    systemctl daemon-reload
    rm -rf "${STATE:?}" "${LIB:?}"
    pass "its files are gone from the VM; what is in the bucket stays until the bucket's own expiry"
    echo "CONTINUOUS BACKUP IS OFF"
}

# In a function, so bash has read the whole file before `off` removes it.
main() {
    case "${1:?command}" in
        preflight | on | off | receive | send | files | base | watch) "$1" ;;
        *) echo "unknown command: $1" >&2; exit 2 ;;
    esac
}

main "$@"
exit 0
