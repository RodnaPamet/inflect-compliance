#!/usr/bin/env bash
#
# NAMED CHANGES TO THE PRODUCTION VM — the VM half.
#
# Runs ON the VM, as root, from `vm.sh`, which the dispatch-only `VM apply`
# workflow runs (.github/workflows/vm-apply.yml). It carries the
# actions `deploy/apply.sh` has no mode for, from the capacity budget C1
# runbook (docs/implementation-notes/2026-11-12-capacity-c1.md), C1b, #5308,
# the two TEI services' rollbacks, the DSAR erasure (#5940), the image prune
# (#6178), the Postgres image refresh, the proving server's recreation and
# retirement, the continuous backup's switch, and the move of stored files to
# the files bucket:
#
#   remote.sh <action> <stage-dir>
#
#   retire-lab-containers        runbook step 1: stop and remove the OrangeHRM
#                                lab's three containers, keeping its volumes
#   recreate-legacy-mcp-proving  runbook step 5: install the repo's proving
#                                overlay (staged in <stage-dir>) and recreate
#                                that one service with its limits
#   retire-legacy-mcp-proving    the reverse: stop and remove that one
#                                container, keeping its overlay, bundle, token
#                                and vhost; by compose if the overlay is on
#                                the VM, by its compose labels if not
#   retire-capacity-recorder     C1b's rollback: stop and disable the capacity
#                                recorder's timer, remove its unit files, its
#                                script and its recorded rows. apply.sh's
#                                host-config modes install it; a revert of
#                                its HOST_CONFIG_SET entries keeps it gone
#   refresh-env-prod-example     #5308: replace the VM's copy of the PUBLIC
#                                template deploy/.env.prod.example (staged in
#                                <stage-dir>) with the repo's, so
#                                check-drift.sh, which trusts that copy only
#                                while it is byte-identical to the repo's,
#                                stops reporting it
#   retire-tei-embed             the tei-embed service's rollback: stop and
#                                remove its one container, keeping the
#                                tei-embed-data volume; by compose if the live
#                                file still defines it, by its compose labels
#                                if not
#   retire-tei-rerank            the same for the tei-rerank service and its
#                                tei-rerank-data volume (Retriever 2.4)
#   dsar-erase-preflight         #5940: in the app container, the DSAR
#                                erasure's plan for the ONE due erasure
#                                request (`node dist/dsar-erase.mjs --due`).
#                                Writes nothing but the preflight stamp on
#                                that request; refuses unless exactly one
#                                request is due and the erasure would be
#                                admitted
#   dsar-erase                   #5940: the erase's own check (`--due
#                                --check`, writes nothing), then — only if it
#                                passed — the erasure of that request's
#                                subject (`--due --confirm`); both refuse a
#                                request no preflight stamped within 24 hours
#   audit-firm-preflight         in the app container, whether the one
#                                organization named in scripts/audit-firm.ts can
#                                be made an audit firm (`node
#                                dist/audit-firm.mjs`): its edition, when it was
#                                created and two counts. Writes nothing
#   audit-firm                   the same report, then, only if it passed, the
#                                change (`--confirm`), which is one row on the
#                                organization's audit trail
#   erp-on-preflight             in the app container, whether ERP can be
#                                switched on for the one workspace named in
#                                scripts/erp-on.ts (`node dist/erp-on.mjs`): its
#                                organization's edition, grant and plan, and
#                                whether the release flag names it. Writes
#                                nothing
#   erp-on                       the same report, then, only if it passed, the
#                                change (`--confirm`): the grant and, where no
#                                plan was ever decided, the plan
#   prune-images                 #6178: remove every image no container,
#                                running or stopped, uses, except Docling's
#                                (its container exists only in the nightly
#                                parser window), including those the default
#                                `docker images` hides (`--all`); one
#                                reference at a time, never forced, so an
#                                image a container took up meanwhile, or one
#                                a used image is built on, is refused, not
#                                removed
#   postgres-refresh-preflight   reports, by digest, the image the running
#                                postgres container was started from and the
#                                one its line tag names in the registry now;
#                                pulls nothing and changes nothing
#   postgres-refresh             the same report, then, only if the two
#                                differ, pulls that one service's image and
#                                recreates that one container on its volume
#                                (`up -d --no-deps postgres`), and fails unless
#                                it is healthy on the image it pulled. `apply`
#                                never moves it: the service names a moving
#                                tag with no pull_policy, so `up -d` keeps
#                                whatever image the VM already has
#   audit-entity-index-preflight reports whether AuditLog's entity index
#                                (`AuditLog_tenantId_entityId_createdAt_idx`)
#                                exists and is valid, and the table's estimated
#                                row count; changes nothing
#   audit-entity-index           the same report, then, only if the index is
#                                missing or invalid, builds it CONCURRENTLY
#                                (an invalid leftover dropped CONCURRENTLY
#                                first), so no audited write waits on it, and
#                                fails unless it ends valid. Decision 846: the
#                                Islestone module's item Activity reads the
#                                trail by entity id, and a migration cannot
#                                build an index CONCURRENTLY; it runs before
#                                the release whose migration says CREATE INDEX
#                                IF NOT EXISTS
#   continuous-backup-preflight  whether continuous backup could be turned on:
#                                Postgres's settings and slots, the bucket and
#                                its key, disk, memory and the alert path;
#                                changes nothing (deploy/continuous-backup/)
#   continuous-backup-on         the same, then, only if all of it passed,
#                                turns it on: a replication slot, two settings
#                                by a reload, and the host units. It restarts
#                                nothing, sees a first copy of everything in
#                                the bucket, and undoes itself if it cannot.
#                                Run again while on, it repairs
#   continuous-backup-off        the reverse: its units, its slot, both
#                                settings and its files on the VM. What is in
#                                the bucket stays
#   knowledge-backfill-preflight in a container of its own from the worker
#                                service, what the knowledge index does not
#                                hold and why (`node
#                                dist/knowledge-backfill.mjs --all --totals`):
#                                counts, and the outcome code of each missing
#                                file's last run. Writes nothing
#   knowledge-backfill           the same report, then, only if it was
#                                printed, the same command with `--confirm`:
#                                it queues one `knowledge-index` job per
#                                missing source, files for the nightly parser
#                                window, and one `notes-index` job per
#                                workspace with notes missing. It deletes
#                                nothing the index should hold, and a source
#                                it already holds is not touched
#
# The move of stored files to the bucket (docs/runbooks/files-bucket.md, "Moving
# to the bucket"), in the order it is done. The three with a `node` program run
# it in a container of its own, as the knowledge backfill does:
#
#   files-copy-preflight         what is on the disk and not in the bucket
#   files-copy                   the same, then copies it; deletes nothing
#   files-bucket-on-preflight    whether new files could go to the bucket: the
#                                compose file, the running app and the bucket
#                                itself, by the check `VM check` runs
#   files-bucket-on              the same, then new files go to the bucket: one
#                                line in .env.file-store, and the app's four
#                                containers recreated on the image they have.
#                                Undoes itself unless the app then says it is
#                                ready WITH the bucket
#   files-bucket-off             the reverse, at any time: new files go to the
#                                disk again, and what is in the bucket stays
#                                readable
#   files-rows-preflight         how many records could name the bucket instead
#   files-rows                   copies what the disk gained since, then points
#                                each record at the bucket where the size and
#                                hash there are its own
#   files-remove-local-preflight what the last step would remove
#   files-remove-local           deletes the disk's copy of each file the bucket
#                                holds the same. Refused before 30 days have
#                                passed since every record named the bucket
#
# Each checks its preconditions before it changes anything, and stops if one
# fails.
#
# THE WORKFLOW'S LOGS ARE PUBLIC, because the repository is. This prints
# container and volume names, states, counts and limits. `docker compose` reads
# .env and .env.prod, so its output is only ever piped into `shape`, which keeps
# the resource lines compose prints and withholds the rest; a compose file, an
# env file, or a container's environment, command line or labels is never
# printed.
#
set -euo pipefail

