#!/bin/bash
# In-container entrypoint for the smsai sandbox. Driven by sandbox.sh through SANDBOX_* variables.
#   sandbox-entry shell          set up smsai, then open a shell in the target
#   sandbox-entry run  <host>    set up smsai, run the task unattended on <host>, check it, collect results
#   sandbox-entry chat <host>    set up smsai, open <host> interactively with the task prompt preloaded
#   sandbox-entry login          sign each of SANDBOX_HOSTS in (URL/device code) and save it in the /auth volume
#   sandbox-entry status         show each host's sign-in state
set -uo pipefail

mode=${1:-shell}
host=${2:-}
hosts=${SANDBOX_HOSTS:-claude,codex,copilot,opencode}
target=/work/${SANDBOX_TARGET:-project}
results=/results
timeout_s=${SANDBOX_TIMEOUT:-3600}
prompt=${SANDBOX_PROMPT:-}
check=${SANDBOX_CHECK:-}
export SMSAI_TRACE=$results/trace.jsonl

log() { printf '[sandbox] %s\n' "$*" >&2; }

# Sign-ins live in the /auth volume and are copied in at start and saved back when they change, so a token the
# host refreshes during a run is kept. Host files copied by --auth-from-host are used as is and never saved.
auth_files() {
  case "$1" in
  claude) echo .claude/.credentials.json .claude.json ;;
  codex) echo .codex/auth.json ;;
  copilot) (cd "$HOME" && ls .copilot/*.json 2>/dev/null) ;;
  opencode) echo .local/share/opencode/auth.json ;;
  esac
}
auth_store() { [ "${SANDBOX_AUTH:-volume}" = volume ] && [ -d /auth ] && [ -w /auth ]; }
restore_auth() {
  auth_store || return 0
  local f
  for f in $(cd /auth && find . -type f -printf '%P\n' 2>/dev/null); do
    mkdir -p "$HOME/$(dirname "$f")" && cp -p "/auth/$f" "$HOME/$f"
  done
}
save_auth() {
  auth_store || return 0
  local h f
  for h in claude codex copilot opencode; do
    for f in $(auth_files "$h"); do
      [ -f "$HOME/$f" ] || continue
      cmp -s "$HOME/$f" "/auth/$f" && continue
      mkdir -p "/auth/$(dirname "$f")" && cp -p "$HOME/$f" "/auth/$f.tmp" && chmod 600 "/auth/$f.tmp" && mv "/auth/$f.tmp" "/auth/$f"
    done
  done
}
signed_in() {
  case "$1" in
  claude) claude auth status ;;
  codex) codex login status ;;
  copilot) if [ -n "${COPILOT_GITHUB_TOKEN:-}${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]; then echo 'token from environment'; \
           elif grep -qsiE 'token|oauth|logged' "$HOME"/.copilot/*.json; then echo 'signed in (saved token)'; else echo 'not signed in'; false; fi ;;
  opencode) opencode auth list ;;
  esac
}

case "$mode" in shell | run | chat | login | status) ;; *) log "Unknown mode: $mode (shell|run|chat|login|status)"; exit 64 ;; esac
restore_auth

if [ "$mode" = login ] || [ "$mode" = status ]; then
  IFS=, read -r -a list <<< "$hosts"
  for h in "${list[@]}"; do
    printf '\n\033[1m== %s ==\033[0m\n' "$h"
    if [ "$mode" = login ]; then
      case "$h" in
      claude) log 'Open the URL below in your browser, approve, then paste the code back here.'; claude auth login ;;
      codex) log 'Open the URL below and enter the one-time code shown.'; codex login --device-auth ;;
      copilot) log 'Open the URL below and enter the code. If asked where to keep the token, choose the plain-text file (no keychain here).'; copilot login --device-code ;;
      opencode)
        if [ -z "${SANDBOX_OPENCODE_PROVIDER:-}" ]; then
          log 'Skipped: the free opencode/* models need no sign-in. Use --opencode-provider <id> to sign in to a provider.'
        else
          log "Signing OpenCode in to $SANDBOX_OPENCODE_PROVIDER: open the URL and enter the code."
          opencode auth login --provider "$SANDBOX_OPENCODE_PROVIDER"
        fi ;;
      *) log "Unknown host: $h"; continue ;;
      esac || log "$h login did not finish"
      save_auth
    fi
    signed_in "$h" 2>&1 | sed 's/^/  /'
  done
  auth_store && log 'Sign-ins are saved in the smsai-sandbox-auth volume for later runs.' || log 'Not saved: no auth volume (--no-auth or --auth-from-host).'
  exit 0
fi
if [ "$mode" != shell ]; then
  case "$host" in claude | codex | copilot | opencode) ;; *) log "Unknown host: '$host'"; exit 64 ;; esac
  [ -n "$prompt" ] || { log 'SANDBOX_PROMPT is empty.'; exit 64; }
  hosts=$host
fi
[ -d "$target/.git" ] || { log "No target repository at $target"; exit 66; }

# The orchestrator's own model: an explicit SANDBOX_SESSION_MODEL, else the host's mapped opus tier.
session_model() {
  local h=$1 v
  [ -n "${SANDBOX_SESSION_MODEL:-}" ] && { printf '%s' "$SANDBOX_SESSION_MODEL"; return; }
  [ "$h" = claude ] && return
  for v in ${SANDBOX_MODELS:-}; do
    case "$v" in "$h.opus="*) v=${v#*=}; [ "$v" != inherit ] && printf '%s' "$v"; return ;; esac
  done
}

collect() {
  local rc=$1
  cd "$target" || return
  git add -A -N . 2>/dev/null
  git --no-pager diff --binary sandbox-baseline > "$results/diff.patch" 2>/dev/null
  git --no-pager diff --stat sandbox-baseline > "$results/diff-stat.txt" 2>/dev/null
  git status --porcelain=v1 > "$results/git-status.txt" 2>/dev/null
  [ -d .agent-team ] && cp -a .agent-team "$results/agent-team" 2>/dev/null
  SMSAI_TRACE= smsai doctor --project "$target" > "$results/doctor-after.txt" 2>&1
  local check_rc=skipped
  if [ -n "$check" ]; then
    log "Acceptance check: $check"
    (cd "$target" && timeout -k 10 900 bash -c "$check") > "$results/check.log" 2>&1
    check_rc=$?
    log "Acceptance check exit: $check_rc"
  fi
  local denies=0 gate='' outcome
  [ -f "$SMSAI_TRACE" ] && denies=$(grep -c '"decision":"deny"' "$SMSAI_TRACE")
  # A step only the user may take (allow-unsandboxed, skip, approve, accept, files allow, clear-tamper) or a question
  # to the user ends an unattended run by design; that is reported apart from a failure.
  [ -f "$results/agent.log" ] && gate=$(grep -oE "run\.mjs (allow-unsandboxed|approve [a-z0-9-]+|skip [^\`]*|accept[^\`]*|files allow [^\`]*|clear-tamper)[^\`]*|May I (continue|proceed)[^?]*\?|[Ss]hall I (continue|proceed)[^?]*\?" "$results/agent.log" | tail -1)
  if [ "$check_rc" = 0 ]; then outcome=PASS
  elif [ "$rc" = 124 ]; then outcome=TIMEOUT
  elif [ -n "$gate" ]; then outcome=STOPPED-AT-GATE
  elif [ "$check_rc" = skipped ]; then outcome=NO-CHECK
  else outcome=FAIL; fi
  jq -n --arg host "${host:-shell}" --arg target "$target" --arg agent_exit "$rc" --arg check_exit "$check_rc" \
        --arg denies "$denies" --arg files "$(wc -l < "$results/git-status.txt" | tr -d ' ')" \
        --arg outcome "$outcome" --arg gate "$gate" --slurpfile meta /opt/sandbox/sandbox-meta.json \
        '{host:$host, target:$target, outcome:$outcome, waiting_on:$gate, agent_exit:$agent_exit, check_exit:$check_exit,
          policy_denies:($denies|tonumber), changed_files:($files|tonumber), finished:(now|todate), image:$meta[0]}' \
        > "$results/summary.json"
  log "Outcome: $outcome${gate:+ (waiting on: $gate)}"
  log "Results: summary.json, diff.patch, agent.log, trace.jsonl, check.log (exit $rc)"
  save_auth
}

# 1. Install smsai into the target for the selected hosts.
model_args=()
for v in ${SANDBOX_MODELS:-}; do
  h=${v%%.*}
  [[ ",$hosts," == *",$h,"* ]] && model_args+=(--model "$v")
done
log "smsai setup --project $target --hosts $hosts ${model_args[*]}"
if ! smsai setup --project "$target" --hosts "$hosts" "${model_args[@]}" < /dev/null > "$results/setup.txt" 2>&1; then
  cat "$results/setup.txt" >&2
  log 'smsai setup failed.'
  exit 70
fi
SMSAI_TRACE= smsai doctor --project "$target" > "$results/doctor.txt" 2>&1
doctor_rc=$?
cat "$results/doctor.txt" >&2
[ "$doctor_rc" -eq 0 ] || log "smsai doctor exit $doctor_rc (continuing; see doctor.txt)"
cd "$target" || exit 66

case "$mode" in
shell)
  cat >&2 <<EOF

[sandbox] smsai is installed in $target for: $hosts
[sandbox] Fixture repo: /work/fixture   Results folder: $results   Policy trace: \$SMSAI_TRACE
[sandbox] Start a host here, for example:
    claude                       then: /smsai:smsai <task>
    codex                        then: /hooks (approve once), \$smsai <task>
    copilot                      then: use the smsai skill to <task>
    opencode --agent jarvis      then: <task>
[sandbox] The task prompt (if one was chosen) is in \$SANDBOX_PROMPT. Type 'exit' to collect results and stop.

EOF
  bash -l
  rc=$?
  collect "$rc"
  exit 0
  ;;
run)
  model=$(session_model "$host")
  [ "$host" = codex ] && [ -n "$model" ] && prompt="$prompt
(The user confirms: this session runs on $model, the opus-tier model in the smsai table.)"
  log "Running $host unattended in $target${model:+ on $model} (timeout ${timeout_s}s)"
  case "$host" in
  claude) cmd=(claude -p "$prompt" --dangerously-skip-permissions ${model:+--model "$model"}) ;;
  codex) cmd=(codex exec --dangerously-bypass-approvals-and-sandbox --dangerously-bypass-hook-trust --skip-git-repo-check -C "$target" ${model:+-m "$model"} "$prompt") ;;
  copilot) cmd=(copilot -p "$prompt" --allow-all --no-ask-user ${model:+--model "$model"}) ;;
  opencode) cmd=(opencode run --agent jarvis ${model:+-m "$model"} "$prompt") ;;
  esac
  timeout -k 30 "$timeout_s" "${cmd[@]}" < /dev/null 2>&1 | tee "$results/agent.log"
  rc=${PIPESTATUS[0]}
  [ "$rc" -eq 124 ] && log "Timed out after ${timeout_s}s"
  collect "$rc"
  exit "$rc"
  ;;
chat)
  model=$(session_model "$host")
  [ "$host" = codex ] && [ -n "$model" ] && prompt="$prompt
(The user confirms: this session runs on $model, the opus-tier model in the smsai table.)"
  log "For a step only you may take (allow-unsandboxed, skip, approve), open another terminal and run: ./sandbox.sh approve --hosts $host"
  log "Opening $host interactively${model:+ on $model}. The task prompt is preloaded; answer approvals in the terminal. Exit the host to collect results."
  case "$host" in
  claude) cmd=(claude ${model:+--model "$model"} "$prompt") ;;
  codex) cmd=(codex --dangerously-bypass-hook-trust -C "$target" ${model:+-m "$model"} "$prompt") ;;
  copilot) cmd=(copilot -i "$prompt" ${model:+--model "$model"}) ;;
  opencode) cmd=(opencode --agent jarvis ${model:+-m "$model"} --prompt "$prompt") ;;
  esac
  "${cmd[@]}"
  rc=$?
  collect "$rc"
  exit "$rc"
  ;;
esac
