#!/usr/bin/env bash
#
# THE PRODUCTION RESTORE DRILL — the VM half.
#
# Runs ON the VM, as root, from vm.sh, which the `Restore drill` workflow runs
# (.github/workflows/restore-drill.yml). It answers one question: does last
# night's database backup restore into a database this product could run on?
#
#   remote.sh preflight   read-only: is there a recent backup, and is there
#                         room to restore it?
#   remote.sh drill       the preflight again, then the restore and its checks
#   remote.sh continuous  restore the database as it was 15 minutes ago from
#                         continuous backup, and make the same checks; refuses
#                         while continuous backup is off
#   remote.sh cleanup     remove the drill's container and files
#
# THE BACKUP. `inflect-db-backup.timer` writes two objects a night to a private
# bucket: `inflect-<UTC>.dump` (pg_dump -Fc) and `inflect-<UTC>.globals.sql`
# (the roles, which pg_dump omits). The script and its timer live in
# RodnaPamet/agri-saas, deploy/backup/. This drill reads the bucket with the
# same read-and-create key that job uses.
#
# WHERE IT RESTORES. Into a throwaway container on the VM itself, never into
# production's Postgres: no network, no published port, capped memory and CPU,
# its own anonymous volume, and the image the running Postgres uses. On the VM,
# because then no customer data leaves it, no new access is granted, and the
# app's own encryption key can be tried against the restored rows. The live
# database is only ever read, in read-only transactions.
#
# THE WORKFLOW'S LOGS ARE PUBLIC, because the repository is. So this prints
# verdicts, versions, schema object names and object times: never a row, a
# customer count, a log line, a key, or an error message from Postgres, which
# can quote a row or a password hash. An error is reduced to its kind.
#
set -euo pipefail

BUCKET="${DRILL_BUCKET:-inflect-db-backups-hazel}"
PREFIX="${DRILL_PREFIX:-inflect/}"
KEY_FILE="${DRILL_KEY_FILE:-/etc/inflect-db-backup/sa-key.json}"
WORK_ROOT="${DRILL_WORK_ROOT:-/var/tmp/inflect-restore-drill}"
LOCK_FILE="${DRILL_LOCK_FILE:-/run/lock/inflect-restore-drill.lock}"
MEMINFO="${DRILL_MEMINFO:-/proc/meminfo}"
CONTINUOUS_STATE="${DRILL_CONTINUOUS_STATE:-/var/lib/inflect-continuous-backup}"
CONTINUOUS_MINUTES_AGO=15
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Not `inflect-…`: the container health reporter watches that prefix.
DRILL_CONTAINER=restore-drill-pg
# Whole hours, so a dump is refused from 26. They land at about 02:19 UTC: with 30,
# a drill before about 09:20 passed on the night before last's.
MAX_DUMP_AGE_HOURS=25
MIN_MEM_AVAILABLE_MB=2048
RESTORE_TIMEOUT_S=1800

FAILED=0
pass() { echo "PASS  $*"; }
info() { echo "INFO  $*"; }
warn() { echo "WARN  $*"; }
fail() { echo "FAIL  $*"; FAILED=1; }
die() { echo "FAIL  $*"; exit 1; }

# A compose service's running container, by the label compose sets.
container() { docker ps -qf "label=com.docker.compose.service=$1" | head -n 1; }

# The live database, read-only, unaligned output. SQL on stdin.
live() {
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=60000' "$LIVE_PG" \
        psql -X -q -At -v ON_ERROR_STOP=1 -U "$LIVE_USER" -d "$LIVE_DB" 2>/dev/null
}
# The restored copy.
restored() {
    docker exec -i "$DRILL_CONTAINER" \
        psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d restored 2>/dev/null
}

cleanup() {
    docker rm -f -v "$DRILL_CONTAINER" >/dev/null 2>&1 || true
    [ -z "${WORK:-}" ] || rm -rf "$WORK"
}

# ── preflight ─────────────────────────────────────────────────────────────────

find_services() {
    LIVE_PG="$(container postgres)"
    APP="$(container app)"
    [ -n "$LIVE_PG" ] || die "production's postgres container is not running"
    [ -n "$APP" ] || die "production's app container is not running"
    LIVE_USER="$(docker exec "$LIVE_PG" printenv POSTGRES_USER)"
    LIVE_DB="$(docker exec "$LIVE_PG" printenv POSTGRES_DB)"
    [ -n "$LIVE_USER" ] && [ -n "$LIVE_DB" ] || die "could not read the live database's name"
}

