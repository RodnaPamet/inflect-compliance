#!/usr/bin/env bash
#
# Remove the unnamed images no container uses (#6178).
#
#   inflect-prune-unnamed.sh
#
# Run as root by inflect-prune-unnamed.service, which its timer starts once a
# day. Installed 0644 and run through bash by deploy/apply.sh's host config set,
# like the capacity recorder and the parser window.
#
# WHAT IT REMOVES: an image whose repository AND tag are both `<none>`, that no
# container uses, running or stopped. That is what an app update leaves behind:
# the image Watchtower replaced loses its name, and when Watchtower's own
# cleanup does not remove it, a 14.6 GB copy stays until somebody prunes. On
# 2026-12-08 three of them held 43 GB of the VM's disk.
#
# WHAT IT NEVER TOUCHES:
#   - A named image, tagged or not. A pull always names what it pulls, so the
#     image a deploy has just pulled and not yet started (Watchtower between
#     pull and recreate, `compose up` between pull and create) is never here.
#     A digest-pinned image (`repo@sha256:…`, which lists with tag `<none>`)
#     keeps its repository, so it is never here either. Named leftovers are
#     the owner-approved `prune-images` action's (VM apply).
#   - An image any container uses, running or stopped.
#   - An image another image is built on: docker refuses to remove it, and
#     it is counted as refused.
#
# It removes by id, once per id, with plain `docker image rm`: never `--force`,
# never `image prune` or `system prune`, whose rules are docker's and not ours.
# If the list of containers cannot be read, it stops before removing anything:
# an unread list would make every image look unused.
#
# PRINTS IDS, SIZES AND COUNTS ONLY, to the journal, each line prefixed
# `image-prune:` so the `VM check` action `image-prune` can find them.
#
set -euo pipefail

say() { printf 'image-prune: %s\n' "$*"; }

disk() {
    docker system df --format '{{.Type}} {{.TotalCount}} {{.Size}} {{.Reclaimable}}' \
        | awk -v w="$1" '$1 == "Images" { printf "image-prune: images %s: %s total, %s, %s %s reclaimable\n", w, $2, $3, $4, $5 }'
}

# Plain assignments, so `set -e` stops the run if either read fails.
containers="$(docker ps -aq)"
used=""
for id in $containers; do
    used="$used $(docker inspect -f '{{.Image}}' "$id")"
done
rows="$(docker images --all --no-trunc --format '{{.ID}} {{.Repository}} {{.Tag}} {{.Size}}')"

disk before
say "containers, running or stopped: $(echo $containers | wc -w)"
removed=0; refused=0; kept=0; gone=0
seen=" "
while read -r id repo tag size; do
    [ -n "$id" ] || continue
    if [ "$repo" != "<none>" ] || [ "$tag" != "<none>" ]; then
        kept=$((kept + 1)); continue
    fi
    case " $used " in *" $id "*) kept=$((kept + 1)); continue ;; esac
    case "$seen" in *" $id "*) continue ;; esac
    seen="$seen$id "
    if err="$(docker image rm "$id" 2>&1 >/dev/null)"; then
        say "removed ${id:7:12} $size"; removed=$((removed + 1))
    elif [[ "$err" == *"No such image"* ]]; then
        say "gone    ${id:7:12} $size (removed with an image above)"; gone=$((gone + 1))
    else
        say "refused ${id:7:12} $size"; refused=$((refused + 1))
    fi
done <<< "$rows"
say "summary: removed ${removed}; refused ${refused}; kept ${kept}; already gone ${gone}"
disk after