ACTION="${1:?action}"
STAGE="${2:?stage directory}"
cd /opt/inflect
TS="$(date +%Y%m%d-%H%M%S)"

# The host env files, in apply.sh's order: interpolation needs both.
compose() { docker compose --env-file .env --env-file .env.prod "$@"; }

# Compose's output reduced to `<Kind> <name> <state>` lines, the NAME of a
# variable a ':?' guard found missing, and an error line's fixed CLASS with the
# name it is about (the same `error_class` and `error_subject` as apply.sh's
# shape_compose, held identical by tests/guards/vm-apply-workflow.test.ts);
# everything else is counted and withheld.
shape() {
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
            print "  " substr($0, RSTART, RLENGTH); kept++; next
        }
        {
            c = error_class($0)
            if (c != "") {
                s = error_subject($0)
                print "  " (s != "" ? s "  " : "") "error class: " c; kept++; next
            }
        }
        {
            for (i = 1; i + 1 <= NF; i++) {
                if ($i !~ /^(Container|Network|Volume|Image)$/) continue
                state = (i + 2 <= NF) ? $(i + 2) : ""
                if ($(i + 1) ~ /^[A-Za-z0-9._\/:@-]+$/ && state ~ /^[A-Za-z]*$/) {
                    print "  " $i " " $(i + 1) " " state; kept++; next
                }
            }
        }
        END { if (n > kept) printf "  [%d line(s) withheld: this log is public]\n", n - kept }'
}

# The DSAR erasure command's own lines, and nothing else: every line it prints
# starts `[dsar-erase] ` and carries ids, statuses, timestamps and counts
# (scripts/dsar-erase.ts, which also withholds a foreign error's message). A
# line without that prefix — a compose warning, a runtime's stack — is counted
# and withheld.
dsar_lines() {
    awk '
        /^\[dsar-erase\] / { print; next }
        { n++ }
        END { if (n > 0) printf "  [%d line(s) withheld: this log is public]\n", n }'
}

# The erasure command, in the running app container, with fixed arguments: the
# only words passed are `--due` and, for the write action, `--check` and
# `--confirm`. Its exit code is the command's (pipefail).
dsar_erase() {
    compose -f docker-compose.prod.yml exec -T app node dist/dsar-erase.mjs "$@" 2>&1 | dsar_lines
}

# Precondition: the running app image carries the command. An image older than
# #5940 does not, and `node` would fail with a module error instead.
dsar_erase_present() {
    compose -f docker-compose.prod.yml exec -T app test -f dist/dsar-erase.mjs 2>&1 | shape \
        || { echo "precondition: the running app image has no dist/dsar-erase.mjs (older than #5940). Nothing was changed." >&2; exit 1; }
    echo "precondition: the app container carries dist/dsar-erase.mjs"
}

# The audit-firm command, in the running app container; the only word passed is,
# for the write action, `--confirm`. Its lines start `[audit-firm] ` and carry a
# slug, a time and counts; anything else is counted and withheld. No such line is
# a failure: the image is older than this action.
audit_firm() {
    compose -f docker-compose.prod.yml exec -T app node dist/audit-firm.mjs "$@" 2>&1 | audit_firm_lines
}
audit_firm_lines() {
    awk '
        /^\[audit-firm\] / { print; seen = 1; next }
        { n++ }
        END {
            if (n > 0) printf "  [%d line(s) withheld: this log is public]\n", n
            if (!seen) { print "no report: the command failed, or the app image is older than this action"; exit 1 }
        }'
}

# The ERP switch, in the running app container, held exactly as the audit firm's
# command is: the only word passed is `--confirm`, its lines start `[erp-on] `
# and carry a slug, states and counts, and anything else is counted and withheld.
erp_on() {
    compose -f docker-compose.prod.yml exec -T app node dist/erp-on.mjs "$@" 2>&1 | erp_on_lines
}
erp_on_lines() {
    awk '
        /^\[erp-on\] / { print; seen = 1; next }
        { n++ }
        END {
            if (n > 0) printf "  [%d line(s) withheld: this log is public]\n", n
            if (!seen) { print "no report: the command failed, or the app image is older than this action"; exit 1 }
        }'
}

# The knowledge backfill's own lines, and nothing else: with `--totals` every
# line it means to print starts `[knowledge-backfill] ` and carries counts and
# codes only (scripts/knowledge-backfill.ts); its log lines, a compose warning
# or a runtime's stack are counted and withheld. No totals line is a failure,
# whatever the command's exit code: an image older than `--totals` ignores the
# flag and prints one line per workspace, which is withheld here, and the write
# action must not go on to `--confirm` after a report nobody could read.
backfill_lines() {
    awk '
        /^\[knowledge-backfill\] / { print; if ($2 == "totals") seen = 1; next }
        { n++ }
        END {
            if (n > 0) printf "  [%d line(s) withheld: this log is public]\n", n
            if (!seen) { print "no totals line: the command failed, or the worker image is older than this action"; exit 1 }
        }'
}

