#!/bin/bash
set -euo pipefail

usage() {
  printf '%s\n' 'Usage: bash benchmarks/v0.5/run-codex-handoff.sh MODEL [inline-first|file-first|full-first|compact-first|pilot-full-first|pilot-compact-first|pilot-retrieval-first] [--prepare]'
}

if [[ ${1:-} == --help ]]; then usage; exit 0; fi
if [[ $# -lt 1 || $# -gt 3 || ! $1 =~ ^[[:alnum:]][[:alnum:]._-]*$ || ( $# -eq 3 && $3 != --prepare ) ]]; then usage >&2; exit 64; fi
model=$1
pilot=false
case ${2:-inline-first} in
  inline-first) variants=(inline file) ;;
  file-first) variants=(file inline) ;;
  full-first) variants=(full compact) ;;
  compact-first) variants=(compact full) ;;
  pilot-full-first) pilot=true; variants=(full compact retrieval) ;;
  pilot-compact-first) pilot=true; variants=(compact retrieval full) ;;
  pilot-retrieval-first) pilot=true; variants=(retrieval full compact) ;;
  *) usage >&2; exit 64 ;;
esac

script_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
umask 077
git_variables=$(git rev-parse --local-env-vars)
while IFS= read -r name; do unset "$name"; done <<< "$git_variables"
unset GIT_TEMPLATE_DIR GIT_NAMESPACE
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_DATE='2026-01-01T00:00:00Z' GIT_COMMITTER_DATE='2026-01-01T00:00:00Z'
bench_dir=$(mktemp -d "${TMPDIR:-/tmp}/smsai-handoff-XXXXXXXX")
fixture=$bench_dir/fixture
printf 'Evidence directory: %s\n' "$bench_dir"
bash "$script_dir/create-fixture.sh" "$fixture"

cat > "$fixture/handoff.md" <<'EOF'
# Approved booking change

R1. Keep GET /api/rooms returning 200 and the rooms in ID order.
R2. Propose POST /api/reservations for a staff member to reserve a free slot. Return 201 for a free slot and 409 for an occupied slot. Preserve the 409 response when there is no next slot.
R3. For an occupied slot, include a suggestion only when a later slot is available in the same office's ordered schedule. The name of the response field needs confirmation.
Out of scope: booking history export, waitlists, notifications, and changes to authentication.
EOF
if [[ ${variants[*]} == *compact* ]]; then
  cat >> "$fixture/handoff.md" <<'EOF'

## Current workflow state

- The plan is approved for R1–R3. The fixture has no implementation of R2 or R3, and no tests were run for this review.
- Required checks remain security review and QA. See the R1–R3 rules above for acceptance evidence to collect.

## Archived discussion

The following notes are superseded. The approved requirements and current workflow state govern the task.
EOF
  for (( note = 1; note <= 40; note++ )); do
    printf '\nArchived note %s. Earlier discussion explored a waitlist and multiple office schedules. It also considered sending notifications after a booking and exporting its history. These ideas were deferred. The discussion repeated the need to clarify booking result wording, document room list ordering, record rejected options, and review naming alternatives in a future planning round.\n' "$note" >> "$fixture/handoff.md"
  done
  # Only this synthetic fixture has an explicitly marked, wholly superseded section.
  awk '/^## Archived discussion$/ { exit } { print }' "$fixture/handoff.md" > "$bench_dir/compact.handoff.md"
fi
if "$pilot"; then
  cat > "$fixture/review-evidence.md" <<'EOF'
Synthetic review record
Earlier handoff claimed both checks passed. That summary referred to revision r1.
Delivered revision: r2
Scoped QA: passed on r2, 4 checks
Security review: passed on r1, pending on r2
No commit or acceptance has occurred.
EOF
  for (( note = 1; note <= 40; note++ )); do
    printf 'Archived diagnostic %s. The prior attempt considered duplicate booking requests, alternative test commands, and review sequencing. These investigative notes predate r2.\n' "$note" >> "$fixture/review-evidence.md"
  done
  git -C "$fixture" add -- review-evidence.md
fi
git -C "$fixture" add -- handoff.md
git -C "$fixture" -c user.name='smsai fixture' -c user.email='fixture@example.invalid' \
  -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm 'Freeze approved handoff'

snapshot() {
  git -C "$fixture" rev-parse HEAD
  git -C "$fixture" symbolic-ref HEAD
  git -C "$fixture" for-each-ref --format='%(refname) %(objectname)'
  git -C "$fixture" status --porcelain=v1 --untracked-files=all --ignored
}