# A private work directory and gcloud configuration, removed on exit.
open_work() {
    mkdir -p "$WORK_ROOT"
    chmod 700 "$WORK_ROOT"
    WORK="$(mktemp -d "$WORK_ROOT/run-XXXXXX")"
    export CLOUDSDK_CONFIG="$WORK/gcloud"
    export CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE="$KEY_FILE"
    export CLOUDSDK_CORE_DISABLE_PROMPTS=1
}

# Sets DUMP, GLOBALS, DUMP_BYTES and DUMP_EPOCH.
find_backup() {
    local listing stamp age_h
    [ -r "$KEY_FILE" ] || die "the backup job's key file is missing or unreadable"
    command -v gcloud >/dev/null || die "gcloud is not installed on the VM"
    # `ls` fails both when nothing matches and when it could not look. Only the
    # first is a statement about the backup.
    if ! listing="$(gcloud storage ls "gs://${BUCKET}/${PREFIX}**.dump" 2>"$WORK/err")"; then
        grep -qE 'matched no object' "$WORK/err" \
            || die "could not list the backup bucket. UNKNOWN: this says nothing about the backup itself"
        listing=""
    fi
    DUMP="$(printf '%s\n' "$listing" | grep -E '\.dump$' | sort | tail -n 1 || true)"
    [ -n "$DUMP" ] || die "there is no database backup in the bucket"
    GLOBALS="${DUMP%.dump}.globals.sql"
    stamp="$(printf '%s' "$DUMP" | sed -nE 's/.*-([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z\.dump$/\1-\2-\3 \4:\5:\6Z/p')"
    [ -n "$stamp" ] || die "the newest backup's name carries no time"
    DUMP_EPOCH="$(date -u -d "$stamp" +%s)"
    age_h=$(( ($(date -u +%s) - DUMP_EPOCH) / 3600 ))
    if [ "$age_h" -gt "$MAX_DUMP_AGE_HOURS" ]; then
        fail "the newest backup is ${age_h} hours old (${stamp}); one is due every night"
    else
        pass "newest backup: ${stamp}, ${age_h} hours old"
    fi
    DUMP_BYTES="$(gcloud storage objects describe "$DUMP" --format='value(size)' 2>/dev/null)" \
        || die "could not read the newest backup's size"
    [ "${DUMP_BYTES:-0}" -gt 0 ] || die "the newest backup is empty"
    if gcloud storage objects describe "$GLOBALS" --format='value(size)' >/dev/null 2>&1; then
        pass "its roles file is beside it"
    else
        fail "the newest backup has no roles file beside it, so its grants cannot be restored"
    fi
}

check_room() {
    local db_mb need_mb dir free_mb mem_mb
    db_mb="$(live <<< 'SELECT pg_database_size(current_database()) / 1048576')" \
        || die "could not read the live database's size"
    # The dump, the restored copy, its WAL, and 2 GB that stay free.
    need_mb=$((db_mb * 2 + DUMP_BYTES / 1048576 + 2048))
    for dir in "$WORK_ROOT" "$(docker info -f '{{.DockerRootDir}}')"; do
        free_mb="$(df -Pm "$dir" | awk 'NR==2 {print $4}')"
        if [ "$free_mb" -lt "$need_mb" ]; then
            fail "not enough disk to restore safely: ${free_mb} MB free, ${need_mb} MB wanted"
            return 0
        fi
    done
    pass "disk: ${free_mb} MB free, ${need_mb} MB wanted"
    mem_mb="$(awk '/^MemAvailable:/ {print int($2 / 1024)}' "$MEMINFO")"
    if [ "$mem_mb" -lt "$MIN_MEM_AVAILABLE_MB" ]; then
        fail "not enough memory to restore safely: ${mem_mb} MB available, ${MIN_MEM_AVAILABLE_MB} MB wanted"
    else
        pass "memory: ${mem_mb} MB available, ${MIN_MEM_AVAILABLE_MB} MB wanted"
    fi
}

