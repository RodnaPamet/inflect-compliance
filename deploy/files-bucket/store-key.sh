#!/usr/bin/env bash
#
# Makes an HMAC key for the files bucket's service account and puts it in
# /opt/inflect/.env.prod on the production VM, without ever showing it.
#
# The OWNER runs it, signed in to gcloud as themselves (Cloud Shell), as step 5
# of docs/runbooks/files-bucket.md. No workflow and no session runs it.
#
#   deploy/files-bucket/store-key.sh             the first key; refuses if one is set
#   deploy/files-bucket/store-key.sh --replace   a new key in place of the old one
#
# Google shows a key's secret once, when it is made. It goes from gcloud into a
# variable of this script and from there to the VM on standard input: never on a
# command line, in a file on this computer, or on the screen. On the VM the two
# lines are written into a copy of .env.prod with the same owner and mode, which
# then replaces it; the file as it was is kept beside it, readable by root only,
# under the name apply.sh keeps and later shreds its own backups by.
#
# If sending it fails, the VM is asked whether it has the key: a connection can
# break after the file was written. It has it: that is success. It has not: the key
# is deleted again, so none is left that nobody holds. No answer: nothing is
# deleted, because that could be the key the app is about to use.
#
# A key's access id may be shown: it names the key, and signs nothing without the
# secret.
#
# Nothing restarts: the running app does not have the key until the next
# `VM apply`.
#
set -euo pipefail

PROJECT="${PROJECT:-hazel-design-419410}"
VM_NAME="${VM_NAME:-inflect-compliance}"
VM_ZONE="${VM_ZONE:-europe-west1-b}"
ACCOUNT="inflect-files@${PROJECT}.iam.gserviceaccount.com"

case "${1:-}" in
    '') REPLACE=0 ;;
    --replace) REPLACE=1 ;;
    *) echo "usage: store-key.sh [--replace]" >&2; exit 2 ;;
esac

on_vm() { gcloud compute ssh "$VM_NAME" --project "$PROJECT" --zone "$VM_ZONE" --tunnel-through-iap --quiet --command "$1"; }

# How many of the two names .env.prod sets. The first connection also makes this
# computer's ssh key, which is why it comes before anything is created.
HELD="$(on_vm "sudo grep -cE '^S3_(ACCESS_KEY_ID|SECRET_ACCESS_KEY)=.' /opt/inflect/.env.prod || true" </dev/null | tr -dc '0-9' | tail -c 1)"
[ -n "$HELD" ] || { echo "could not read .env.prod on the VM. Nothing was changed." >&2; exit 1; }
if [ "$HELD" != 0 ] && [ "$REPLACE" = 0 ]; then
    echo "a bucket key is already set on the VM. Nothing was changed. To make a new one: store-key.sh --replace" >&2
    exit 1
fi

# The key in use now, to be named when it can be turned off.
OLD_ID=''
if [ "$REPLACE" = 1 ]; then
    OLD_ID="$(on_vm "sudo sed -n 's/^S3_ACCESS_KEY_ID=//p' /opt/inflect/.env.prod" </dev/null | tr -dc 'A-Za-z0-9')"
fi

KEY="$(gcloud storage hmac create "$ACCOUNT" --project "$PROJECT" --format='value(metadata.accessId,secret)')"
read -r ACCESS_ID SECRET <<<"$KEY"
if [ -z "$ACCESS_ID" ] || [ -z "$SECRET" ]; then
    echo "Google gave no key. Nothing was changed on the VM." >&2
    exit 1
fi

# Runs on the VM as root, with the two values on standard input.
# shellcheck disable=SC2016  # expanded there, not here
WRITE='
set -eu
cd /opt/inflect
read -r id secret
[ -n "$id" ] && [ -n "$secret" ]
umask 077
cp -p .env.prod ".env.prod.bak.$(date +%Y%m%d-%H%M%S)"
chmod 600 .env.prod.bak.*
cp -p .env.prod .env.prod.new
grep -vE "^S3_(ACCESS_KEY_ID|SECRET_ACCESS_KEY)=" .env.prod > .env.prod.new
printf "S3_ACCESS_KEY_ID=%s\nS3_SECRET_ACCESS_KEY=%s\n" "$id" "$secret" >> .env.prod.new
mv .env.prod.new .env.prod
[ "$(grep -cE "^S3_(ACCESS_KEY_ID|SECRET_ACCESS_KEY)=." .env.prod)" = 2 ]
'

# yes, no, or unknown: whether .env.prod names this key. The file is replaced in
# one step, so it holds both of the key's lines or neither.
vm_has_key() {
    local _ found
    for _ in 1 2 3; do
        sleep 10
        found="$(on_vm "sudo sh -c 'grep -cxF S3_ACCESS_KEY_ID=$ACCESS_ID /opt/inflect/.env.prod || true'" </dev/null 2>/dev/null | tr -dc '0-9')" || true
        case "$found" in 0) echo no; return ;; 1) echo yes; return ;; esac
    done
    echo unknown
}

AGAIN="bash deploy/files-bucket/store-key.sh"
if ! printf '%s %s\n' "$ACCESS_ID" "$SECRET" | on_vm "sudo sh -c '$WRITE'"; then
    echo "the connection to the VM ended with an error. Asking the VM whether it has the key (up to a minute)." >&2
    case "$(vm_has_key)" in
        yes) echo "it has the key." >&2 ;;
        no)
            gcloud storage hmac update "$ACCESS_ID" --project "$PROJECT" --deactivate --quiet >/dev/null 2>&1 || true
            gcloud storage hmac delete "$ACCESS_ID" --project "$PROJECT" --quiet >/dev/null 2>&1 || true
            [ "$REPLACE" = 0 ] || AGAIN="$AGAIN --replace"
            echo "the VM did not take the key, so it was deleted again and .env.prod is as it was. Run this again: $AGAIN" >&2
            exit 1 ;;
        *)
            echo "the VM does not answer, so it is NOT KNOWN whether it has the new key, $ACCESS_ID. No key was deleted: do not turn any off now." >&2
            echo "When the VM answers, run: $AGAIN --replace" >&2
            echo "That works either way, and names the one key to keep." >&2
            exit 1 ;;
    esac
fi

echo "The key is in /opt/inflect/.env.prod on the VM. Its secret was not shown, and nothing was restarted."
echo "The key to keep: $ACCESS_ID"
if [ "$REPLACE" = 1 ]; then
    echo "The app still uses the old key${OLD_ID:+, $OLD_ID,} until the next \`VM apply\`. Turn it off only after that (docs/runbooks/files-bucket.md, \"Changing the key\")."
fi
