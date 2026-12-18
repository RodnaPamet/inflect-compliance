#!/usr/bin/env bash
#
# Fill the pilot configuration template and write the credential lines, on the
# runner, for `vm.sh configure` (#3665). Run by the `Scanner VM` workflow, with
# every value in the environment from a `production` environment secret.
#
#   stage-config.sh <out-dir>    writes <out-dir>/config.json, <out-dir>/config.openshell.json
#                                and <out-dir>/env.partial
#
# config.openshell.json is config.json with one more source, the OpenShell
# gateway (config.openshell-source.json). Only the `openshell-dry-run` action
# reads it; the schedule reads config.json (owner decision 2026-12-18: the
# gateway is read in test runs only, because it is stopped most of the time
# and an unreachable source marks a whole scan incomplete).
#
# Prints nothing but which files it wrote. Refuses a missing value, and a value
# carrying a quote or a newline, which the single-quoted dotenv line could not
# hold as written.
#
# The configuration is scanent's (scanent #26): the template's `outputs` and
# every other member pass through as written. `remote.sh configure` has the
# pinned image parse it before installing anything.
#
set -euo pipefail

OUT="${1:?output directory}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE="$HERE/config.pilot.example.json"

for name in SCANNER_TENANT_SLUG SCANNER_AGENT_ID SCANNER_ENTRA_DIRECTORY_ID SCANNER_ENTRA_CLIENT_ID \
    INFLECT_INGEST_KEY INFLECT_INTEGRATIONS_KEY ENTRA_CLIENT_SECRET SCANNER_GITHUB_READ_TOKEN \
    SCANNER_GITHUB_INTEGRATIONS_TOKEN GCP_SCANNER_KEY; do
    [ -n "${!name:-}" ] || { echo "the production environment has no secret $name" >&2; exit 1; }
done

umask 077
mkdir -p "$OUT"

jq --arg slug "$SCANNER_TENANT_SLUG" \
    --arg agent "$SCANNER_AGENT_ID" \
    --arg dir "$SCANNER_ENTRA_DIRECTORY_ID" \
    --arg client "$SCANNER_ENTRA_CLIENT_ID" \
    '.scanner.agentId = $agent
     | .inflect.tenantSlug = $slug
     | .sources |= map(if .kind == "entra-sp" or .kind == "entra-integrations" then .directoryId = $dir | .clientId = $client else . end)' \
    "$TEMPLATE" >"$OUT/config.json"

# The same configuration with the gateway source appended. The source names
# files, not a variable, so env.partial below is the same for both.
jq --slurpfile openshell "$HERE/config.openshell-source.json" '.sources += $openshell' \
    "$OUT/config.json" >"$OUT/config.openshell.json"

# The GCP key on one line: the JSON escapes inside `private_key` stay as JSON
# wrote them, which is what single quotes preserve.
gcp_key="$(jq -c . <<<"$GCP_SCANNER_KEY")" || { echo "GCP_SCANNER_KEY is not JSON" >&2; exit 1; }

line() {
    local name="$1" value="$2"
    case "$value" in
        *"'"* | *$'\n'*) echo "$name holds a quote or a newline, which its dotenv line cannot carry" >&2; exit 1 ;;
    esac
    printf "%s='%s'\n" "$name" "$value"
}

{
    line INFLECT_INGEST_KEY "$INFLECT_INGEST_KEY"
    line INFLECT_INTEGRATIONS_KEY "$INFLECT_INTEGRATIONS_KEY"
    line ENTRA_CLIENT_SECRET "$ENTRA_CLIENT_SECRET"
    line GITHUB_READ_TOKEN "$SCANNER_GITHUB_READ_TOKEN"
    line GITHUB_INTEGRATIONS_TOKEN "$SCANNER_GITHUB_INTEGRATIONS_TOKEN"
    line GCP_SCANNER_KEY "$gcp_key"
} >"$OUT/env.partial"
unset gcp_key

echo "staged: config.json, config.openshell.json, env.partial"