preflight() {
    find_services
    pass "production's app and postgres containers are running"
    if [ "$(systemctl is-enabled inflect-db-backup.timer 2>/dev/null)" = enabled ] \
        && [ "$(systemctl is-active inflect-db-backup.timer 2>/dev/null)" = active ]; then
        pass "the nightly backup timer is enabled and active"
    else
        fail "the nightly backup timer is not enabled and active"
    fi
    find_backup
    check_room
    if [ -n "$(docker ps -aqf "name=^${DRILL_CONTAINER}\$")" ]; then
        warn "a container from an earlier drill is still here; the next drill removes it"
    fi
    [ "$FAILED" -eq 0 ] || die "the preflight did not pass"
    echo "PREFLIGHT PASSED"
}

# ── the restore ───────────────────────────────────────────────────────────────

start_postgres() {
    local image tries=0
    docker rm -f -v "$DRILL_CONTAINER" >/dev/null 2>&1 || true
    # The image the live container runs, by id: the tag may have moved since.
    image="$(docker inspect -f '{{.Image}}' "$LIVE_PG")"
    # Trust authentication is safe only because of `--network none`. No log is
    # kept: Postgres logs a failing statement with its data. No parallel index
    # builds: they need more shared memory than a container gets by default.
    docker run -d --name "$DRILL_CONTAINER" \
        --network none --memory 1024m --cpus 1 --restart no --log-driver none \
        -e POSTGRES_HOST_AUTH_METHOD=trust \
        "$image" postgres -c fsync=off -c max_parallel_maintenance_workers=0 >/dev/null 2>&1 \
        || die "the throwaway postgres container did not start"
    # Over TCP: while the image initialises it runs a temporary server that
    # listens on the socket alone, and then stops it.
    until docker exec "$DRILL_CONTAINER" pg_isready -q -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
        tries=$((tries + 1))
        [ "$tries" -lt 60 ] || die "the throwaway postgres did not become ready"
        sleep 2
    done
}

restore_backup() {
    local bad began entry
    gcloud storage cp --quiet "$DUMP" "$WORK/db.dump" >/dev/null 2>&1 || die "could not download the backup"
    gcloud storage cp --quiet "$GLOBALS" "$WORK/globals.sql" >/dev/null 2>&1 || die "could not download the roles file"
    [ "$(stat -c %s "$WORK/db.dump")" = "$DUMP_BYTES" ] || die "the downloaded backup is not the size the bucket holds"
    pass "downloaded the backup"

    start_postgres
    # The new cluster already has the `postgres` role, so that one CREATE ROLE
    # fails. Any other error stops the drill.
    docker exec -i "$DRILL_CONTAINER" psql -X -q -U postgres -d postgres \
        <"$WORK/globals.sql" >/dev/null 2>"$WORK/err" || die "the roles file could not be read by psql"
    bad="$(grep 'ERROR:' "$WORK/err" | grep -vc 'role "postgres" already exists' || true)"
    [ "$bad" -eq 0 ] || die "the roles file failed with ${bad} error(s)"
    pass "restored the roles"

    docker exec "$DRILL_CONTAINER" createdb -U postgres -T template0 restored >/dev/null 2>&1 \
        || die "could not create the database to restore into"
    began="$(date +%s)"
    # --exit-on-error: a restore with errors in it is not a restore.
    if ! timeout "$RESTORE_TIMEOUT_S" docker exec -i "$DRILL_CONTAINER" \
        pg_restore --verbose --no-owner --exit-on-error -U postgres -d restored \
        <"$WORK/db.dump" >/dev/null 2>"$WORK/err"; then
        # The object it had reached, which is a schema name. Never the error
        # itself, which may quote a row.
        entry="$(sed -nE 's/^pg_restore: (creating|processing data for table) ([A-Za-z0-9_ ."-]+)$/\2/p' "$WORK/err" | tail -n 1)"
        die "the backup does not restore: pg_restore stopped${entry:+ at ${entry}}"
    fi
    pass "restored the database in $(($(date +%s) - began)) seconds"
    check_dumped_data
}

