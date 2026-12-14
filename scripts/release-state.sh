#!/usr/bin/env bash
# Operate on draft releases by numeric ID; GitHub can assign untagged-* names.
set -euo pipefail
: "${GH_REPO:?}" "${TAG:?}" "${GITHUB_SHA:?}"
RELEASE_SHA=${RELEASE_SHA:-$GITHUB_SHA}
SOURCE_SHA=${SOURCE_SHA:-$RELEASE_SHA}
[[ "$SOURCE_SHA" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || exit 1
[[ "$RELEASE_SHA" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || exit 1
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1

find_release() {
    gh api --paginate --slurp "repos/$GH_REPO/releases?per_page=100" |
        jq -c --arg tag "$TAG" '
        [.[][] | select(.tag_name == $tag or
            (.draft == true and .name == $tag and ((.tag_name // "") | startswith("untagged-"))))] |
        if length > 1 then error("duplicate releases") else .[0] // null end'
}

check_state() {
    release=$(find_release)
    if [[ "$release" != null && $(jq -r .draft <<<"$release") != true ]]; then
        echo "Release $TAG is already published; refusing to modify it." >&2
        exit 1
    fi
    refs=$(git ls-remote --tags origin "refs/tags/$TAG" "refs/tags/$TAG^{}")
    if [[ -n "$refs" ]]; then
        target=$(awk '$2 ~ /\^\{\}$/ {print $1}' <<<"$refs")
        if [[ -z "$target" ]]; then target=$(awk 'NR == 1 {print $1}' <<<"$refs"); fi
        [[ "$target" == "$RELEASE_SHA" ]] || { echo "Tag $TAG points to a different commit." >&2; exit 1; }
    fi
}

assert_draft() {
    local actual
    actual=$(gh api "repos/$GH_REPO/releases/$id")
    jq -e --arg tag "$TAG" '
        .draft == true and (.tag_name == $tag or
        (.name == $tag and ((.tag_name // "") | startswith("untagged-"))))
    ' <<<"$actual" >/dev/null || { echo "Release is no longer the expected draft" >&2; exit 1; }
}

case "${1:-}" in
    check)
        check_state
        ;;
    draft)
        check_state
        if [[ "$release" == null ]]; then
            release=$(gh api --method POST "repos/$GH_REPO/releases" \
                -f tag_name="$TAG" -f target_commitish="$RELEASE_SHA" -f name="$TAG" \
                -F draft=true -F generate_release_notes=true)
        fi
        id=$(jq -er '.id | select(type == "number" and . > 0)' <<<"$release")
        assert_draft
        # Keep generated notes and replace only our own provenance marker.
        body=$(jq -r --arg sha "$SOURCE_SHA" '
            ((.body // "") | split("\n") |
            map(select(test("^<!-- tuki-binary-source: [0-9a-f]+ -->$") | not)) |
            join("\n") | sub("\\s+$"; "")) +
            "\n\n<!-- tuki-binary-source: " + $sha + " -->"
        ' <<<"$release")
        if [[ "$SOURCE_SHA" != "$RELEASE_SHA" ]]; then
            # Visible provenance as well as a machine-readable source hash.
            body=$(jq -nr --arg body "$body" --arg sha "$SOURCE_SHA" '
                ($body | split("\n") |
                map(select(test("^Native binaries built from commit `[0-9a-f]+`\\.$") | not)) |
                join("\n")) + "\n\nNative binaries built from commit `" + $sha + "`."
            ')
        else
            body=$(jq -nr --arg body "$body" '
                $body | split("\n") |
                map(select(test("^Native binaries built from commit `[0-9a-f]+`\\.$") | not)) |
                join("\n")
            ')
        fi
        echo "Updating draft $id: tag target $RELEASE_SHA, binary source $SOURCE_SHA"
        gh api --method PATCH "repos/$GH_REPO/releases/$id" \
            -f tag_name="$TAG" -f target_commitish="$RELEASE_SHA" -f name="$TAG" -f body="$body" >/dev/null
        assert_draft
        # Avoid tag-based gh release upload: draft tags can be placeholders.
        echo "Listing existing draft assets for $id"
        asset_ids=$(gh api --paginate --slurp "repos/$GH_REPO/releases/$id/assets?per_page=100" |
            jq -r '.[][] | .id')
        while read -r asset; do
            [[ -n "$asset" ]] || continue
            gh api --method DELETE "repos/$GH_REPO/releases/assets/$asset"
        done <<<"$asset_ids"
        for file in "${2:?asset directory required}"/*; do
            name=$(basename "$file")
            [[ "$name" =~ ^[A-Za-z0-9_.-]+$ && -f "$file" ]] || exit 1
            echo "Uploading $name"
            curl --fail-with-body --silent --show-error \
                -H "Authorization: Bearer $GH_TOKEN" \
                -H "Accept: application/vnd.github+json" \
                -H "Content-Type: application/octet-stream" \
                --data-binary "@$file" \
                "https://uploads.github.com/repos/$GH_REPO/releases/$id/assets?name=$name" |
                jq -e --arg name "$name" '.state == "uploaded" and .name == $name' >/dev/null
        done
        ;;
    publish)
        check_state
        [[ "$release" != null ]] || { echo "Draft is missing." >&2; exit 1; }
        id=$(jq -er .id <<<"$release")
        assert_draft
        [[ $(jq -r .target_commitish <<<"$release") == "$RELEASE_SHA" ]] ||
            { echo "Draft target does not match selected release commit" >&2; exit 1; }
        jq -e --arg source "$SOURCE_SHA" '(.body // "") | contains("<!-- tuki-binary-source: " + $source + " -->")' <<<"$release" >/dev/null ||
            { echo "Draft binary provenance does not match selected source" >&2; exit 1; }
        assets=$(gh api --paginate --slurp "repos/$GH_REPO/releases/$id/assets?per_page=100")
        jq -e '
            [.[][]] as $assets |
            ($assets | all(.state == "uploaded" and .size > 0)) and
            (($assets | map(.name) | sort) == [
                "SHA256SUMS",
                "tuki-aarch64-apple-darwin.tar.gz",
                "tuki-aarch64-unknown-linux-gnu.tar.gz",
                "tuki-x86_64-apple-darwin.tar.gz",
                "tuki-x86_64-pc-windows-msvc.zip",
                "tuki-x86_64-unknown-linux-gnu.tar.gz"
            ])
        ' <<<"$assets" >/dev/null || { echo "Draft assets are incomplete" >&2; exit 1; }
        gh api --method PATCH "repos/$GH_REPO/releases/$id" \
            -f tag_name="$TAG" -f target_commitish="$RELEASE_SHA" \
            -F draft=false -f make_latest="${LATEST:?}" |
            jq -e --arg tag "$TAG" '.draft == false and .tag_name == $tag' >/dev/null
        ;;
    *)
        echo "Usage: release-state.sh check|draft|publish" >&2
        exit 2
        ;;
esac
