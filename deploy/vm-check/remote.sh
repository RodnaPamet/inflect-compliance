#!/usr/bin/env bash
#
# READ-ONLY CHECKS ON THE PRODUCTION VM — the VM half.
#
# Runs ON the VM, as root, from `vm.sh`, which the dispatch-only `VM check`
# workflow runs (.github/workflows/vm-check.yml). Read-only: it changes nothing
# on the VM, and its database queries run in read-only transactions.
# tei-embed-timing and tei-rerank-timing send tei-embed and tei-rerank a bounded,
# serial, synthetic load to time them; that changes no state, and they start,
# stop and recreate nothing.
# file-store starts one container of its own, removed when it ends, which writes
# and removes objects under one prefix of the files bucket.
#
#   remote.sh <check>
#
#   containers           each container's name, image, state and start time,
#                        the image digest the app and worker run, and the
#                        digest and version of the connection pooler
#   library-sync         the counts from the last library and crosswalk sync
#   log-errors           error and fatal log lines in the last 24 hours, counted
#                        per container and component (or job), with each
#                        container's start time: its log begins there
#   access-review-dates  access-review campaigns with a 1970 date or a period
#                        that ends before it starts, counted per scope (#4390)
#   bcrypt               whether the app's native bcrypt module loads and
#                        verifies a hash (#4340)
#   automation-rules     ENABLED automation rules, counted in all, per trigger
#                        event and per action type, and the tenants holding
#                        one: what AUTOMATION_WEB_EVENTS_ENABLED would wake
#   tei-embed-timing     tei-embed's latency and memory under a small, serial,
#                        synthetic load (Retriever Phase 0.5): a query's
#                        p50/p95 against its 250 ms limit (D-L4-10), passage
#                        batches of 8/16/32/64 against the seam's 15 s
#                        deadline, the cgroup's memory and CPU throttling
#                        before and after
#   tei-rerank-timing    tei-rerank's latency and memory the same way: a search's
#                        pool of 30 passages, its p50 against the 6 s limit
#                        (D-L4-10) and its slowest run against the seam's 15 s
#                        deadline, for passages of text and for long tables
#   migrate-role         the database role `prisma migrate deploy` runs as in
#                        the app container, whether it is a superuser, and
#                        whether the vector extension is available and
#                        installed in the app's database (#5720)
#   audit-job-writes     whether a scheduled job's audit row is landing (#2851):
#                        rejected inserts from the postgres log, and the JOB rows
#                        that did land, per week, from the table
#   audit-web-writes     whether a change somebody makes in the application leaves
#                        its automatic audit row (#6923): since when it did not,
#                        and that it does again. Sizes by day and by week, never
#                        an exact number of what people did
#   calendar-observations `calendar.vendor_observation` lines in the app's and
#                        the worker's logs over the last 72 hours, counted per
#                        provider, operation, status, code and date shape: what
#                        Graph, Entra and Google answered the calendar push
#                        (#5957, docs/runbooks/calendar-vendor-verification.md)
#   watchtower-cleanup   what Watchtower's --cleanup did since its container
#                        started (#6178): updates found, images it tried to
#                        remove, and its error lines per day, each sorted
#                        into a fixed kind; counts only, no message text
#   parser-window        the document parser's two host timers (enabled,
#                        active, next and last run), whether a docling
#                        container exists now, and the window script's own
#                        journal lines; fails outside 00:15-01:45 UTC when
#                        a docling container exists (ragflow.md 1.3)
#   disk                 each filesystem's space and inodes (/, /tmp, Docker's
#                        root), what /tmp is mounted as, and the size of the
#                        directories that grow (Docker's layers, logs and
#                        volumes, the journal, /tmp, the deploy directory):
#                        sizes and counts only (#6124, a VM apply that failed
#                        writing to /tmp). Also the type of each disk the VM
#                        has (Infleqt Audit 6a, how large an import it can take)
#   images               every image on the VM: repository, tag, short digest,
#                        size, age, and the containers (running or stopped) that
#                        use it; plus Docker's own disk-use summary. Names and
#                        sizes only (#6178, what a prune would take)
#   image-prune          the unnamed-image prune's host timer (enabled, active,
#                        next and last run, last result) and its own
#                        `image-prune:` journal lines over 8 days: ids, sizes
#                        and counts (#6178)
#   managed-agents-workspace-header
#                        the Managed Agents engine's workspace-header tally
#                        lines in the app's and the worker's logs over the last
#                        48 hours, summed per workspace kind and endpoint: how
#                        many responses named the configured Anthropic
#                        workspace, named none, or named another (#5962)
#   audit-domain         Infleqt Audit's domain (5a, #6246): the A records
#                        audit.infleqt.io resolves to from the VM and whether
#                        they are this VM's address, what HTTPS /api/readyz
#                        answers on it, and the app's settings for it and for
#                        client files, each reduced to a shape: the audit
#                        hosts, the senders' DOMAINS only, whether a
#                        scanner host is set (the project module's), the
#                        size a file inside an evidence ZIP may have
#                        (uploads have no limit) and how many file types
#                        are allowed; plus the scanner container's health
#   app-domain           the move to app.infleqt.io (docs/runbooks/app-domain-move.md):
#                        the same questions about that name, and how many
#                        passkeys, customer sign-in set-ups, connections and
#                        waiting emails are tied to the old one. Counts only
#   knowledge-index      the evidence PDFs the knowledge index should hold,
#                        per size band: how many are indexed, how many of
#                        those name a page on every passage, and how many are
#                        not indexed at all; plus passages against vectors.
#                        Counts only (document parsing, ragflow.md)
#   evidence-gap-prevalence
#                        how often the evidence-gap panel would have something
#                        to say: tenants holding current evidence, their
#                        controls that hold some, how many of those hold none
#                        in 30 days or only evidence due for review by then,
#                        and how many tenants have the panel on. One row of
#                        counts (docs/reasoning/ROADMAP.md, F1)
#   evidence-chain-prevalence
#                        how often CRM's invoice evidence chain would have
#                        something to say: per gap code, the entries or
#                        accepted quotes that could have it and how many do,
#                        and per read of the chain, and for two reads of the
#                        evidence-gap panel, how many workspaces are past half
#                        its limit and past it. Counts only (ROADMAP.md, F5)
#   nis-pairing-effect   what the figures of inherited coverage, and the coverage
#                        percentage, would become if NIS2's two representations
#                        both counted: today beside after, with the whole pairs
#                        only and with the part-of ones, and how many workspaces
#                        would see a change of what size. Read before the owner
#                        decides; nothing in the product does this yet. Counts
#                        only (ROADMAP.md, FC2)
#   workspace-purge      whether the nightly purge empties deleted workspaces:
#                        how many are within their 90 days and how many past
#                        them, and each of the project module's tables that
#                        still holds rows of one past them; fails if any does.
#                        Table names and counts only (docs/data-retention.md,
#                        "Proof of a purge")
#   firm-leavers         audit firms (Infleqt Audit 5H, #6249): who still
#                        opens a client's workspace after leaving the firm, a
#                        leftover from before #6833; staff who hold a client
#                        some other way than the Team panel; and what works
#                        there without a sign-in: API keys and audit pack links
#                        made by somebody who no longer opens that client, and
#                        every SCIM token. One row of counts, no firm, client or
#                        person
#                        (docs/security/infleqt-audit-security-review.md)
#   pm-without-subscription
#                        who is left before the project module's sale is
#                        complete: how many organizations hold a live grant of
#                        it, how many of those have no subscription for it, and
#                        how many of those still have a workspace. One row of
#                        counts (docs/inflect-business/islestone-module.md, "How
#                        the module goes on sale", step 6)
#   backup-sizes         what continuous backup would have to copy: the
#                        database's size, the uploaded files' size and number,
#                        and how much of its change log the database writes in
#                        a day. Sizes and counts only
#   continuous-backup    whether continuous backup is on. If it is: how old the
#                        newest change in the bucket is, the last whole copy,
#                        the last copy of the uploaded files, what waits to be
#                        sent, and the watch's verdict; fails on a fault. If it
#                        is off, whether anything of it is left behind
#   file-store           whether the files bucket works from the app's image
#                        (docs/runbooks/files-bucket.md): write, read, part of
#                        a file, list, an upload in two parts, an abandoned
#                        one, a signed upload address and the length it
#                        refuses, delete, and what a browser on each of our
#                        sites is told. Steps, codes and counts only. Says so,
#                        and passes, while the bucket is not configured
#
# THE WORKFLOW'S LOGS ARE PUBLIC, because the repository is. So this prints
# names, states, versions and counts, and never a log line, a row, an
# environment file, a compose file, or a container's environment, command line
# or labels. Log output is only ever piped into a filter that extracts named
# counters or counts lines; it never reaches stdout itself.
#
set -euo pipefail

CHECK="${1:?check}"
CGROUP_ROOT="${CGROUP_ROOT:-/sys/fs/cgroup}"

# A compose service's running container, by the label compose sets.
container() { docker ps -qf "label=com.docker.compose.service=$1" | head -n 1; }

need() {
    local id
    id="$(container "$1")"
    [ -n "$id" ] || { echo "no running '$1' container" >&2; exit 1; }
    printf '%s' "$id"
}

# The files bucket. None of these is a secret; the key that opens it is, and is
# read by the container alone, out of .env.prod. Given here, so the bucket can be
# checked before the compose file names it to the running app.
FILES_BUCKET=inflect-files-hazel
FILES_ENDPOINT=https://storage.googleapis.com
FILES_REGION=auto

# The bucket check's own lines, and nothing else: every line it means to print
# starts `[file-store-probe] ` (scripts/file-store-probe.ts). No verdict is a
# failure, whatever the exit code: an image without the program prints only
# node's error, which is withheld.
probe_lines() {
    awk '
        /^\[file-store-probe\] / { print substr($0, 20); if ($2 == "RESULT:" || $2 == "NOT") seen = 1; next }
        { n++ }
        END {
            if (0 < n) printf "[%d line(s) withheld: this log is public]\n", n
            if (!seen) { print "no verdict: the check failed to run, or the app image is older than it"; exit 1 }
        }'
}

# ── tei-embed-timing ──────────────────────────────────────────────────────────
#
# Retriever Phase 0.5 (docs/ai-architecture/nemotron-retriever.md): the
# embedder's latency and memory on THIS VM, which the indexing caller's batch
# size and the seam's deadline (TEI_DEADLINE_MS, 15 s) are decided against.
#
# How it reaches the service: `docker exec` into the running tei-embed
# container, running the image's own curl (its healthcheck's) against its own
# loopback port. No container is started, recreated or restarted, no network is
# joined and no port is published. curl times each request itself, so docker
# exec's start-up is not in the figures.
#
# What it sends: text this function generates from a fixed word list, the same
# every run. Never a row, a file or anything read from the stack. Bodies go to
# the container's stdin; every answer is discarded inside the container
# (`-o /dev/null`), except /tokenize's, which only a counter reads.
#
# The load is bounded and serial: one request at a time, 20 queries and three
# runs per batch size, each request cut at 60 s, no request started after
# 480 s, and a batch size that fails stops the larger ones. The container is
# capped at one core at half CPU weight, so the batches compete with the
# request path for at most that core while they run.
TEI_URL="http://127.0.0.1:8080"
TEI_MODEL="intfloat/multilingual-e5-small"
TEI_DEADLINE_S=15
TEI_TIMEOUT_S=60
TEI_BUDGET_S=480
TEI_QUERY_CALLS=20
# D-L4-10 (owner, 2026-12-29): the p95 of turning one question into numbers.
# It is what this check judges, not a deadline: no search is refused by it.
TEI_QUERY_LIMIT_MS=250
TEI_BATCH_SIZES="8 16 32 64"
TEI_BATCH_REPS=3
TEI_PASSAGE_WORDS=600

# One request body. kind: query (one 20-token query), passages (n passages of
# 600 words, more than the model's 512 tokens, so --auto-truncate makes each
# exactly 512), tokenize (one passage, for the token count), rerank (that query
# and n passages, the shape of the seam's /rerank call) or rerank-tokenize.
# chars cuts each passage; 0 leaves it whole. Only the embedder's texts carry
# its "query: " and "passage: " prefixes.
tei_body() {
    awk -v kind="$1" -v n="${2:-0}" -v chars="${3:-0}" -v words="$TEI_PASSAGE_WORDS" -v model="$TEI_MODEL" '
        function passage(p,    s, i) {
            s = (kind ~ /^rerank/ ? "" : "passage: ") "synthetic passage " p "."
            for (i = 1; i <= words; i++) s = s " " v[1 + (i * 7 + p * 13) % k]
            return (chars + 0 ? substr(s, 1, chars) : s)
        }
        BEGIN {
            k = split("access account annual approval asset audit backup boundary change control data deadline device employee encryption evidence incident inventory key log monitoring notice owner password policy privilege process record recovery register review risk role schedule security service supplier system test training", v, " ")
            question = "which supplier must notify the controller of a personal data breach within seventy two hours"
            if (kind ~ /tokenize$/) { printf "{\"inputs\":\"%s\"}", passage(1); exit }
            if (kind == "rerank") {
                printf "{\"query\":\"%s\",\"texts\":[", question
                for (p = 1; p <= n; p++) printf "%s\"%s\"", (p == 1 ? "" : ","), passage(p)
                printf "],\"raw_scores\":false,\"return_text\":false,\"truncate\":true}"
                exit
            }
            printf "{\"model\":\"%s\",\"input\":[", model
            if (kind == "query") printf "\"query: %s\"", question
            else for (p = 1; p <= n; p++) printf "%s\"%s\"", (p == 1 ? "" : ","), passage(p)
            printf "]}"
        }'
}

# One timed request to the seam's route ($2: v1/embeddings or rerank): prints
# "<http code> <seconds>". A request cut at the timeout prints code 000.
tei_time() { # $1 = container, $2 = route, $3.. = tei_body's arguments
    tei_body "$3" "${4:-0}" "${5:-0}" | docker exec -i "$1" curl -sS -o /dev/null -w '%{http_code} %{time_total}\n' --max-time "$TEI_TIMEOUT_S" -H 'content-type: application/json' --data-binary @- "$TEI_URL/$2" 2>/dev/null || true
}

# How many tokens the served model's tokenizer makes of one synthetic passage.
tei_tokens() { # $1 = container, $2.. = tei_body's arguments
    tei_body "$2" 1 "${3:-0}" | docker exec -i "$1" curl -sS --max-time "$TEI_TIMEOUT_S" -H 'content-type: application/json' --data-binary @- "$TEI_URL/tokenize" 2>/dev/null | grep -o '"id":' | wc -l || true
}

# min, median, p95 (nearest rank) and max of the seconds on stdin, times scale.
tei_stats() {
    sort -g | awk -v scale="$1" -v fmt="$2" '
        { x[NR] = $1 * scale }
        END {
            if (NR == 0) { print "- - - -"; exit }
            m = (NR % 2 == 1) ? x[(NR + 1) / 2] : (x[NR / 2] + x[NR / 2 + 1]) / 2
            r = int(0.95 * NR); if (r < 0.95 * NR) r++
            printf fmt " " fmt " " fmt " " fmt "\n", x[1], m, x[r], x[NR]
        }'
}

# A cgroup file's first line, or a field of a flat-keyed one; "-" when absent.
cg_read() { local v=""; [ -r "$1" ] && v="$(head -n 1 "$1")"; printf '%s' "${v:--}"; }
cg_field() { local v=""; [ -r "$1" ] && v="$(awk -v k="$2" '$1 == k { print $2 }' "$1")"; printf '%s' "${v:--}"; }
# Bytes as MiB; "n/a" for anything that is not a number of bytes.
cg_mib() { awk -v b="$1" 'BEGIN { if (b ~ /^[0-9]+$/) printf "%.0f", b / 1048576; else print "n/a" }'; }
# after - before, divided; "n/a" unless both are numbers.
cg_delta() { awk -v a="$1" -v b="$2" -v d="$3" -v fmt="$4" 'BEGIN { if (a ~ /^[0-9]+$/ && b ~ /^[0-9]+$/) printf fmt, (b - a) / d; else print "n/a" }'; }

# memory.current memory.peak anon file oom_kill usage_usec nr_periods
# nr_throttled throttled_usec, one line.
tei_snapshot() {
    echo "$(cg_read "$1/memory.current") $(cg_read "$1/memory.peak") $(cg_field "$1/memory.stat" anon) $(cg_field "$1/memory.stat" file) $(cg_field "$1/memory.events" oom_kill) $(cg_field "$1/cpu.stat" usage_usec) $(cg_field "$1/cpu.stat" nr_periods) $(cg_field "$1/cpu.stat" nr_throttled) $(cg_field "$1/cpu.stat" throttled_usec)"
}

# The query's p95 against its limit. Judged only on every planned call: a run
# cut short, or one that measured nothing, reads "not judged", never "within".
tei_query_verdict() { # $1 = calls answered, $2 = p95 in ms, $3 = why it stopped, if it did
    if [ "$1" -lt "$TEI_QUERY_CALLS" ]; then
        echo "- Query p95: not judged against ${TEI_QUERY_LIMIT_MS} ms ($1 of $TEI_QUERY_CALLS calls answered${3:+, $3})"
    elif awk -v p="$2" -v l="$TEI_QUERY_LIMIT_MS" 'BEGIN { exit !(p <= l) }'; then
        echo "- Query p95: within ${TEI_QUERY_LIMIT_MS} ms ($2 ms of $1 calls)"
    else
        echo "- Query p95: over ${TEI_QUERY_LIMIT_MS} ms ($2 ms of $1 calls)"
    fi
}