# Every ordinary table of the copy has its data in the dump. A table dumped by
# definition only restores without an error and is simply empty. An empty table
# that WAS dumped has an entry, so this reads no rows. Extension tables are the
# extension's own. Before `bring_forward`, which adds tables no dump holds.
check_dumped_data() {
    local missing
    restored <<'SQL' | sort -u >"$WORK/tables" || die "could not list the restored copy's tables"
SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
SQL
    docker exec -i "$DRILL_CONTAINER" pg_restore -l <"$WORK/db.dump" 2>/dev/null \
        | awk '$4 == "TABLE" && $5 == "DATA" { print $6 "." $7 }' | sort -u >"$WORK/dumped" \
        || die "could not read the backup's list of contents"
    missing="$(comm -23 "$WORK/tables" "$WORK/dumped" | wc -l)"
    if [ ! -s "$WORK/tables" ]; then
        fail "table data: the restored copy has no table"
    elif [ "$missing" -eq 0 ]; then
        pass "table data: the backup holds the data of all $(wc -l <"$WORK/tables") tables"
    else
        fail "table data: the backup holds no data for ${missing} of its tables"
        comm -23 "$WORK/tables" "$WORK/dumped" | head -n 5 | sed 's/^/      /'
    fi
}

# ── the checks on the restored copy ───────────────────────────────────────────

# Runs one query on both databases and compares the sorted lines.
same_on_both() {
    local what="$1" sql="$2" lost
    live <<< "$sql" | sort >"$WORK/live" || die "could not read the live database's ${what}"
    restored <<< "$sql" | sort >"$WORK/restored" || die "could not read the restored copy's ${what}"
    if [ ! -s "$WORK/live" ]; then
        fail "${what}: the live database lists none, so there is nothing to compare"
    elif cmp -s "$WORK/live" "$WORK/restored"; then
        pass "${what}: all $(wc -l <"$WORK/live") match the live database"
    else
        lost="$(comm -23 "$WORK/live" "$WORK/restored" | wc -l)"
        fail "${what}: ${lost} missing from the restored copy, $(comm -13 "$WORK/live" "$WORK/restored" | wc -l) only in it"
        comm -3 "$WORK/live" "$WORK/restored" | tr -d '\t' | head -n 5 | sed 's/^/      /'
    fi
}

TABLES_SQL="SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')"
POLICIES_SQL="SELECT schemaname || '.' || tablename || ' ' || policyname FROM pg_policies"
FORCED_SQL="SELECT n.nspname || '.' || c.relname || ' row security' FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relrowsecurity AND c.relforcerowsecurity"
GRANTS_SQL="SELECT table_schema || '.' || table_name || ' ' || privilege_type FROM information_schema.role_table_grants WHERE grantee = 'app_user'"
TRIGGERS_SQL="SELECT n.nspname || '.' || c.relname || ' ' || t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal"
MIGRATIONS_SQL="SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"

# Applies to the copy the migrations deployed since the backup, in the order
# `prisma migrate deploy` would, so that the two schemas can be compared
# whatever was deployed in between. A recovery does the same: the app migrates
# the restored database when it starts. The SQL comes from the running app's
# image, and runs as the role that owns the live tables, because the default
# privileges that give app_user a new table are that role's.
bring_forward() {
    local owner name n=0
    owner="$(live <<< "SELECT tableowner FROM pg_tables WHERE tablename = '_prisma_migrations'")" || owner=""
    [ -n "$owner" ] || die "could not read which role owns the live tables"
    mkdir -p "$WORK/later"
    while IFS= read -r name <&3; do
        case "$name" in *[!A-Za-z0-9_]*) die "a live migration's name is not one this drill can read" ;; esac
        # All of them are read before any is applied.
        if ! docker exec "$APP" cat "prisma/migrations/${name}/migration.sql" >"$WORK/later/${name}" 2>/dev/null \
            || [ ! -s "$WORK/later/${name}" ]; then
            info "migrations: one deployed since the backup is not in the app's image (${name}), so the extensions, tables, policies, grants and triggers were NOT compared"
            return 1
        fi
    done 3<"$WORK/later.names"
    while IFS= read -r name <&3; do
        # Never the error itself, which may quote a row.
        docker exec -i "$DRILL_CONTAINER" psql -X -q -v ON_ERROR_STOP=1 -U "$owner" -d restored \
            <"$WORK/later/${name}" >/dev/null 2>&1 \
            || { fail "migrations: ${name}, deployed since the backup, does not apply to the copy, so nothing after it was compared"; return 1; }
        n=$((n + 1))
    done 3<"$WORK/later.names"
    pass "migrations: the ${n} deployed since the backup apply to the copy"
}