# The backfill command, with fixed arguments: the only word passed is, for the
# write action, `--confirm`. It runs in a container of its own, made from the
# worker service (its image, environment, networks and memory limit) and removed
# when it ends, never with `exec` in the running worker: the command needs about
# 480 MiB and the worker up to about 450 of its 768, so together the kernel
# kills one of them, without a word from the command and possibly the worker
# itself (run 51478843896). `--pull never` keeps to the image already on the VM;
# the label keeps Watchtower from recreating the container mid-run. A failure
# names the command's exit code, because a killed process prints nothing.
knowledge_backfill() {
    compose -f docker-compose.prod.yml run --rm --no-deps --pull never -T --interactive=false --label com.centurylinklabs.watchtower.enable=false --entrypoint node worker dist/knowledge-backfill.mjs --all --totals "$@" 2>&1 | backfill_lines || {
        local rc="${PIPESTATUS[0]}"
        if [ "$rc" = 137 ]; then echo "exit code 137: the command was killed, as when its container runs out of memory"; else echo "exit code of the command: $rc"; fi
        return 1
    }
}

# Where new files go, when it is not where .env.prod says: one line, read by the
# compose file after .env.prod, so it wins. Absent on a VM where the bucket was
# never turned on. It holds no secret.
FILE_STORE_ENV=.env.file-store
FILE_STORE_SERVICES=(app worker a2a-grpc collab)
KEEP_LOCAL_DAYS=30

# s3, local, or `never` when the bucket was not turned on here.
file_store() {
    if [ -f "$FILE_STORE_ENV" ]; then sed -n 's/^STORAGE_PROVIDER=//p' "$FILE_STORE_ENV"; else echo never; fi
}

# The two files programs' own lines, and nothing else (as `backfill_lines`). Both
# end with a RESULT line; the bucket check says NOT CONFIGURED instead, which is
# a refusal here.
files_lines() {
    awk '
        /^\[(files-to-bucket|file-store-probe)\] / { print "  " substr($0, index($0, "] ") + 2); if ($2 == "RESULT:") seen = 1; if ($2 == "NOT") told = 1; next }
        { n++ }
        END {
            if (n > 0) printf "  [%d line(s) withheld: this log is public]\n", n
            if (told) exit 1
            if (!seen) { print "no result: the program was stopped, or the app image is older than this action"; exit 1 }
        }'
}

# One of them, in a container of its own (see `knowledge_backfill`).
files_run() {
    compose -f docker-compose.prod.yml run --rm --no-deps --pull never -T --interactive=false --label com.centurylinklabs.watchtower.enable=false --entrypoint node worker "$@" 2>&1 | files_lines || {
        local rc="${PIPESTATUS[0]}"
        if [ "$rc" = 137 ]; then echo "exit code 137: the program was killed, as when its container runs out of memory"; fi
        return 1
    }
}

# Precondition of every write below: the RUNNING app and worker hold the bucket's
# settings. Without them a file somebody deletes meanwhile would go from the disk
# and leave its copy in the bucket.
files_connected() {
    local service
    for service in app worker; do
        # shellcheck disable=SC2016  # expanded in the container
        compose -f docker-compose.prod.yml exec -T "$service" sh -c '[ -n "$S3_BUCKET" ] && [ -n "$S3_ACCESS_KEY_ID" ] && [ -n "$S3_SECRET_ACCESS_KEY" ]' 2>&1 | shape \
            || { echo "precondition: the running $service has no bucket settings. Put the key on the server (docs/runbooks/files-bucket.md), then run \`apply\`. Nothing was changed." >&2; exit 1; }
    done
    echo "precondition: the running app and worker hold the bucket's settings"
}

# How many of the app's running containers send new files to the bucket. The file
# says what the next container will do; only these say what happens now, and a run
# cut between the two leaves them apart.
files_on_s3() {
    local service n=0
    for service in "${FILE_STORE_SERVICES[@]}"; do
        # shellcheck disable=SC2016  # expanded in the container
        if compose -f docker-compose.prod.yml exec -T "$service" sh -c '[ "$STORAGE_PROVIDER" = s3 ]' </dev/null >/dev/null 2>&1; then n=$((n + 1)); fi
    done
    echo "$n"
}

files_on_required() {
    [ "$(file_store)" = s3 ] || { echo "precondition: new files do not go to the bucket yet; run files-bucket-on first. Nothing was changed." >&2; exit 1; }
    local n
    n="$(files_on_s3)"
    [ "$n" = "${#FILE_STORE_SERVICES[@]}" ] || { echo "precondition: only $n of the app's ${#FILE_STORE_SERVICES[@]} containers send new files to the bucket. An earlier run was cut short, or one is not running; run files-bucket-on again. Nothing was changed." >&2; exit 1; }
}

# Send new files to $1 and recreate the app's containers, on the image they have.
# A file that already says so is kept: it holds the day the records moved.
file_store_set() {
    if [ "$(file_store)" != "$1" ]; then
        (umask 077 && printf '# Written by the VM apply actions files-bucket-on and files-bucket-off.\nSTORAGE_PROVIDER=%s\n' "$1" >"$FILE_STORE_ENV.new")
        mv "$FILE_STORE_ENV.new" "$FILE_STORE_ENV"
    fi
    compose -f docker-compose.prod.yml up -d --no-deps --pull never "${FILE_STORE_SERVICES[@]}" 2>&1 | shape
}

# The app says it is ready, and its storage check says $1: `ok` is the bucket
# answering, `skipped` is the disk.
files_app_ready() {
    local _
    for _ in $(seq 1 60); do
        if compose -f docker-compose.prod.yml exec -T app node -e 'fetch("http://127.0.0.1:3000/api/readyz").then((r) => r.json()).then((b) => process.exit(b.status === "ready" && b.checks.storage.status === process.argv[1] ? 0 : 1)).catch(() => process.exit(1))' "$1" >/dev/null 2>&1; then
            return 0
        fi
        sleep 3
    done
    return 1
}