# The running, healthy container of service $1, or an end to the check. Sets the
# caller's id, started and cg (its cgroup directory).
tei_open() {
    local health c
    id="$(docker ps --no-trunc -qf "label=com.docker.compose.service=$1" | head -n 1)"
    [ -n "$id" ] || { echo "no running '$1' container" >&2; exit 1; }
    health="$(docker inspect -f '{{.State.Health.Status}}' "$id")"
    [ "$health" = healthy ] || { echo "$1 is $health, not healthy: no load sent" >&2; exit 1; }
    started="$(docker inspect -f '{{.State.StartedAt}}' "$id" | cut -c1-19)"
    cg=""
    for c in "$CGROUP_ROOT/system.slice/docker-$id.scope" "$CGROUP_ROOT/docker/$id"; do
        if [ -d "$c" ]; then cg="$c"; break; fi
    done
}

# The host's CPU and the limits service $1 runs with, from the caller's id,
# started and cg. The caller ends the table.
tei_facts() {
    echo "Synthetic text generated by this check, never tenant data. One request at a time, from inside the container to its own port; each cut at ${TEI_TIMEOUT_S} s. Times are curl's own, in the container."
    echo
    echo "| Fact | Value |"
    echo "| --- | --- |"
    echo "| Host CPU | $(awk -F': *' '$1 ~ /^model name/ { print $2; exit }' /proc/cpuinfo) |"
    echo "| Host vCPUs | $(nproc) |"
    echo "| AVX2 / AVX-512F | $(grep -qw avx2 /proc/cpuinfo && echo yes || echo no) / $(grep -qw avx512f /proc/cpuinfo && echo yes || echo no) |"
    echo "| $1 started (UTC) | $started |"
    echo "| $1 memory limit (MiB) | $(cg_mib "$(cg_read "$cg/memory.max")") |"
    echo "| $1 CPU quota (period) | $(cg_read "$cg/cpu.max") |"
}

# Service $1's cgroup before and after its load, from the caller's two
# snapshots and start.
tei_cgroup_table() {
    echo "## $1 cgroup, before and after the load"
    echo
    echo "memory.peak is the high-water mark since the container started; a rise means this load set it."
    echo
    echo "| Measure | Before | After |"
    echo "| --- | --- | --- |"
    echo "| memory.current (MiB) | $(cg_mib "$b_cur") | $(cg_mib "$a_cur") |"
    echo "| memory.peak (MiB) | $(cg_mib "$b_peak") | $(cg_mib "$a_peak") |"
    echo "| anon (MiB) | $(cg_mib "$b_anon") | $(cg_mib "$a_anon") |"
    echo "| file (MiB) | $(cg_mib "$b_file") | $(cg_mib "$a_file") |"
    echo "| OOM kills | $b_oom | $a_oom |"
    echo
    echo "| CPU during the load | Value |"
    echo "| --- | --- |"
    echo "| Wall time (s) | $((SECONDS - start)) |"
    echo "| CPU used (core-seconds) | $(cg_delta "$b_use" "$a_use" 1000000 %.1f) |"
    echo "| Throttled periods | $(cg_delta "$b_thr" "$a_thr" 1 %.0f) of $(cg_delta "$b_per" "$a_per" 1 %.0f) |"
    echo "| Throttled time (s) | $(cg_delta "$b_thu" "$a_thu" 1000000 %.1f) |"
}

tei_timing() {
    local id cg started start code secs i n r times ok why skip slowest
    local b_cur b_peak b_anon b_file b_oom b_use b_per b_thr b_thu
    local a_cur a_peak a_anon a_file a_oom a_use a_per a_thr a_thu
    tei_open tei-embed

    echo "## tei-embed timing (Retriever Phase 0.5)"
    echo
    tei_facts tei-embed
    echo "| Tokens in one synthetic passage | $(tei_tokens "$id" tokenize) (the model reads 512; --auto-truncate cuts the rest) |"
    echo

    read -r b_cur b_peak b_anon b_file b_oom b_use b_per b_thr b_thu <<< "$(tei_snapshot "$cg")"
    start=$SECONDS
    # Warm-up, not counted: one query and one batch of 8.
    tei_time "$id" v1/embeddings query > /dev/null
    tei_time "$id" v1/embeddings passages 8 > /dev/null

    echo "## Query (one 20-token query, \"query: \" prefix)"
    echo
    times=""; why=""
    for i in $(seq 1 "$TEI_QUERY_CALLS"); do
        if [ $((SECONDS - start)) -ge "$TEI_BUDGET_S" ]; then why="time budget"; break; fi
        read -r code secs <<< "$(tei_time "$id" v1/embeddings query)"
        if [ "${code:-}" != 200 ]; then why="HTTP ${code:-none}"; break; fi
        times+="$secs"$'\n'
    done
    echo "| Calls | Min ms | p50 ms | p95 ms | Max ms |"
    echo "| --- | --- | --- | --- | --- |"
    ok="$(printf '%s' "$times" | grep -c . || true)"
    echo "| $ok | $(printf '%s' "$times" | tei_stats 1000 %.1f | tr ' ' '|' | sed 's/|/ | /g') |"
    [ -z "$why" ] || echo "Stopped early: $why."
    echo
    echo "Against the limit for the first step of a search (D-L4-10):"
    echo
    tei_query_verdict "$ok" "$(printf '%s' "$times" | tei_stats 1000 %.1f | cut -d' ' -f3)" "$why"
    echo

    echo "## Passage batches (512 tokens each, \"passage: \" prefix)"
    echo
    echo "| Batch | Runs | Min s | Median s | p95 s | Max s |"
    echo "| --- | --- | --- | --- | --- | --- |"
    skip=""
    local verdicts=""
    for n in $TEI_BATCH_SIZES; do
        if [ -n "$skip" ]; then
            echo "| $n | 0 | - | - | - | - |"
            verdicts+="- $n passages: not measured ($skip)"$'\n'
            continue
        fi
        times=""; ok=0; why=""
        for r in $(seq 1 "$TEI_BATCH_REPS"); do
            if [ $((SECONDS - start)) -ge "$TEI_BUDGET_S" ]; then why="time budget"; break; fi
            read -r code secs <<< "$(tei_time "$id" v1/embeddings passages "$n")"
            if [ "${code:-}" = 200 ]; then
                times+="$secs"$'\n'; ok=$((ok + 1))
            elif [ "${code:-}" = 000 ]; then
                why="no answer within ${TEI_TIMEOUT_S} s"; break
            else
                why="HTTP ${code:-none}"; break
            fi
        done
        echo "| $n | $ok | $(printf '%s' "$times" | tei_stats 1 %.2f | tr ' ' '|' | sed 's/|/ | /g') |"
        slowest="$(printf '%s' "$times" | tei_stats 1 %.2f | cut -d' ' -f4)"
        if [ "$why" = "time budget" ] && [ "$ok" -eq 0 ]; then
            verdicts+="- $n passages: not measured (time budget)"$'\n'
            skip="time budget"
        elif [ -n "$why" ] && [ "$why" != "time budget" ]; then
            verdicts+="- $n passages: over ${TEI_DEADLINE_S} s ($why)"$'\n'
            skip="a smaller batch failed"
        elif awk -v s="$slowest" -v d="$TEI_DEADLINE_S" 'BEGIN { exit !(s <= d) }'; then
            verdicts+="- $n passages: within ${TEI_DEADLINE_S} s (slowest $slowest s of $ok runs${why:+, $why})"$'\n'
        else
            verdicts+="- $n passages: over ${TEI_DEADLINE_S} s (slowest $slowest s of $ok runs${why:+, $why})"$'\n'
        fi
    done
    echo

    read -r a_cur a_peak a_anon a_file a_oom a_use a_per a_thr a_thu <<< "$(tei_snapshot "$cg")"
    echo "## Against the seam's deadline (TEI_DEADLINE_MS, ${TEI_DEADLINE_S} s)"
    echo
    echo "Judged on the slowest run of each size: the deadline binds every call."
    echo
    printf '%s' "$verdicts"
    echo

    tei_cgroup_table tei-embed
}

# ── tei-rerank-timing ─────────────────────────────────────────────────────────
#
# Retriever Phase 0.5b: the second step of a search on THIS VM, re-ordering the
# 30 passages the dense search returns (KNOWLEDGE_RERANK_POOL). Reached, bounded
# and serial exactly as tei-embed-timing is, and with the same synthetic text.
#
# Two passage lengths. A chunk of text is at most MAX_CHUNK_CHARS, and D-L4-10's
# budget is read on a pool of those. A table may pass that and is cut at the model's
# 512 tokens: a pool of them is the most a search can ask for, so they are read
# against the deadline alone. Past the deadline a search keeps its first order;
# it does not fail.
RERANK_POOL=30
RERANK_TEXT_CHARS=1200
# D-L4-10 (owner, 2026-12-11): the p50 of re-ordering the pool.
RERANK_LIMIT_S=6
RERANK_RUNS=10
RERANK_TABLE_RUNS=3

# The pool's p50 against its limit, on every planned run or not at all.
rerank_verdict() { # $1 = runs answered, $2 = p50 in s, $3 = why it stopped, if it did
    if [ "$1" -lt "$RERANK_RUNS" ]; then
        echo "- Pool p50: not judged against ${RERANK_LIMIT_S} s ($1 of $RERANK_RUNS runs answered${3:+, $3})"
    elif awk -v p="$2" -v l="$RERANK_LIMIT_S" 'BEGIN { exit !(p <= l) }'; then
        echo "- Pool p50: within ${RERANK_LIMIT_S} s ($2 s of $1 runs)"
    else
        echo "- Pool p50: over ${RERANK_LIMIT_S} s ($2 s of $1 runs)"
    fi
}

# One length's slowest run against the seam's deadline. A failed run is over it.
rerank_deadline_verdict() { # $1 = label, $2 = runs answered, $3 = runs planned, $4 = slowest in s, $5 = why it stopped
    if [ "$2" -lt "$3" ] && [ "$5" != "time budget" ]; then
        echo "- $1: over ${TEI_DEADLINE_S} s ($5)"
    elif [ "$2" -lt "$3" ]; then
        echo "- $1: not judged ($2 of $3 runs, $5)"
    elif awk -v s="$4" -v d="$TEI_DEADLINE_S" 'BEGIN { exit !(s <= d) }'; then
        echo "- $1: within ${TEI_DEADLINE_S} s (slowest $4 s of $2 runs)"
    else
        echo "- $1: over ${TEI_DEADLINE_S} s (slowest $4 s of $2 runs)"
    fi
}

rerank_timing() {
    local id cg started start code secs r times why label chars planned ok stats verdicts=""
    local b_cur b_peak b_anon b_file b_oom b_use b_per b_thr b_thu
    local a_cur a_peak a_anon a_file a_oom a_use a_per a_thr a_thu
    tei_open tei-rerank

    echo "## tei-rerank timing (Retriever Phase 0.5b)"
    echo
    tei_facts tei-rerank
    echo "| Tokens in one text passage | $(tei_tokens "$id" rerank-tokenize "$RERANK_TEXT_CHARS") |"
    echo "| Tokens in one table passage | $(tei_tokens "$id" rerank-tokenize) (the model reads 512 with the question; --auto-truncate cuts the rest) |"
    echo

    read -r b_cur b_peak b_anon b_file b_oom b_use b_per b_thr b_thu <<< "$(tei_snapshot "$cg")"
    start=$SECONDS
    # Warm-up, not counted.
    tei_time "$id" rerank rerank 10 "$RERANK_TEXT_CHARS" > /dev/null

    echo "## Re-ordering $RERANK_POOL passages for one question"
    echo
    echo "| Passages | Runs | Min s | p50 s | p95 s | Max s |"
    echo "| --- | --- | --- | --- | --- | --- |"
    for label in Text Table; do
        if [ "$label" = Text ]; then chars=$RERANK_TEXT_CHARS; planned=$RERANK_RUNS; else chars=0; planned=$RERANK_TABLE_RUNS; fi
        times=""; why=""; ok=0
        for r in $(seq 1 "$planned"); do
            if [ $((SECONDS - start)) -ge "$TEI_BUDGET_S" ]; then why="time budget"; break; fi
            read -r code secs <<< "$(tei_time "$id" rerank rerank "$RERANK_POOL" "$chars")"
            if [ "${code:-}" = 000 ]; then why="no answer within ${TEI_TIMEOUT_S} s"; break; fi
            if [ "${code:-}" != 200 ]; then why="HTTP ${code:-none}"; break; fi
            times+="$secs"$'\n'; ok=$((ok + 1))
        done
        stats="$(printf '%s' "$times" | tei_stats 1 %.2f)"
        echo "| $label | $ok | $(echo "$stats" | sed 's/ / | /g') |"
        [ "$label" = Table ] || verdicts+="$(rerank_verdict "$ok" "$(echo "$stats" | cut -d' ' -f2)" "$why")"$'\n'
        verdicts+="$(rerank_deadline_verdict "$label passages" "$ok" "$planned" "$(echo "$stats" | cut -d' ' -f4)" "$why")"$'\n'
        # A pool of text that fails leaves nothing to learn from a longer one.
        if [ "$label" = Text ] && [ -n "$why" ]; then
            echo "| Table | 0 | - | - | - | - |"
            verdicts+="- Table passages: not measured (the text ones stopped early)"$'\n'
            break
        fi
    done
    echo

    read -r a_cur a_peak a_anon a_file a_oom a_use a_per a_thr a_thu <<< "$(tei_snapshot "$cg")"
    echo "## Against the limit (D-L4-10) and the seam's deadline (TEI_DEADLINE_MS, ${TEI_DEADLINE_S} s)"
    echo
    echo "The limit is on the p50; the deadline binds every call, so it is read on the slowest."
    echo
    printf '%s' "$verdicts"
    echo

    tei_cgroup_table tei-rerank
}

# ── migrate-role ──────────────────────────────────────────────────────────────
#
# Which database role production migrations run as, and whether it is a
# superuser: #5720's migration runs `CREATE EXTENSION vector`, which needs one.
#
# The URL is the one `prisma migrate deploy` uses in the app container, resolved
# exactly as prisma.config.ts resolves it: DIRECT_DATABASE_URL when it is SET
# (`??` falls back only on undefined, so a set-but-empty value is still the one
# used), DATABASE_URL otherwise. It is read from the RUNNING container, so it is
# the effective value whatever file set it.
#
# THE URL CARRIES A PASSWORD, AND THESE LOGS ARE PUBLIC. It lives only in a shell
# variable: never printed, never echoed into a pipe, never an argument to any
# command. It is cut apart with parameter expansion alone, and only the user name
# and the database name leave it, each printed only when it is a plain lower-case
# identifier and "unprintable" otherwise. The host is printed as a class. The
# password is never used: the question goes to Postgres as the image's own
# superuser, inside the postgres container, with the role passed as a psql
# variable (`-v r=...`, read as :'r') so it is never part of the SQL text.
SAFE_IDENT='^[a-z_][a-z0-9_]{0,62}$'
SAFE_VERSION='^[0-9][0-9.]{0,15}$'

migrate_role() {
    local app url rc source rest userinfo user hostpart host db role dbname cls
    local super createrole available installed avail_v inst_v v
    app="$(need app)"
    # printenv exits 1 when the variable is unset (coreutils and busybox
    # alike); docker exec's own failures are 125 and up.
    url="$(docker exec "$app" printenv DIRECT_DATABASE_URL)" && rc=0 || rc=$?
    if [ "$rc" -eq 0 ]; then
        source="DIRECT_DATABASE_URL"
    elif [ "$rc" -eq 1 ]; then
        url="$(docker exec "$app" printenv DATABASE_URL)" && rc=0 || rc=$?
        if [ "$rc" -eq 0 ]; then
            source="DATABASE_URL (the fallback: DIRECT_DATABASE_URL is unset)"
        elif [ "$rc" -eq 1 ]; then
            url=""; source="neither (DIRECT_DATABASE_URL and DATABASE_URL are both unset)"
        else
            echo "could not read the app container's environment" >&2; exit 1
        fi
    else
        echo "could not read the app container's environment" >&2; exit 1
    fi

    # scheme://user:password@host:port/db?params, cut with expansion only.
    rest="${url#*://}"
    user=""; hostpart="$rest"
    if [[ "$rest" == *@* ]]; then
        userinfo="${rest%@*}"
        user="${userinfo%%:*}"
        hostpart="${rest##*@}"
    fi
    host="${hostpart%%[/?]*}"
    host="${host%%:*}"
    db=""
    if [[ "$hostpart" == */* ]]; then db="${hostpart#*/}"; db="${db%%\?*}"; fi
    url=""; rest=""; userinfo=""; hostpart=""

    role="unprintable"; [[ "$user" =~ $SAFE_IDENT ]] && role="$user"
    dbname="unprintable"; [[ "$db" =~ $SAFE_IDENT ]] && dbname="$db"
    case "$host" in
        postgres) cls="the postgres service" ;;
        pgbouncer) cls="pgbouncer" ;;
        *) cls="other" ;;
    esac

    echo "## Database role for migrations (#5720)"
    echo
    echo "| Fact | Value |"
    echo "| --- | --- |"
    echo "| Supplied by | $source |"
    echo "| Role | $role |"
    echo "| Host | $cls |"
    echo "| Database | $dbname |"

    # Each answer row is a tag and fixed words or numbers; anything else in a
    # row is dropped below, never printed.
    super="not asked"; createrole="not asked"; available="not asked"; installed="not asked"
    avail_v="-"; inst_v="-"
    if [ "$role" != unprintable ] && [ "$dbname" != unprintable ]; then
        local answer tag a b
        answer="$(docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" psql -X -q -tA -F ' ' -v ON_ERROR_STOP=1 -U postgres -d "$dbname" -v r="$role" 2>/dev/null <<'SQL'