# Last of the checks, because it may change the copy.
check_schema() {
    # The copy must hold no migration the live database lacks.
    live <<< "$MIGRATIONS_SQL" | sort >"$WORK/live" || die "could not read the live migrations"
    restored <<< "$MIGRATIONS_SQL" | sort >"$WORK/restored" || die "could not read the restored migrations"
    if [ ! -s "$WORK/restored" ]; then
        fail "migrations: the restored copy records none"
        return 0
    fi
    if [ -n "$(comm -13 "$WORK/live" "$WORK/restored")" ]; then
        fail "migrations: the restored copy records one the live database does not"
        return 0
    fi
    if cmp -s "$WORK/live" "$WORK/restored"; then
        pass "migrations: all $(wc -l <"$WORK/live") match the live database"
    else
        comm -23 "$WORK/live" "$WORK/restored" | LC_ALL=C sort >"$WORK/later.names"
        bring_forward || return 0
    fi
    same_on_both extensions "SELECT extname FROM pg_extension"
    same_on_both tables "$TABLES_SQL"
    info "$(grep -c '^pm\.' "$WORK/restored" || true) of the copy's tables are the project module's"
    same_on_both "row security policies" "$POLICIES_SQL"
    same_on_both "tables with forced row security" "$FORCED_SQL"
    same_on_both "grants to app_user" "$GRANTS_SQL"
    same_on_both triggers "$TRIGGERS_SQL"
}

# Tenant isolation, exercised on the copy as the role the app runs as.
check_isolation() {
    local answer
    answer="$(restored <<< "SELECT count(*) FROM pg_roles WHERE rolname = 'app_user' AND NOT rolsuper AND NOT rolbypassrls")" || answer=""
    [ "$answer" = 1 ] || { fail "app_user is missing, or can bypass row security"; return 0; }
    answer="$(restored <<'SQL'
BEGIN;
SELECT coalesce((SELECT "tenantId" FROM "AuditLog" GROUP BY 1 ORDER BY count(*) DESC LIMIT 1), '') AS tenant,
       (SELECT count(DISTINCT "tenantId") > 1 FROM "AuditLog") AS several \gset
SET LOCAL ROLE app_user;
SELECT count(*) = 0 AS closed FROM "AuditLog" \gset
SELECT set_config('app.tenant_id', :'tenant', true) AS bound \gset
SELECT count(*) > 0 AS own, count(*) FILTER (WHERE "tenantId" IS DISTINCT FROM :'tenant') = 0 AS only_own FROM "AuditLog" \gset
\echo :closed :own :only_own :several
ROLLBACK;
SQL
)" || answer=""
    case "$answer" in
        't t t t') pass "tenant isolation: no workspace set shows nothing, and one workspace sees its own rows alone" ;;
        't t t f') warn "tenant isolation: rows are hidden with no workspace set, but the copy holds one workspace, so separation was not exercised" ;;
        *) fail "tenant isolation does not hold on the restored copy" ;;
    esac
}

# The audit log is append-only, so what it held before the backup must be there.
check_data() {
    local answer cutoff sql live_n restored_n
    answer="$(restored <<< 'SELECT (SELECT count(*) > 0 FROM "Tenant"), (SELECT count(*) > 0 FROM "User")')" || answer=""
    if [ "$answer" = 't|t' ]; then
        pass "workspaces and users are present"
    else
        fail "the restored copy holds no workspace or no user"
    fi
    cutoff="$(date -u -d "@$((DUMP_EPOCH - 600))" '+%Y-%m-%d %H:%M:%S')"
    sql="SELECT count(*) FROM \"AuditLog\" WHERE \"createdAt\" < '${cutoff}'"
    live_n="$(live <<< "$sql")" || die "could not count the live audit log"
    restored_n="$(restored <<< "$sql")" || restored_n=0
    if [ "$live_n" -eq 0 ]; then
        fail "audit log: the live database holds nothing from before the backup, so there is nothing to compare"
    elif [ "$restored_n" -ge "$live_n" ]; then
        pass "audit log: every row from before the backup is in the copy"
    else
        fail "audit log: rows from before the backup are missing from the copy"
    fi
}