files_bucket_on_preflight() {
    grep -qF "$FILE_STORE_ENV" docker-compose.prod.yml || { echo "precondition: the compose file on the VM does not read $FILE_STORE_ENV; run \`apply\` first. Nothing was changed." >&2; exit 1; }
    files_connected
    echo "the bucket, from the app's own image:"
    files_run dist/file-store-probe.mjs
}

files_remove_allowed() {
    local moved days
    files_on_required
    moved="$(sed -n 's/^# every record moved //p' "$FILE_STORE_ENV" | tail -n 1)"
    [ -n "$moved" ] || { echo "precondition: files-rows has not finished since the bucket was turned on. Nothing was changed." >&2; exit 1; }
    days=$((($(date +%s) - $(date -d "$moved" +%s)) / 86400))
    [ "$days" -ge "$KEEP_LOCAL_DAYS" ] || { echo "precondition: every record has named the bucket for $days day(s), and the disk keeps its copy for $KEEP_LOCAL_DAYS. Nothing was changed." >&2; exit 1; }
    echo "precondition: every record has named the bucket for $days days"
}

retire_tei_service() {
    # The rollback of a TEI service: tei-embed (owner decision 2026-11-15) and
    # tei-rerank (Retriever 2.4), one function so the two cannot drift. A
    # revert of its compose entry is not enough, because `up -d` leaves a
    # service that has left the file running. Like the lab: `rm --stop
    # --force` of that ONE service, never `down` (it would take the project's
    # network, and with it every production container), and never
    # `up -d --remove-orphans` (the scanner and proving-server overlays share
    # this Compose project, so their containers are orphans of the canonical
    # file and would go too). Without `-v`: the <service>-data volume, the
    # model weights fetched on first start, is kept, so a re-apply does not
    # fetch them again.
    #
    # The project is compose's default, the directory's name, which is why the
    # live containers are named inflect-<service>-1 and the volume
    # inflect_<service>-data. A container is the service's when it carries
    # BOTH compose labels: the identity `compose rm` itself selects on, and
    # stricter than a name, which compose only derives by default.
    local SERVICE="$1" PROJECT VOLUME ids rc vol_before vol_after
    PROJECT="$(basename "$PWD")"
    VOLUME="${PROJECT}_${SERVICE}-data"
    tei_ids() {
        docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
            --filter "label=com.docker.compose.service=$SERVICE"
    }
    # Each list is a plain assignment, so a `docker ps` that fails stops the
    # run (set -e) rather than reading as "no container".
    tei_report() {
        local id n name
        n=0
        for id in $2; do
            n=$((n + 1))
            name="$(docker inspect -f '{{.Name}}' "$id")"
            echo "  ${name#/} $(docker inspect -f '{{.State.Status}}' "$id")"
        done
        echo "  $1: $n $SERVICE container(s)"
    }
    # A count, not `grep -q`, which can stop reading early and fail the lister.
    volume_present() { [ "$(docker volume ls --format '{{.Name}}' | grep -cFx "$VOLUME")" -gt 0 ] && echo yes || echo no; }
    vol_before="$(volume_present)"
    ids="$(tei_ids)"
    tei_report before "$ids"
    if [ -z "$ids" ]; then
        echo "nothing to retire: no $SERVICE container exists"
    else
        rc=0
        compose -f docker-compose.prod.yml rm --stop --force "$SERVICE" 2>&1 | shape || rc=$?
        ids="$(tei_ids)"
        if [ -n "$ids" ]; then
            # The live compose file no longer defines the service (compose
            # exits 1, "no such service"), or did not interpolate: compose
            # cannot name it, so the same containers, by the same two labels.
            echo "compose did not remove it (exit $rc): removing the container by its compose project and service labels"
            # shellcheck disable=SC2086  # one id per word is the point
            docker rm --force $ids >/dev/null
        fi
    fi
    ids="$(tei_ids)"
    tei_report after "$ids"
    vol_after="$(volume_present)"
    echo "volume $VOLUME present: before $vol_before, after $vol_after"
    [ -z "$ids" ] || { echo "a $SERVICE container is still present" >&2; exit 1; }
    [ "$vol_after" = "$vol_before" ] || { echo "the $VOLUME volume changed" >&2; exit 1; }
}

# The Postgres image refresh. `postgres` names its image by the moving line tag
# (the owner's 2026-10-10 rule, kept by D-L4-8) and has no pull_policy, so
# `up -d` keeps whatever image the VM already holds under that tag: a weekly
# rebuild reaches the VM only when something pulls it. Until 2026-12-17
# nothing did, and production ran the image of 2026-11-15 a month later.
PG_SERVICE=postgres
PG_IMAGE=ghcr.io/rodnapamet/postgres-pgvector:16-alpine
PG_REPO="${PG_IMAGE%:*}"

# The one postgres container, by its two compose labels (as retire_tei_service
# selects). A plain assignment, so a `docker ps` that fails stops the run.
# One statement in the production database, as the container's superuser over
# its local socket, with no statement timeout (a concurrent build may take
# minutes). The SQL is a literal in this file, never an input.
audit_psql() {
    local pg
    pg="$(postgres_ids)"
    [ -n "$pg" ] || { echo "no postgres container" >&2; exit 1; }
    printf '%s;\n' "SET statement_timeout = 0" "$1" | docker exec -i "$pg" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
}

# Sets AUDIT_INDEX to `valid`, `invalid` or `missing`, and prints it with
# AuditLog's estimated row count (the planner's estimate, a number only).
audit_index_state() {
    local row
    row="$(audit_psql "SELECT COALESCE((SELECT CASE WHEN i.indisvalid THEN 'valid' ELSE 'invalid' END FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'AuditLog_tenantId_entityId_createdAt_idx'), 'missing') || ' ' || (SELECT reltuples::bigint FROM pg_class WHERE relname = 'AuditLog')" | tail -n 1)"
    AUDIT_INDEX="${row%% *}"
    echo "AuditLog entity index: $AUDIT_INDEX (AuditLog holds about ${row#* } rows)"
}

postgres_ids() {
    docker ps -aq --filter "label=com.docker.compose.project=$(basename "$PWD")" \
        --filter "label=com.docker.compose.service=$PG_SERVICE"
}

