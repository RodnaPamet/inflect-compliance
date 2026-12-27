#!/usr/bin/env bash
#
# REFUSE A WRITE FROM FILES THAT ARE NO LONGER MAIN'S.
#
#   assert-current.sh <action>
#
# A dispatched `VM apply` run keeps the commit it was started on while it waits
# for approval, so approving it days later would push that day's Compose file or
# Caddyfile over a newer one already applied. Before an action that writes, the
# files these actions push or run are compared with main as it is now.
#
# The `*-preflight` actions are let through: they push nothing. Prints commit
# ids and file names, both public.
#
set -euo pipefail

ACTION="${1:?action}"
case "$ACTION" in preflight | *-preflight) exit 0 ;; esac

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
if ! git fetch --quiet --depth=1 origin main; then
    echo "could not read main, so whether these files are current is UNKNOWN. Nothing was changed." >&2
    exit 1
fi
changed="$(git diff --name-only HEAD FETCH_HEAD -- deploy prisma.config.ts)"
[ -n "$changed" ] || exit 0
echo "refusing '$ACTION': this run holds commit $(git rev-parse HEAD), and main is now $(git rev-parse FETCH_HEAD)." >&2
echo "These files differ, so the run would put older ones on the VM:" >&2
printf '%s\n' "$changed" | sed 's/^/  /' >&2
echo "Nothing was changed. Dispatch a fresh run from main." >&2
exit 1
