#!/usr/bin/env bash
# Local build gate only. No SSH deployment, service or database operations.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
case "${1:-}" in
  --check-only|--build) ;;
  *) echo 'usage: bash tools/verify-release.sh --check-only|--build' >&2; exit 2;;
esac
[[ $# == 1 ]] || exit 2
check_head() {
  local branch head tip dirty
  branch=$(git branch --show-current) || return 1
  [[ "$branch" == main ]] || { echo '请在 main 分支验证' >&2; return 1; }
  head=$(git rev-parse --verify HEAD) || return 1
  tip=$(GIT_TERMINAL_PROMPT=0 git ls-remote --exit-code origin refs/heads/main) || return 1
  [[ "$tip" == "$head"$'\t'refs/heads/main ]] || { echo '远端提交不一致' >&2; return 1; }
  dirty=$(git status --porcelain --untracked-files=all) || return 1
  [[ -z "$dirty" ]] || { echo '请先处理工作区与暂存区变更' >&2; return 1; }
  printf '%s\n' "$head"
}
revision=$(check_head)
if [[ "$1" == --build ]]; then
  export CARGO_TARGET_DIR="$PWD/target"
  FMM_RELEASE_ID="$revision" cargo build --locked --release
  verified=$(check_head)
  [[ "$verified" == "$revision" ]] || { echo '构建过程中提交发生变化' >&2; exit 1; }
  sha256sum target/release/fmm-game
fi
printf 'main %s\n' "$revision"