# Sets PG_RUNNING (the digest the registry gives the image the container was
# started from) and PG_LATEST (the digest the line tag names in the registry
# now), and prints both with the container's state. Digests, never tags or
# image IDs: under the containerd image store an image's ID is its index
# digest, under the classic one it is not, and RepoDigests is the registry's
# own name in both.
postgres_state() {
    local ids n img
    [ "$(grep -cF "image: $PG_IMAGE" docker-compose.prod.yml)" -eq 1 ] \
        || { echo "precondition: the live compose file does not name $PG_IMAGE exactly once. Nothing was changed." >&2; exit 1; }
    ids="$(postgres_ids)"
    n="$(echo "$ids" | grep -c .)"
    [ "$n" -eq 1 ] || { echo "precondition: expected one $PG_SERVICE container, found $n. Nothing was changed." >&2; exit 1; }
    img="$(docker inspect -f '{{.Image}}' "$ids")"
    PG_RUNNING="$(docker inspect -f '{{.RepoDigests}}' "$img" | tr ' []' '\n' | grep -F "$PG_REPO@" | head -n 1 | sed 's/.*@//' || true)"
    PG_LATEST="$(docker buildx imagetools inspect "$PG_IMAGE" --format '{{.Manifest.Digest}}')"
    case "$PG_LATEST" in
        sha256:*) ;;
        *) echo "precondition: the registry gave no digest for $PG_IMAGE. Nothing was changed." >&2; exit 1 ;;
    esac
    echo "  $(docker inspect -f '{{.Name}}' "$ids" | sed 's#^/##') $(docker inspect -f '{{.State.Status}}' "$ids") $(docker inspect -f '{{.State.Health.Status}}' "$ids")"
    echo "  running  ${PG_RUNNING:-unknown (the image carries no $PG_REPO digest)}"
    echo "  registry $PG_LATEST"
}

case "$ACTION" in
retire-lab-containers)
    # NEVER `docker compose down`. The lab runs in the production Compose
    # project, so `down` would also remove the project's networks, starting with
    # `inflect_default`, which every production container is attached to; with
    # docker-compose.prod.yml in the -f list it stops the whole stack. `rm
    # --stop --force` acts on the three named services only, and without `-v`
    # removes no volume: the lab's data is kept for the runbook's 30 days.
    LAB_SERVICES=(orangehrm-mcp orangehrm orangehrm-db)
    lab_count() {
        local s total=0
        for s in "${LAB_SERVICES[@]}"; do
            total=$((total + $(docker ps -aq --filter "label=com.docker.compose.service=$s" | wc -l)))
        done
        echo "$total"
    }
    before="$(lab_count)"
    echo "lab containers before: $before"
    if [ "$before" -eq 0 ]; then
        echo "nothing to retire: no container of ${LAB_SERVICES[*]} exists"
    elif [ -f docker-compose.orangehrm-lab.yml ]; then
        compose -f docker-compose.prod.yml -f docker-compose.orangehrm-lab.yml \
            rm --stop --force "${LAB_SERVICES[@]}" 2>&1 | shape
    else
        # The overlay is gone from the VM, so compose cannot name the services.
        # The same three, by the service label compose stamped on them.
        echo "no lab overlay on the VM: removing the containers by their compose service label"
        for s in "${LAB_SERVICES[@]}"; do
            ids="$(docker ps -aq --filter "label=com.docker.compose.service=$s")"
            # shellcheck disable=SC2086  # one id per word is the point
            [ -z "$ids" ] || docker rm --force $ids >/dev/null
        done
    fi
    after="$(lab_count)"
    echo "lab containers after: $after"
    echo "lab volumes kept:"
    docker volume ls --format '{{.Name}}' | grep -F orangehrm | sed 's/^/  /' || echo "  (none)"
    [ "$after" -eq 0 ] || { echo "a lab container is still present" >&2; exit 1; }
    ;;

retire-tei-embed)
    retire_tei_service tei-embed
    ;;

retire-tei-rerank)
    retire_tei_service tei-rerank
    ;;

recreate-legacy-mcp-proving)
    OVERLAY=docker-compose.legacy-mcp-proving.yml
    SERVICE=legacy-mcp-proving
    NEW="$OVERLAY.new.$TS"
    [ -s "$STAGE/$OVERLAY" ] || { echo "the stage is missing $OVERLAY" >&2; exit 1; }
    install -m 0644 -o root -g root "$STAGE/$OVERLAY" "$NEW"
    trap 'rm -f "/opt/inflect/$NEW"' EXIT

    # Preconditions, each a yes or no; no value is read out.
    [ -s "$SERVICE/app.mjs" ] || { echo "precondition: /opt/inflect/$SERVICE/app.mjs is absent" >&2; exit 1; }
    grep -qE '^LEGACY_MCP_PROVING_TOKEN=.' .env.prod \
        || { echo "precondition: LEGACY_MCP_PROVING_TOKEN is not set in .env.prod" >&2; exit 1; }
    echo "preconditions: the bundle and the token are present"

    # The staged overlay, validated beside the live files so its relative paths
    # resolve as they will at `up` time.
    rc=0
    compose -f docker-compose.prod.yml -f "$NEW" config -q 2>&1 | shape || rc=$?
    [ "$rc" -eq 0 ] || { echo "the overlay does not validate. Nothing was changed." >&2; exit 1; }
    echo "overlay config OK"

    if [ -f "$OVERLAY" ]; then
        if cmp -s "$OVERLAY" "$NEW"; then
            echo "the live overlay already matches the repo; recreating to apply it"
        else
            cp -a "$OVERLAY" "$OVERLAY.bak.$TS" && chmod 600 "$OVERLAY.bak.$TS"
            echo "previous overlay kept as $OVERLAY.bak.$TS"
        fi
    fi
    mv "$NEW" "$OVERLAY"

    compose -f docker-compose.prod.yml -f "$OVERLAY" up -d --no-deps "$SERVICE" 2>&1 | shape

    id="$(docker ps -aq --filter "label=com.docker.compose.service=$SERVICE" | head -n 1)"
    [ -n "$id" ] || { echo "no $SERVICE container after up" >&2; exit 1; }
    # Its health check runs every 30 s; wait up to three minutes for a verdict.
    health=""
    for _ in $(seq 1 18); do
        health="$(docker inspect -f '{{.State.Health.Status}}' "$id")"
        [ "$health" = "starting" ] || break
        sleep 10
    done
    echo "$SERVICE: state $(docker inspect -f '{{.State.Status}}' "$id"), health $health"
    echo "$SERVICE: memory limit $(docker inspect -f '{{.HostConfig.Memory}}' "$id") bytes, CPU limit $(docker inspect -f '{{.HostConfig.NanoCpus}}' "$id") nano-CPUs"
    [ "$health" = "healthy" ] || { echo "$SERVICE is not healthy" >&2; exit 1; }
    ;;

