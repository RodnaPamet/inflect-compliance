#!/usr/bin/env bash
#
# THE REHEARSAL: continuous backup and the restore to a chosen minute, run end
# to end on this machine with real Postgres 16 binaries.
#
#   rehearse.sh            about a minute; exits 0 only if every step held
#
# REAL: Postgres, pg_receivewal, the replication slot, pg_basebackup,
# pg_verifybackup, the replay, and the three scripts exactly as they ship.
# STOOD IN FOR, by the small programs written below: docker (runs the command
# on this machine), the bucket (a directory that refuses to delete or
# overwrite, as the real key does), systemd (runs the installed unit's own
# ExecStart) and Cloud Monitoring (a file). So this does NOT prove the real
# container, gcloud against the real bucket, the units under real systemd, or
# the alert e-mail. `on` proves the first three on the VM, or undoes itself.
#
# It uses its own directory, ports and databases, and touches no other.
#
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
[ -x "$PGBIN/pg_receivewal" ] || { echo "no Postgres 16 binaries in $PGBIN" >&2; exit 3; }
R="$(mktemp -d /tmp/continuous-backup-rehearsal-XXXXXX)"
chmod 755 "$R"
export R PGBIN
DB_USER="$(id -un)"
[ "$(id -u)" -ne 0 ] || DB_USER=postgres
export DB_USER
PORT=$((20000 + $$ % 20000))
export LIVE_PORT="$PORT" BOX_PORT="$((PORT + 1))"

step() { echo; echo "== $*"; }
ok() { echo "ok    $*"; }
bad() { echo "BAD   $*"; exit 1; }

mkdir -p "$R"/{bin,bucket,uploads/t1,units,active,enabled,lib,sock}
chown -R "$DB_USER" "$R/sock"
echo '{}' >"$R/key.json"

# ── the stand-ins ─────────────────────────────────────────────────────────────

cat >"$R/bin/as-db" <<'SH'
#!/usr/bin/env bash
# Postgres's server programs refuse to run as root.
if [ "$(id -u)" -eq 0 ]; then exec setpriv --reuid "$DB_USER" --regid "$DB_USER" --clear-groups env HOME=/tmp PATH="$PGBIN:$PATH" "$@"; fi
exec env PATH="$PGBIN:$PATH" "$@"
SH

cat >"$R/bin/docker" <<'SH'
#!/usr/bin/env bash
cd /tmp
verb="$1"; shift
case "$verb" in
    ps)
        case "$*" in
            *service=postgres*) [ -e "$R/db-gone" ] || echo live ;;
            *service=app*) echo app ;;
        esac ;;
    info) echo /tmp ;;
    inspect) case "$*" in *Mounts*) echo "$R/uploads" ;; *) echo image ;; esac ;;
    exec)
        while [ "${1#-}" != "$1" ]; do [ "$1" != -e ] || shift; shift; done
        box="$1"; shift
        export PGHOST="$R/sock" PGPORT="$LIVE_PORT"
        [ "$box" = live ] || { PGPORT="$BOX_PORT"; [ -e "$R/box" ] || exit 1; }
        case "$*" in
            'printenv POSTGRES_USER') echo postgres ;;
            'id -u postgres') id -u "$DB_USER" ;;
            *) exec as-db "$@" ;;
        esac ;;
    run)
        case " $* " in
            *' -d '*) touch "$R/box"; mkdir -p "$R/restore"; chown "$DB_USER" "$R/restore" ;;
            *) while [ "$1" != --entrypoint ]; do shift; done
               [ "$2" = pg_receivewal ] || exit 96
               shift 3
               echo $$ >"$R/receiver.pid"
               # Stopped while it was starting: `stop` took the mark away and
               # then found no process to end. Without this the receiver ran on
               # and held the slot. systemd ends whatever the unit has started.
               [ "$(cat "$R/active/inflect-continuous-backup-receive.service" 2>/dev/null)" = "${STARTED_AS:-}" ] || exit 0
               export PGPORT="$LIVE_PORT"
               exec "$PGBIN/pg_receivewal" "${@/#\/spool/$R/state/spool}" ;;
        esac ;;
    rm)
        case "$*" in
            *continuous-backup-wal*) [ ! -e "$R/receiver.pid" ] || kill "$(cat "$R/receiver.pid")" 2>/dev/null; : ;;
            *) [ ! -e "$R/box" ] || { as-db pg_ctl -D "$R/restore/data" -m immediate stop >/dev/null 2>&1; rm -rf "${R:?}/restore" "${R:?}/box"; } ;;
        esac ;;
    *) echo "docker $verb is not stood in for" >&2; exit 97 ;;
