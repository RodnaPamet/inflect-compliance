#!/usr/bin/env bash
#
# TELL A PERSON WHEN LAST NIGHT'S DATABASE DUMP IS MISSING.
#
# The dump's own timer lives in another repository and reports to nobody, so a
# failed dump was only seen by whoever next ran a restore drill. Every minute this
# posts one more `docker/container_health` series, `inflect-db-backup`: 1 when the
# newest complete dump in the bucket is under 26 hours old, 0 otherwise. The
# deployed container-health policy e-mails when that stays 0 for 5 minutes. It
# wants a point a minute; the bucket is read every 15.
#
# Complete means its roles file is beside it: the job writes that second.
#
# A bucket that cannot be read says nothing about the dump, so the last dump seen
# goes on being judged. A key that stays broken therefore reports 0 once that dump
# is 26 hours old, rather than nothing at all.
#
# Reads the bucket and writes its own state directory. Prints times and ages only.
#
set -euo pipefail

BUCKET=inflect-db-backups-hazel
PREFIX=inflect/
PROJECT=hazel-design-419410
KEY_FILE="${BACKUP_WATCH_KEY_FILE:-/etc/inflect-db-backup/sa-key.json}"
STATE="${STATE_DIRECTORY:-/var/lib/inflect-db-backup-watch}"
MAX_AGE_S=$((26 * 3600))
READ_EVERY_S=$((15 * 60))
NOW="${BACKUP_WATCH_NOW:-$(date +%s)}"

# The newest complete dump's time in seconds, 0 for none. Fails when the bucket
# could not be read.
newest_dump() {
    local listing dump stamp
    export CLOUDSDK_CONFIG="$STATE/gcloud" CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE="$KEY_FILE"
    export CLOUDSDK_CORE_DISABLE_PROMPTS=1 CLOUDSDK_CORE_DISABLE_FILE_LOGGING=1
    if ! listing="$(timeout 60 gcloud storage ls "gs://${BUCKET}/${PREFIX}**" 2>"$STATE/err")"; then
        grep -q 'matched no object' "$STATE/err" || return 1
        listing=""
    fi
    dump="$(awk '/\.globals\.sql$/ { sub(/\.globals\.sql$/, ""); g[$0] = 1 } /\.dump$/ { sub(/\.dump$/, ""); d[$0] = 1 }
        END { for (k in d) if (k in g) print k }' <<<"$listing" | sort | tail -n 1)"
    stamp="$(sed -nE 's/.*-([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z$/\1-\2-\3 \4:\5:\6Z/p' <<<"$dump")"
    if [ -n "$stamp" ]; then date -u -d "$stamp" +%s; else echo 0; fi
}

report() {
    local md="http://metadata.google.internal/computeMetadata/v1" h="Metadata-Flavor: Google" token iid zone
    token="$(curl -s -m 10 -H "$h" "$md/instance/service-accounts/default/token" | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')"
    iid="$(curl -s -m 10 -H "$h" "$md/instance/id")"
    zone="$(curl -s -m 10 -H "$h" "$md/instance/zone" | awk -F/ '{ print $NF }')"
    [ -n "$token" ] && [ -n "$iid" ] && [ -n "$zone" ] || return 1
    # The token goes in on stdin, never on the command line.
    [ "$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H @- -H 'Content-Type: application/json' \
        -d "{\"timeSeries\":[{\"metric\":{\"type\":\"custom.googleapis.com/docker/container_health\",\"labels\":{\"container\":\"inflect-db-backup\"}},\"resource\":{\"type\":\"gce_instance\",\"labels\":{\"instance_id\":\"$iid\",\"zone\":\"$zone\",\"project_id\":\"$PROJECT\"}},\"points\":[{\"interval\":{\"endTime\":\"$(date -u +%FT%TZ)\"},\"value\":{\"int64Value\":\"$1\"}}]}]}" \
        "https://monitoring.googleapis.com/v3/projects/$PROJECT/timeSeries" <<<"Authorization: Bearer $token")" = 200 ]
}

mkdir -p "$STATE"
note=""
last="$(cat "$STATE/read-at" 2>/dev/null || echo 0)"
if [ ! -s "$STATE/newest" ] || [ $((NOW - last)) -ge "$READ_EVERY_S" ]; then
    echo "$NOW" >"$STATE/read-at"
    if seen="$(newest_dump)"; then
        echo "$seen" >"$STATE/newest"
    elif [ -s "$STATE/newest" ]; then
        note=" (the bucket could not be read just now; this is the last dump seen)"
    else
        echo "the backup bucket could not be read and no dump was ever seen: nothing reported" >&2
        exit 1
    fi
fi

newest="$(cat "$STATE/newest")"
value=0
if [ "$newest" -eq 0 ]; then
    said="the bucket holds no complete dump"
else
    [ $((NOW - newest)) -ge "$MAX_AGE_S" ] || value=1
    said="newest complete dump $(date -u -d "@$newest" +%FT%TZ), $(((NOW - newest) / 3600)) hours old"
fi
report "$value" || { echo "${said}${note}; the report to Cloud Monitoring was NOT accepted" >&2; exit 1; }
echo "${said}${note}; reported ${value}" | tee "$STATE/status"