retire-legacy-mcp-proving)
    # The proving server's removal, the reverse of the action above (owner
    # request 2026-12-10): its container is an orphan of the canonical file, so
    # every `up` the Scanner VM workflow runs warns about it. Like tei-embed:
    # `rm --stop --force` of that ONE service, never `down` (it would take the
    # project's network, and with it every production container), never
    # `up -d --remove-orphans` (the scanner overlay shares the project), and
    # without `-v`. Only the container goes. The overlay file, the bundle
    # directory, LEGACY_MCP_PROVING_TOKEN and the Caddy vhost stay, so
    # `recreate-legacy-mcp-proving` brings it back as it was.
    SERVICE=legacy-mcp-proving
    OVERLAY=docker-compose.legacy-mcp-proving.yml
    PROJECT="$(basename "$PWD")"
    proving_ids() {
        docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" \
            --filter "label=com.docker.compose.service=$SERVICE"
    }
    # Each list is a plain assignment, so a `docker ps` that fails stops the
    # run (set -e) rather than reading as "no container".
    proving_report() {
        local id n name
        n=0
        for id in $2; do
            n=$((n + 1))
            name="$(docker inspect -f '{{.Name}}' "$id")"
            echo "  ${name#/} $(docker inspect -f '{{.State.Status}}' "$id")"
        done
        echo "  $1: $n $SERVICE container(s)"
    }
    ids="$(proving_ids)"
    proving_report before "$ids"
    if [ -z "$ids" ]; then
        echo "nothing to retire: no $SERVICE container exists"
    else
        rc=0
        if [ -f "$OVERLAY" ]; then
            compose -f docker-compose.prod.yml -f "$OVERLAY" rm --stop --force "$SERVICE" 2>&1 | shape || rc=$?
        else
            rc=absent
        fi
        ids="$(proving_ids)"
        if [ -n "$ids" ]; then
            # No overlay on the VM, or one that does not interpolate (its
            # token gone from .env.prod): compose cannot name the service, so
            # the same containers, by the same two labels.
            echo "compose did not remove it (overlay or exit: $rc): removing the container by its compose project and service labels"
            # shellcheck disable=SC2086  # one id per word is the point
            docker rm --force $ids >/dev/null
        fi
    fi
    ids="$(proving_ids)"
    proving_report after "$ids"
    echo "kept for recreate-legacy-mcp-proving: overlay file $([ -f "$OVERLAY" ] && echo present || echo absent), bundle $([ -s "$SERVICE/app.mjs" ] && echo present || echo absent)"
    [ -z "$ids" ] || { echo "a $SERVICE container is still present" >&2; exit 1; }
    ;;

retire-capacity-recorder)
    # The recorder touches no container and nothing depends on it, so this
    # stops it and removes every file it placed. It reports what it found and
    # what is left, by name and count; the rows themselves are never printed.
    UNIT=inflect-capacity-record
    FILES=("/etc/systemd/system/$UNIT.timer" "/etc/systemd/system/$UNIT.service" /usr/local/lib/inflect-capacity/inflect-capacity-record.sh)
    present() { local f n=0; for f in "${FILES[@]}"; do [ -e "$f" ] && n=$((n + 1)); done; echo "$n"; }
    rows_dir=/var/lib/inflect-capacity
    echo "recorder files before: $(present) of ${#FILES[@]}; day files: $(find "$rows_dir" -maxdepth 1 -name 'capacity-*.tsv' 2>/dev/null | wc -l)"
    echo "timer before: $(systemctl is-enabled "$UNIT.timer" 2>/dev/null || true) / $(systemctl is-active "$UNIT.timer" 2>/dev/null || true)"
    systemctl disable --now "$UNIT.timer" >/dev/null 2>&1 || true
    systemctl stop "$UNIT.service" >/dev/null 2>&1 || true
    rm -f "${FILES[@]}"
    rmdir /usr/local/lib/inflect-capacity 2>/dev/null || true
    rm -rf "$rows_dir"
    systemctl daemon-reload
    systemctl reset-failed "$UNIT.service" "$UNIT.timer" >/dev/null 2>&1 || true
    left="$(present)"
    echo "recorder files after: $left; data directory present: $([ -e "$rows_dir" ] && echo yes || echo no)"
    echo "timer after: $(systemctl is-active "$UNIT.timer" 2>/dev/null || true)"
    [ "$left" -eq 0 ] && [ ! -e "$rows_dir" ] || { echo "a recorder file is still present" >&2; exit 1; }
    ;;

refresh-env-prod-example)
    # The VM keeps a copy of deploy/.env.prod.example beside .env.prod. It is a
    # PUBLIC template, and check-drift.sh accepts its credential-shaped
    # placeholders only while it is byte-identical to the repo's copy, so a
    # repo change to the template (RATE_LIMIT_MODE, #5308) turns the VM's copy
    # into a reported credential until this replaces it. It writes that one
    # path and nothing else: never .env.prod, never .env.
    #
    # Hashes, not content: a 12-character prefix of each file's sha256 is what
    # the log shows. The previous copy is kept root-only, because what a
    # hand-edited copy held is not known.
    FILE=.env.prod.example
    NEW="$FILE.new.$TS"
    [ -s "$STAGE/$FILE" ] || { echo "the stage is missing $FILE" >&2; exit 1; }
    # Preconditions, each a yes or no. A symlink would make the install write
    # through it to wherever it points.
    [ ! -L "$FILE" ] || { echo "precondition: /opt/inflect/$FILE is a symlink. Nothing was changed." >&2; exit 1; }
    [ ! -e "$FILE" ] || [ -f "$FILE" ] || { echo "precondition: /opt/inflect/$FILE is not a regular file. Nothing was changed." >&2; exit 1; }
    repo_sha="$(sha256sum "$STAGE/$FILE" | awk '{print $1}')"
    live_sha=""
    if [ -f "$FILE" ]; then live_sha="$(sha256sum "$FILE" | awk '{print $1}')"; fi
    echo "repo copy: sha256 ${repo_sha:0:12}"
    echo "live copy: ${live_sha:+sha256 ${live_sha:0:12}}${live_sha:-absent}"
    if [ "$live_sha" = "$repo_sha" ]; then
        echo "the live copy already matches the repo; nothing changed"
    else
        install -m 0644 -o root -g root "$STAGE/$FILE" "$NEW"
        trap 'rm -f "/opt/inflect/$NEW"' EXIT
        if [ -n "$live_sha" ]; then
            cp -a "$FILE" "$FILE.bak.$TS" && chmod 600 "$FILE.bak.$TS"
            echo "previous copy kept as $FILE.bak.$TS (root only)"
        fi
        mv "$NEW" "$FILE"
        after="$(sha256sum "$FILE" | awk '{print $1}')"
        echo "live copy now: sha256 ${after:0:12}"
        [ "$after" = "$repo_sha" ] || { echo "the live copy does not match the repo after the install" >&2; exit 1; }
    fi
    ;;