SELECT 'role', CASE WHEN rolsuper THEN 'yes' ELSE 'no' END, CASE WHEN rolcreaterole THEN 'yes' ELSE 'no' END FROM pg_roles WHERE rolname = :'r';
SELECT 'available', count(*), coalesce(max(default_version), '-') FROM pg_available_extensions WHERE name = 'vector';
SELECT 'installed', count(*), coalesce(max(extversion), '-') FROM pg_extension WHERE extname = 'vector';
SQL
)" || answer=""
        if [ -z "$answer" ]; then
            super="unknown"; createrole="unknown"; available="unknown"; installed="unknown"
        else
            super="no such role"; createrole="no such role"; available="unknown"; installed="unknown"
            while read -r tag a b; do
                case "$tag" in
                    role) super="$a"; createrole="$b" ;;
                    available) available="$a"; avail_v="$b" ;;
                    installed) installed="$a"; inst_v="$b" ;;
                esac
            done <<< "$answer"
        fi
    fi
    case "$available" in 0) available="no" ;; 1) available="yes" ;; esac
    case "$installed" in 0) installed="no" ;; 1) installed="yes" ;; esac
    for v in super createrole available installed; do
        [[ "${!v}" =~ ^(yes|no|unknown|not\ asked|no\ such\ role)$ ]] || printf -v "$v" '%s' unknown
    done
    [[ "$avail_v" =~ $SAFE_VERSION ]] || avail_v="-"
    [[ "$inst_v" =~ $SAFE_VERSION ]] || inst_v="-"

    echo "| Superuser | $super |"
    echo "| Can create roles | $createrole |"
    echo "| vector available (default version) | $available ($avail_v) |"
    echo "| vector installed in the database (version) | $installed ($inst_v) |"
    echo
    if [ "$super" = "not asked" ]; then
        echo "Postgres was not asked: the role or the database name is not a plain identifier, so neither is passed on."
        echo
    elif [ "$super" = unknown ]; then
        echo "Postgres did not answer, as \`postgres\` in that database."
        echo
    fi
    echo "migrations run as $role, superuser: $super; vector available: $available; installed: $installed"
    if [ "$super" = no ] || [ "$super" = "no such role" ]; then
        echo
        if [ "$installed" = yes ]; then
            echo "The role is not a superuser, but the extension is already installed, so \`CREATE EXTENSION IF NOT EXISTS vector\` has nothing to do."
        else
            echo "The role is not a superuser, so the migration's \`CREATE EXTENSION vector\` would fail under it: create the extension first, once, as \`postgres\` in the app's database (docs/deployment.md, \"Read-only checks without a key\", migrate-role)."
        fi
    fi
}

# ─────────────────────────────────────────────────────────────────────────────
# The posture provider-name recipe — #5476.
#
# ONE derivation, two readers. `postureProviderName` in
# `src/app-layer/integrations/cloud-posture/provider-name.ts` is the source of
# truth, and the product attaches by the name it returns. This is that same
# recipe, spelled for `node -e` because the app container runs plain node and
# cannot import a TypeScript module by path.
#
# A second spelling of one name is the shape that goes wrong silently, so it is
# not left to care: `tests/guardrails/posture-provider-name-recipe.test.ts`
# EXTRACTS this variable from this file, EXECUTES it, and compares its output
# against the TypeScript function's for the same inputs. A drifted recipe fails
# CI, and the failure names this line.
#
# Length-prefixed rather than separator-joined, for the reason the TypeScript
# records: ('a','b:c') and ('a:b','c') both build `a:b:c`, and a collision here
# merges two tenants' credentials.
#
# PUBLIC LOG DISCIPLINE: the tenant id arrives on stdin and is NEVER printed. A
# connection id is an opaque cuid naming no customer, and a provider name is a
# digest. Nothing here can print a slug, an account or a credential.
# NO ARROW FUNCTIONS in here, deliberately. The "remote.sh writes no file"
# guard scans every line for a redirect, and `=> v` reads as `>` followed by a
# target. Dropping the arrows keeps that guard strict rather than widening a
# write-detector to accommodate a style choice.
POSTURE_NAME_RECIPE='
const { createHash } = require("crypto");
function lp(v) { return v.length + ":" + v; }
const rows = [];
const lines = require("readline").createInterface({ input: process.stdin });
lines.on("line", function (line) {
    const parts = line.split("|");
    if (parts.length < 3) return;
    const tenantId = parts[0];
    const connectionId = parts[1];
    const enabled = parts[2];
    if (!tenantId || !connectionId) return;
    const digest = createHash("sha256")
        .update(lp(tenantId) + lp(connectionId), "utf8")
        .digest("hex")
        .slice(0, 32);
    rows.push("| " + connectionId + " | " + enabled + " | inflect-posture-" + digest + " |");
});
lines.on("close", function () {
    console.log("| connection | enabled | expected provider |");
    console.log("| --- | --- | --- |");
    for (const r of rows) console.log(r);
    console.log("");
    console.log("posture connections: " + rows.length);
});
'

# ─────────────────────────────────────────────────────────────────────────────
# calendar-observations — #5957.
#
# The calendar push writes one `calendar.vendor_observation` line per vendor
# answer the open items of docs/calendar-push-design.md depend on
# (src/app-layer/integrations/providers/calendar/vendor-observation.ts). The
# owner runs the real-account steps in
# docs/runbooks/calendar-vendor-verification.md; this counts what they left.
#
# PUBLIC LOG DISCIPLINE. A line reaches this program only through the grep for
# its message, and the program prints COUNTS keyed on five values, each read
# from its own key with a strict pattern and then held to a fixed vocabulary or
# shape. Anything else is printed as (other) or -, never as itself:
#   provider   one of three words
#   operation  one of the product's operations, listed below
#   status     exactly three digits
#   code       a machine code: a letter, then letters, digits, _ . -, at most 64
#   dateShape  one of four words
# The line's other keys (pino's level, time, pid and hostname, and anything a
# future change might add) are never read. The two lists are held equal to the
# TypeScript's by tests/guards/vm-check-workflow.test.ts, and no `>` appears in
# the program because the "writes no file" guard reads every line for one.
CALENDAR_OBSERVATION_COUNTER='
BEGIN {
    split("graph.insert graph.insert_existing graph.insert_duplicate graph.duplicate_found graph.duplicate_not_found graph.patch google.insert entra.admin_consent_error entra.personal_consent_error entra.exchange_error", ops, " ")
    for (i in ops) op_ok[ops[i]] = 1
    split("graph google entra", pv, " ")
    for (i in pv) provider_ok[pv[i]] = 1
    split("same_date shifted_back shifted_forward unreadable", ds, " ")
    for (i in ds) shape_ok[ds[i]] = 1
}
function str(key,    re) {
    re = "\"" key "\":\"[A-Za-z0-9_.-]+\""
    if (!match($0, re)) return ""
    return substr($0, RSTART + length(key) + 4, RLENGTH - length(key) - 5)
}
{
    p = str("provider"); if (!(p in provider_ok)) p = "(other)"
    o = str("operation"); if (!(o in op_ok)) o = "(other)"
    c = str("code"); if (c !~ /^[A-Za-z]/ || !(length(c) <= 64)) c = "-"
    d = str("dateShape"); if (!(d in shape_ok)) d = "-"
    s = "-"
    if (match($0, /"status":[0-9]+[,}]/) && RLENGTH == 13) s = substr($0, RSTART + 9, 3)
    n[p " " o " " s " " c " " d]++
}
END { for (k in n) printf "%s\t%d\n", k, n[k] }
'

# ─────────────────────────────────────────────────────────────────────────────
# managed-agents-workspace-header — #5962.
#
# The Managed Agents engine's client checks the `anthropic-workspace-id` header
# of every response (src/lib/agentic/managed-agents/workspace-header.ts) and,
# when a run segment, a provisioning or a clean-up pass is done with the client,
# writes ONE `managed-agents: workspace-header tally` line: per endpoint, how
# many responses matched, were missing the header, or named another workspace,
# and whose workspace it was (OWN or HOSTED). Production has no metrics backend,
# so these lines are the evidence the owner decides
# REFUSE_MISSING_WORKSPACE_HEADER on.
#
# PUBLIC LOG DISCIPLINE. A line reaches this program only through the grep for
# its message, and the program prints SUMS: for each of the engine's fourteen
# endpoint names (a fixed list, held equal to MANAGED_AGENTS_ENDPOINT_NAMES in
# src/lib/agentic/tool-runner/client.ts by tests/guards/vm-check-workflow.test.ts)
# it reads the three counts that follow that name, digits only, at most nine,
# and adds them. The kind is read as one of two words, anything else counted
# as (other). No other part of a line (pino's level, time, pid and hostname, a
# request or tenant id the logger adds) is ever read, and no line, timestamp
# or id is printed. No `>` appears in the program, because the "writes no file"
# guard reads every line for one, and no `{n,m}` interval either, which mawk
# may not read.
MANAGED_AGENTS_TALLY_SUMMER='
BEGIN {
    count = split("agents.create agents.retrieve agents.update environments.create environments.retrieve sessions.create sessions.list sessions.retrieve sessions.delete sessions.events.list sessions.events.send sessions.events.stream agents.archive messages.create", names, " ")
    kinds[1] = "OWN"; kinds[2] = "HOSTED"; kinds[3] = "(other)"
    total = 0
}
NF == 0 { next }
{
    k = "(other)"
    if (match($0, /"kind":"[A-Z]+"/)) {
        k = substr($0, RSTART + 8, RLENGTH - 9)
        if (k != "OWN" && k != "HOSTED") k = "(other)"
    }
    lines[k]++
    total++
    for (i = 1; i <= count; i++) {
        key = "\"" names[i] "\":{\"match\":"
        at = index($0, key)
        if (!at) continue
        rest = substr($0, at + length(key) - 8)
        if (!match(rest, /^"match":[0-9]+,"missing":[0-9]+,"mismatch":[0-9]+}/)) continue
        split(substr(rest, RSTART, RLENGTH), parts, /[:,}]/)
        if (!(length(parts[2]) <= 9 && length(parts[4]) <= 9 && length(parts[6]) <= 9)) continue
        m[k, i] += parts[2]
        mi[k, i] += parts[4]
        mm[k, i] += parts[6]
    }
}
END {
    if (total == 0) {
        print "No tally lines in the window. That is not evidence about any endpoint: no Managed Agents run, provisioning or clean-up finished inside it, or a container restarted after one did."
        exit
    }
    printf "Tally lines read: %d (one per client: a run segment, a provisioning or a clean-up pass)\n", total
    for (j = 1; j <= 3; j++) {
        k = kinds[j]
        if (!(k in lines)) continue
        printf "\n### %s workspace: %d tally lines\n\n", k, lines[k]
        print "| Endpoint | Match | Missing | Mismatch |"
        print "| --- | --- | --- | --- |"
        for (i = 1; i <= count; i++) printf "| %s | %d | %d | %d |\n", names[i], m[k, i], mi[k, i], mm[k, i]
    }
}
'

# audit-domain's reading of the app's settings, run with `node -e` in the app
# container. Each named variable is reduced to a shape before it is printed:
# a host list only when every entry is a plain host name, a sender only as its
# domain, the size only when it is digits, the allowed types only as a count,
# the scanner host only as set or unset. Nothing else of the environment is read.
AUDIT_DOMAIN_SHAPES='
const e = process.env;
const host = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
function hosts(v) {
  if (!v || !v.trim()) return "unset (the default, audit.infleqt.io)";
  const l = v.split(",").map(function (h) { return h.trim().toLowerCase(); });
  return l.every(function (h) { return host.test(h); }) ? l.join(" ") : "set, unreadable";
}
function sender(v) {
  if (!v) return "unset";
  const m = /@([A-Za-z0-9.-]+)\u003e?\s*$/.exec(v);
  const d = m ? m[1].toLowerCase() : "";
  return host.test(d) ? "set, domain " + d : "set, unreadable";
}
function origin(v) {
  if (!v) return "unset";
  try { const u = new URL(v); return host.test(u.hostname) ? u.protocol + "//" + u.hostname : "set, unreadable"; }
  catch (err) { return "set, unreadable"; }
}
function size(v) {
  if (!v) return "unset (the default applies)";
  return /^[0-9]+$/.test(v) ? v + " bytes" : "set, unreadable";
}
function types(v) {
  if (!v) return "unset (the default list)";
  return v.split(",").filter(function (t) { return t.trim(); }).length + " types";
}
const rows = [
  ["AUDIT_EDITION_HOSTS", hosts(e.AUDIT_EDITION_HOSTS)],
  ["AUDIT_EDITION_SMTP_FROM", sender(e.AUDIT_EDITION_SMTP_FROM)],
  ["SMTP_FROM", sender(e.SMTP_FROM)],
  ["APP_URL", origin(e.APP_URL)],
  ["NEXTAUTH_URL", origin(e.NEXTAUTH_URL)],
  ["CLAMAV_HOST", e.CLAMAV_HOST ? "set" : "unset"],
  ["FILE_MAX_SIZE_BYTES", size(e.FILE_MAX_SIZE_BYTES)],
  ["FILE_ALLOWED_MIME", types(e.FILE_ALLOWED_MIME)],
];
rows.forEach(function (r) { console.log("| " + r[0] + " | " + r[1] + " |"); });
'

# Whether a name points at this VM and answers, beside app.inflect.bg: a table of
# addresses and status codes. audit-domain and app-domain both ask it.
domain_table() {
    local domain="$1" vm_ip addrs points origin code
    vm_ip="$(curl -s --max-time 5 -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip' | grep -oE '^[0-9]+(\.[0-9]+){3}$' || true)"
    # Written without an interval expression: mawk, Debian's awk, has none.
    addrs="$({ getent ahostsv4 "$domain" || true; } | awk '$1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ { print $1 }' | sort -u | tr '\n' ' ' | sed 's/ $//')"
    if [ -z "$addrs" ]; then points="no: the name does not resolve"
    elif [ -z "$vm_ip" ]; then points="unknown: this VM's address could not be read"
    elif [ "$addrs" = "$vm_ip" ]; then points="yes"
    else points="no"
    fi
    echo "| Question | Answer |"
    echo "| --- | --- |"
    echo "| A records for $domain | ${addrs:-none} |"
    echo "| This VM's external address | ${vm_ip:-unreadable} |"
    echo "| Points at this VM | $points |"
    for origin in "https://$domain" "https://app.inflect.bg"; do
        code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$origin/api/readyz" || true)"
        echo "| HTTPS $origin/api/readyz | ${code:-no answer} |"
    done
}

case "$CHECK" in
containers)
    echo "## Containers"
    echo
    echo "| Name | Image | Status |"
    echo "| --- | --- | --- |"
    docker ps --format '| {{.Names}} | {{.Image}} | {{.Status}} |'
    echo
    echo "## App and worker image"
    echo
    echo "| Service | Started (UTC) | Image digest |"
    echo "| --- | --- | --- |"
    for svc in app worker; do
        id="$(need "$svc")"
        echo "| $svc | $(docker inspect -f '{{.State.StartedAt}}' "$id") | $(docker inspect -f '{{.Image}}' "$id") |"
    done
    # The table above names an image; this says which release runs. RepoDigests is
    # the registry's own name for it, the one the Compose line's pin is written
    # from; the version is the program's own first line.
    pooler="$(need pgbouncer)"
    img="$(docker inspect -f '{{.Image}}' "$pooler")"
    dig="$(docker inspect -f '{{.RepoDigests}}' "$img" | tr ' []' '\n' | grep -F 'edoburu/pgbouncer@' | head -n 1 | sed 's/.*@//' || true)"
    echo
    echo "## Connection pooler"
    echo
    echo "Image digest: ${dig:-none recorded}"
    echo "Version: $(docker exec "$pooler" pgbouncer --version | head -n 1)"
    ;;

library-sync)
    # The run's summary line carries the counts; nothing else is printed.
    summary="$(docker logs "$(need app)" 2>&1 | grep -F '"component":"library-sync"' | grep -F '"totalFound"' | tail -n 1 || true)"
    [ -n "$summary" ] || { echo "no library-sync summary in the app's log since it started"; exit 0; }
    echo "## Last library sync"
    echo
    echo "| Counter | Value |"
    echo "| --- | --- |"
    printf '%s\n' "$summary" | grep -oE '"(totalFound|created|updated|skipped|failed|mappingSets)":[0-9]+' \
        | tr -d '"' | awk -F: '{ printf "| %s | %s |\n", $1, $2 }'
    ms="$(printf '%s\n' "$summary" | grep -oE '"time":[0-9]+' | cut -d: -f2 || true)"
    [ -z "$ms" ] || printf '\nLogged at %s.\n' "$(date -u -d "@$((ms / 1000))" +%Y-%m-%dT%H:%M:%SZ)"
    ;;

