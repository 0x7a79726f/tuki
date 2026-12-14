#!/usr/bin/env bash
# Choose a complete set of archives from this release workflow only.
set -euo pipefail
: "${GH_REPO:?}" "${DEFAULT_BRANCH:?}" "${GITHUB_SHA:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_OUTPUT:?}"

[[ "$GITHUB_REF" == "refs/heads/$DEFAULT_BRANCH" ]] || {
    echo "Release must be dispatched from the default branch." >&2
    exit 1
}

required='["binary-aarch64-apple-darwin","binary-aarch64-unknown-linux-gnu","binary-x86_64-apple-darwin","binary-x86_64-pc-windows-msvc","binary-x86_64-unknown-linux-gnu"]'

# Ignore only the new job-level reuse guard when comparing build definitions.
build_definition() {
    git show "$1:.github/workflows/release.yml" |
        sed -n '/^  build:$/,/^  [a-z_]*:$/p' |
        sed '/^    if: needs.prepare.outputs.reused != '\''true'\''$/d'
}

compatible() {
    local sha=$1 old_build new_build
    [[ "$sha" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || return 1
    git merge-base --is-ancestor "$sha" "$GITHUB_SHA" || return 1
    old_build=$(build_definition "$sha") || return 1
    new_build=$(build_definition "$GITHUB_SHA") || return 1
    [[ -n "$old_build" && "$old_build" == "$new_build" ]] || return 1
    # These files do not affect the compiled binaries or the archive contents.
    # In particular, release.py, Cargo manifests, licenses, and build actions
    # are intentionally NOT excluded.
    git diff --quiet "$sha" "$GITHUB_SHA" -- . \
        ':(exclude).github/workflows/release.yml' \
        ':(exclude)scripts/release-state.sh' \
        ':(exclude)scripts/reuse-release.sh' \
        ':(exclude)scripts/test_release_state.py' \
        ':(exclude)CODE_OF_CONDUCT.md'
}

emit() {
    printf 'run_id=%s\nsource_sha=%s\nreused=%s\n' "$1" "$2" "$3" >> "$GITHUB_OUTPUT"
}

if [[ "${REUSE:-false}" != true ]]; then
    [[ -z "${REUSE_RUN_ID:-}" ]] || { echo "reuse_run_id requires reuse=true" >&2; exit 1; }
    emit "$GITHUB_RUN_ID" "$GITHUB_SHA" false
    exit 0
fi

# Explicit IDs are still checked against the workflow, branch and source.
workflow_id=$(gh api "repos/$GH_REPO/actions/workflows/release.yml" --jq .id)
if [[ -n "${REUSE_RUN_ID:-}" ]]; then
    [[ "$REUSE_RUN_ID" =~ ^[0-9]+$ ]] || { echo "Invalid reuse run ID" >&2; exit 1; }
    candidates=$(gh api "repos/$GH_REPO/actions/runs/$REUSE_RUN_ID" | jq -c '[.]')
else
    candidates=$(gh api --method GET "repos/$GH_REPO/actions/workflows/$workflow_id/runs" \
        -f branch="$DEFAULT_BRANCH" -f event=workflow_dispatch -f status=completed -F per_page=100 |
        jq -c '.workflow_runs')
fi

while IFS=$'\t' read -r run sha; do
    [[ "$run" != "$GITHUB_RUN_ID" ]] || continue
    compatible "$sha" || continue
    artifacts=$(gh api --paginate --slurp "repos/$GH_REPO/actions/runs/$run/artifacts?per_page=100")
    if jq -e --argjson required "$required" '
        ([.[].artifacts[] | select(.name | startswith("binary-"))]) as $bins |
        ($bins | all(.expired == false and .size_in_bytes > 0)) and
        (($bins | map(.name) | sort) == ($required | sort))
    ' <<<"$artifacts" >/dev/null; then
        echo "Reusing all five archives from run $run (source $sha)"
        emit "$run" "$sha" true
        exit 0
    fi
done < <(jq -r --arg branch "$DEFAULT_BRANCH" --argjson workflow "$workflow_id" '
    .[] | select(.workflow_id == $workflow and .head_branch == $branch and
    .event == "workflow_dispatch" and .status == "completed") | [.id, .head_sha] | @tsv
' <<<"$candidates")

if [[ -n "${REUSE_RUN_ID:-}" ]]; then
    echo "Requested run has no complete compatible artifact set" >&2
    exit 1
fi
echo "No complete compatible release artifacts found; building normally."
emit "$GITHUB_RUN_ID" "$GITHUB_SHA" false
