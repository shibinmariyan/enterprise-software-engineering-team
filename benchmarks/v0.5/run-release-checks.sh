#!/bin/bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  bash benchmarks/v0.5/run-release-checks.sh offline [LOCAL_IMAGE]
  bash benchmarks/v0.5/run-release-checks.sh prepare MODEL
  bash benchmarks/v0.5/run-release-checks.sh context MODEL

offline: full Docker regressions and both mock counterfactual orders; no model calls.
prepare: generate both three-arm context orders without model calls.
context: six fresh read-only Codex calls; requires Codex authentication and model quota.
Results are retained in a printed temporary directory. No images are pulled.
These checks do not certify host delivery enforcement or release readiness.
EOF
}

mode=${1:---help}
case "$mode" in
  --help|-h) usage; exit 0 ;;
  offline) [[ $# -le 2 ]] || { usage >&2; exit 64; } ;;
  prepare|context)
    [[ $# -eq 2 && $2 =~ ^[[:alnum:]][[:alnum:]._-]*$ ]] || { usage >&2; exit 64; }
    ;;
  *) usage >&2; exit 64 ;;
esac

repo_root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$repo_root"
umask 077
results=$(mktemp -d "${TMPDIR:-/tmp}/smsai-release-checks-XXXXXXXX")
printf 'Results directory: %s\n' "$results"
{
  printf 'Mode: %s\nUTC: %s\n' "$mode" "$(date -u +%FT%TZ)"
  printf 'Git HEAD: '
  git rev-parse HEAD
  printf '%s\n' 'Working-tree status (HEAD alone does not identify these sources):'
  git status --short
} > "$results/environment.txt"

run_check() {
  local label=$1
  shift
  printf '\nRunning %s\n' "$label"
  if "$@" 2>&1 | tee "$results/$label.log"; then
    printf '%s: command completed\n' "$label" >> "$results/summary.txt"
  else
    local status=$?
    printf '%s: failed (exit %s); remaining checks not run\n' "$label" "$status" | tee -a "$results/summary.txt"
    exit "$status"
  fi
}

if [[ $mode == offline ]]; then
  image=${2:-node:24-bookworm}
  run_check regression bash benchmarks/v0.5/run-docker-smoke.sh --regression --image "$image"
  run_check counterfactual-normal bash benchmarks/v0.5/run-counterfactual-docker.sh --image "$image"
  run_check counterfactual-reverse bash benchmarks/v0.5/run-counterfactual-docker.sh --image "$image" --reverse
else
  extra=()
  [[ $mode != prepare ]] || extra=(--prepare)
  for order in pilot-full-first pilot-retrieval-first; do
    run_check "$order" bash benchmarks/v0.5/run-codex-handoff.sh "$2" "$order" "${extra[@]}"
  done
fi

printf '\nCommands completed. Logs: %s\n' "$results"
printf '%s\n' 'Review test summaries and the evidence/report.json paths printed in the logs.' \
  'Model decisions, acceptance evidence, and comparisons still require review. Release remains on hold.'