log-errors)
    # pino levels: 50 error, 60 fatal. Counted per component, or per job when
    # the line names no component. Both are code identifiers, and nothing else
    # in the line is ever printed.
    echo "## Error and fatal log lines, last 24 hours"
    echo
    # A container's log starts when the container does. Watchtower replaces the
    # app and worker on every new image, so the 24 hours shrink to the time
    # since then, and lines from before it are gone. Say so, with the start
    # time, so an empty table is never read as a quiet day.
    for svc in app worker; do
        echo "- $svc: logs since $(docker inspect -f '{{.State.StartedAt}}' "$(need "$svc")") (container start)"
    done
    echo
    echo "Lines from before a container started are not covered; integration runs are also recorded in the IntegrationExecution table."
    echo
    echo "| Container | Component | Lines |"
    echo "| --- | --- | --- |"
    total=0
    for svc in app worker; do
        counts="$(docker logs --since 24h "$(need "$svc")" 2>&1 | grep -E '"level":(50|60)[,}]' \
            | awk '{ k = "(none)"
                     if (match($0, /"component":"[A-Za-z0-9._:-]+"/) && RLENGTH <= 78) k = substr($0, RSTART + 13, RLENGTH - 14)
                     else if (match($0, /"jobName":"[A-Za-z0-9._:-]+"/) && RLENGTH <= 76) k = "job " substr($0, RSTART + 11, RLENGTH - 12)
                     c[k]++ }
                   END { for (k in c) printf "%s\t%d\n", k, c[k] }' | sort || true)"
        while IFS=$'\t' read -r comp n; do
            [ -n "${n:-}" ] || continue
            echo "| $svc | $comp | $n |"
            total=$((total + n))
        done <<< "$counts"
    done
    echo
    echo "Total: $total"
    ;;

access-review-dates)
    echo "## Access-review campaigns with a 1970 date or a backwards period (#4390)"
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT scope,
  count(*) AS campaigns,
  count(*) FILTER (WHERE "dueAt" < '1971-01-01') AS due_in_1970,
  count(*) FILTER (WHERE "periodStartAt" < '1971-01-01' OR "periodEndAt" < '1971-01-01') AS period_in_1970,
  count(*) FILTER (WHERE "periodEndAt" < "periodStartAt") AS period_backwards
FROM "AccessReview" WHERE "deletedAt" IS NULL GROUP BY scope ORDER BY scope;
SQL
    ;;

bcrypt)
    echo "## Native bcrypt in the running app (#4340)"
    echo
    docker exec "$(need app)" node -e \
        'const b = require("bcrypt"); const h = b.hashSync("vm-check", 4); console.log(b.compareSync("vm-check", h) && !b.compareSync("other", h) ? "loads and verifies: yes" : "loads, but verification is WRONG")'
    ;;

automation-rules)
    # What turning AUTOMATION_WEB_EVENTS_ENABLED on would wake (#5541): every
    # ENABLED rule starts acting on new events the web process emits. Counts
    # only. A trigger event is printed only when it is an event-name literal;
    # anything else in the column is counted as (other), never printed.
    echo "## Enabled automation rules (what AUTOMATION_WEB_EVENTS_ENABLED would wake)"
    echo
    echo "Rules on events the worker emits (scheduled sweeps, jobs) fire today whatever the switch says."
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT count(*) AS enabled_rules,
  count(DISTINCT "tenantId") AS tenants_with_an_enabled_rule
FROM "AutomationRule" WHERE status = 'ENABLED' AND "deletedAt" IS NULL;
SELECT CASE WHEN "triggerEvent" ~ '^[A-Z][A-Z0-9_]{0,63}$' THEN "triggerEvent" ELSE '(other)' END AS trigger_event,
  count(*) AS enabled_rules
FROM "AutomationRule" WHERE status = 'ENABLED' AND "deletedAt" IS NULL GROUP BY 1 ORDER BY 1;
SELECT "actionType" AS action_type, count(*) AS enabled_rules
FROM "AutomationRule" WHERE status = 'ENABLED' AND "deletedAt" IS NULL GROUP BY 1 ORDER BY 1;
SQL
    ;;

posture-provider-names)
    # #5476: the gateway provider name the product WILL attach for each posture
    # connection, so the operator can `provider create` each one holding that
    # connection's own cloud credential.
    #
    # The product never creates a provider. Writing a provider's credential needs
    # gateway-wide mTLS with OU=operator, and that certificate is deliberately
    # absent from both VMs; the app's identity is OU=openshell-user, which reaches
    # attach, exec and the readiness read and none of the operator surface. So the
    # operator provisions and the product attaches (owner decision) — and this
    # check is how the operator learns which names to provision.
    #
    # Until a connection's provider exists, its sandboxed collection refuses by
    # name rather than attaching somebody else's credential (#5251, #5475).
    echo "## Expected posture provider names (#5476)"
    echo
    echo "Provision each with the operator certificate, holding that connection's own"
    echo "cloud credential. The product attaches by name and never writes one."
    echo
    # TWO STEPS rather than one pipeline, so the heredoc marker is the last token
    # on its line: the read-only-query guard extracts every heredoc and requires
    # each to begin with SELECT, and a trailing pipe sharing that line would land
    # inside the extracted text. Keeping that guard's reading simple is worth one
    # variable. (This comment names no marker either, for the same reason — the
    # guard finds heredocs by splitting on the literal.)
    #
    # `$rows` holds `tenantId|id|isEnabled` per connection and is never echoed —
    # it goes straight into the digest step, which prints the connection and the
    # name and drops the tenant id.
    rows="$(docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -At -F "|" -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT "tenantId", id, "isEnabled"
FROM "IntegrationConnection"
WHERE provider IN ('aws-posture', 'azure-posture', 'gcp-posture')
ORDER BY id;
SQL
)"
    printf '%s\n' "$rows" | docker exec -i "$(need app)" node -e "$POSTURE_NAME_RECIPE"
    ;;

tei-embed-timing)
    tei_timing
    ;;

tei-rerank-timing)
    rerank_timing
    ;;

migrate-role)
    migrate_role
    ;;

audit-job-writes)
    # #2851 — jobs were losing their audit events in production, ~71 a day, because
    # a job's row carried `userId: 'system'` against a nullable FK with no such
    # `User` row. The fix writes NULL and hashes the normalised value.
    #
    # TWO MEASUREMENTS, because they answer different questions and neither
    # substitutes for the other. The first is the only witness to a rejection; the
    # second is the only durable record of a success.
    echo "## Jobs' audit writes (#2851)"
    echo
    echo "### 1. Rejected inserts — from the postgres log"
    echo
    echo "An FK violation REJECTS the insert, so the row never lands and no table"
    echo "query can ever see one: the log is the only witness. Its horizon is this"
    echo "container's lifetime, printed below, because a deploy resets it."
    echo
    echo "| postgres started (UTC) | window | postgres log lines | AuditLog_userId_fkey |"
    echo "| --- | --- | --- | --- |"
    # THE DENOMINATOR IS PRINTED BESIDE THE COUNT, and that is the whole design.
    #
    # Merging stderr is required here (the read-only-log rule), which means a
    # failed read and a clean log are indistinguishable by exit status: with
    # `pipefail`, `docker logs` exiting non-zero is masked by `grep` exiting 1 for
    # no match. An earlier draft of this arm inferred the difference from `rc` and
    # reported an unreadable log as ZERO VIOLATIONS — the exact mistake this check
    # exists to stop, caught by its own test.
    #
    # So nothing is inferred, and the denominator counts only lines SHAPED LIKE a
    # postgres log line. Counting every line does not work: stderr is merged into
    # the same stream, so a failed read yields its own error text as one line and
    # would read as "1 line, 0 violations" — a measurement. Docker's error text is
    # not postgres-shaped, so this denominator goes to 0 exactly when there is
    # nothing to have measured. 0 of 4812 is a result; 0 of 0 is not, and the note
    # below says which this is rather than guessing why.
    lines="$(docker logs "$(need postgres)" --since 24h 2>&1 | grep -E '^[0-9]{4}-|^(LOG|ERROR|FATAL|WARNING|STATEMENT|DETAIL|HINT|CONTEXT):' -c || true)"
    fk="$(docker logs "$(need postgres)" --since 24h 2>&1 | grep -F 'AuditLog_userId_fkey' -c || true)"
    echo "| $(docker inspect -f '{{.State.StartedAt}}' "$(need postgres)") | last 24h | ${lines:-0} | ${fk:-0} |"
    if [ "${lines:-0}" = "0" ]; then
        echo
        echo "NOTE: no postgres-shaped log line was read, so the violation count"
        echo "above measures nothing. Either the container logged nothing in the"
        echo "window or the read failed; this check cannot tell those apart and"
        echo "does not guess."
    fi
    echo
    echo "Pre-fix baseline, measured 2026-09-24: 71 a day."
    echo
    echo "### 2. Rows that landed — from the AuditLog table"
    echo
    echo "Durable, and spans every week there has been a JOB row, not one"
    echo "container's lifetime."
    echo "A week with no row at all is the outage shape: JOB rows stopped entirely"
    echo "on 2026-09-12 and resumed across the fix's deploy on 2026-09-24."
    echo "Rows with a named user are expected — four jobs act for an accountable"
    echo "member and their rows should carry that person."
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT date_trunc('week', "createdAt")::date AS week,
  count(*) AS job_rows,
  count(*) FILTER (WHERE "userId" IS NULL) AS null_user,
  count(*) FILTER (WHERE "userId" IS NOT NULL) AS named_user
FROM "AuditLog"
WHERE "actorType" = 'JOB'
GROUP BY 1 ORDER BY 1;
SQL
    ;;

audit-web-writes)
    # #6923: every write through the database client leaves an audit row of its
    # own, beside the entries the use cases write. In the production build the web
    # application lost the first kind for months, and only the first kind.
    #
    # So the two are matched by the request that wrote them: of the requests in
    # which a person did something, how many left an automatic row that names a
    # person as well. The first run of this check only counted both kinds, and a
    # nightly job that acts for a member writes such rows every day: its requests
    # hold no entry of a person, and are not looked at now. An entry without a
    # request stands for itself. A request that changed nothing (a refusal, a
    # sign-in) leaves no automatic row, so the second number may be the smaller.
    # The jobs' own rows show that the worker ran at all.
    # SIZES, NOT NUMBERS: how much people do in a week is the customers'.
    echo "## Automatic audit rows of changes made in the application (#6923)"
    echo
    echo "The last ten days one by one, the weeks before them by their Monday."
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT period,
  CASE WHEN requests = 0 THEN 'none' WHEN requests < 10 THEN 'under 10' WHEN requests < 100 THEN 'under 100' ELSE '100 or more' END AS requests_of_people,
  CASE WHEN kept = 0 THEN 'none' WHEN kept < 10 THEN 'under 10' WHEN kept < 100 THEN 'under 100' ELSE '100 or more' END AS of_them_with_an_automatic_row,
  CASE WHEN unnamed = 0 THEN 'none' WHEN unnamed < 10 THEN 'under 10' WHEN unnamed < 100 THEN 'under 100' ELSE '100 or more' END AS automatic_rows_naming_nobody
FROM (
  SELECT CASE WHEN now() - interval '10 days' < began THEN began::date::text ELSE 'week of ' || date_trunc('week', began)::date::text END AS period,
    min(began) AS first,
    count(*) FILTER (WHERE person) AS requests,
    count(*) FILTER (WHERE person AND named) AS kept,
    sum(nameless) AS unnamed
  FROM (
    SELECT min("createdAt") AS began,
      bool_or("actorType" = 'USER' AND "userId" IS NOT NULL) AS person,
      bool_or(automatic AND "userId" IS NOT NULL) AS named,
      count(*) FILTER (WHERE automatic AND "userId" IS NULL) AS nameless
    FROM (
      SELECT "id", "tenantId", "requestId", "createdAt", "actorType", "userId",
        "actorType" = 'SYSTEM' AND "metadataJson" ? 'source' AND "detailsJson"['operation'] = to_jsonb(lower("action")) AS automatic
      FROM "AuditLog" WHERE now() - interval '45 weeks' < "createdAt"
    ) written
    GROUP BY "tenantId", coalesce("requestId", "id"), "createdAt"::date
  ) requests
  GROUP BY 1
) periods
ORDER BY first;
SQL
    ;;

calendar-observations)
    # #5957: what Graph, Entra and Google answered the calendar push, as counts.
    # The callbacks run in the app and the nightly push in the worker, so both
    # logs are read. Nothing of a line but the five counted values is printed.
    echo "## Calendar vendor observations, last 72 hours (#5957)"
    echo
    echo "Counts of \`calendar.vendor_observation\` lines, per provider, operation, HTTP status, machine code and date shape. Read each row against docs/runbooks/calendar-vendor-verification.md."
    echo
    # A container's log starts when the container does: Watchtower replaces the
    # app and worker on every new image, so the 72 hours shrink to the time
    # since then. Say so, so an empty table is never read as a vendor's answer.
    for svc in app worker; do
        echo "- $svc: logs since $(docker inspect -f '{{.State.StartedAt}}' "$(need "$svc")") (container start)"
    done
    echo
    echo "| Container | Provider | Operation | Status | Code | Date shape | Lines |"
    echo "| --- | --- | --- | --- | --- | --- | --- |"
    total=0
    for svc in app worker; do
        counts="$(docker logs --since 72h "$(need "$svc")" 2>&1 | grep -F '"msg":"calendar.vendor_observation"' \
            | awk "$CALENDAR_OBSERVATION_COUNTER" | sort || true)"
        while IFS=$'\t' read -r key n; do
            [ -n "${n:-}" ] || continue
            read -r prov op st code shape <<< "$key"
            echo "| $svc | $prov | $op | $st | $code | $shape | $n |"
            total=$((total + n))
        done <<< "$counts"
    done
    echo
    echo "Total: $total"
    if [ "$total" -eq 0 ]; then
        echo
        echo "No observation in the window. That is not an answer from a vendor: the step was not run inside the window, or a container restarted after it."
    fi
    ;;

managed-agents-workspace-header)
    # #5962: which Managed Agents endpoints answered with the workspace header.
    # Runs and clean-ups run in the worker and a provisioning in the app, so both
    # logs are read. Nothing of a line but the counts is printed.
    echo "## Managed Agents workspace header, last 48 hours (#5962)"
    echo
    echo "Sums of the engine's \`managed-agents: workspace-header tally\` lines: per endpoint, the responses that named the configured Anthropic workspace (match), named none (missing) or named another (mismatch). A container's log starts when the container does, so the window is shorter after a new image."
    echo
    all=""
    for svc in app worker; do
        tally="$(docker logs --since 48h "$(need "$svc")" 2>&1 | grep -F '"msg":"managed-agents: workspace-header tally"' || true)"
        [ -z "$tally" ] || all="$all$tally"$'\n'
    done
    printf '%s' "$all" | awk "$MANAGED_AGENTS_TALLY_SUMMER"
    ;;

image-prune)
    # #6178: a daily host timer removes the images whose repository and tag are
    # both `<none>` and that no container uses. This reports whether the timer
    # is installed and live, its next and last run, the last run's result, and
    # the script's own fixed `image-prune: ` sentences (ids, sizes, counts).
    # Fails when the timer is not both enabled and active, or the last run
    # failed.
    echo "## Unnamed-image prune (daily 11:47 UTC)"
    echo
    unit=inflect-prune-unnamed
    en="$(systemctl is-enabled "$unit.timer" 2>/dev/null || true)"
    ac="$(systemctl is-active "$unit.timer" 2>/dev/null || true)"
    next="$(systemctl show -p NextElapseUSecRealtime --value "$unit.timer" 2>/dev/null || true)"
    last="$(systemctl show -p LastTriggerUSec --value "$unit.timer" 2>/dev/null || true)"
    result="$(systemctl show -p Result --value "$unit.service" 2>/dev/null || true)"
    echo "| Timer | Enabled | Active | Next elapse | Last trigger | Last result |"
    echo "| --- | --- | --- | --- | --- | --- |"
    echo "| $unit.timer | ${en:-absent} | ${ac:-absent} | ${next:-none} | ${last:-never} | ${result:-unknown} |"
    echo
    echo "## The prune's last lines (8 days)"
    echo
    lines="$(journalctl -u "$unit.service" --since -8d -o short-iso --no-pager 2>/dev/null | grep -E ' image-prune: ' | tail -n 40 || true)"
    if [ -z "$lines" ]; then
        echo "None in the journal."
    else
        printf '%s\n' "$lines" | awk '{ t = $1; sub(/^.* image-prune: /, ""); printf "- %s %s\n", t, $0 }'
    fi
    if [ "$en" != enabled ] || [ "$ac" != active ]; then
        echo
        echo "The timer is not both enabled and active: install it with the VM apply action host-config-apply."
        exit 1
    fi
    if [ -n "$result" ] && [ "$result" != success ]; then
        echo
        echo "The last run did not succeed (result: $result)."
        exit 1
    fi
    ;;