dsar-erase-preflight)
    # The plan. Names the one due request by id and prints the counts the
    # owner reads before approving `dsar-erase`; exits non-zero when the
    # erasure would be refused (none due, more than one, a named refusal, a
    # blocker). Its one write is the stamp on the request it showed, made only
    # when the plan passed: `dsar-erase` erases only a request stamped in the
    # last 24 hours (owner decision 2026-11-25, third round).
    dsar_erase_present
    dsar_erase --due
    ;;

dsar-erase)
    # The check, then the erasure only if it passed (set -e): the same
    # preflight-then-write order as every other write here. Both select the
    # due request afresh and refuse one the preflight action did not stamp
    # within 24 hours, so if the request the owner read was cancelled and
    # another became due, nothing is erased. The check is `--check`, never the
    # stamping plan: a write that stamped its own request would vouch for
    # itself. The erasure decides again, stamp included, inside its own
    # transaction.
    dsar_erase_present
    dsar_erase --due --check
    dsar_erase --due --confirm
    ;;

audit-firm-preflight)
    audit_firm
    ;;
audit-firm)
    # The report, then the change only if it passed (set -e).
    audit_firm
    audit_firm --confirm
    ;;
erp-on-preflight)
    erp_on
    ;;
erp-on)
    # The report, then the change only if it passed (set -e).
    erp_on
    erp_on --confirm
    ;;
prune-images)
    # #6178: the disk held images nothing runs. A fixed list, decided here,
    # never an input: every image no container uses, running OR stopped,
    # except Docling's, whose container exists only in the nightly parser
    # window (deploy/docker-compose.prod.yml), so it reads as unused by day.
    #
    # NEVER `docker image prune` or `system prune`: those decide by their own
    # rules (and `system prune` also takes stopped containers and networks).
    # Each unused image goes by its own reference, `repo:tag` for a tagged row
    # and its id for an untagged one, and NEVER `--force`: docker refuses to
    # remove a reference a container uses, so an image a container took up
    # between the list and the removal is refused, not removed. A removed
    # image is pulled again by the next `up` that names it.
    #
    # The list is `--all`: the first run (47958415594) removed every row the
    # default listing showed, and `docker system df` still counted three more
    # images and about 43 GB reclaimable. A hidden image that a used one is
    # built on is refused by docker ("has dependent child images"), so it
    # stays; one already removed together with an unused image above it is
    # reported as gone, not as refused.
    KEEP_REPO=ghcr.io/docling-project/docling-serve-cpu
    disk() {
        echo "$1:"
        docker system df --format '  {{.Type}}: {{.TotalCount}} total, {{.Size}}, {{.Reclaimable}} reclaimable'
    }
    # Each list is a plain assignment, so a docker call that fails stops the
    # run (set -e) rather than reading as "nothing in use".
    containers="$(docker ps -aq)"
    used=""
    for id in $containers; do
        used="$used $(docker inspect -f '{{.Image}}' "$id")"
    done
    rows="$(docker images --all --no-trunc --format '{{.ID}} {{.Repository}} {{.Tag}} {{.Size}}')"
    disk before
    echo "containers, running or stopped: $(echo $containers | wc -w)"
    removed=0; refused=0; kept=0; gone=0
    seen=" "
    while read -r id repo tag size; do
        [ -n "$id" ] || continue
        case " $used " in *" $id "*) kept=$((kept + 1)); continue ;; esac
        if [ "$repo" = "$KEEP_REPO" ]; then
            echo "  kept   $repo:$tag $size (Docling)"; kept=$((kept + 1)); continue
        fi
        if [ "$tag" = "<none>" ]; then
            # An untagged row: by id, once.
            case "$seen" in *" $id "*) continue ;; esac
            seen="$seen$id "
            ref="$id"
            label="${repo/<none>/-} untagged ${id:7:12}"
        else
            ref="$repo:$tag"
            label="$ref"
        fi
        # docker's message is read only to tell "already gone" from a refusal,
        # and never printed: the log is public.
        if err="$(docker image rm "$ref" 2>&1 >/dev/null)"; then
            echo "  removed $label $size"; removed=$((removed + 1))
        elif [[ "$err" == *"No such image"* ]]; then
            echo "  gone    $label $size (removed with an image above)"; gone=$((gone + 1))
        else
            echo "  refused $label $size"; refused=$((refused + 1))
        fi
    done <<< "$rows"
    echo "removed $removed reference(s); refused $refused; kept $kept; already gone $gone"
    disk after
    ;;

postgres-refresh-preflight)
    # Reads only: inspects and one registry lookup. It never pulls, so the
    # next `apply` is not left holding an image this run put there.
    postgres_state
    if [ "$PG_RUNNING" = "$PG_LATEST" ]; then
        echo "postgres runs the registry's current image: postgres-refresh would change nothing"
    else
        echo "postgres-refresh would pull $PG_IMAGE and recreate the $PG_SERVICE container on its volume (a few seconds of database downtime)"
    fi
    ;;

