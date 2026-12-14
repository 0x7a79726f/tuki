#!/usr/bin/env bash
# GitHub release operations. Never mutate a published release.
set -euo pipefail
: "${GH_REPO:?}" "${TAG:?}" "${GITHUB_SHA:?}"

find_release() {
    gh api --paginate --slurp "repos/$GH_REPO/releases?per_page=100" |
        jq -c --arg tag "$TAG" '[.[][] | select(.tag_name == $tag)] | if length > 1 then error("duplicate releases") else .[0] // null end'
}

check_state() {
    release=$(find_release)
    if [[ "$release" != null && $(jq -r .draft <<<"$release") != true ]]; then
        echo "Release $TAG is already published; refusing to modify it." >&2
        exit 1
    fi
    # Never rewrite a tag that already points to a different commit.
    refs=$(git ls-remote --tags origin "refs/tags/$TAG" "refs/tags/$TAG^{}")
    if [[ -n "$refs" ]]; then
        target=$(awk '$2 ~ /\^\{\}$/ {print $1}' <<<"$refs")
        if [[ -z "$target" ]]; then target=$(awk 'NR == 1 {print $1}' <<<"$refs"); fi
        [[ "$target" == "$GITHUB_SHA" ]] || { echo "Tag $TAG points to a different commit." >&2; exit 1; }
    fi
}

case "${1:-}" in
    check)
        check_state
        ;;
    draft)
        check_state
        if [[ "$release" == null ]]; then
            gh release create "$TAG" --repo "$GH_REPO" --target "$GITHUB_SHA" --title "$TAG" --draft --generate-notes
            check_state
        fi
        id=$(jq -r .id <<<"$release")
        # A previous draft can be rebuilt at the dispatched commit if no conflicting tag exists.
        gh api --method PATCH "repos/$GH_REPO/releases/$id" -f target_commitish="$GITHUB_SHA" >/dev/null
        # Replace the entire draft asset set, including any stale assets.
        check_state
        jq -r '.assets[].id' <<<"$release" | while read -r asset; do
            gh api --method DELETE "repos/$GH_REPO/releases/assets/$asset"
        done
        gh release upload "$TAG" --repo "$GH_REPO" "${2:?asset directory required}"/*
        ;;
    publish)
        check_state
        [[ "$release" != null ]] || { echo "Draft is missing." >&2; exit 1; }
        # Do not mark an older backfill as the latest release.
        gh release edit "$TAG" --repo "$GH_REPO" --draft=false --latest="${LATEST:?}"
        ;;
    *)
        echo "Usage: release-state.sh check|draft|publish" >&2
        exit 2
        ;;
esac
