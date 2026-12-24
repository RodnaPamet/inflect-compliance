#!/usr/bin/env bash
#
# RESTORE THE DATABASE TO A CHOSEN MINUTE, from continuous backup.
#
#   restore-to-time.sh --at '2026-12-22 10:15:00'     (UTC)
#   restore-to-time.sh --minutes-ago 10
#
#     --container <name>   the throwaway container's name (time-restore-pg)
#     --image <ref>        a Postgres 16 image with the same extensions; the
#                          running database's own image when there is one
#     --database-id <n>    which database's chain, when the bucket holds several
#     --files-to <dir>     also download the uploaded files into this directory
#
# It takes the newest whole copy of the database finished before that time and
# replays every change after it, up to the last transaction committed by that
# time. The result is a running Postgres in a throwaway container: no network,
# no published port, capped memory and CPU. It never touches production's
# database. The container is LEFT RUNNING, to be read or dumped from, and holds
# customer data: `docker rm -f -v <name>` removes it.
#
# It needs docker, gcloud, the bucket key (or a gcloud login that can read the
# bucket) and room for two copies of the database. It does not need production,
# so it runs on any machine after the VM is lost.
#
# IT REFUSES rather than restore something else: when a change is missing from
# the bucket, when one does not decompress to a whole segment, when the copy of
# the database fails its own manifest, or when the changes end before the time
# asked for.
#
# THE RESTORE DRILL'S LOGS ARE PUBLIC, because the repository is. This prints
# verdicts, counts and times: never a row or a Postgres error message.
#
set -euo pipefail

BUCKET="${CB_BUCKET:-inflect-db-backups-hazel}"
PREFIX="${CB_PREFIX:-continuous}"
KEY_FILE="${CB_KEY_FILE:-/etc/inflect-db-backup/sa-key.json}"
WORK_ROOT="${CB_WORK_ROOT:-/var/tmp/inflect-time-restore}"
# In the container. The image makes the first a volume the postgres user owns.
DATA="${CB_RESTORE_DATA:-/var/lib/postgresql/data/restore}"
SOCKETS="${CB_RESTORE_SOCKETS:-/var/run/postgresql}"
SEGMENT_BYTES=16777216
REPLAY_TIMEOUT_S=3600

pass() { echo "PASS  $*"; }
info() { echo "INFO  $*"; }
die() { echo "FAIL  $*"; exit 1; }
usage() { sed -n '3,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2; exit 2; }
show_time() { date -u -d "@$1" '+%Y-%m-%d %H:%M:%S UTC'; }

AT="" CONTAINER=time-restore-pg IMAGE="" DATABASE_ID="" FILES_TO=""
while [ $# -gt 0 ]; do
    [ $# -ge 2 ] || usage
    case "$1" in
        --at) AT="$(date -u -d "$2" +%s 2>/dev/null)" || die "not a time: use 'YYYY-MM-DD HH:MM:SS', in UTC" ;;
        --minutes-ago) AT=$(($(date -u +%s) - $2 * 60)) ;;
        --container) CONTAINER="$2" ;;
        --image) IMAGE="$2" ;;
        --database-id) DATABASE_ID="$2" ;;
        --files-to) FILES_TO="$2" ;;
        *) usage ;;
    esac
    shift 2
done
[ -n "$AT" ] || usage

