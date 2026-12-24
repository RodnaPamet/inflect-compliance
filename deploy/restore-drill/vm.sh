#!/usr/bin/env bash
#
# THE PRODUCTION RESTORE DRILL — the runner half.
#
# Run by the `Restore drill` workflow (.github/workflows/restore-drill.yml) on a
# GitHub runner already authenticated to GCP. Reaches the VM the way
# deploy/vm-check/vm.sh does: stages remote.sh in a private directory in the
# operator's home, runs it as root, and removes the stage whatever happened.
#
#   vm.sh <preflight|drill|continuous>
#
# The preflight is read-only. The drill runs the same preflight first, in the
# same run, and starts only if it passed. `continuous` restores from continuous
# backup rather than from the nightly one, and makes its own checks first.
#
set -euo pipefail

MODE="${1:?mode}"
case "$MODE" in
    preflight | drill | continuous) ;;
    *) echo "unknown mode: $MODE" >&2; exit 2 ;;
esac

VM_NAME="${VM_NAME:-inflect-compliance}"
VM_ZONE="${VM_ZONE:-europe-west1-b}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# shellcheck source=deploy/lib/iap.sh
. "$HERE/../lib/iap.sh"
vm() { gcloud compute ssh "$VM_NAME" --zone "$VM_ZONE" --tunnel-through-iap --quiet --command "$1" -- -o ServerAliveInterval=30; }
# Safe to repeat: the stage, the preflight, the cleanup.
ssh_vm() { iap_retry ssh 255 - vm "$1"; }

REPORT="$(mktemp)"
STARTED=0
finish() {
    local rc=$?
    trap - EXIT
    # A drill whose connection dropped may have left its container behind. This
    # is best effort and says so when it fails; the next drill removes one too.
    if [ "$STARTED" -eq 1 ]; then
        vm 'sudo bash "$HOME/restore-drill-stage/remote.sh" cleanup' </dev/null 9>&- \
            || echo "WARN  could not confirm that the drill's container is gone; run the preflight, which reports one" >&2
    fi
    vm 'rm -rf "$HOME/restore-drill-stage"' </dev/null 9>&- || true
    if [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -s "$REPORT" ]; then
        { echo "# Restore drill: $MODE"; echo; echo '```'; cat "$REPORT"; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
    fi
    rm -f "$REPORT"
    exit "$rc"
}
trap finish EXIT

# What else could bring production back, read from GCP rather than from the VM.
# The dump holds the database alone: not the uploaded evidence files, and not
# the key its encrypted columns need. Only a disk snapshot would hold those, so
# their absence is reported here. A WARN, because it does not decide whether the
# dump restores. Counts and dates only.
report_disk_copies() {
    local list count newest
    if ! list="$(gcloud compute snapshots list --filter="sourceDisk~/disks/${VM_NAME}\$" --sort-by=~creationTimestamp --format='value(creationTimestamp)' 2>/dev/null)"; then
        echo "UNKNOWN  disk snapshots: this run could not list them"
        return 0
    fi
    count="$(printf '%s' "$list" | grep -c . || true)"
    if [ "$count" -eq 0 ]; then
        echo "WARN  disk snapshots: none. Uploaded evidence files and the encryption key have no copy off the VM's disk that this check can see"
        return 0
    fi
    newest="$(printf '%s\n' "$list" | sed -n 1p)"
    echo "INFO  disk snapshots: ${count}, newest ${newest}"
}

ssh_vm 'rm -rf "$HOME/restore-drill-stage" && mkdir -m 700 "$HOME/restore-drill-stage"'
iap_retry scp any - gcloud compute scp --zone "$VM_ZONE" --tunnel-through-iap --quiet "$HERE/remote.sh" "$HERE/../continuous-backup/restore-to-time.sh" "$VM_NAME:restore-drill-stage/"

if [ "$MODE" = continuous ]; then
    STARTED=1
    iap_once vm 'sudo bash "$HOME/restore-drill-stage/remote.sh" continuous' </dev/null | tee "$REPORT"
    exit 0
fi

{
    report_disk_copies
    ssh_vm 'sudo bash "$HOME/restore-drill-stage/remote.sh" preflight'
} | tee "$REPORT"

if [ "$MODE" = drill ]; then
    STARTED=1
    iap_once vm 'sudo bash "$HOME/restore-drill-stage/remote.sh" drill' </dev/null | tee -a "$REPORT"
fi