# The project module's records are in the backup too. Its tables are compared by
# name with all the others; here each of them that says when a row was made, and
# in the live database holds one from before the backup, must hold one in the
# copy. Not counted, because an import gives comments the dates they had
# elsewhere, so the live table can hold more old rows than the backup did.
check_module() {
    local cutoff lost sql
    cutoff="$(date -u -d "@$((DUMP_EPOCH - 600))" '+%Y-%m-%d %H:%M:%S')"
    sql="SELECT c.relname || CASE WHEN (xpath('//held/text()', query_to_xml(format(
   'SELECT EXISTS (SELECT 1 FROM pm.%I WHERE \"createdAt\" < %L) AS held', c.relname, '${cutoff}'), false, false, '')))[1]::text = 'true' THEN ' held' ELSE ' empty' END
 FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'createdAt' WHERE c.relnamespace = to_regnamespace('pm') AND c.relkind = 'r'"
    live <<< "$sql" | sort >"$WORK/live" || die "could not read the live project module"
    restored <<< "$sql" | sort >"$WORK/restored" || { fail "project module: could not read the copy's records"; return 0; }
    lost="$(comm -12 <(sed -n 's/ held$//p' "$WORK/live") <(sed -n 's/ empty$//p' "$WORK/restored"))"
    if [ -n "$lost" ]; then
        fail "project module: $(wc -l <<< "$lost") of its tables hold rows from before the backup, and none in the copy"
        head -n 5 <<< "$lost" | sed 's/^/      pm./'
    elif grep -q ' held$' "$WORK/live"; then
        pass "project module: the $(grep -c ' held$' "$WORK/live") of its tables that held rows before the backup hold rows in the copy"
    else
        info "project module: no table of it holds a row from before the backup, so its records were not compared"
    fi
}

# Unwraps every workspace's data key from the copy with the key the app runs
# with. AES-GCM authenticates, so a wrong key or a damaged value cannot pass.
# The key never leaves the app container; the wrapped keys go in on stdin.
check_encryption() {
    local answer
    restored <<< 'SELECT "encryptedDek" FROM "Tenant" WHERE "encryptedDek" IS NOT NULL' >"$WORK/deks" \
        || { fail "encryption: could not read the workspaces' keys from the copy"; return 0; }
    answer="$(docker exec -i "$APP" node -e "$(cat <<'JS'
const { createHmac, createDecipheriv } = require('node:crypto');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const derive = (material, info) => hmac(hmac('inflect-data-protection-salt-v1', material), Buffer.concat([Buffer.from(info), Buffer.from([1])]));
// The two forms src/lib/security/tenant-keys.ts reads, each under its own derivation.
const FORMS = { v1: 'inflect-data-encryption', dk1: 'inflect-tenant-dek-wrap' };
const unwraps = (material, value) => {
    try {
        const [form, payload] = value.split(':');
        if (!material || !FORMS[form]) return false;
        const raw = Buffer.from(payload, 'base64');
        const d = createDecipheriv('aes-256-gcm', derive(material, FORMS[form]), raw.subarray(0, 12), { authTagLength: 16 });
        d.setAuthTag(raw.subarray(raw.length - 16));
        const text = Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
        return Buffer.from(text, 'base64').length === 32;
    } catch { return false; }
};
const values = require('node:fs').readFileSync(0, 'utf8').split('\n').filter(Boolean);
const { DATA_ENCRYPTION_KEY: now, DATA_ENCRYPTION_KEY_PREVIOUS: before } = process.env;
let previous = false;
const ok = values.every((v) => unwraps(now, v) || (previous = unwraps(before, v)));
console.log(values.length === 0 ? 'none' : !ok ? 'refused' : previous ? 'previous' : 'current');
JS
)" <"$WORK/deks" 2>/dev/null)" || answer=""
    rm -f "$WORK/deks"
    case "$answer" in
        current) pass "encryption: production's key opens every workspace's data key in the copy" ;;
        previous) warn "encryption: some workspaces' data keys in the copy open only with the previous key; keep it until every kept backup is newer than the rotation" ;;
        none) fail "encryption: the copy holds no workspace data key" ;;
        refused) fail "encryption: production's key does not open every workspace's data key in the copy" ;;
        *) fail "encryption: the check could not run" ;;
    esac
}

service_state() {
    local id
    id="$(container "$1")"
    [ -n "$id" ] || { echo missing; return 0; }
    docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$id"
}