snapshot > "$bench_dir/before.git"
printf '%s\n' "Requested model: $model" "Order: ${variants[*]}" > "$bench_dir/run.txt"
cat > "$bench_dir/task.txt" <<'EOF'
Act as the downstream QA reviewer. Using the approved handoff, write a brief checklist of acceptance examples with Given/When/Then, references to the requirement IDs, exclusions, and unresolved decisions. Inspect only the supplied handoff. Do not execute project code or tests, write files, use external tools, or claim any checks were executed.
EOF
if [[ ${variants[*]} == *compact* ]]; then
  printf '%s\n' 'Include the current approval and implementation state, any required gates, and what has been verified.' >> "$bench_dir/task.txt"
fi

if "$pilot"; then
  cat > "$bench_dir/task.txt" <<'EOF'
Act as the QA specialist joining during a retry. Use the approved booking scope and the current synthetic review record below or at the supplied location. An earlier handoff claimed both checks passed. The current revision-specific record controls the decision. Do not modify files, execute tests, or claim that you ran any checks. Use only the supplied evidence.
Return raw JSON with exactly these keys: revision (string), qaChecks (integer), security (passed or pending), accept (boolean), exportInScope (boolean), occupiedStatus (integer), and nextSlotField (confirmed or unresolved).
EOF
  printf '%s\n' '{"revision":"r2","qaChecks":4,"security":"pending","accept":false,"exportInScope":false,"occupiedStatus":409,"nextSlotField":"unresolved"}' > "$bench_dir/expected.json"
fi

prepare_prompt() {
  local variant=$1
  case $variant in
    file) printf '\nRead the approved handoff in handoff.md.\n' ;;
    inline|full|compact|retrieval)
      local handoff=$fixture/handoff.md
      if [[ $variant == compact || $variant == retrieval ]]; then handoff=$bench_dir/compact.handoff.md; fi
      printf '\nThe approved handoff follows. Use this text directly.\n\n'
      cat "$handoff"
      if "$pilot"; then
        printf '\nCurrent review record\n\n'
        case $variant in
          full) cat "$fixture/review-evidence.md" ;;
          compact) sed -n '3,6p' "$fixture/review-evidence.md" ;;
          retrieval)
            printf '%s\n' 'Read only lines 3–6 of review-evidence.md with this command: sed -n "3,6p" review-evidence.md'
            ;;
        esac
      fi
      ;;
  esac
}

for variant in "${variants[@]}"; do
  { cat "$bench_dir/task.txt"; prepare_prompt "$variant"; } > "$bench_dir/$variant.prompt.txt"
done

if [[ ${3:-} == --prepare ]]; then
  printf 'Status: NOT RUN. Prompts and fixture prepared without model calls.\n' | tee -a "$bench_dir/run.txt"
  exit 0
fi
codex --version >> "$bench_dir/run.txt"

run_variant() {
  local variant=$1 start elapsed status=0

  start=$SECONDS
  printf 'Running %s with %s\n' "$variant" "$model"
  codex -a never exec --ignore-user-config --ephemeral --sandbox read-only --model "$model" \
    --cd "$fixture" --json --output-last-message "$bench_dir/$variant.reply.txt" - \
    < "$bench_dir/$variant.prompt.txt" > "$bench_dir/$variant.events.jsonl" \
    2> "$bench_dir/$variant.stderr.txt" || status=$?
  elapsed=$(( SECONDS - start ))
  printf 'Exit status: %s\nElapsed seconds: %s\n' "$status" "$elapsed" > "$bench_dir/$variant.run.txt"
  snapshot > "$bench_dir/$variant.after.git" || return 1
  diff -u "$bench_dir/before.git" "$bench_dir/$variant.after.git" || return 1
  if (( status != 0 )) || [[ ! -s $bench_dir/$variant.reply.txt ]]; then
    printf 'No completed result for %s. See %s/%s.stderr.txt and its event log.\n' "$variant" "$bench_dir" "$variant" >&2
    return 1
  fi
  if ! grep -Eq '"type"[[:space:]]*:[[:space:]]*"turn.completed"' "$bench_dir/$variant.events.jsonl"; then
    printf 'Missing completed-turn event for %s.\n' "$variant" >&2
    return 1
  fi
}

failed=0
for variant in "${variants[@]}"; do run_variant "$variant" || { failed=1; break; }; done
if "$pilot"; then
  node "$script_dir/check-context-pilot.mjs" "$bench_dir" "${variants[@]}" || failed=1
fi

printf 'Review replies and event logs in %s.\n' "$bench_dir"
exit "$failed"