parser-window)
    # Document parsing Phase 1.3: the parser runs only from 00:15 to 01:45 UTC,
    # started and removed by two host timers. This reports whether both timers
    # are installed and live, what their last runs said, and whether a docling
    # container exists now. Outside the window there must be none, and the
    # check fails if there is. The window script's journal lines are its own
    # fixed `parser-window: ` sentences (names, states, seconds).
    echo "## Parser window (00:15-01:45 UTC)"
    echo
    hhmm="$(date -u +%H%M)"
    if [ "$((10#$hhmm))" -ge 15 ] && [ "$((10#$hhmm))" -lt 145 ]; then inwin=yes; else inwin=no; fi
    echo "Now: $(date -u +%Y-%m-%dT%H:%M)Z. Inside the window: $inwin."
    echo
    echo "| Timer | Enabled | Active | Next elapse | Last trigger | Last result |"
    echo "| --- | --- | --- | --- | --- | --- |"
    for unit in inflect-parser-start inflect-parser-stop; do
        en="$(systemctl is-enabled "$unit.timer" 2>/dev/null || true)"
        ac="$(systemctl is-active "$unit.timer" 2>/dev/null || true)"
        next="$(systemctl show -p NextElapseUSecRealtime --value "$unit.timer" 2>/dev/null || true)"
        last="$(systemctl show -p LastTriggerUSec --value "$unit.timer" 2>/dev/null || true)"
        result="$(systemctl show -p Result --value "$unit.service" 2>/dev/null || true)"
        echo "| $unit.timer | ${en:-absent} | ${ac:-absent} | ${next:-none} | ${last:-never} | ${result:-unknown} |"
    done
    echo
    echo "## docling containers now"
    echo
    rows="$(docker ps -a --filter 'label=com.docker.compose.service=docling' --format '{{.Names}}|{{.State}}|{{.Status}}' 2>/dev/null || true)"
    if [ -z "$rows" ]; then
        echo "None."
    else
        echo "| Name | State | Status |"
        echo "| --- | --- | --- |"
        printf '%s\n' "$rows" | awk -F'|' '{ printf "| %s | %s | %s |\n", $1, $2, $3 }'
    fi
    echo
    echo "## The window script's last lines (48 hours)"
    echo
    lines="$(journalctl -u inflect-parser-start.service -u inflect-parser-stop.service --since -48h -o short-iso --no-pager 2>/dev/null | grep -E ' parser-window: ' | tail -n 12 || true)"
    if [ -z "$lines" ]; then
        echo "None in the journal."
    else
        printf '%s\n' "$lines" | awk '{ t = $1; sub(/^.* parser-window: /, ""); printf "- %s %s\n", t, $0 }'
    fi
    count="$(printf '%s' "$rows" | grep -c . || true)"
    if [ "$inwin" = no ] && [ "${count:-0}" -gt 0 ]; then
        echo
        echo "OUTSIDE the window and a docling container exists: the stop did not run, or failed."
        exit 1
    fi
    ;;

disk)
    # Why a write to /tmp failed during a VM apply while `df` showed free
    # space: space and inodes per filesystem, whether /tmp is its own mount,
    # and where the space went. Sizes, counts and mount points only; no file
    # name below a fixed directory is printed.
    echo "## Filesystems (space)"
    echo
    echo "| Mount | Type | Size | Used | Free | Use% |"
    echo "| --- | --- | --- | --- | --- | --- |"
    for mount in / /tmp /var/lib/docker /var/log; do
        [ -d "$mount" ] || continue
        df -h --output=target,fstype,size,used,avail,pcent "$mount" | awk -v m="$mount" 'NR == 2 { printf "| %s (on %s) | %s | %s | %s | %s | %s |\n", m, $1, $2, $3, $4, $5, $6 }'
    done
    echo
    # A large import of client data is only safe on a disk that is not the
    # slowest kind (Infleqt Audit 6a). The VM's metadata service names each
    # disk's type; anything that is not one word in capitals reads "unknown".
    disk_types="$(curl -s --max-time 5 -H 'Metadata-Flavor: Google' 'http://metadata.google.internal/computeMetadata/v1/instance/disks/?recursive=true&alt=json' | grep -oE '"type": ?"[A-Z0-9_-]{1,40}"' | cut -d'"' -f4 | sort | uniq -c | awk '{ printf "%s%s x%s", sep, $2, $1; sep = ", " }' || true)"
    echo "Disk types of the VM, as its metadata service names them: ${disk_types:-unknown}"
    echo
    echo "## Filesystems (inodes)"
    echo
    echo "| Mount | Inodes | Used | Free | Use% |"
    echo "| --- | --- | --- | --- | --- |"
    for mount in / /tmp /var/lib/docker; do
        [ -d "$mount" ] || continue
        df --output=target,itotal,iused,iavail,ipcent "$mount" | awk -v m="$mount" 'NR == 2 { printf "| %s (on %s) | %s | %s | %s | %s |\n", m, $1, $2, $3, $4, $5 }'
    done
    echo
    echo "/tmp is mounted as: $(findmnt -no FSTYPE,SIZE,OPTIONS --target /tmp 2>/dev/null | awk '{ print $1, $2 }' || echo unknown)"
    echo
    echo "## Where the space is (GiB, one filesystem each)"
    echo
    echo "| Directory | Size (GiB) | Entries (top level) |"
    echo "| --- | --- | --- |"
    for dir in /var/lib/docker/overlay2 /var/lib/docker/containers /var/lib/docker/volumes /var/lib/docker/image /var/lib/docker/buildkit /var/log/journal /var/log /tmp /var/tmp /opt/inflect /root /home; do
        [ -d "$dir" ] || continue
        size="$(timeout 120 du -sx --block-size=1G "$dir" 2>/dev/null | awk '{ print $1 }' || true)"
        entries="$(find "$dir" -mindepth 1 -maxdepth 1 2>/dev/null | wc -l)"
        echo "| $dir | ${size:-timed out} | $entries |"
    done
    echo
    echo "## Container log files (MiB)"
    echo
    echo "| Container | Log size (MiB) |"
    echo "| --- | --- |"
    docker ps --format '{{.ID}} {{.Names}}' --filter label=com.docker.compose.project | while read -r id name; do
        logp="$(docker inspect -f '{{.LogPath}}' "$id")"
        mib="$(du -m "$logp" 2>/dev/null | awk '{ print $1 }' || true)"
        echo "| $name | ${mib:-unknown} |"
    done
    echo
    echo "Journal: $(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[KMGT]' | tail -n 1 || echo unknown)"
    ;;

watchtower-cleanup)
    # #6178: Watchtower runs with --cleanup, yet old copies of the app image
    # stayed on the disk. Its log says whether it tried to remove them and how
    # the removal failed. logrus text lines (`level=… msg="…"`) are matched
    # for fixed phrases and only COUNTED: a message can carry a registry
    # address or an error from the daemon, and this log is public.
    wt="$(need watchtower)"
    echo "## Watchtower, since its container started at $(docker inspect -f '{{.State.StartedAt}}' "$wt")"
    echo
    lines="$(docker logs "$wt" 2>&1 | grep -E 'Found new|Removing image|level=(error|warning)' || true)"
    count() { printf '%s\n' "$lines" | grep -c -- "$1" || true; }
    echo "| What | Lines |"
    echo "| --- | --- |"
    echo "| new image found | $(count 'Found new') |"
    echo "| image removal tried | $(count 'Removing image') |"
    echo "| error lines | $(count 'level=error') |"
    echo "| warning lines | $(count 'level=warning') |"
    echo
    echo "## Error lines per day and kind"
    echo
    echo "| Day | Kind | Lines |"
    echo "| --- | --- | --- |"
    printf '%s\n' "$lines" | grep -- 'level=error' | awk '
        {
            day = "-"
            if (match($0, /time="[0-9]{4}-[0-9]{2}-[0-9]{2}/)) day = substr($0, RSTART + 6, 10)
            kind = "other"
            if ($0 ~ /[Nn]o such image/) kind = "no such image"
            else if ($0 ~ /conflict|unable to (delete|remove)|is being used|in use/) kind = "image in use (conflict)"
            else if ($0 ~ /unauthorized|denied|authentication/) kind = "registry auth"
            else if ($0 ~ /timeout|deadline|connection/) kind = "network"
            c[day "\t" kind]++
        }
        END { for (k in c) { split(k, f, "\t"); printf "| %s | %s | %d |\n", f[1], f[2], c[k] } }
    ' | sort
    echo
    echo "Kinds are fixed phrases matched in each line; no line is printed."
    ;;

images)
    # What a prune would take (#6178): every image on the VM with its size, and
    # the containers that use it, running or stopped. An image's repository,
    # tag and digest are what the compose file names in public; no label,
    # environment, command or layer is read.
    echo "## Docker disk use"
    echo
    echo "| Type | Total | Active | Size | Reclaimable |"
    echo "| --- | --- | --- | --- | --- |"
    docker system df --format '| {{.Type}} | {{.TotalCount}} | {{.Active}} | {{.Size}} | {{.Reclaimable}} |'
    echo
    # Each container's image id, name and state, one per line, kept in a
    # variable: this check writes no file.
    uses="$(docker ps -a --format '{{.ID}} {{.Names}} {{.State}}' | while read -r id name state; do
        echo "$(docker inspect -f '{{.Image}}' "$id") $name $state"
    done)"
    # Every image, `--all` (#6178): after the first prune, `docker system df`
    # still counted 14 images and 50 GB reclaimable while the default listing
    # showed 11, so the listing alone hid what held the disk. Each row says
    # whether the default listing shows it, and the three counts below say
    # whether even `--all` falls short.
    rows="$(docker images --all --digests --no-trunc --format '{{.ID}} {{.Repository}} {{.Tag}} {{.Digest}} {{.Size}} {{.CreatedSince}}')"
    listed="$(docker images --no-trunc --format '{{.ID}}' | sort -u)"
    df_total="$(docker system df --format '{{.Type}} {{.TotalCount}}' | awk '$1 == "Images" { print $2 }')"
    echo "## Images"
    echo
    echo "| Repository | Tag | Digest | Image id | Size | Created | Used by | Hidden by default |"
    echo "| --- | --- | --- | --- | --- | --- | --- | --- |"
    printf '%s\n' "$rows" \
        | USES="$uses" LISTED="$listed" awk '
            BEGIN {
                n = split(ENVIRON["USES"], L, "\n")
                for (j = 1; j <= n; j++) {
                    if (split(L[j], f, " ") != 3) continue
                    prev = (f[1] in u) ? u[f[1]] ", " : ""
                    u[f[1]] = prev f[2] " (" f[3] ")"
                }
                m = split(ENVIRON["LISTED"], S, "\n")
                for (j = 1; j <= m; j++) if (S[j] != "") shown[S[j]] = 1
            }
            NF {
                id = $1; repo = none($2); tag = none($3); dig = $4; size = $5
                created = ""; for (i = 6; i <= NF; i++) created = created (6 < i ? " " : "") $i
                printf "| %s | %s | %s | %s | %s | %s | %s | %s |\n", repo, tag, shortd(dig), substr(id, 8, 12), size, created, (id in u ? u[id] : "**none**"), (id in shown ? "-" : "**yes**")
            }
            function shortd(d) { return d ~ /^sha256:/ ? substr(d, 8, 12) : "-" }
            function none(v) { return v ~ /^<none/ ? "-" : v }
        '
    echo
    n_listed="$(printf '%s\n' "$listed" | awk 'NF' | wc -l | tr -d ' ')"
    n_all="$(printf '%s\n' "$rows" | awk 'NF { print $1 }' | sort -u | wc -l | tr -d ' ')"
    echo "Images: $n_listed in the default listing, $n_all with \`--all\`, ${df_total:-unknown} in the disk summary."
    if [ -n "$df_total" ] && [ "$n_all" -lt "$df_total" ]; then
        echo "**$((df_total - n_all)) image(s) are in neither listing**, so this check cannot name them."
    fi
    echo
    echo "An image used by no container, running or stopped, is what a prune of unused images would remove."
    ;;

knowledge-index)
    # Whether every evidence PDF the index should hold is in it (document
    # parsing). A large PDF can outlast the parser's deadline, and the job that
    # gave up leaves nothing behind but a log line, so this counts what is
    # missing from the tables themselves. "Should hold" is the reader's own rule
    # (readFileRecord in src/app-layer/services/knowledge-sources.ts): stored,
    # not found infected, not deleted, not replaced by a newer version, and held by
    # live evidence. Counts per size band only: a file's name, id, tenant and
    # exact size are the tenant's, and this log is public.
    echo "## Evidence PDFs in the knowledge index"
    echo
    echo "A file the index should hold is stored, not found infected, current, and held by live evidence."
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT size_band,
  count(*) AS should_be_indexed,
  count(*) FILTER (WHERE 0 < chunks) AS indexed,
  count(*) FILTER (WHERE 0 < chunks AND chunks_with_page = chunks) AS indexed_with_pages,
  count(*) FILTER (WHERE chunks = 0) AS not_indexed
FROM (
  SELECT CASE WHEN f."sizeBytes" < 102400 THEN '1: under 100 KB'
              WHEN f."sizeBytes" < 1048576 THEN '2: 100 KB to 1 MB'
              ELSE '3: 1 MB and over' END AS size_band,
    (SELECT count(*) FROM "KnowledgeChunk" c
      WHERE c."tenantId" = f."tenantId" AND c."sourceModel" = 'FileRecord' AND c."sourceId" = f.id) AS chunks,
    (SELECT count(c.page) FROM "KnowledgeChunk" c
      WHERE c."tenantId" = f."tenantId" AND c."sourceModel" = 'FileRecord' AND c."sourceId" = f.id) AS chunks_with_page
  FROM "FileRecord" f
  WHERE f."mimeType" = 'application/pdf' AND f.status = 'STORED' AND f."deletedAt" IS NULL AND f."scanStatus" != 'INFECTED'
    AND NOT EXISTS (SELECT 1 FROM "FileRecord" n WHERE n."tenantId" = f."tenantId" AND n."previousFileRecordId" = f.id)
    AND EXISTS (SELECT 1 FROM "Evidence" e WHERE e."tenantId" = f."tenantId" AND e."fileRecordId" = f.id
      AND e."deletedAt" IS NULL AND e."isArchived" = false)
) files GROUP BY size_band ORDER BY size_band;
SELECT c."sourceModel" AS source,
  count(*) AS passages,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "KnowledgeChunkEmbedding" v
    WHERE v."tenantId" = c."tenantId" AND v."chunkId" = c.id AND v."contentHash" = c."contentHash")) AS passages_with_a_vector
FROM "KnowledgeChunk" c GROUP BY 1 ORDER BY 1;
SQL
    ;;

evidence-gap-prevalence)
    # Does last-support loss happen on real tenants, and how often (reasoning
    # roadmap, F1)? The rules are the projection's
    # (src/app-layer/services/evidence-gap-projection.ts): evidence counts while
    # it is approved, not archived, not deleted and not expired; the retention
    # sweep archives it once its date has passed, and the stale-review sweep
    # takes it out once its review date has. One row of counts over every
    # tenant: no tenant, control, framework or evidence is named.
    echo "## Controls that lose their last evidence in the next 30 days"
    echo
    echo "Losing: every item it rests on is archived or expires by then. Due for review: some item is only past its review date by then."
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT count(DISTINCT "tenantId") AS tenants_assessed,
  count(DISTINCT "tenantId") FILTER (WHERE lost) AS tenants_with_a_loss,
  count(DISTINCT "tenantId") FILTER (WHERE lost_or_due AND NOT lost) AS tenants_with_a_review_due,
  count(*) AS controls_with_evidence,
  count(*) FILTER (WHERE lost) AS controls_losing_it,
  count(*) FILTER (WHERE lost_or_due AND NOT lost) AS controls_due_for_review,
  (SELECT count(*) FROM "TenantSecuritySettings" s JOIN "Tenant" t ON t.id = s."tenantId" AND t."deletedAt" IS NULL
    WHERE s."evidenceGapPanelEnabled") AS tenants_with_the_panel_on
FROM (
  SELECT l."tenantId", l."controlId", bool_and(e.gone) AS lost, bool_and(e.gone OR e.due) AS lost_or_due
  FROM "EvidenceControlLink" l
  JOIN "Tenant" t ON t.id = l."tenantId" AND t."deletedAt" IS NULL
  JOIN "Control" c ON c.id = l."controlId" AND c."deletedAt" IS NULL
  JOIN (
    SELECT id, COALESCE("retentionUntil" < at.horizon, false) OR COALESCE("expiredAt" <= at.horizon, false) AS gone,
      COALESCE("nextReviewDate" < at.horizon, false) AS due
    FROM "Evidence", (SELECT now() AT TIME ZONE 'UTC' AS now, now() AT TIME ZONE 'UTC' + interval '30 days' AS horizon) at
    WHERE status = 'APPROVED' AND NOT "isArchived" AND "deletedAt" IS NULL AND ("expiredAt" IS NULL OR at.now < "expiredAt")
  ) e ON e.id = l."evidenceId"
  GROUP BY l."tenantId", l."controlId"
) supported;
SQL
    ;;