esac
SH

# The bucket. No verb deletes, and a copy onto an existing object is refused:
# the real key can do neither.
cat >"$R/bin/gcloud" <<'SH'
#!/usr/bin/env bash
[ ! -e "$R/bucket-down" ] || exit 1
[ -r "${CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE:-}" ] || exit 1
[ "$1" = storage ] || exit 97
shift
verb="$1"; shift
[ "$verb" != objects ] && [ "$verb" != buckets ] || { verb="$verb-$1"; shift; }
create=0 paths=0 exclude= args=()
for a in "$@"; do
    case "$a" in
        --if-generation-match=0) create=1 ;;
        --read-paths-from-stdin) paths=1 ;;
        --quiet | --format=* | --content-type=* | --recursive | --no-clobber) ;;
        # From the start of the path under the source, as gcloud matches it.
        --exclude=*) exclude="^(${a#--exclude=})" ;;
        --*) echo "gcloud flag $a is not stood in for" >&2; exit 97 ;;
        *) args+=("${a/#gs:\/\/test-bucket/$R/bucket}") ;;
    esac
done
set -- "${args[@]}"
put() { # source, destination
    if [ -e "$2" ]; then echo "$2" >>"$R/refused-overwrites"; return 1; fi
    mkdir -p "$(dirname "$2")"; cat "$1" >"$2.uploading" && mv "$2.uploading" "$2"
}
case "$verb" in
    ls) [ -d "$1" ] || exit 1; (cd "$1" && for e in *; do if [ -d "$e" ]; then echo "gs://test-bucket${1#"$R/bucket"}$e/"; else echo "gs://test-bucket${1#"$R/bucket"}$e"; fi; done) ;;
    cp)
        if [ "$paths" = 1 ]; then while read -r p; do cp "${p/#gs:\/\/test-bucket/$R/bucket}" "$1" || exit 1; done
        elif [[ "${*: -1}" == "$R/bucket/"* ]]; then
            [ "$create" = 1 ] || { echo "an upload that could overwrite" >&2; exit 97; }
            if [ "$1" = - ]; then put /dev/stdin "$2"; else put "$1" "$2"; fi
        else compgen -G "$1" >/dev/null || exit 1; cp $1 "$2"; fi ;;
    cat) cat "$1" ;;
    objects-describe) [ -f "$1" ] || exit 1; printf '%s\t%s\n' "$(stat -c %s "$1")" "$(openssl md5 -binary "$1" | base64)" ;;
    objects-list)
        d="${1%/*}"; [[ "$1" != *'**' ]] || d="${1%/*}"
        [ -d "$d" ] || exit 1
        find "$d" -type f ! -name '*.uploading' | while read -r f; do printf '%s\t%s\n' "${f##*/}" "$(date -u -r "$f" +%FT%T+0000)"; done ;;
    buckets-describe) echo '{"lifecycle_config": {"rule": [{"action": {"type": "Delete"}, "condition": {"age": 30}}]}}' ;;
    rsync)
        mkdir -p "$2"
        find "$1" -type f -printf '%P\n' | { if [ -n "$exclude" ]; then grep -vE "$exclude" || true; else cat; fi; } | while read -r f; do [ -e "$2/$f" ] || { mkdir -p "$2/$(dirname "$f")"; cp "$1/$f" "$2/$f"; }; done ;;
    *) echo "gcloud storage $verb is not stood in for" >&2; exit 97 ;;
esac
SH

