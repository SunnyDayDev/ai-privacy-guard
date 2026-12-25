#!/usr/bin/env bash
set -euo pipefail

# Compare trees, including both sides of renames across the OpenSpec boundary.
only_specs() {
  local status=0
  git cat-file -e "$1^{commit}" 2>/dev/null || return 1
  git diff --quiet --no-renames "$1" "$2" -- . ':(exclude)openspec/**' || return 1
  git diff --quiet "$1" "$2" -- openspec/ || status=$?
  [[ $status == 1 ]]
}

# A final archive push can follow a tested implementation in the same PR.
# Never let it replace a failed, pending or unknown result with a green check.
previous_run_passed() {
  local result
  result=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/test.yml/runs?event=pull_request&head_sha=$BEFORE&per_page=1" \
    --jq '.workflow_runs[0] | [.conclusion, .display_title] | join(" ")') || return 1
  [[ $result == "success PR #$PR_NUMBER on $BASE" ]]
}

specs_only=false
if [[ $GITHUB_EVENT_NAME == pull_request ]]; then
  # HEAD is the proposed merge. BEFORE and HEAD_SHA are branch commits.
  if only_specs "$BASE" HEAD; then
    specs_only=true
  elif [[ -n ${BEFORE:-} ]] && git merge-base --is-ancestor "$BEFORE" "$HEAD_SHA" &&
       only_specs "$BEFORE" "$HEAD_SHA" && previous_run_passed; then
    specs_only=true
  fi
elif [[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == refs/heads/* ]]; then
  base=$BEFORE
  if [[ $base == 0000000000000000000000000000000000000000 ]]; then
    base=$(git merge-base origin/main HEAD || true)
  fi
  if [[ -n $base ]] && only_specs "$base" HEAD; then
    specs_only=true
  fi
fi
echo "specs_only=$specs_only"