evidence-chain-prevalence)
    # How often CRM's invoice evidence chain would have something to say, and how
    # close its reads and two of the evidence-gap panel's are to their limits
    # (reasoning roadmap, F5). The rules are the chain's own
    # (src/lib/crm/invoice-evidence-chain.ts), written a second time in SQL and
    # compared with it by tests/integration/evidence-chain-prevalence-check.test.ts.
    # While the migration that made "CrmInvoiceErpNotice" is not live yet,
    # ERP_ALSO_ISSUED reads NOT ASSESSED and the rest is answered.
    # REVISION_NOT_RECONCILED is not counted: it re-prices each quote and compares
    # the stored PDFs, which SQL cannot do. One row per gap code and one per read:
    # no workspace, customer, quote, invoice, id, date or amount is printed.
    echo "## Gaps CRM's invoice evidence chain would list today"
    echo
    echo "Judged: the entries (for ACCEPTED_NOT_OFFERED, the accepted quotes) that could have the gap, in workspaces whose organization holds CRM and that did not switch it off. The release flag and the paid term are not read here."
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT to_regclass('public."CrmInvoiceErpNotice"') IS NOT NULL AS has_erp_notices \gset
\if :has_erp_notices
\set erp_notices '"CrmInvoiceErpNotice"'
\set erp_statuses '{HANDED_OFF,ISSUING,LINKED,IN_REVIEW,HELD}'
\else
\set erp_notices '(SELECT NULL::text AS "tenantId", NULL::text AS "intentId", NULL::text AS "issuerDocumentId", NULL::timestamp AS "settledAt" WHERE false)'
\set erp_statuses '{}'
\endif
SELECT codes.gap,
  count(DISTINCT e."tenantId") AS workspaces_judged,
  count(e.id) AS judged,
  CASE WHEN count(e.id) = 0 THEN 'NOT ASSESSED' WHEN codes.gap = 'REVISION_NOT_RECONCILED' THEN 'NOT COUNTED'
    ELSE count(DISTINCT e."tenantId") FILTER (WHERE e.listed)::text END AS workspaces_with_it,
  CASE WHEN count(e.id) = 0 THEN 'NOT ASSESSED' WHEN codes.gap = 'REVISION_NOT_RECONCILED' THEN 'NOT COUNTED'
    ELSE count(e.id) FILTER (WHERE e.listed)::text END AS would_be_listed
FROM (VALUES
  (1, 'ATTEMPT_UNRESOLVED', '{HANDED_OFF,ISSUING,LINKED,IN_REVIEW}'::text[]),
  (2, 'ERP_ALSO_ISSUED', :'erp_statuses'),
  (3, 'IN_REVIEW_OPEN', '{HANDED_OFF,ISSUING,LINKED,IN_REVIEW}'),
  (4, 'HANDED_OFF_NO_LINK', '{HANDED_OFF}'),
  (5, 'ISSUING_NO_INVOICE', '{ISSUING}'),
  (6, 'ACCEPTED_NOT_OFFERED', '{ACCEPTED}'),
  (7, 'LINKED_NO_RECORD', '{LINKED}'),
  (8, 'REVISION_NOT_RECONCILED', '{HANDED_OFF,ISSUING,IN_REVIEW}')
) codes(place, gap, statuses)
LEFT JOIN (
  SELECT i."tenantId", i.id, i.status::text AS status, found.gap, found.listed
  FROM "CrmInvoiceIntent" i
  CROSS JOIN (SELECT now() AT TIME ZONE 'UTC' AS now) at
  CROSS JOIN LATERAL (VALUES
    ('ATTEMPT_UNRESOLVED', EXISTS (SELECT 1 FROM "CrmInvoiceAttempt" a WHERE a."tenantId" = i."tenantId" AND a."intentId" = i.id
      AND (a.state = 'UNKNOWN' OR (a.state = 'DISPATCHING' AND a."dispatchedAt" <= at.now - interval '120 seconds')))),
    ('ERP_ALSO_ISSUED', EXISTS (SELECT 1 FROM :erp_notices n WHERE n."tenantId" = i."tenantId" AND n."intentId" = i.id AND n."settledAt" IS NULL)),
    ('IN_REVIEW_OPEN', EXISTS (SELECT 1 FROM "CrmInvoiceLink" l WHERE l."tenantId" = i."tenantId" AND l."intentId" = i.id AND l.state = 'IN_REVIEW')),
    ('HANDED_OFF_NO_LINK', NOT EXISTS (SELECT 1 FROM "CrmInvoiceLink" l WHERE l."tenantId" = i."tenantId" AND l."intentId" = i.id AND l.state = 'EFFECTIVE')
      AND COALESCE((SELECT min(v."createdAt") FROM "CrmInvoiceIntentEvent" v WHERE v."tenantId" = i."tenantId" AND v."intentId" = i.id AND v.kind = 'HANDED_OFF'),
        i."issuerLockedAt") <= at.now - interval '14 days'),
    ('ISSUING_NO_INVOICE', NOT EXISTS (SELECT 1 FROM "CrmInvoiceAttempt" a WHERE a."tenantId" = i."tenantId" AND a."intentId" = i.id AND a.state IN ('DISPATCHING', 'UNKNOWN'))
      AND COALESCE((SELECT CASE WHEN a.state IN ('REFUSED', 'NOT_SENT', 'RESOLVED_NOT_ISSUED') THEN COALESCE(a."resolvedAt", a."answeredAt", a."dispatchedAt") ELSE 'infinity' END
        FROM "CrmInvoiceAttempt" a WHERE a."tenantId" = i."tenantId" AND a."intentId" = i.id ORDER BY a."attemptNumber" DESC LIMIT 1),
        i."issuerLockedAt") <= at.now - interval '14 days'),
    ('LINKED_NO_RECORD', EXISTS (SELECT 1 FROM "CrmInvoiceLink" l WHERE l."tenantId" = i."tenantId" AND l."intentId" = i.id AND l.state = 'EFFECTIVE'
      AND l."recordedAt" <= at.now - interval '7 days'
      AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceBalanceObservation" o WHERE o."tenantId" = l."tenantId" AND o."linkId" = l.id AND o."unpaidMinor" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceBalanceObservation" c WHERE c."tenantId" = o."tenantId" AND c."correctsObservationId" = o.id))
      AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceStatusFact" f WHERE f."tenantId" = l."tenantId" AND f."linkId" = l.id AND f."factKind" != 'RETRACTED'
        AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceStatusFact" r WHERE r."tenantId" = f."tenantId" AND r."retractsFactId" = f.id)))),
    ('REVISION_NOT_RECONCILED', NULL)
  ) found(gap, listed)
  UNION ALL
  SELECT r."tenantId", r.id, 'ACCEPTED', 'ACCEPTED_NOT_OFFERED', r."statusChangedAt" <= now() AT TIME ZONE 'UTC' - interval '14 days'
  FROM "CrmQuoteRevision" r
  JOIN "CrmQuote" q ON q."tenantId" = r."tenantId" AND q.id = r."quoteId"
  JOIN "CrmDeal" d ON d."tenantId" = q."tenantId" AND d.id = q."dealId"
  JOIN "CrmStage" s ON s."tenantId" = d."tenantId" AND s.id = d."stageId" AND s.kind != 'LOST'
  JOIN "CrmAccount" a ON a."tenantId" = d."tenantId" AND a.id = d."accountId" AND a.visibility = 'TEAM'
  WHERE r.status = 'ACCEPTED'
    AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent" i WHERE i."tenantId" = r."tenantId" AND i."revisionId" = r.id)
    AND COALESCE((SELECT bool_or(o.status != 'CANCELLED') FROM "CrmSalesOrder" o WHERE o."tenantId" = r."tenantId" AND o."revisionId" = r.id), true)
) e ON e.gap = codes.gap AND e.status = ANY (codes.statuses) AND EXISTS (
  SELECT 1 FROM "Tenant" t JOIN "OrganizationModuleGrant" g ON g."organizationId" = t."organizationId" AND g.module = 'CRM' AND g."revokedAt" IS NULL
  WHERE t.id = e."tenantId" AND t."deletedAt" IS NULL
    AND NOT EXISTS (SELECT 1 FROM "TenantModuleOptOut" x WHERE x."tenantId" = t.id AND x.module = 'CRM'))
GROUP BY codes.place, codes.gap ORDER BY codes.place;
SELECT limits.answer, limits.read, limits.most AS rows_it_takes,
  count(w."tenantId") AS workspaces_looked_at,
  count(n."tenantId") AS workspaces_with_rows,
  CASE WHEN count(w."tenantId") = 0 THEN 'NOT ASSESSED' ELSE count(*) FILTER (WHERE limits.most / 2 < n.found)::text END AS past_half,
  CASE WHEN count(w."tenantId") = 0 THEN 'NOT ASSESSED' ELSE count(*) FILTER (WHERE limits.most < n.found)::text END AS cut
FROM (VALUES
  (1, 'evidence chain', 'handedOff', 2000), (2, 'evidence chain', 'events', 2000), (3, 'evidence chain', 'attempts', 2000),
  (4, 'evidence chain', 'issuing', 2000), (5, 'evidence chain', 'erpInvoices', 2000), (6, 'evidence chain', 'reviewLinks', 2000), (7, 'evidence chain', 'recordLinks', 2000),
  (8, 'evidence chain', 'observations', 20000), (9, 'evidence chain', 'facts', 20000),
  (10, 'evidence chain', 'reconcile', 200), (11, 'evidence chain', 'offers', 200),
  (12, 'evidence-gap panel', 'evidence', 5000), (13, 'evidence-gap panel', 'evidenceLinks', 10000)
) limits(place, answer, read, most)
LEFT JOIN (
  SELECT answers.answer, t.id AS "tenantId"
  FROM "Tenant" t CROSS JOIN (VALUES ('evidence chain'), ('evidence-gap panel')) answers(answer)
  WHERE t."deletedAt" IS NULL AND (answers.answer = 'evidence-gap panel' OR (
    EXISTS (SELECT 1 FROM "OrganizationModuleGrant" g WHERE g."organizationId" = t."organizationId" AND g.module = 'CRM' AND g."revokedAt" IS NULL)
    AND NOT EXISTS (SELECT 1 FROM "TenantModuleOptOut" x WHERE x."tenantId" = t.id AND x.module = 'CRM')))
) w ON w.answer = limits.answer
LEFT JOIN (
  SELECT r.read, r."tenantId", count(*) AS found
  FROM (
    SELECT i."tenantId", k.read FROM "CrmInvoiceIntent" i CROSS JOIN LATERAL (
      SELECT 'handedOff' AS read UNION ALL
      SELECT 'events' FROM "CrmInvoiceIntentEvent" v WHERE v."tenantId" = i."tenantId" AND v."intentId" = i.id AND v.kind = 'HANDED_OFF') k
    WHERE i.status = 'HANDED_OFF'
      AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceLink" l WHERE l."tenantId" = i."tenantId" AND l."intentId" = i.id AND l.state = 'EFFECTIVE')
    UNION ALL
    SELECT "tenantId", 'attempts' FROM "CrmInvoiceAttempt" WHERE state IN ('DISPATCHING', 'UNKNOWN')
    UNION ALL
    SELECT i."tenantId", 'issuing' FROM "CrmInvoiceIntent" i WHERE i.status = 'ISSUING'
      AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceAttempt" a WHERE a."tenantId" = i."tenantId" AND a."intentId" = i.id AND a.state IN ('DISPATCHING', 'UNKNOWN'))
    UNION ALL
    SELECT n."tenantId", 'erpInvoices' FROM :erp_notices n WHERE n."settledAt" IS NULL
    UNION ALL
    SELECT "tenantId", 'reviewLinks' FROM "CrmInvoiceLink" WHERE state = 'IN_REVIEW'
    UNION ALL
    SELECT l."tenantId", k.read FROM "CrmInvoiceLink" l
    JOIN "CrmInvoiceIntent" i ON i."tenantId" = l."tenantId" AND i.id = l."intentId" AND i.status = 'LINKED'
    CROSS JOIN LATERAL (SELECT count(*) AS n, count("correctsObservationId") AS taken_back FROM "CrmInvoiceBalanceObservation" o WHERE o."tenantId" = l."tenantId" AND o."linkId" = l.id) o
    CROSS JOIN LATERAL (SELECT count(*) AS n, count("retractsFactId") AS taken_back FROM "CrmInvoiceStatusFact" f WHERE f."tenantId" = l."tenantId" AND f."linkId" = l.id) f
    CROSS JOIN LATERAL (
      SELECT 'recordLinks' AS read UNION ALL SELECT 'observations' FROM generate_series(1, o.n) UNION ALL SELECT 'facts' FROM generate_series(1, f.n)) k
    WHERE l.state = 'EFFECTIVE' AND l."recordedAt" <= now() AT TIME ZONE 'UTC' - interval '7 days'
      AND (o.n + f.n = 0 OR 0 < o.taken_back + f.taken_back)
    UNION ALL
    SELECT "tenantId", 'reconcile' FROM "CrmInvoiceIntent" WHERE status IN ('HANDED_OFF', 'ISSUING', 'IN_REVIEW')
    UNION ALL
    SELECT r."tenantId", 'offers' FROM "CrmQuoteRevision" r
    JOIN "CrmQuote" q ON q."tenantId" = r."tenantId" AND q.id = r."quoteId"
    JOIN "CrmDeal" d ON d."tenantId" = q."tenantId" AND d.id = q."dealId"
    JOIN "CrmStage" s ON s."tenantId" = d."tenantId" AND s.id = d."stageId" AND s.kind != 'LOST'
    JOIN "CrmAccount" a ON a."tenantId" = d."tenantId" AND a.id = d."accountId" AND a.visibility = 'TEAM'
    WHERE r.status = 'ACCEPTED' AND r."statusChangedAt" <= now() AT TIME ZONE 'UTC' - interval '14 days'
      AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent" i WHERE i."tenantId" = r."tenantId" AND i."revisionId" = r.id)
      AND COALESCE((SELECT bool_or(o.status != 'CANCELLED') FROM "CrmSalesOrder" o WHERE o."tenantId" = r."tenantId" AND o."revisionId" = r.id), true)
    UNION ALL
    SELECT e."tenantId", k.read FROM "Evidence" e CROSS JOIN LATERAL (
      SELECT 'evidence' AS read UNION ALL
      SELECT 'evidenceLinks' FROM "EvidenceControlLink" l JOIN "Control" c ON c.id = l."controlId" AND c."deletedAt" IS NULL
      WHERE l."tenantId" = e."tenantId" AND l."evidenceId" = e.id) k
    WHERE e.status = 'APPROVED' AND NOT e."isArchived" AND e."deletedAt" IS NULL AND (e."expiredAt" IS NULL OR now() AT TIME ZONE 'UTC' < e."expiredAt")
  ) r
  GROUP BY 1, 2
) n ON n.read = limits.read AND n."tenantId" = w."tenantId"
GROUP BY limits.place, limits.answer, limits.read, limits.most ORDER BY limits.place;
SELECT count(*) FILTER (WHERE x.what = 'answer') AS erp_invoices_only_in_the_audit_log,
  count(*) FILTER (WHERE x.what = 'held') AS entries_held_for_erp_figures_with_no_notice,
  count(DISTINCT x."tenantId") AS workspaces_with_either
FROM (
  SELECT DISTINCT l."tenantId", 'answer' AS what, jsonb_extract_path_text(l."detailsJson", 'issuerDocumentId') AS ref
  FROM "AuditLog" l WHERE l.action = 'CRM_INVOICE_ERP_ISSUED_NOT_APPLIED'
    AND NOT EXISTS (SELECT 1 FROM :erp_notices n WHERE n."tenantId" = l."tenantId" AND n."issuerDocumentId" = jsonb_extract_path_text(l."detailsJson", 'issuerDocumentId'))
  UNION ALL
  SELECT i."tenantId", 'held', i.id
  FROM "CrmInvoiceIntent" i WHERE i.status = 'HELD' AND i."holdReasonCode" = 'ERP_FIGURES_DIFFER'
    AND NOT EXISTS (SELECT 1 FROM :erp_notices n WHERE n."tenantId" = i."tenantId" AND n."intentId" = i.id)
) x JOIN "Tenant" t ON t.id = x."tenantId" AND t."deletedAt" IS NULL;
SQL
    echo "Cut: the workspaces where that read would stop at its limit if the answer were asked for now. The chain would then say its list is partial (reconcile, offers) or give no list; the panel would give none."
    echo
    echo "The last line: invoices ERP issued that an entry could not take, recorded before CRM kept a notice of them. ERP does not tell CRM again, so nothing names or blocks them. ERP may have voided some since."
    echo
    echo "Looked at: for the chain, every workspace whose organization holds CRM and that did not switch it off, released to it or not; for the panel, every workspace, with the panel on or off. Here NOT ASSESSED means there was no such workspace. The panel's other reads can be cut too and are not counted."
    ;;