WORK=""
DONE=0
finish() {
    local rc=$?
    trap - EXIT
    # A refused restore leaves no half-restored database to be mistaken for one.
    [ "$DONE" -eq 1 ] || docker rm -f -v "$CONTAINER" >/dev/null 2>&1 || true
    [ -z "$WORK" ] || rm -rf "${WORK:?}"
    exit "$rc"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM PIPE

mkdir -p "$WORK_ROOT"
chmod 700 "$WORK_ROOT"
WORK="$(mktemp -d "$WORK_ROOT/run-XXXXXX")"
mkdir "$WORK/ok" "$WORK/wal"
if [ -r "$KEY_FILE" ]; then
    export CLOUDSDK_CONFIG="$WORK/gcloud" CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE="$KEY_FILE"
fi
export CLOUDSDK_CORE_DISABLE_PROMPTS=1

# ── what to restore ───────────────────────────────────────────────────────────

if [ -z "$DATABASE_ID" ]; then
    DATABASE_ID="$(gcloud storage ls "gs://$BUCKET/$PREFIX/" 2>/dev/null | sed -nE 's#.*/([0-9]+)/$#\1#p' || true)"
    [ -n "$DATABASE_ID" ] || die "the bucket holds no continuous backup, or it could not be listed"
    [ "$(wc -l <<<"$DATABASE_ID")" -eq 1 ] || die "the bucket holds more than one database's backup; name one with --database-id"
fi
ROOT="gs://$BUCKET/$PREFIX/$DATABASE_ID"

# The newest whole copy finished before the chosen time. The one after it, if
# there is one, bounds what has to be downloaded.
field() { sed -n "s/^$1=//p" "$2"; }
gcloud storage cp --quiet "$ROOT/base/*.ok" "$WORK/ok/" >/dev/null 2>&1 || die "the bucket holds no whole copy of the database"
BASE="" UNTIL=""
for ok in $(ls -r "$WORK/ok"); do
    if [ "$(field finished "$WORK/ok/$ok")" -le "$AT" ]; then BASE="${ok%.ok}"; break; fi
    UNTIL="$(field last "$WORK/ok/$ok")"
done
[ -n "$BASE" ] || die "no whole copy of the database was finished before $(show_time "$AT")"
OK="$WORK/ok/$BASE.ok"
FIRST="$(field first "$OK")"
info "restoring to $(show_time "$AT"), from the copy finished at $(show_time "$(field finished "$OK")")"

# ── the changes since, with no hole ───────────────────────────────────────────

gcloud storage objects list "$ROOT/wal/${FIRST:0:8}**" --format='value(name.basename(),creation_time)' >"$WORK/listing" 2>/dev/null \
    || die "could not list the changes in the bucket"
awk -v first="$FIRST" -v until="$UNTIL" '$1 ~ /^[0-9A-F]+\.gz$/ { n = substr($1, 1, 24); if (n >= first && (until == "" || n <= until)) print n, $2 }' \
    "$WORK/listing" | sort >"$WORK/chain"
[ -s "$WORK/chain" ] || die "the bucket holds no change after that copy"
number() { echo $((16#${1:8:8} * 256 + 16#${1:16:8})); }
# Only the unbroken run from that copy on. A hole after it does not matter to a
# time before the hole, so it refuses only what lies past it.
expected="$(number "$FIRST")" HOLE=""
while read -r name when; do
    if [ "$(number "$name")" -ne "$expected" ]; then
        HOLE="the changes have a hole: $(($(number "$name") - expected)) segment(s) are missing before $name"
        break
    fi
    echo "$name $when"
    expected=$((expected + 1))
done <"$WORK/chain" >"$WORK/run"
mv "$WORK/run" "$WORK/chain"
[ -s "$WORK/chain" ] || die "$HOLE"
newest="$(date -u -d "$(tail -n 1 "$WORK/chain" | cut -d' ' -f2)" +%s)"
[ "$newest" -ge "$AT" ] || die "${HOLE:-the newest change in the bucket is from $(show_time "$newest"), before the time asked for}"
COUNT="$(wc -l <"$WORK/chain")"
pass "$COUNT segments of changes, one after the other"

need_mb=$(($(field databytes "$OK") * 2 / 1048576 + $(field size "$OK") / 1048576 + COUNT + 2048))
free_mb="$(df -Pm "$WORK" | awk 'NR == 2 { print $4 }')"
[ "$free_mb" -ge "$need_mb" ] || die "not enough disk: $free_mb MB free, $need_mb MB wanted"

gcloud storage cp --quiet "$ROOT/base/$BASE.tar.gz" "$WORK/base.tar.gz" >/dev/null 2>&1 || die "could not download the copy of the database"
[ "$(openssl md5 -binary "$WORK/base.tar.gz" | base64)" = "$(field md5 "$OK")" ] || die "the copy of the database is damaged"
sed -E "s#^((.{16}).{8}) .*#$ROOT/wal/\2/\1.gz#" "$WORK/chain" \
    | gcloud storage cp --quiet --read-paths-from-stdin "$WORK/wal/" >/dev/null 2>&1 || die "could not download the changes"
while read -r name _; do
    [ "$(gzip -dc "$WORK/wal/$name.gz" 2>/dev/null | wc -c)" -eq "$SEGMENT_BYTES" ] || die "a segment of changes is damaged: $name"
done <"$WORK/chain"
pass "downloaded, and every piece is whole"

# ── the restore ───────────────────────────────────────────────────────────────

if [ -z "$IMAGE" ]; then
    live="$(docker ps -qf label=com.docker.compose.project=inflect -f label=com.docker.compose.service=postgres | head -n 1)"
    [ -n "$live" ] || die "there is no running production database to take the image from; name one with --image"
    IMAGE="$(docker inspect -f '{{.Image}}' "$live")"
fi
docker rm -f -v "$CONTAINER" >/dev/null 2>&1 || true
# Trust authentication is safe only because of `--network none`. No log is
# kept: Postgres logs a failing statement with its data.
docker run -d --name "$CONTAINER" --network none --memory 1024m --cpus 1 --restart no --log-driver none \
    --user postgres --entrypoint sleep "$IMAGE" infinity >/dev/null 2>&1 || die "the throwaway container did not start"
in_box() { docker exec -i "$CONTAINER" "$@"; }
ask() { in_box psql -X -q -At -v ON_ERROR_STOP=1 -h "$SOCKETS" -U postgres -d postgres -c "$1" 2>/dev/null; }

in_box mkdir -p -m 700 "$DATA" "$DATA.wal" || die "the throwaway container has no room of its own"
in_box tar -xzf - -C "$DATA" <"$WORK/base.tar.gz" >/dev/null 2>&1 || die "the copy of the database does not unpack"
in_box pg_verifybackup -n -q "$DATA" >/dev/null 2>&1 || die "the copy of the database fails its own manifest"
pass "the copy of the database matches its manifest, file by file"
tar -C "$WORK/wal" -cf - . | in_box tar -xf - -C "$DATA.wal" >/dev/null 2>&1 || die "the changes do not unpack"
# Its own configuration, so that nothing production set can stop it starting,
# except what a restore must match: those are read from the control file.
in_box sh -c "touch '$DATA/recovery.signal' && cat >'$DATA/postgresql.auto.conf'" <<CONF
restore_command = 'gzip -dc "$DATA.wal/%f.gz" >"%p"'
recovery_target_time = '$(date -u -d "@$AT" '+%Y-%m-%d %H:%M:%S')+00'
recovery_target_inclusive = true
recovery_target_timeline = 'current'
recovery_target_action = 'pause'
listen_addresses = ''
unix_socket_directories = '$SOCKETS'
fsync = off
archive_mode = off
CONF
in_box sh -c "printf 'local all all trust\n' >'$DATA/pg_hba.conf'"

began="$(date +%s)"
in_box pg_ctl -D "$DATA" -l "$DATA.log" -w -t 600 start >/dev/null 2>&1 || die "the restored database did not start"
# It pauses at the first commit AFTER the chosen time. If the changes run out
# first, or one of them is damaged, Postgres stops instead of pausing.
until [ "$(ask 'SELECT pg_get_wal_replay_pause_state()')" = paused ]; do
    in_box pg_ctl -D "$DATA" status >/dev/null 2>&1 || die "${HOLE:-the changes end before the time asked for, or one of them is damaged}: nothing was restored"
    [ $(($(date +%s) - began)) -lt "$REPLAY_TIMEOUT_S" ] || die "the replay did not finish in $((REPLAY_TIMEOUT_S / 60)) minutes"
    sleep 0.5
done
REACHED="$(ask 'SELECT floor(extract(epoch FROM pg_last_xact_replay_timestamp()))::bigint')"
ask 'SELECT pg_wal_replay_resume()' >/dev/null || die "the restored database could not be opened"
until [ "$(ask 'SELECT pg_is_in_recovery()')" = f ]; do
    [ $(($(date +%s) - began)) -lt "$REPLAY_TIMEOUT_S" ] || die "the restored database did not open"
    sleep 0.5
done
pass "replayed in $(($(date +%s) - began)) seconds${REACHED:+; the last change it holds was committed at $(show_time "$REACHED")}"

# ── the uploaded files ────────────────────────────────────────────────────────

# The newest COMPLETE copy, then any newer one on top: a new copy is started
# every 14 days, and until it is complete the one before it is.
if [ -n "$FILES_TO" ]; then
    listing="$(gcloud storage ls "$ROOT/files/" 2>/dev/null || true)"
    complete="$(sed -nE 's#.*/([0-9]+)\.complete$#\1#p' <<<"$listing" | sort -n | tail -n 1)"
    [ -n "$complete" ] || die "the bucket holds no complete copy of the uploaded files"
    mkdir -p "$FILES_TO"
    for period in $(sed -nE 's#.*/([0-9]+)/$#\1#p' <<<"$listing" | sort -n); do
        # The one before the newest complete copy too: it holds files that were
        # deleted from the server since, which an older database still lists.
        [ "$period" -ge $((complete - 1)) ] || continue
        gcloud storage rsync --quiet --recursive "$ROOT/files/$period" "$FILES_TO" >/dev/null 2>&1 || die "the uploaded files could not be downloaded"
    done
    pass "uploaded files: $(find "$FILES_TO" -type f | wc -l) downloaded"
fi

DONE=1
echo "RESTORED TO $(show_time "$AT")"