# Runs what the INSTALLED unit file says. A timer is only recorded as active:
# the rehearsal decides when each one fires.
cat >"$R/bin/systemctl" <<'SH'
#!/usr/bin/env bash
verb="$1"; shift
now=0; units=()
for a in "$@"; do case "$a" in --now) now=1 ;; --*) ;; *) units+=("$a") ;; esac; done
command_of() { sed -n 's/^ExecStart=//p' "$R/units/$1" | sed "s#/usr/local/lib/inflect-continuous-backup#$R/lib#"; }
start() {
    case "$1" in
        *.timer) [ -f "$R/units/$1" ] || exit 5; touch "$R/active/$1" ;;
        *receive.service)
            [ ! -e "$R/active/$1" ] || return 0
            # Its own number, so a loop that was stopped never outlives a new one.
            me="$$-$RANDOM"; echo "$me" >"$R/active/$1"
            export STARTED_AS="$me"
            ( while [ "$(cat "$R/active/$1" 2>/dev/null)" = "$me" ]; do $(command_of "$1") || true; sleep 0.3; done ) >>"$R/journal" 2>&1 </dev/null & ;;
        *) $(command_of "$1") >>"$R/journal" 2>&1 ;;
    esac
}
stop() { rm -f "$R/active/${1:?}"; case "$1" in *receive.service) docker rm -f continuous-backup-wal ;; esac; }
for u in "${units[@]:-}"; do
    case "$verb" in
        daemon-reload) ;;
        enable) [ -f "$R/units/$u" ] || exit 1; touch "$R/enabled/$u" ;;
        disable) rm -f "$R/enabled/${u:?}"; [ "$now" = 0 ] || stop "$u" ;;
        is-enabled) [ -e "$R/enabled/$u" ] || exit 1 ;;
        is-active) case "$u" in container-health-reporter.timer | inflect-db-backup.timer) ;; *) [ -e "$R/active/$u" ] || exit 3 ;; esac ;;
        start) start "$u" || exit 1 ;;
        restart) stop "$u"; sleep 0.5; start "$u" || exit 1 ;;
        stop) stop "$u" ;;
        *) echo "systemctl $verb is not stood in for" >&2; exit 97 ;;
    esac
done
SH

cat >"$R/bin/curl" <<'SH'
#!/usr/bin/env bash
case "$*" in
    *token*) echo '{"access_token":"t"}' ;;
    */instance/id*) echo 1 ;;
    */instance/zone*) echo projects/1/zones/z ;;
    *timeSeries*) sed -n 's/.*int64Value":"\([01]\)".*/\1/p' <<<"$*" >>"$R/reported"; printf 200 ;;