firm-leavers)
    # Infleqt Audit 5H (#6249). Until #6833 (26 December 2026) somebody who left
    # an audit firm, or moved down to its staff, could keep a client's workspace:
    # leaving took only the memberships that still looked the way the firm had
    # made them. A leftover is an ACTIVE membership of a live client, in a role
    # that is the firm's (not a Client's, an External auditor's or a project guest's), held by
    # somebody the firm's organization does not hold, that was there when they
    # left: it carries the firm's tag, or it is older than their removal in the
    # firm's own trail. One made after that came from an invitation on the
    # client's own Members page or from SCIM, so it is counted apart.
    #
    # Since 29 December 2026 the act that ends a membership stops the API keys
    # and pack links that person made. Those of people who had left before go on
    # working until somebody stops them (Members, "Keys and links of people who
    # have left"), and are counted. A SCIM token goes on, and an older one names
    # no maker, so every live one is counted.
    echo "## People who left an audit firm and still open one of its clients"
    echo
    echo "still_there_after_leaving should be 0. The rest is for the firm to look at, and may be right."
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT (SELECT count(*) FROM "Organization" WHERE "productEdition" = 'AUDIT') AS audit_firms,
  count(DISTINCT m."tenantId") AS clients_with_people,
  count(*) AS memberships,
  count(*) FILTER (WHERE m.firm_role IS NULL AND m.from_before_leaving) AS still_there_after_leaving,
  count(*) FILTER (WHERE m.firm_role IS NULL AND NOT m.from_before_leaving) AS others_outside_the_firm,
  count(*) FILTER (WHERE m.firm_role = 'ORG_READER' AND (m.role = 'OWNER' OR NOT m.tagged)) AS staff_outside_the_team_panel,
  (SELECT count(*) FROM "TenantApiKey" k
    JOIN "Tenant" t ON t.id = k."tenantId" AND t."deletedAt" IS NULL
    JOIN "Organization" o ON o.id = t."organizationId" AND o."productEdition" = 'AUDIT'
    WHERE k."revokedAt" IS NULL AND (k."expiresAt" IS NULL OR now() AT TIME ZONE 'UTC' < k."expiresAt")
      AND NOT EXISTS (SELECT 1 FROM "TenantMembership" a
        WHERE a."tenantId" = k."tenantId" AND a."userId" = k."createdById" AND a.status = 'ACTIVE')) AS keys_of_people_who_left,
  (SELECT count(*) FROM "AuditPackShare" s
    JOIN "AuditPack" p ON p.id = s."auditPackId" AND p."deletedAt" IS NULL
    JOIN "Tenant" t ON t.id = s."tenantId" AND t."deletedAt" IS NULL
    JOIN "Organization" o ON o.id = t."organizationId" AND o."productEdition" = 'AUDIT'
    WHERE s."revokedAt" IS NULL AND now() AT TIME ZONE 'UTC' < s."expiresAt"
      AND NOT EXISTS (SELECT 1 FROM "TenantMembership" a
        WHERE a."tenantId" = s."tenantId" AND a."userId" = s."createdByUserId" AND a.status = 'ACTIVE')) AS pack_links_of_people_who_left,
  (SELECT count(*) FROM "TenantScimToken" c
    JOIN "Tenant" t ON t.id = c."tenantId" AND t."deletedAt" IS NULL
    JOIN "Organization" o ON o.id = t."organizationId" AND o."productEdition" = 'AUDIT'
    WHERE c."revokedAt" IS NULL) AS scim_tokens
FROM (
  SELECT tm."tenantId", tm.role, om.role AS firm_role, tm."provisionedByOrgId" IS NOT DISTINCT FROM o.id AS tagged,
    tm."provisionedByOrgId" IS NOT DISTINCT FROM o.id OR EXISTS (SELECT 1 FROM "OrgAuditLog" l
      WHERE l."organizationId" = o.id AND l."targetUserId" = tm."userId" AND l.action = 'ORG_MEMBER_REMOVED'
        AND tm."createdAt" < l."occurredAt") AS from_before_leaving
  FROM "TenantMembership" tm
  JOIN "Tenant" t ON t.id = tm."tenantId" AND t."deletedAt" IS NULL
  JOIN "Organization" o ON o.id = t."organizationId" AND o."productEdition" = 'AUDIT'
  LEFT JOIN "OrgMembership" om ON om."organizationId" = o.id AND om."userId" = tm."userId"
  WHERE tm.status = 'ACTIVE' AND tm.role NOT IN ('EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST')
) m;
SQL
    echo
    echo "What removes a leftover: on the firm's own Members page a Partner clicks Add member, adds the person as an Auditor, then Remove. That ends every client they hold. Keys, links and tokens are revoked in the client's workspace: on its API keys page, on the audit pack, on its SCIM page. This check changes nothing."
    ;;

audit-domain)
    # Infleqt Audit 5a (#6246): is the domain served, and are client files
    # limited. Prints addresses, status codes and shapes; never a
    # value that could be a secret (a sender is reduced to its domain, a
    # scanner host to set or unset).
    echo "## The audit domain"
    echo
    domain_table audit.infleqt.io
    echo
    echo "## The app's settings for the domain and for client files"
    echo
    echo "| Setting | Shape |"
    echo "| --- | --- |"
    docker exec "$(need app)" node -e "$AUDIT_DOMAIN_SHAPES"
    echo
    echo "## The virus scanner (the project module's files only)"
    echo
    id="$(container clamav)"
    if [ -z "$id" ]; then echo "no running clamav container"
    else echo "clamav health: $(docker inspect -f '{{.State.Health.Status}}' "$id")"
    fi
    ;;

app-domain)
    # The move to app.infleqt.io: is the new name served, and what is tied to the
    # old one. A passkey works only on the host it was made on; a customer's SAML
    # or OIDC set-up holds our callback address; a SharePoint subscription and a
    # peer agent keep the address they were given. One row of counts over every
    # workspace that is not deleted: none is named, and no address is printed.
    echo "## The new address"
    echo
    domain_table app.infleqt.io
    echo
    echo "## What is tied to the old address"
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -x -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT count(*) FILTER (WHERE held.old_host) AS passkeys_on_the_old_host,
  count(*) FILTER (WHERE held.new_host) AS passkeys_on_the_new_host,
  count(DISTINCT (held."userId", held."tenantId")) FILTER (WHERE held.old_host AND NOT held.other_way) AS people_with_only_an_old_passkey,
  (SELECT count(*) FROM "TenantIdentityProvider" p JOIN "Tenant" t ON t.id = p."tenantId" AND t."deletedAt" IS NULL
    WHERE p."isEnabled" AND p.type = 'SAML') AS saml_sign_ins,
  (SELECT count(*) FROM "TenantIdentityProvider" p JOIN "Tenant" t ON t.id = p."tenantId" AND t."deletedAt" IS NULL
    WHERE p."isEnabled" AND p.type = 'OIDC') AS oidc_sign_ins,
  (SELECT count(*) FROM "TenantScimToken" c JOIN "Tenant" t ON t.id = c."tenantId" AND t."deletedAt" IS NULL
    WHERE c."revokedAt" IS NULL) AS scim_tokens,
  (SELECT count(*) FROM "Policy" d JOIN "Tenant" t ON t.id = d."tenantId" AND t."deletedAt" IS NULL
    WHERE d."spSubscriptionId" IS NOT NULL) AS sharepoint_subscriptions,
  (SELECT count(*) FROM "A2aPeer" a JOIN "Tenant" t ON t.id = a."tenantId" AND t."deletedAt" IS NULL) AS peer_agents,
  (SELECT count(*) FROM "NotificationOutbox" n WHERE n.status = 'PENDING') AS emails_waiting
FROM (
  SELECT k."userId", k."tenantId", k."rpId" = 'app.inflect.bg' AS old_host, k."rpId" = 'app.infleqt.io' AS new_host,
    EXISTS (SELECT 1 FROM "UserMfaEnrollment" e
      WHERE e."userId" = k."userId" AND e."tenantId" = k."tenantId" AND e."isVerified")
    OR EXISTS (SELECT 1 FROM "UserPasskey" o
      WHERE o."userId" = k."userId" AND o."tenantId" = k."tenantId" AND o."rpId" = 'app.infleqt.io') AS other_way
  FROM "UserPasskey" k JOIN "Tenant" t ON t.id = k."tenantId" AND t."deletedAt" IS NULL
) held;
SQL
    ;;

pm-without-subscription)
    # Which organizations still hold the project module (Islestone) by their
    # grant alone, with no subscription that covers it: they keep it in full and
    # free of charge until they are given one (awaitsSubscription,
    # src/lib/billing/module-plans.ts). A subscription in any state counts as
    # one. One row of counts over every organization: none is named.
    echo "## Organizations holding the project module without a subscription"
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT count(*) AS organizations_with_a_live_grant,
  count(*) FILTER (WHERE NOT subscribed) AS without_a_subscription,
  count(*) FILTER (WHERE NOT subscribed AND in_use) AS of_those_with_a_workspace
FROM (
  SELECT EXISTS (SELECT 1 FROM "OrganizationModuleSubscription" s WHERE s."organizationId" = g."organizationId" AND s.offer = 'PM') AS subscribed,
    EXISTS (SELECT 1 FROM "Tenant" t WHERE t."organizationId" = g."organizationId" AND t."deletedAt" IS NULL) AS in_use
  FROM "OrganizationModuleGrant" g WHERE g.module = 'PM' AND g."revokedAt" IS NULL
) held;
SQL
    ;;