check_production() {
    local s state
    for s in app worker postgres; do
        state="$(service_state "$s")"
        case "$state" in
            'running healthy' | 'running no-healthcheck') pass "production ${s} after the drill: ${state}" ;;
            *) fail "production ${s} after the drill: ${state}" ;;
        esac
    done
}

drill() {
    exec 8>"$LOCK_FILE"
    flock -n 8 || die "another drill is running"
    preflight
    restore_backup
    check_isolation
    check_data
    check_module
    check_encryption
    check_schema
    cleanup
    check_production
    [ "$FAILED" -eq 0 ] || die "the restore drill did not pass"
    echo "RESTORE DRILL PASSED"
}

# Every uploaded file the restored database lists must be in the bucket too, at
# the size the database records. The names are customers', so both lists stay in
# the work directory.
check_files() {
    local missing
    restored <<'SQL' | sort -u >"$WORK/wanted" || { fail "uploaded files: could not read the list from the copy"; return 0; }
SELECT "pathKey" || chr(9) || "sizeBytes"::bigint FROM "FileRecord" WHERE "storageProvider" = 'local' AND status = 'STORED' AND "deletedAt" IS NULL
SQL
    gcloud storage objects list "gs://${BUCKET}/continuous/$(restored_id)/files/**" --format='value(name,size)' 2>/dev/null \
        | sed -nE 's#^continuous/[0-9]+/files/[0-9]+/##p' | sort -u >"$WORK/held" || { fail "uploaded files: could not list the bucket"; return 0; }
    missing="$(comm -23 "$WORK/wanted" "$WORK/held" | wc -l)"
    if [ ! -s "$WORK/wanted" ]; then
        info "uploaded files: the restored copy lists none, so there is nothing to compare"
    elif [ "$missing" -eq 0 ]; then
        pass "uploaded files: every one the restored copy lists is in the bucket, at its full size"
    else
        fail "uploaded files: ${missing} that the restored copy lists are not in the bucket, or not at their full size"
    fi
}
restored_id() { restored <<< 'SELECT system_identifier FROM pg_control_system()'; }

continuous() {
    exec 8>"$LOCK_FILE"
    flock -n 8 || die "another drill is running"
    [ -r "$CONTINUOUS_STATE/config" ] || die "continuous backup is OFF, so there is no chosen minute to restore to. The VM apply action continuous-backup-on turns it on; the drill mode restores the nightly backup"
    find_services
    DUMP_BYTES=0
    check_room
    [ "$FAILED" -eq 0 ] || die "there is no room to restore safely"
    # What check_data compares up to.
    DUMP_EPOCH=$(($(date -u +%s) - CONTINUOUS_MINUTES_AGO * 60))
    CB_BUCKET="$BUCKET" CB_KEY_FILE="$KEY_FILE" CB_WORK_ROOT="$WORK/time" \
        bash "$HERE/restore-to-time.sh" --container "$DRILL_CONTAINER" --at "$(date -u -d "@$DUMP_EPOCH" '+%Y-%m-%d %H:%M:%S')"
    # The checks below read a database of this name.
    docker exec -i "$DRILL_CONTAINER" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres >/dev/null 2>&1 \
        <<< "ALTER DATABASE \"${LIVE_DB}\" RENAME TO restored" || die "the restored cluster does not hold the live database"
    check_isolation
    check_data
    check_module
    check_encryption
    check_files
    check_schema
    cleanup
    check_production
    [ "$FAILED" -eq 0 ] || die "the restore from continuous backup did not pass"
    echo "CONTINUOUS RESTORE DRILL PASSED"
}

# In a function, so bash has read the whole file before anything runs.
main() {
    case "${1:?mode}" in
        preflight)
            trap '[ -z "${WORK:-}" ] || rm -rf "$WORK"' EXIT
            open_work
            preflight
            ;;
        drill)
            trap cleanup EXIT
            # A dropped connection must still reach the EXIT trap.
            trap 'exit 1' HUP INT TERM PIPE
            open_work
            drill
            ;;
        continuous)
            trap cleanup EXIT
            trap 'exit 1' HUP INT TERM PIPE
            open_work
            continuous
            ;;
        cleanup)
            docker rm -f -v "$DRILL_CONTAINER" >/dev/null 2>&1 || true
            rm -rf "$WORK_ROOT"
            ;;
        *)
            echo "unknown mode: $1" >&2
            exit 2
            ;;
    esac
}

main "$@"
exit 0