postgres-refresh)
    # The report, then the write only if the images differ. `--no-deps`: only
    # the postgres container is recreated; PgBouncer, app and worker reconnect
    # on their own. Never `down`, never `-v`: the pgdata volume is the
    # database. The same Alpine base means the same musl collation, so the
    # data directory mounts unchanged (docs/deployment.md).
    postgres_state
    if [ "$PG_RUNNING" = "$PG_LATEST" ]; then
        echo "nothing to refresh: postgres already runs $PG_LATEST"
        exit 0
    fi
    WANT="$PG_LATEST"
    compose -f docker-compose.prod.yml pull "$PG_SERVICE" 2>&1 | shape
    compose -f docker-compose.prod.yml up -d --no-deps "$PG_SERVICE" 2>&1 | shape
    health=""
    for _ in $(seq 1 90); do
        ids="$(postgres_ids)"
        health="$(docker inspect -f '{{.State.Health.Status}}' "$ids" 2>/dev/null || true)"
        [ "$health" = healthy ] && break
        sleep 1
    done
    echo "after:"
    postgres_state
    [ "$health" = healthy ] || { echo "postgres is not healthy 90 s after the recreate" >&2; exit 1; }
    [ "$PG_RUNNING" = "$WANT" ] || { echo "postgres runs ${PG_RUNNING:-an image with no $PG_REPO digest}, not the $WANT this run pulled; the registry may have moved meanwhile, so run postgres-refresh-preflight" >&2; exit 1; }
    echo "postgres refreshed to $WANT"
    ;;

audit-entity-index-preflight)
    audit_index_state
    case "$AUDIT_INDEX" in
        valid) echo "audit-entity-index would change nothing" ;;
        invalid) echo "audit-entity-index would drop the invalid index and build it again CONCURRENTLY" ;;
        *) echo "audit-entity-index would build the index CONCURRENTLY" ;;
    esac
    ;;

audit-entity-index)
    # CONCURRENTLY: writes to AuditLog go on while it builds. A failed
    # concurrent build leaves an INVALID index, which IF NOT EXISTS would keep,
    # so an invalid one is dropped (also concurrently) and built again.
    audit_index_state
    if [ "$AUDIT_INDEX" = valid ]; then
        echo "nothing to build: the index exists and is valid"
        exit 0
    fi
    if [ "$AUDIT_INDEX" = invalid ]; then
        audit_psql 'DROP INDEX CONCURRENTLY IF EXISTS "AuditLog_tenantId_entityId_createdAt_idx"' >/dev/null
    fi
    audit_psql 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "AuditLog_tenantId_entityId_createdAt_idx" ON "AuditLog" ("tenantId", "entityId", "createdAt")' >/dev/null
    echo "after:"
    audit_index_state
    [ "$AUDIT_INDEX" = valid ] || { echo "the index is $AUDIT_INDEX after the build" >&2; exit 1; }
    echo "AuditLog's entity index is built and valid"
    ;;

continuous-backup-preflight)
    bash "$STAGE/continuous-backup.sh" preflight
    ;;

continuous-backup-on)
    bash "$STAGE/continuous-backup.sh" on
    ;;

continuous-backup-off)
    bash "$STAGE/continuous-backup.sh" off
    ;;

knowledge-backfill-preflight)
    knowledge_backfill
    ;;

knowledge-backfill)
    # The report, then the write only if the report was printed (set -e). The
    # plan is read again by the write; a source indexed in between is no
    # longer a candidate, and one queued twice is parsed twice and stored once.
    knowledge_backfill
    knowledge_backfill --confirm
    ;;

files-copy-preflight)
    files_run dist/files-to-bucket.mjs copy
    ;;

files-copy)
    files_connected
    files_run dist/files-to-bucket.mjs copy
    echo "copying:"
    files_run dist/files-to-bucket.mjs copy --confirm
    ;;

files-bucket-on-preflight)
    files_bucket_on_preflight
    echo "new files go to: $(file_store) (never: as .env.prod says, the disk); containers that send them to the bucket now: $(files_on_s3) of ${#FILE_STORE_SERVICES[@]}"
    ;;

files-bucket-on)
    if [ "$(file_store)" = s3 ]; then
        if [ "$(files_on_s3)" = "${#FILE_STORE_SERVICES[@]}" ] && files_app_ready ok; then
            echo "nothing to do: new files already go to the bucket, and the app is ready"
            exit 0
        fi
        echo "it was turned on, but the running app does not work that way: finishing it"
    fi
    files_bucket_on_preflight
    echo "turning it on:"
    # `up` failing is the same as the app not coming back: undone below.
    file_store_set s3 || true
    if ! files_app_ready ok; then
        echo "the app did not come back ready with the bucket within 3 minutes: undoing it" >&2
        file_store_set local
        files_app_ready skipped || echo "the app is not ready on the disk either; run \`VM check\` containers" >&2
        exit 1
    fi
    echo "new files go to the bucket. Files already stored are read from where they are."
    ;;

files-bucket-off)
    if [ "$(file_store)" != s3 ] && [ "$(files_on_s3)" = 0 ]; then
        echo "nothing to do: new files go to the disk"
        exit 0
    fi
    file_store_set local
    files_app_ready skipped || { echo "the app is not ready 3 minutes after; run \`VM check\` containers" >&2; exit 1; }
    echo "new files go to the disk. The files in the bucket stay there and are still read from it."
    ;;

files-rows-preflight)
    files_on_required
    files_run dist/files-to-bucket.mjs rows
    ;;

files-rows)
    files_on_required
    files_connected
    # What reached the disk after files-copy. A file it could not copy stops only
    # its own record: the second step proves every one again.
    rc=0
    echo "copying what the disk gained since files-copy:"
    files_run dist/files-to-bucket.mjs copy --confirm || rc=1
    echo "the records:"
    files_run dist/files-to-bucket.mjs rows --confirm || rc=1
    [ "$rc" = 0 ] || exit 1
    # The day the 30 days count from; the first one stands.
    grep -q '^# every record moved ' "$FILE_STORE_ENV" || echo "# every record moved $(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$FILE_STORE_ENV"
    echo "every record names the bucket. The disk keeps its copy; files-remove-local may remove it in $KEEP_LOCAL_DAYS days."
    ;;

files-remove-local-preflight)
    files_remove_allowed
    files_run dist/files-to-bucket.mjs remove-local
    ;;

files-remove-local)
    files_remove_allowed
    files_connected
    files_run dist/files-to-bucket.mjs remove-local
    echo "removing:"
    files_run dist/files-to-bucket.mjs remove-local --confirm
    ;;

*)
    echo "unknown action: $ACTION" >&2
    exit 2
    ;;
esac