nis-pairing-effect)
    # What would move if NIS2's two representations, the directive's articles a
    # workspace installs and the library's twelve domains the mappings are
    # written against, both counted in coverage (owner decision of 31 December
    # 2026: figures first, nothing changes until a yes). The rules are
    # `computeInheritedCoverage`'s and, for the pairs, those of
    # src/app-layer/services/paired-requirement-reach.ts; written a second time
    # in SQL and compared with both by
    # tests/integration/nis-pairing-effect-check.test.ts. The pairs are the
    # table in src/app-layer/domain/mapping-report-alignment.ts, compared by
    # tests/guards/vm-check-workflow.test.ts. Counts over every live workspace:
    # no workspace, control, framework name or code is printed.
    echo "## NIS2 counted in both of its representations: today, and if they were paired"
    echo
    echo "NIS2 is stored twice: as the articles a workspace installs (the catalogue row) and as the library's twelve domains (the library row), which every mapping is written against. A workspace holds NIS2 when a control of its own, not deleted, is linked to one of its requirements."
    echo "The coverage percentage a customer sees moves only where own_control_now and own_control_then differ. Everything else below is the 'reached from your other frameworks' figures beside it."
    echo
    # A cancelled job leaves its query running on the server, so the server stops it.
    { docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=60s' "$(need postgres)" \
        sh -c 'psql -X -q -x -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' 2>&1 <<'SQL'
SELECT count(*) AS live_workspaces,
  count(*) FILTER (WHERE catalogue OR library) AS holding_nis2,
  count(*) FILTER (WHERE catalogue AND NOT library) AS catalogue_row_only,
  count(*) FILTER (WHERE library AND NOT catalogue) AS library_row_only,
  count(*) FILTER (WHERE catalogue AND library) AS both_rows,
  (SELECT count(*) FROM "RequirementMapping" m JOIN "FrameworkRequirement" r ON r.id = m."targetRequirementId" AND r."deprecatedAt" IS NULL
    JOIN "Framework" f ON f.id = r."frameworkId" AND f."sourceUrn" = 'urn:inflect:library:nis2-2022'
    WHERE m."validTo" IS NULL OR now() AT TIME ZONE 'UTC' < m."validTo") AS mappings_into_nis2,
  (SELECT count(*) FROM "RequirementMapping" m JOIN "FrameworkRequirement" r ON r.id = m."sourceRequirementId"
    JOIN "Framework" f ON f.id = r."frameworkId" AND f."sourceUrn" = 'urn:inflect:library:nis2-2022'
    WHERE m."validTo" IS NULL OR now() AT TIME ZONE 'UTC' < m."validTo") AS mappings_out_of_nis2
FROM (
  SELECT COALESCE(l.catalogue, false) AS catalogue, COALESCE(l.library, false) AS library
  FROM "Tenant" t LEFT JOIN (
    SELECT l."tenantId", bool_or(EXISTS (SELECT 1 FROM "FrameworkPack" p WHERE p."frameworkId" = f.id)) AS catalogue,
      bool_or(NOT EXISTS (SELECT 1 FROM "FrameworkPack" p WHERE p."frameworkId" = f.id)) AS library
    FROM "ControlRequirementLink" l
    JOIN "Control" c ON c.id = l."controlId" AND c."deletedAt" IS NULL
    JOIN "FrameworkRequirement" r ON r.id = l."requirementId" AND r."deprecatedAt" IS NULL
    JOIN "Framework" f ON f.id = r."frameworkId" AND f."sourceUrn" = 'urn:inflect:library:nis2-2022'
    GROUP BY l."tenantId"
  ) l ON l."tenantId" = t.id
  WHERE t."deletedAt" IS NULL
) held;
SELECT views.figures_for, pairings.articles_counted, count(w.tenant) AS workspaces_counted,
  count(*) FILTER (WHERE w.any_control) AS of_them_with_any_control,
  count(*) FILTER (WHERE w.any_framework) AS of_them_with_any_framework,
  CASE WHEN count(w.tenant) = 0 THEN 'NOT ASSESSED' ELSE sum(w.total)::text END AS requirements_added_up,
  CASE WHEN count(w.tenant) = 0 THEN 'NOT ASSESSED' ELSE sum(w.direct_0)::text END AS own_control_now,
  CASE WHEN count(w.tenant) = 0 THEN 'NOT ASSESSED' ELSE sum(w.direct_1)::text END AS own_control_then,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN sum(w.reached_0)::text ELSE 'NOT ASSESSED' END AS reached_now,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN sum(w.reached_1)::text ELSE 'NOT ASSESSED' END AS reached_then,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN sum(w.partly_0)::text ELSE 'NOT ASSESSED' END AS partly_covered_now,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN sum(w.partly_1)::text ELSE 'NOT ASSESSED' END AS partly_covered_then,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN count(*) FILTER (WHERE w.changed = 0)::text ELSE 'NOT ASSESSED' END AS workspaces_0_changes,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN count(*) FILTER (WHERE w.changed BETWEEN 1 AND 2)::text ELSE 'NOT ASSESSED' END AS workspaces_1_2_changes,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN count(*) FILTER (WHERE w.changed BETWEEN 3 AND 5)::text ELSE 'NOT ASSESSED' END AS workspaces_3_5_changes,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN count(*) FILTER (WHERE 5 < w.changed)::text ELSE 'NOT ASSESSED' END AS workspaces_6_or_more_changes,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN max(w.changed)::text ELSE 'NOT ASSESSED' END AS most_changes_in_one_workspace,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN count(*) FILTER (WHERE w.changed = 0 AND 0 < w.more_lines)::text ELSE 'NOT ASSESSED' END AS workspaces_with_more_lines_only,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN count(*) FILTER (WHERE w.read_cut)::text ELSE 'NOT ASSESSED' END AS workspaces_past_a_read_limit,
  CASE WHEN COALESCE(bool_and(w.in_force), false) THEN count(*) FILTER (WHERE w.hints_cut)::text ELSE 'NOT ASSESSED' END AS workspaces_past_the_list_limit
FROM (VALUES (1, 'NIS2, where it is held'), (2, 'NIS2, where it is not held'), (3, 'other frameworks, where NIS2 is held'), (4, 'all of these, each workspace once')) views(place, figures_for)
CROSS JOIN (VALUES (1, 'the ten that are a whole library row'), (2, 'those, and the five that are part of one')) pairings(s, articles_counted)
LEFT JOIN (
  WITH pair(article, library, part) AS (VALUES
    ('Art.20(1)', 'NIS2-GOV', true), ('Art.20(2)', 'NIS2-GOV', true), ('Art.21(2)(a)', 'NIS2-RM', false), ('Art.21(2)(b)', 'NIS2-IR', false),
    ('Art.21(2)(c)', 'NIS2-BC', false), ('Art.21(2)(d)', 'NIS2-SC', false), ('Art.21(2)(e)', 'NIS2-SD', false), ('Art.21(2)(f)', 'NIS2-AS', false),
    ('Art.21(2)(g)', 'NIS2-CH', false), ('Art.21(2)(h)', 'NIS2-CR', false), ('Art.21(2)(i)', 'NIS2-HR', false), ('Art.21(2)(j)', 'NIS2-AM', false),
    ('Art.23(1)', 'NIS2-RE', true), ('Art.23(2)', 'NIS2-RE', true), ('Art.23(3)', 'NIS2-RE', true)
  ),
  -- 0 is today, 1 follows the whole pairs, 2 the part-of pairs too.
  scenario(s) AS (VALUES (0), (1), (2)),
  followed AS (SELECT s, pair.* FROM scenario JOIN pair ON 0 < s AND (s = 2 OR NOT part)),
  fw AS (
    SELECT id, "retiredAt", COALESCE("sourceUrn", CASE key WHEN 'ISO27001' THEN 'urn:inflect:library:iso27001-2022' WHEN 'SOC2' THEN 'urn:inflect:library:soc2-2017' ELSE 'key:' || key END) AS family,
      EXISTS (SELECT 1 FROM "FrameworkPack" p WHERE p."frameworkId" = f.id) AS installable
    FROM "Framework" f
  ),
  -- Every requirement row under its family and the code both spellings share.
  req AS (
    SELECT r.id, r."frameworkId" AS fid, fw.family, r."deprecatedAt" IS NULL AS live,
      CASE WHEN fw.family = 'urn:inflect:library:iso27001-2022' THEN regexp_replace(r.code, '^A\.(\d+\.\d+)$', '\1') ELSE r.code END AS code
    FROM "FrameworkRequirement" r JOIN fw ON fw.id = r."frameworkId"
  ),
  linked AS (
    SELECT DISTINCT l."tenantId" AS tenant, l."controlId" AS control, req.family, req.code
    FROM "ControlRequirementLink" l
    JOIN "Control" c ON c.id = l."controlId" AND c."deletedAt" IS NULL
    JOIN req ON req.id = l."requirementId" AND req.live
  ),
  workspace AS (
    SELECT t.id AS tenant, EXISTS (SELECT 1 FROM linked l WHERE l.tenant = t.id AND l.family = 'urn:inflect:library:nis2-2022') AS holds,
      EXISTS (SELECT 1 FROM linked l WHERE l.tenant = t.id) AS any_framework,
      EXISTS (SELECT 1 FROM "Control" c WHERE c."tenantId" = t.id AND c."deletedAt" IS NULL) AS any_control
    FROM "Tenant" t WHERE t."deletedAt" IS NULL
  ),
  edge AS (
    SELECT m.id, m.strength, src.family AS from_family, src.code AS from_code, dst.family AS to_family, dst.code AS to_code
    FROM "RequirementMapping" m JOIN req src ON src.id = m."sourceRequirementId" JOIN req dst ON dst.id = m."targetRequirementId" AND dst.live
    WHERE m."validTo" IS NULL OR now() AT TIME ZONE 'UTC' < m."validTo"
  ),
  -- The requirements of the frameworks the Frameworks page lists.
  own AS (
    SELECT req.* FROM req JOIN fw ON fw.id = req.fid AND fw."retiredAt" IS NULL
      AND (fw.installable OR NOT EXISTS (SELECT 1 FROM fw o WHERE o.family = fw.family AND o.installable AND o."retiredAt" IS NULL))
    WHERE req.live
  ),
  -- The obligations each one stands for, and those each mapping's source is held through.
  stands AS (
    SELECT s, own.id, own.fid, own.family, own.code, false AS part FROM scenario CROSS JOIN own
    UNION ALL
    SELECT s, own.id, own.fid, own.family, followed.library, followed.part FROM followed
    JOIN own ON own.family = 'urn:inflect:library:nis2-2022' AND own.code = followed.article
  ),
  starts AS (
    SELECT DISTINCT s, from_family, from_code, from_code AS code, false AS part FROM scenario CROSS JOIN edge
    UNION ALL
    SELECT DISTINCT s, from_family, from_code, followed.article, followed.part FROM followed
    JOIN edge ON edge.from_family = 'urn:inflect:library:nis2-2022' AND edge.from_code = followed.library
  ),
  direct AS (
    SELECT DISTINCT stands.s, linked.tenant, stands.id, stands.fid FROM stands JOIN linked ON linked.family = stands.family AND linked.code = stands.code
  ),
  scoped AS (
    SELECT * FROM own WHERE family IN (SELECT 'urn:inflect:library:nis2-2022' UNION SELECT to_family FROM edge WHERE from_family = 'urn:inflect:library:nis2-2022')
  ),
  -- A mapping about a whole row says less about one part of it (composeMappingStrengths).
  reached AS (
    SELECT stands.s, linked.tenant, stands.id, count(DISTINCT (edge.from_family, edge.from_code, linked.control)) AS lines,
      bool_or(CASE WHEN stands.part THEN edge.strength IN ('EQUAL', 'SUPERSET') WHEN starts.part THEN edge.strength IN ('EQUAL', 'SUBSET') ELSE edge.strength != 'RELATED' END) AS partly
    FROM stands JOIN scoped ON scoped.id = stands.id
    JOIN edge ON edge.to_family = stands.family AND edge.to_code = stands.code
    JOIN starts ON starts.s = stands.s AND starts.from_family = edge.from_family AND starts.from_code = edge.from_code
    JOIN linked ON linked.family = starts.from_family AND linked.code = starts.code
    GROUP BY stands.s, linked.tenant, stands.id
  ),
  -- 3 a control of its own, 2 partly covered, 1 review needed, 0 neither. Stacked and grouped, because
  -- joining what was found to every requirement of every workspace grows with the square of the workspaces.
  state AS (
    SELECT s, tenant, id, max(status) AS status, max(lines) AS lines FROM (
      SELECT s, tenant, scoped.id, 0 AS status, 0 AS lines FROM scenario CROSS JOIN workspace CROSS JOIN scoped
      UNION ALL SELECT direct.s, direct.tenant, direct.id, 3, 0 FROM direct JOIN scoped ON scoped.id = direct.id
      UNION ALL SELECT s, tenant, id, CASE WHEN partly THEN 2 ELSE 1 END, lines FROM reached
    ) found GROUP BY s, tenant, id
  ),
  -- Today's answer beside each other one, in one pass for the same reason.
  beside AS (
    SELECT state.*, first_value(status) OVER today AS status_now, first_value(lines) OVER today AS lines_now
    FROM state WINDOW today AS (PARTITION BY tenant, id ORDER BY s)
  ),
  -- One framework of one workspace: added up before the limits and the groups are joined, which are few.
  page AS (
    SELECT s, tenant, fid, family, count(*) AS total,
      count(*) FILTER (WHERE status_now = 3) AS direct_0, count(*) FILTER (WHERE status = 3) AS direct_1,
      count(*) FILTER (WHERE status_now IN (1, 2)) AS reached_0, count(*) FILTER (WHERE status IN (1, 2)) AS reached_1,
      count(*) FILTER (WHERE status_now = 2) AS partly_0, count(*) FILTER (WHERE status = 2) AS partly_1,
      count(*) FILTER (WHERE status_now != status) AS changed, sum(lines - lines_now) AS more_lines
    FROM beside JOIN scoped ON scoped.id = beside.id WHERE 0 < s GROUP BY s, tenant, fid, family
  ),
  -- Which directions have a mapping in force at all.
  force AS (
    SELECT COALESCE(bool_or(to_family = 'urn:inflect:library:nis2-2022'), false) AS inward,
      COALESCE(bool_or(from_family = 'urn:inflect:library:nis2-2022'), false) AS outward FROM edge
  ),
  -- The limits the product reads under: 2,000 mappings and 2,000 requirements a framework, and 12 hints a list.
  read_cut AS (
    SELECT stands.s, stands.fid, 2000 < count(DISTINCT edge.id) OR 2000 < count(DISTINCT stands.id) AS cut
    FROM stands LEFT JOIN edge ON edge.to_family = stands.family AND edge.to_code = stands.code GROUP BY stands.s, stands.fid
  ),
  mapped AS (SELECT s, tenant, fid, count(*) AS n FROM direct GROUP BY s, tenant, fid),
  hinted AS (
    SELECT DISTINCT mapped.s, mapped.tenant, dst.family FROM mapped JOIN fw held ON held.id = mapped.fid
    JOIN fw src ON src.family = held.family JOIN "RequirementMappingSet" ms ON ms."sourceFrameworkId" = src.id
    JOIN fw dst ON dst.id = ms."targetFrameworkId" AND dst.family != src.family
  ),
  hints AS (
    SELECT hinted.s, hinted.tenant, 12 < count(*) AS cut
    FROM hinted JOIN (SELECT fid, family, count(*) AS total FROM own GROUP BY fid, family) listed ON listed.family = hinted.family
    LEFT JOIN mapped ON mapped.s = hinted.s AND mapped.tenant = hinted.tenant AND mapped.fid = listed.fid
    WHERE COALESCE(mapped.n, 0) < listed.total GROUP BY hinted.s, hinted.tenant
  )
  SELECT v.place, page.s, page.tenant, sum(total) AS total, sum(direct_0) AS direct_0, sum(direct_1) AS direct_1, sum(reached_0) AS reached_0, sum(reached_1) AS reached_1,
    sum(partly_0) AS partly_0, sum(partly_1) AS partly_1, sum(changed) AS changed, sum(more_lines) AS more_lines,
    bool_or(read_cut.cut) AS read_cut, COALESCE(bool_or(hints.cut), false) AS hints_cut, bool_and(any_control) AS any_control, bool_and(any_framework) AS any_framework,
    bool_and(CASE v.place WHEN 3 THEN force.outward WHEN 4 THEN force.inward AND force.outward ELSE force.inward END) AS in_force
  FROM page JOIN workspace ON workspace.tenant = page.tenant CROSS JOIN force
  JOIN read_cut ON read_cut.s = page.s AND read_cut.fid = page.fid
  LEFT JOIN hints ON hints.s = page.s AND hints.tenant = page.tenant
  JOIN (VALUES (1), (2), (3), (4)) v(place) ON CASE v.place WHEN 4 THEN workspace.holds OR page.family = 'urn:inflect:library:nis2-2022'
    WHEN 3 THEN workspace.holds AND page.family != 'urn:inflect:library:nis2-2022' WHEN 2 THEN NOT workspace.holds AND page.family = 'urn:inflect:library:nis2-2022'
    ELSE workspace.holds AND page.family = 'urn:inflect:library:nis2-2022' END
  GROUP BY v.place, page.s, page.tenant
) w ON w.place = views.place AND w.s = pairings.s
GROUP BY views.place, views.figures_for, pairings.s, pairings.articles_counted ORDER BY views.place, pairings.s;
SQL
    } | awk '/canceling statement due to statement timeout/ { print "STOPPED: a query ran for 60 seconds, so the database ended it. Any figures missing here are NOT ASSESSED; run nothing again before the query is made faster."; next } { print }'
    echo
    echo "How to read it. There is one block for each group of workspaces, and each comes twice: counting only the ten articles that are a whole library row, then also the five that are part of one (management duties and incident reporting)."
    echo "Requirement counts are added up over the workspaces of the block: 4 workspaces with 20 requirements each read 80. 'now' is today; 'then' is with both representations counted."
    echo "own_control: requirements with a control of their own, the count behind the coverage percentage. reached: the others that a control on another framework reaches through a mapping. partly_covered: those of them shown as partly covered; the rest are shown as 'review needed'. A mapping never counts as coverage."
    echo "workspaces_N_changes: how many workspaces would see that many requirements change what they are shown as. with_more_lines_only: nothing changes status, but more controls are listed beside a requirement."
    echo "'where it is not held' counts every live workspace without NIS2, empty ones too; the two of_them lines say how many hold any control, and any framework, at all."
    echo "NOT ASSESSED: there was nobody to count, or no mapping in force in that direction, so nothing could be reached and no change can be ruled out."
    echo "past_a_read_limit and past_the_list_limit: workspaces whose page would leave something out (over 2,000 mappings or requirements in a framework; over 12 frameworks with a hint in the list)."
    ;;

workspace-purge)
    # Does a deleted workspace's data really go (Islestone module H8)? The
    # nightly data-lifecycle job empties a workspace 90 days after its deletion
    # (src/app-layer/usecases/tenant-purge.ts). Of the project module it keeps no
    # table, so there the answer is a plain one: a day after those 90, for the
    # job to have come round, none of its tables may hold a row of that workspace.
    found="$(docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT count(*) FILTER (WHERE at.due <= "deletedAt") AS waiting, count(*) FILTER (WHERE "deletedAt" < at.due) AS due
FROM public."Tenant", (SELECT now() AT TIME ZONE 'UTC' - interval '91 days' AS due) at WHERE "deletedAt" IS NOT NULL;
SELECT module_table, rows_left
FROM (
  SELECT c.relname AS module_table, (xpath('//n/text()', query_to_xml(format(
    'SELECT count(*) AS n FROM pm.%I r JOIN public."Tenant" t ON t.id = r."tenantId" WHERE t."deletedAt" < now() AT TIME ZONE ''UTC'' - interval ''91 days''',
    c.relname), false, false, '')))[1]::text::bigint AS rows_left
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenantId'
  WHERE c.relnamespace = 'pm'::regnamespace AND c.relkind = 'r'
) held WHERE 0 < rows_left ORDER BY module_table;
SQL
)"
    IFS='|' read -r waiting due <<< "$found"
    left="$(sed 1d <<< "$found")"
    echo "## Deleted workspaces"
    echo
    echo "| Within their 90 days | Past them |"
    echo "| --- | --- |"
    echo "| $waiting | $due |"
    echo
    if [ -n "$left" ]; then
        echo "LEFT BEHIND in the project module, of workspaces past their 90 days:"
        echo
        echo "| Table | Rows |"
        echo "| --- | --- |"
        sed 's/^/| /; s/|\([0-9]*\)$/ | \1 |/' <<< "$left"
        exit 1
    elif [ "$due" -eq 0 ]; then
        echo "No workspace is past its 90 days, so there was nothing to purge and this proves nothing yet."
    else
        echo "EMPTY: no table of the project module holds a row of a workspace past its 90 days."
    fi
    ;;

backup-sizes)
    # What a backup has to hold. `wal_bytes` counts every change the database
    # wrote to its log since its counters last started, so a day's figure is the
    # average over that time.
    echo "## Database"
    echo
    docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P footer=off' <<'SQL'
SELECT pg_database_size(current_database()) / 1048576 AS app_database_mb,
  (SELECT sum(pg_database_size(oid))::bigint / 1048576 FROM pg_database) AS all_databases_mb,
  round(extract(epoch FROM now() - stats_reset) / 86400, 1) AS days_counted,
  (wal_bytes / 1048576)::bigint AS change_log_mb,
  (wal_bytes / 1048576 / greatest(extract(epoch FROM now() - stats_reset) / 86400, 0.01))::bigint AS change_log_mb_per_day
FROM pg_stat_wal;
SQL
    echo "## Uploaded files"
    echo
    echo "| Files | Size (MB) |"
    echo "| --- | --- |"
    found=no
    for dir in /var/lib/docker/volumes/*_app-uploads/_data; do
        [ -d "$dir" ] || continue
        found=yes
        echo "| $(find "$dir" -type f | wc -l) | $(du -sm "$dir" | awk '{ print $1 }') |"
    done
    [ "$found" = yes ] || { echo "the uploaded files' volume was not found" >&2; exit 1; }
    ;;

continuous-backup)
    # deploy/continuous-backup/. Its own watch leaves the state it found in a
    # file of ages, counts and fixed sentences, every minute; this prints that
    # file and how old it is, and asks the database about the slot itself.
    unit=inflect-continuous-backup
    state=/var/lib/inflect-continuous-backup
    slot="$(docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$(need postgres)" \
        sh -c 'psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT wal_status || ', ' || CASE WHEN active THEN 'the receiver is connected' ELSE 'no receiver is connected' END
  || ', ' || coalesce((pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) / 1048576)::bigint::text, 'an unknown number of') || ' MB not taken'
FROM pg_replication_slots WHERE slot_name = 'continuous_backup';
SQL
)"
    if [ "$(systemctl is-enabled "$unit-receive.service" 2>/dev/null || true)" != enabled ]; then
        echo "Continuous backup is OFF. The nightly dump is the only backup of the database, and the uploaded files have none."
        echo "The VM apply action continuous-backup-on turns it on."
        if [ -n "$slot" ] || [ -d "$state" ]; then
            echo
            echo "Part of it is left behind (replication slot: ${slot:-none}). The VM apply action continuous-backup-off removes it."
            exit 1
        fi
        exit 0
    fi
    echo "Continuous backup is ON."
    echo
    echo "| Unit | Active | Last result |"
    echo "| --- | --- | --- |"
    for name in receive.service send.timer files.timer base.timer watch.timer; do
        echo "| $unit-$name | $(systemctl is-active "$unit-$name" 2>/dev/null || true) | $(systemctl show -p Result --value "$unit-${name%.*}.service" 2>/dev/null || true) |"
    done
    echo
    echo "Replication slot now: ${slot:-MISSING}"
    echo
    [ -r "$state/status" ] || { echo "The watch has not run yet."; exit 1; }
    age=$(($(date -u +%s) - $(date -u -r "$state/status" +%s)))
    echo "The watch, $age seconds ago:"
    echo
    sed 's/^/- /' "$state/status"
    if [ -z "$slot" ] || [ "$age" -gt 900 ] || ! grep -qx 'verdict: OK' "$state/status"; then
        echo
        echo "NOT WELL."
        exit 1
    fi
    ;;

file-store)
    # A container of its own from the worker service (its image, environment and
    # networks), removed when it ends: it reads .env.prod as it is now, so a key
    # the owner has just added is seen with nothing restarted. `--pull never`
    # keeps to the image already on the VM; the label keeps Watchtower off it.
    echo "## The files bucket"
    echo
    cd /opt/inflect
    docker compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml run --rm --no-deps --pull never -T --interactive=false --label com.centurylinklabs.watchtower.enable=false -e S3_BUCKET="$FILES_BUCKET" -e S3_ENDPOINT="$FILES_ENDPOINT" -e S3_REGION="$FILES_REGION" --entrypoint node worker dist/file-store-probe.mjs 2>&1 | probe_lines
    ;;

*)
    echo "unknown check: $CHECK" >&2
    exit 2
    ;;
esac
