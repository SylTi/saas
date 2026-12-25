#!/usr/bin/env bash
# publish-cherrypick.sh
# Usage: ./publish-cherrypick.sh [--dry-run] <commit-sha>
#
# Cherry-picks one commit onto the public tip and pushes it to the public repo.
# --dry-run does everything except the push.
#
# Assumes:
# - public remote is named "public" and push is disabled via:
#     git remote set-url --push public DISABLED
#   (this script never changes that; it pushes to the fetch URL explicitly)
# - OSS branch is "public-main"
# - public repo target branch is "main"
# - it runs from the private checkout, which has the boundary check. Without the
#   check nothing can be published.
#
# Override with env vars:
#   PUBLIC_REMOTE=public PUBLIC_BRANCH=public-main PUBLIC_TARGET_BRANCH=main ./publish-cherrypick.sh <sha>

# If someone sources this in zsh by mistake, fail with a clear message.
if [ -z "${BASH_VERSION:-}" ]; then
  echo "Please run this script with bash: bash $0 <commit-sha>" >&2
  return 2 2>/dev/null || exit 2
fi

set -euo pipefail

BOUNDARY_CHECK="scripts/enterprise-boundary/check.sh"
PUBLIC_REMOTE="${PUBLIC_REMOTE:-public}"
PUBLIC_BRANCH="${PUBLIC_BRANCH:-public-main}"
PUBLIC_TARGET_BRANCH="${PUBLIC_TARGET_BRANCH:-main}"

SWITCHED=0
PICKING=0
PUSHED=0
ORIGINAL_BRANCH=""
ORIGINAL_COMMIT=""

die() {
  echo "Error: $1" >&2
  exit 1
}

return_to_original() {
  if [[ -n "$ORIGINAL_BRANCH" ]]; then
    git switch --quiet "$ORIGINAL_BRANCH" || return 1
  else
    git switch --quiet --detach "$ORIGINAL_COMMIT" || return 1
  fi
  SWITCHED=0
  echo "Returned to: ${ORIGINAL_BRANCH:-$ORIGINAL_COMMIT}"
}

cleanup() {
  local status=$?
  trap - EXIT
  trap '' INT TERM
  if [[ $PICKING -eq 1 ]] && git rev-parse --quiet --verify CHERRY_PICK_HEAD >/dev/null; then
    if git cherry-pick --abort; then
      echo "The cherry-pick was aborted." >&2
    else
      echo "ERROR: could not abort the cherry-pick. Run: git cherry-pick --abort" >&2
    fi
  fi
  if [[ $SWITCHED -eq 1 ]] && ! return_to_original; then
    echo "ERROR: you are NOT on your original branch. Fix the problem above, then run:" >&2
    echo "  git switch ${ORIGINAL_BRANCH:---detach $ORIGINAL_COMMIT}" >&2
  fi
  if [[ $status -ne 0 && $PUSHED -eq 1 ]]; then
    echo "FAILED after the push: the commit IS public." >&2
  elif [[ $status -ne 0 ]]; then
    echo "FAILED: the publish did not complete." >&2
  fi
  exit "$status"
}

# Fast-forward the local publishing branch to the public tip. Git refuses if the branch
# has commits that are not public, or if it is checked out in any worktree.
sync_public_branch() {
  git fetch "$PUBLIC_REMOTE" "refs/heads/${PUBLIC_TARGET_BRANCH}:refs/heads/${PUBLIC_BRANCH}"
}

confirm_push() {
  local answer=""
  read -r -p "Type 'publish' to push this commit to the PUBLIC repo: " answer || true
  [[ "$answer" == "publish" ]]
}

# Everything runs from a function, so bash has read the whole script before
# "git switch" replaces it in the working tree.
main() {
  local dry_run=0 commit fetch_url public_tip new_commit

  if [[ "${1:-}" == "--dry-run" ]]; then
    dry_run=1
    shift
  fi
  if [[ $# -ne 1 || "$1" == -* ]]; then
    echo "Usage: $0 [--dry-run] <commit-sha>" >&2
    exit 1
  fi

  cd "$(git rev-parse --show-toplevel)"

  # Resolve now: a name like HEAD means something else after the switch.
  commit="$(git rev-parse --verify "$1^{commit}")"
  fetch_url="$(git remote get-url "$PUBLIC_REMOTE")"

  if [[ ! -f "$BOUNDARY_CHECK" ]]; then
    die "$BOUNDARY_CHECK not found, so the commit cannot be checked. Refusing to publish.
Run this from an up-to-date branch of the private checkout."
  fi
  if ! git diff --quiet || ! git diff --cached --quiet; then
    die "working tree not clean. Commit or stash first."
  fi

  ORIGINAL_BRANCH="$(git symbolic-ref --quiet --short HEAD || true)"
  ORIGINAL_COMMIT="$(git rev-parse HEAD)"
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  sync_public_branch || die "could not fast-forward '$PUBLIC_BRANCH' to $PUBLIC_REMOTE/$PUBLIC_TARGET_BRANCH.
If it was rejected, the branch has commits that are not public. Inspect it before publishing."
  public_tip="$(git rev-parse --verify "refs/heads/${PUBLIC_BRANCH}")"
  if [[ "$public_tip" != "$(git rev-parse --verify FETCH_HEAD)" ]]; then
    die "'$PUBLIC_BRANCH' is not equal to the public tip."
  fi

  # Pick on a detached HEAD: a run that does not push leaves nothing on the branch.
  SWITCHED=1
  git switch --quiet --detach "$public_tip"
  PICKING=1
  if ! git cherry-pick -x "$commit"; then
    git status --short --untracked-files=no >&2
    die "cherry-pick of $commit failed (see above)."
  fi
  PICKING=0
  new_commit="$(git rev-parse HEAD)"

  # The boundary check exists only on the original branch, so go back before running it.
  return_to_original || die "could not leave the detached public commit."
  bash "$BOUNDARY_CHECK" "$public_tip" "$new_commit" ||
    die "the boundary check did not pass. Nothing was pushed."

  echo
  echo "To be published to $fetch_url ($PUBLIC_TARGET_BRANCH), message included:"
  git --no-pager log --stat --format=fuller "$public_tip..$new_commit"
  echo

  if [[ $dry_run -eq 1 ]]; then
    echo "Dry run: nothing was pushed."
    return 0
  fi
  confirm_push || die "not confirmed. Nothing was pushed."

  git push "$fetch_url" "${new_commit}:refs/heads/${PUBLIC_TARGET_BRANCH}"
  PUSHED=1
  sync_public_branch || die "could not update the local '$PUBLIC_BRANCH' branch."
  echo "Done: cherry-picked ${commit} and pushed it to ${PUBLIC_REMOTE}/${PUBLIC_TARGET_BRANCH}."
}

main "$@"
exit