esac
SH
chmod 755 "$R"/bin/*
export PATH="$R/bin:$PATH"

export CB_BUCKET=test-bucket CB_KEY_FILE="$R/key.json" CB_STATE="$R/state" CB_LIB="$R/lib" CB_UNIT_DIR="$R/units"
export CB_ARCHIVE_TIMEOUT_S=1 CB_MIN_FREE_MB=1024 CB_WORK_ROOT="$R/work" CB_RESTORE_DATA="$R/restore/data" CB_RESTORE_SOCKETS="$R/sock"
unset PGHOST PGPORT PGUSER PGDATABASE PGPASSWORD PGOPTIONS PGDATA

cleanup() {
    local rc=$?
    trap - EXIT
    find "$R/active" -type f -delete 2>/dev/null || true
    docker rm -f continuous-backup-wal || true
    docker rm -f box || true
    as-db pg_ctl -D "$R/pg" -m immediate stop >/dev/null 2>&1 || true
    if [ "$rc" -eq 0 ] && [ -z "${KEEP:-}" ]; then rm -rf "${R:?}"; else echo "left for reading: $R" >&2; fi
    exit "$rc"
}
trap cleanup EXIT

CB() { bash "$HERE/continuous-backup.sh" "$@"; }
fire() { systemctl start "inflect-continuous-backup-$1.service"; }
q() { docker exec -i live psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d "${2:-app}" -c "$1"; }
restored() { docker exec -i box psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d app -c "$1"; }
# A row for every write, so the whole history can be compared.
write() { q "INSERT INTO entry (note) SELECT '$1' FROM generate_series(1, ${2:-50})"; }
digest="SELECT count(*) || ' ' || coalesce(md5(string_agg(id || note || at::text, ',' ORDER BY id)), '-') FROM entry"
# Finish the current segment, wait for the receiver to have it, and send it.
settle() {
    local want tries=0
    q "SELECT pg_logical_emit_message(true, 'rehearsal', '')" >/dev/null
    want="$(q 'SELECT pg_walfile_name(pg_switch_wal())')"
    until [ -e "$R/state/spool/$want.gz" ] || compgen -G "$R/bucket/continuous/*/wal/*/$want.gz" >/dev/null; do
        tries=$((tries + 1)); [ "$tries" -lt 100 ] || bad "the receiver never finished $want"; sleep 0.2
    done
}
moment() { sleep 1.1; date -u +%s; sleep 1.1; }
clean_time() { date -u -d "@$1" '+%Y-%m-%d %H:%M:%S'; }
restore() { bash "$HERE/restore-to-time.sh" --container box --at "$(clean_time "$1")" "${@:2}"; }
refuses() { # what it must say, then the command
    local want="$1" out; shift
    if out="$("$@" 2>&1)"; then printf '%s\n' "$out"; bad "it was not refused; expected: $want"; fi
    grep -qF -- "$want" <<<"$out" || { printf '%s\n' "$out"; bad "refused for another reason; expected: $want"; }
    [ ! -e "$R/box" ] || bad "a refused restore left its database behind"
    ok "refused: $want"
}

# ── the rehearsal ─────────────────────────────────────────────────────────────

step "a database as the image makes one: default settings, and nothing installed"
install -d -m 700 -o "$DB_USER" "$R/pg"
as-db initdb -D "$R/pg" -U postgres >/dev/null 2>&1
as-db pg_ctl -D "$R/pg" -l "$R/sock/pg.log" -w -o "-p $LIVE_PORT -k $R/sock -c listen_addresses=127.0.0.1 -c fsync=off" start >/dev/null
q 'CREATE DATABASE app' postgres
q 'CREATE TABLE entry (id bigserial PRIMARY KEY, note text, at timestamptz DEFAULT clock_timestamp())'
write before 200
echo one >"$R/uploads/t1/a.pdf"
echo half >"$R/uploads/t1/b.pdf.tmp.5f0c2f0e-7a53-4a53-9d5e-2f7d0a4b9c11"
# A finished file whose own name looks like one still being written.
echo mine >"$R/uploads/t1/report.tmp.xlsx"
# A file above the size one request can carry, and one still coming in pieces.
head -c 30000000 /dev/urandom >"$R/uploads/t1/large.pdf"
mkdir "$R/uploads/t1/.parts-1b4e28ba-2fa1-41d2-883f-0016d3cca427"
for p in 1 2 whole; do echo piece >"$(echo "$R"/uploads/t1/.parts-*)/$p"; done
STARTED="$(q 'SELECT pg_postmaster_start_time()')"
[ "$(q "SELECT string_agg(name || '=' || setting, ' ' ORDER BY name) FROM pg_settings WHERE name IN ('archive_mode', 'archive_timeout', 'wal_level', 'max_slot_wal_keep_size')")" = 'archive_mode=off archive_timeout=0 max_slot_wal_keep_size=-1 wal_level=replica' ] || bad "not the defaults"

step "preflight changes nothing"
CB preflight
[ ! -e "$R/state" ] && [ -z "$(find "$R/units" "$R/lib" "$R/bucket" -mindepth 1)" ] || bad "the preflight left something behind"

step "a switch-on that fails half way turns itself off again"
touch "$R/uploads-fail"; mv "$R/uploads" "$R/uploads.away"; : >"$R/uploads"
refuses "volume was not found" CB on
rm -f "${R:?}/uploads"; mv "$R/uploads.away" "$R/uploads"
sed 's/^    rsync)$/    rsync) [ ! -e "$R\/uploads-fail" ] || exit 1/' "$R/bin/gcloud" >"$R/bin/gcloud.new"
chmod 755 "$R/bin/gcloud.new"; mv "$R/bin/gcloud.new" "$R/bin/gcloud"
refuses "NOT TRUE: a copy of every uploaded file is in the bucket" CB on
rm -f "${R:?}/uploads-fail"
off_state() {
    [ "$(q 'SELECT count(*) FROM pg_replication_slots')" = 0 ] || bad "a replication slot is left"
    [ "$(q "SELECT count(*) FROM pg_settings WHERE name IN ('archive_timeout', 'max_slot_wal_keep_size') AND source <> 'default'")" = 0 ] || bad "a setting is left"
    [ ! -e "$R/state" ] && [ ! -e "$R/lib" ] && [ -z "$(find "$R/units" "$R/enabled" "$R/active" -mindepth 1)" ] || bad "files or units are left"
    ok "no slot, no setting, no unit and no file is left"
}
off_state

step "on"
CB on
[ "$(tail -n 1 "$R/reported")" = 1 ] || bad "the watch did not report well"
[ "$(q 'SELECT pg_postmaster_start_time()')" = "$STARTED" ] || bad "the database was restarted"
ok "the database was not restarted"

step "stream, and restore to a chosen minute"
write first; settle; fire send
T1="$(moment)"; AT1="$(q "$digest")"
write second; echo two >"$R/uploads/t1/c.pdf"; q "UPDATE entry SET note = 'damaged'"; settle; fire send; fire files
restore "$T1" --files-to "$R/files"
[ "$(restored "$digest")" = "$AT1" ] || bad "the restored rows are not the rows at the chosen time"
[ "$(restored "SELECT count(*) FROM entry WHERE note = 'damaged'")" = 0 ] || bad "a later change is in the copy"
ok "every row is as it was at $(clean_time "$T1"), and none of the later damage"
[ "$(cd "$R/files" && find . -type f | sort | tr '\n' ' ')" = './t1/a.pdf ./t1/c.pdf ./t1/large.pdf ./t1/report.tmp.xlsx ' ] || bad "the files are not the finished uploads"
cmp -s "$R/uploads/t1/large.pdf" "$R/files/t1/large.pdf" || bad "the large file did not come back whole"
ok "the uploaded files came back, a 30 MB one byte for byte, one called report.tmp.xlsx too, without the half-written one or the pieces of one still coming"
docker rm -f box

step "the receiver is stopped, the database works on, the receiver resumes: no hole"
systemctl stop inflect-continuous-backup-receive.service
# The stand-in's stop is a signal: the receiver still says goodbye to the
# database, which frees the slot a moment later. Only then is it down.
tries=0
until [ "$(q 'SELECT active FROM pg_replication_slots')" = f ]; do
    tries=$((tries + 1)); [ "$tries" -lt 100 ] || bad "the receiver was not stopped"; sleep 0.2
done
for i in 1 2 3; do write "while-down-$i"; q 'SELECT pg_switch_wal()' >/dev/null; done
[ "$(q 'SELECT active FROM pg_replication_slots')" = f ] || bad "the receiver came back while it was stopped"
systemctl start inflect-continuous-backup-receive.service
settle; fire send
T2="$(moment)"; AT2="$(q "$digest")"; settle; fire send

step "the bucket is out of reach: segments wait, the watch says so, nothing is lost"
touch "$R/bucket-down"
write while-unreachable; settle
fire send && bad "a send with no bucket reported success"
waiting="$(find "$R/state/spool" -name '*.gz')"
[ -n "$waiting" ] || bad "a segment was removed unsent"
fire watch && bad "the watch called it well"
[ "$(tail -n 1 "$R/reported")" = 0 ] || bad "the watch did not report a fault"
rm -f "${R:?}/bucket-down"
fire send; fire watch
# The ones that waited: a later one can finish at any moment, by the timeout.
while read -r f; do [ ! -e "$f" ] || bad "segments still wait"; done <<<"$waiting"
[ "$(tail -n 1 "$R/reported")" = 1 ] || bad "the watch did not report well again"
ok "waited, reported, and sent once it was back"
T3="$(moment)"; AT3="$(q "$digest")"; settle; fire send

step "the database itself is restarted: the receiver comes back by itself"
as-db pg_ctl -D "$R/pg" -m fast -w restart -l "$R/sock/pg.log" -o "-p $LIVE_PORT -k $R/sock -c listen_addresses=127.0.0.1 -c fsync=off" >/dev/null
write after-restart; settle; fire send
# And now nobody writes at all. A restore can stop at this moment only if a
# later commit reached the bucket, which is the heartbeat's work, in a segment
# that only archive_timeout can finish.
T4="$(moment)"; AT4="$(q "$digest")"; fire send; sleep 3; fire send
for n in 2 3 4; do
    t="T$n" want="AT$n"
    restore "${!t}" >/dev/null || bad "the restore to moment $n was refused"
    [ "$(restored "$digest")" = "${!want}" ] || bad "moment $n does not match"
    ok "moment $n matches, row for row"
    docker rm -f box
done

step "a time after the newest change, a missing segment and a damaged one"
refuses "before the time asked for" restore "$(($(date -u +%s) + 3600))"
chain="$(find "$R/bucket" -name '0000*.gz' | sort)"
victim="$(tail -n 3 <<<"$chain" | head -n 1)"
mv "$victim" "$R/victim"
refuses "are missing before" restore "$T4"
head -c 2000 "$R/victim" >"$victim"
refuses "a segment of changes is damaged" restore "$T4"
# Whole, and the right size, but not what Postgres wrote.
gzip -dc "$R/victim" >"$R/raw"; printf 'XXXXXXXXXXXXXXXX' | dd of="$R/raw" bs=1 seek=40 conv=notrunc 2>/dev/null; head -c 8192 /dev/zero | tr '\0' 'Z' | dd of="$R/raw" conv=notrunc 2>/dev/null
gzip -c "$R/raw" >"$victim"
refuses "nothing was restored" restore "$T4"
mv "$R/victim" "$victim"
copy="$(find "$R/bucket" -name '2*.tar.gz' | sort | tail -n 1)"
# One byte, turned into another one. A fixed letter is now and then what stands
# there already: then nothing was damaged, and the restore rightly ran.
cp "$copy" "$R/copy"; byte="$(od -An -tu1 -j2000 -N1 "$copy")"
# shellcheck disable=SC2059  # the format IS the byte, as an octal escape
printf "\\$(printf %03o $((255 - byte)))" | dd of="$copy" bs=1 seek=2000 conv=notrunc 2>/dev/null
! cmp -s "$copy" "$R/copy" || bad "the copy was not damaged"
refuses "the copy of the database is damaged" restore "$T4"
mv "$R/copy" "$copy"

step "the receiver was away too long and Postgres gave up its slot: on again repairs it"
systemctl stop inflect-continuous-backup-receive.service
q "ALTER SYSTEM SET max_slot_wal_keep_size = '16MB'"; q 'SELECT pg_reload_conf()' >/dev/null
for i in 1 2 3 4 5; do write "lost-$i"; q 'SELECT pg_switch_wal()' >/dev/null; q CHECKPOINT; done
[ "$(q 'SELECT wal_status FROM pg_replication_slots')" = lost ] || bad "the slot was not given up"
fire watch && bad "the watch called a lost slot well"
[ "$(tail -n 1 "$R/reported")" = 0 ] || bad "the watch did not report the lost slot"
TGAP="$(moment)"
CB on >/dev/null || bad "it could not be repaired"
settle; fire send
T5="$(moment)"; AT5="$(q "$digest")"; fire send; sleep 3; fire send; fire watch
[ "$(tail -n 1 "$R/reported")" = 1 ] || bad "the watch did not report well after the repair"
restore "$T5" >/dev/null || bad "the restore after the repair was refused"
[ "$(restored "$digest")" = "$AT5" ] || bad "the restore after the repair does not match"
docker rm -f box
ok "repaired, and a time after the repair restores"
refuses "the changes have a hole" restore "$TGAP"

step "off"
CB off
off_state
[ -n "$(find "$R/bucket" -name '*.gz')" ] || bad "the copies in the bucket are gone"
restore "$T4" >/dev/null || bad "the copies in the bucket no longer restore"
[ "$(restored "$digest")" = "$AT4" ] || bad "the copies in the bucket no longer match"
ok "what is in the bucket still restores"
docker rm -f box

echo
echo "THE REHEARSAL HELD"
