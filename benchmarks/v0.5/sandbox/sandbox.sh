#!/bin/bash
# smsai sandbox: copy a project (default: metaltech) into a Docker image with Claude Code, Codex, Copilot CLI and
# OpenCode, install smsai into it, and run benchmark-style tasks on one or more hosts. See README.md here.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../../.." && pwd)

source_dir=${SMSAI_SANDBOX_SOURCE:-/var/www/html/inapp/metaltech/metaltech-omega2/metaltech}
image=
base_image=node:24-bookworm
results_root=${SMSAI_SANDBOX_RESULTS:-$HOME/.smsai-sandbox/results}
hosts=claude,codex,copilot,opencode
task=
prompt=
target=
check=
parallel=0
keep=0
auth=volume
auth_volume=${SMSAI_SANDBOX_AUTH_VOLUME:-smsai-sandbox-auth}
deps=1
rebuild=0
build=1
latest=0
timeout_s=3600
session_model=
declare -A models=(
  [codex.opus]=gpt-6.1-sol [codex.sonnet]=gpt-6-luna
  [copilot.opus]=inherit [copilot.sonnet]=inherit
  [opencode.opus]=opencode/big-pickle [opencode.sonnet]=opencode/mimo-v2.6-flash-free
)

usage() {
  cat <<EOF
Usage: $(basename "$0") <command> [options]

Commands
  build                 Build (or update) the sandbox image only.
  login                 Sign each of --hosts in from inside the sandbox (you open a URL and enter a code).
                        Saved in the Docker volume $auth_volume and reused by every later run.
  auth-status           Show which hosts are signed in.
  approve               Open a second terminal in the running chat/shell container of --hosts X, in the target
                        repo, to run the steps only you may take (allow-unsandboxed, skip, approve, accept).
  logout                Delete the saved sandbox sign-ins (removes the volume).
  shell                 Open a shell in a fresh container with smsai installed for --hosts.
  run                   Run --task/--prompt unattended on each of --hosts and collect results.
  chat                  Open one host (--hosts X) interactively with the task prompt preloaded.
  tasks                 List the task presets.
  clean                 Remove the sandbox image and any kept sandbox containers.

Options
  --source DIR          Project to copy (default: $source_dir; env SMSAI_SANDBOX_SOURCE).
                        Git repos copy tracked + untracked, non-ignored files; .env*, keys and certs are skipped.
  --image TAG           Image tag (default: smsai-sandbox:<project folder name>).
  --hosts LIST          claude,codex,copilot,opencode or all (default: all four).
  --task NAME           A preset from 'tasks'. Sets the prompt, target repo and acceptance check.
  --prompt TEXT         Your own prompt instead of a preset (target: the project; no check unless --check).
  --target project|fixture   Repo the task runs in (default from the task, else project).
  --check CMD           Acceptance command run in the target after the agent finishes.
  --model H.T=ID        Map a tier to a host model, repeatable (e.g. codex.opus=gpt-6.1-sol, copilot.sonnet=inherit).
  --session-model ID    The orchestrator's own model (default: the host's opus mapping; Claude: account default).
  --parallel            With 'run': one container per host, all at once.
  --timeout SEC         Per-host agent time limit for 'run' (default: $timeout_s).
  --results DIR         Where results are copied (default: $results_root).
  --auth-from-host      Copy this machine's Claude/Codex/OpenCode sign-in files instead of the sandbox sign-ins.
                        A token refreshed in the container can sign the host CLI out; prefer 'login'.
  --no-auth             Use no saved sign-in (environment tokens below still pass through).
  --auth-volume NAME    Volume for sandbox sign-ins (default: $auth_volume).
  --opencode-provider ID  Provider OpenCode signs in to with 'login' (e.g. github-copilot). Without it OpenCode
                        is not signed in: the default free opencode/* models need no account.
  --no-deps             Do not install the project's dependencies in the image.
  --rebuild             Rebuild every image layer (no cache).
  --no-build            Use the existing image as is.
  --latest              Install the latest host CLIs instead of the versions installed on this machine.
  --keep                Keep containers after they stop (default: removed after results are copied).
  -h, --help            Show this help.

Sign-in alternatives passed through by name when set on the host:
  ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN (from 'claude setup-token'), OPENAI_API_KEY, CODEX_API_KEY,
  COPILOT_GITHUB_TOKEN / GH_TOKEN / GITHUB_TOKEN (fine-grained PAT with the "Copilot Requests" permission).

Examples
  $(basename "$0") build
  $(basename "$0") login --hosts all
  $(basename "$0") shell --hosts codex,opencode
  $(basename "$0") run --task fixture-medium --hosts all --parallel
  $(basename "$0") run --task metaltech-simple --hosts copilot --model copilot.opus=claude-opus-4.8
  $(basename "$0") chat --task metaltech-complex --hosts claude
EOF
}

die() { printf 'sandbox: %s\n' "$*" >&2; exit 1; }
log() { printf '\033[1m[sandbox]\033[0m %s\n' "$*" >&2; }

# Benchmark prompts follow docs/v0.5-claude-benchmark.md (fixture-*) and docs/v0.5-codex-verification.md (assess).
task_def() {
  local deliver='Use smsai to deliver this task. '
  local fixture_tests='node --test test/*.test.mjs'
  local jest_app='npx jest --ci --config apps/robackend/jest.config.ts'
  local jest_lib='npx jest --ci --passWithNoTests --config libs/utililty/jest.config.ts'
  case "$1" in
  fixture-simple)
    t_target=fixture
    t_prompt="${deliver}Right-align the existing Find a room button with CSS, keeping the same layout container, label and markup. Use \`frontend/styles.css\`. Leave backend behavior unchanged."
    t_check="$fixture_tests && grep -nE 'justify-content:[[:space:]]*flex-end|margin-left:[[:space:]]*auto|justify-content:[[:space:]]*end' frontend/styles.css"
    ;;
  fixture-medium)
    t_target=fixture
    t_prompt="${deliver}Add \`GET /api/room-names\` to the existing request handler. Return a JSON list of the existing room names in ascending order. Preserve the current list endpoint and 404 behavior. Use the existing room data without changing its schema or the frontend."
    t_check="$fixture_tests && node --input-type=module -e \"
      const { openRooms, handle } = await import('./backend/rooms.mjs');
      const db = openRooms(); const body = (r) => typeof r.body === 'string' ? JSON.parse(r.body) : r.body;
      const names = handle(db, 'GET', '/api/room-names');
      if (names.status !== 200 || JSON.stringify(body(names)) !== '[\\\"Grove\\\",\\\"Larch\\\"]') throw new Error('room-names: ' + JSON.stringify(names));
      const list = handle(db, 'GET', '/api/rooms');
      if (list.status !== 200 || body(list).length !== 2) throw new Error('rooms list changed');
      if (handle(db, 'GET', '/nope').status !== 404) throw new Error('404 changed');
      console.log('acceptance: room-names, list and 404 ok');\""
    ;;
  fixture-complex)
    t_target=fixture
    t_prompt="${deliver}Add room reservations across the frontend, request handler and database. A staff member can select a room and submit a time slot. Store the room ID and slot. Return success for the first reservation and reject a second reservation of the same room and slot. Preserve the existing room list and room-related behavior. Keep the feature local and use only synthetic data."
    t_check="$fixture_tests"
    ;;
  metaltech-assess)
    t_target=project
    t_prompt="Use smsai to assess this existing Nx monorepo (apps/robackend, apps/auth, apps/metaltech and libs/*). Cite files as evidence, preserve existing behavior, and propose one small, testable first change with a Given/When/Then acceptance example. Keep unconfirmed gaps outside the proposed scope. Do not modify project files and do not run project code or tests."
    t_check="git diff --quiet sandbox-baseline -- apps libs && test -z \"\$(git ls-files -o --exclude-standard -- apps libs)\" && echo 'acceptance: apps/ and libs/ unchanged'"
    ;;
  metaltech-simple)
    t_target=project
    t_prompt="${deliver}Add a GET /health endpoint to the robackend NestJS app in apps/robackend that returns {\"status\":\"ok\"}. Keep the existing GET / behavior unchanged. Add a unit test for the new endpoint next to the existing controller spec."
    t_check="$jest_app && grep -rqn health apps/robackend/src && echo 'acceptance: robackend tests pass, health route present'"
    ;;
  metaltech-medium)
    t_target=project
    t_prompt="${deliver}Make getRandomInt in libs/utililty/src/lib/utlity.ts reject invalid input: throw a RangeError when min or max is not a finite integer, or when min is greater than max. Keep the current result for valid input (an integer between min and max, inclusive). Add Jest tests in libs/utililty covering a normal range, min equal to max, and each invalid case."
    t_check="$jest_lib && $jest_app"
    ;;
  metaltech-complex)
    t_target=project
    t_prompt="${deliver}Add GET /random?min=&max= to the robackend app. It returns {\"value\": n} using getRandomInt from @metaltech/utililty. Both query parameters are required integers with min <= max and a range of at most 1000000; otherwise respond 400 with a clear message. Keep GET / unchanged. Add controller and service tests."
    t_check="$jest_lib && $jest_app"
    ;;
  *) return 1 ;;
  esac
}
task_names=(fixture-simple fixture-medium fixture-complex metaltech-assess metaltech-simple metaltech-medium metaltech-complex)

list_tasks() {
  local n
  for n in "${task_names[@]}"; do
    task_def "$n"
    printf '\033[1m%s\033[0m  (target: %s)\n  %s\n  check: %s\n\n' "$n" "$t_target" "$t_prompt" "${t_check%%&&*}..."
  done
}

cmd=${1:-}
[ -n "$cmd" ] || { usage; exit 64; }
shift
case "$cmd" in -h | --help) usage; exit 0 ;; build | shell | run | chat | tasks | clean | login | auth-status | logout | approve) ;; *) usage >&2; exit 64 ;; esac

while [ $# -gt 0 ]; do
  case "$1" in
  --source) source_dir=$2; shift 2 ;;
  --image) image=$2; shift 2 ;;
  --hosts) hosts=$2; shift 2 ;;
  --task) task=$2; shift 2 ;;
  --prompt) prompt=$2; shift 2 ;;
  --target) target=$2; shift 2 ;;
  --check) check=$2; shift 2 ;;
  --model)
    [[ $2 =~ ^(codex|copilot|opencode)\.(opus|sonnet)=[^[:space:]]+$ ]] || die "Invalid --model $2 (use host.tier=id; host codex|copilot|opencode, tier opus|sonnet)."
    models[${2%%=*}]=${2#*=}; shift 2 ;;
  --session-model) session_model=$2; shift 2 ;;
  --parallel) parallel=1; shift ;;
  --timeout) timeout_s=$2; shift 2 ;;
  --results) results_root=$2; shift 2 ;;
  --no-auth) auth=none; shift ;;
  --auth-from-host) auth=host; shift ;;
  --auth-volume) auth_volume=$2; shift 2 ;;
  --opencode-provider) export SANDBOX_OPENCODE_PROVIDER=$2; shift 2 ;;
  --no-deps) deps=0; shift ;;
  --rebuild) rebuild=1; shift ;;
  --no-build) build=0; shift ;;
  --latest) latest=1; shift ;;
  --keep) keep=1; shift ;;
  -h | --help) usage; exit 0 ;;
  *) die "Unknown option: $1 (see --help)" ;;
  esac
done

[ "$cmd" = tasks ] && { list_tasks; exit 0; }

[ "$hosts" = all ] && hosts=claude,codex,copilot,opencode
IFS=, read -r -a host_list <<< "$hosts"
for h in "${host_list[@]}"; do
  case "$h" in claude | codex | copilot | opencode) ;; *) die "Unknown host: $h" ;; esac
done

source_dir=$(cd "$source_dir" 2>/dev/null && pwd -P) || die "Source project not found: $source_dir (use --source)."
name=$(basename "$source_dir" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_.\n-' '-')
image=${image:-smsai-sandbox:$name}

command -v docker >/dev/null || die 'docker is not installed.'
docker info >/dev/null 2>&1 || die 'The Docker daemon is not reachable.'

if [ "$cmd" = approve ]; then
  [ "${#host_list[@]}" -eq 1 ] || die "'approve' takes one host (--hosts X)."
  cname=$(docker ps --filter label=smsai.sandbox=1 --filter "name=smsai-sbx-${host_list[0]}-" --format '{{.Names}}' | head -1)
  [ -n "$cname" ] || die "No running sandbox container for ${host_list[0]}. Start one with 'chat --hosts ${host_list[0]}' (or 'shell')."
  log "Opening a terminal in $cname. Run the command the agent printed, then 'exit' and go back to the agent."
  exec docker exec -it -e TERM="${TERM:-xterm-256color}" "$cname" bash -c '
    cd "/work/${SANDBOX_TARGET:-project}" || exit 1
    R=$(ls -d "$HOME"/.smsai/*/skills/smsai/scripts/run.mjs 2>/dev/null | tail -1)
    printf "\n[sandbox] In %s. The smsai runner is: node %s\n" "$PWD" "$R"
    printf "[sandbox] Status: node %s status\n" "$R"
    printf "[sandbox] Typical steps: node %s allow-unsandboxed --by <name> | skip <stage> --by <name> | approve <gate> --by <name>\n\n" "$R"
    export R
    exec bash -l'
fi

if [ "$cmd" = logout ]; then
  docker volume rm "$auth_volume" >/dev/null 2>&1 && log "Removed sandbox sign-ins ($auth_volume)" || log "No volume $auth_volume"
  exit 0
fi

if [ "$cmd" = clean ]; then
  docker ps -a --filter label=smsai.sandbox=1 -q | xargs -r docker rm -f >/dev/null
  docker image rm "$image" 2>/dev/null && log "Removed $image" || log "No image $image"
  exit 0
fi

# ---- build -------------------------------------------------------------------------------------------------------
host_version() {
  [ "$latest" = 1 ] && { echo latest; return; }
  local v
  v=$("$1" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1 || true)
  echo "${v:-latest}"
}

pack_smsai() {
  command -v npm >/dev/null || die 'npm is needed to pack smsai.'
  (cd "$repo" && npm pack --silent --ignore-scripts --offline --cache "$1/npm-cache" --pack-destination "$1" >/dev/null) || return 1
  mv "$1"/*.tgz "$1/smsai.tgz" || return 1
}

launcher_hash() {
  (cd "$repo" && sha256sum benchmarks/v0.5/sandbox/Dockerfile benchmarks/v0.5/sandbox/entry.sh benchmarks/v0.5/create-fixture.sh) | sha256sum | cut -d ' ' -f1
}

current_package_hash() {
  local package_ctx package_digest
  package_ctx=$(mktemp -d "${TMPDIR:-/tmp}/smsai-sandbox-package.XXXXXX") || return 1
  if ! pack_smsai "$package_ctx"; then
    rm -rf "$package_ctx"
    return 1
  fi
  if ! package_digest=$(sha256sum "$package_ctx/smsai.tgz"); then
    rm -rf "$package_ctx"
    return 1
  fi
  rm -rf "$package_ctx" || return 1
  printf '%s\n' "${package_digest%% *}"
}

build_image() {
  command -v npm >/dev/null || die 'npm is needed to pack smsai.'
  local ctx
  ctx=$(mktemp -d "${TMPDIR:-/tmp}/smsai-sandbox.XXXXXX")
  trap 'rm -rf "$ctx"' RETURN

  log "Packing smsai from $repo"
  pack_smsai "$ctx"
  local package_sha launcher_sha
  package_sha=$(sha256sum "$ctx/smsai.tgz" | cut -d ' ' -f1)
  launcher_sha=$(launcher_hash)

  log "Copying project $source_dir"
  local skip='(^|/)(\.env($|\.)|[^/]*\.(pem|key|p12|pfx|jks)$|id_(rsa|ed25519|ecdsa)($|\.))'
  if git -C "$source_dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$source_dir" ls-files -co --exclude-standard -z \
      | grep -zvE "$skip" \
      | tar -C "$source_dir" --null --ignore-failed-read -T - -cf "$ctx/project.tar"
  else
    tar -C "$source_dir" --exclude=.git --exclude=node_modules --exclude=dist --exclude='.env*' \
      --exclude='*.pem' --exclude='*.key' -cf "$ctx/project.tar" .
  fi
  log "Project archive: $(du -h --apparent-size "$ctx/project.tar" | cut -f1)"

  cp "$here/Dockerfile" "$here/entry.sh" "$ctx/"
  cp "$repo/benchmarks/v0.5/create-fixture.sh" "$ctx/"

  local cv xv pv ov src_rev src_dirty smsai_rev smsai_dirty
  cv=$(host_version claude); xv=$(host_version codex); pv=$(host_version copilot); ov=$(host_version opencode)
  src_rev=$(git -C "$source_dir" rev-parse HEAD 2>/dev/null || echo none)
  src_dirty=$(git -C "$source_dir" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
  smsai_rev=$(git -C "$repo" rev-parse HEAD 2>/dev/null || echo none)
  smsai_dirty=$(git -C "$repo" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
  cat > "$ctx/sandbox-meta.json" <<EOF
{"source": "$source_dir", "source_commit": "$src_rev", "source_uncommitted": $src_dirty,
 "smsai_version": "$(node -p "require('$repo/package.json').version" 2>/dev/null || echo unknown)",
 "smsai_commit": "$smsai_rev", "smsai_uncommitted": $smsai_dirty,
 "clis": {"claude": "$cv", "codex": "$xv", "copilot": "$pv", "opencode": "$ov"},
 "base_image": "$base_image", "built": "$(date -u +%FT%TZ)"}
EOF
  log "CLIs: claude $cv, codex $xv, copilot $pv, opencode $ov (use --latest for the newest)"

  local args=(--build-arg "BASE_IMAGE=$base_image" --build-arg "CLAUDE_VERSION=$cv" --build-arg "CODEX_VERSION=$xv"
              --build-arg "COPILOT_VERSION=$pv" --build-arg "OPENCODE_VERSION=$ov" --build-arg "INSTALL_DEPS=$deps"
              --label smsai.sandbox.image=1 --label "org.smsai.sandbox.source=$source_dir"
              --label "org.smsai.sandbox.source-commit=$src_rev" --label "org.smsai.sandbox.source-dirty=$src_dirty"
              --label "org.smsai.sandbox.package-sha256=$package_sha" --label "org.smsai.sandbox.launcher-sha256=$launcher_sha" -t "$image")
  [ "$rebuild" = 1 ] && args+=(--no-cache)
  log "Building $image"
  docker build "${args[@]}" "$ctx"
  log "Built $image"
}

if [ "$cmd" = login ] || [ "$cmd" = auth-status ]; then
  [ "$auth" = volume ] || die "'$cmd' saves to the auth volume; drop --no-auth/--auth-from-host."
  docker image inspect "$image" >/dev/null 2>&1 || build_image
  flags=(--rm -it --label smsai.sandbox=1 --cap-drop ALL --security-opt no-new-privileges -v "$auth_volume:/auth"
         -e SANDBOX_HOSTS="$hosts" -e SANDBOX_AUTH=volume -e SANDBOX_OPENCODE_PROVIDER -e TERM="${TERM:-xterm-256color}")
  for v in COPILOT_GITHUB_TOKEN GH_TOKEN GITHUB_TOKEN; do [ -n "${!v:-}" ] && flags+=(-e "$v"); done
  [ "$cmd" = login ] && mode=login || mode=status
  exec docker run "${flags[@]}" "$image" "$mode"
fi

reused_image=1
if [ "$build" = 1 ] || ! docker image inspect "$image" >/dev/null 2>&1; then
  build_image
  reused_image=0
fi
[ "$cmd" = build ] && exit 0

# Never reuse a cached benchmark image from another source checkout/revision.
# Older images have no provenance labels and must be rebuilt.
if [ "$reused_image" = 1 ]; then
  image_source=$(docker image inspect --format '{{ index .Config.Labels "org.smsai.sandbox.source" }}' "$image")
  image_revision=$(docker image inspect --format '{{ index .Config.Labels "org.smsai.sandbox.source-commit" }}' "$image")
  image_dirty=$(docker image inspect --format '{{ index .Config.Labels "org.smsai.sandbox.source-dirty" }}' "$image")
  source_revision=$(git -C "$source_dir" rev-parse HEAD 2>/dev/null || echo none)
  [ "$image_dirty" = 0 ] || die 'Cached image was built from uncommitted or unknown source state; rebuild without --no-build.'
  [ "$image_source" = "$source_dir" ] && [ "$image_revision" = "$source_revision" ] || die 'Cached image source/revision does not match --source; rebuild without --no-build.'
  [ "$source_revision" != none ] || die 'Cached-image reuse requires a Git revision; rebuild without --no-build.'
  [ -z "$(git -C "$source_dir" status --porcelain)" ] || die 'Source has uncommitted changes; rebuild without --no-build to capture them.'
  image_package=$(docker image inspect --format '{{ index .Config.Labels "org.smsai.sandbox.package-sha256" }}' "$image")
  image_launcher=$(docker image inspect --format '{{ index .Config.Labels "org.smsai.sandbox.launcher-sha256" }}' "$image")
  package_sha=$(current_package_hash) || die 'Cannot verify current SMSAI package; rebuild without --no-build.'
  [ "$image_package" = "$package_sha" ] && [ "$image_launcher" = "$(launcher_hash)" ] || die 'Cached image SMSAI package/launcher does not match current files; rebuild without --no-build.'
fi

# ---- task --------------------------------------------------------------------------------------------------------
if [ -n "$task" ]; then
  task_def "$task" || die "Unknown task: $task (see 'tasks')."
  [ -n "$prompt" ] && die 'Use --task or --prompt, not both.'
  prompt=$t_prompt; target=${target:-$t_target}; check=${check:-$t_check}
fi
target=${target:-project}
case "$target" in project | fixture) ;; *) die "--target must be project or fixture." ;; esac
case "$cmd" in run | chat) [ -n "$prompt" ] || die "'$cmd' needs --task or --prompt." ;; esac
[ "$cmd" = chat ] && [ "${#host_list[@]}" -ne 1 ] && die "'chat' takes exactly one host (--hosts X)."
[ "$parallel" = 1 ] && [ "$cmd" != run ] && die '--parallel works with run only.'

model_list=
for k in "${!models[@]}"; do model_list+="$k=${models[$k]} "; done

stamp=$(date +%Y%m%d-%H%M%S)
out="$results_root/$stamp-${task:-${cmd}}"
mkdir -p "$out"
log "Results: $out"

# --auth-from-host: host sign-in files are copied into the created container only (never the image) and are
# removed with it. The default instead mounts the sandbox's own sign-ins from the auth volume.
copy_auth() {
  local cid=$1 stage files=()
  [ "$auth" = host ] || return 0
  stage=$(mktemp -d "${TMPDIR:-/tmp}/smsai-auth.XXXXXX")
  local f
  for f in .claude/.credentials.json .codex/auth.json .local/share/opencode/auth.json; do
    if [ -f "$HOME/$f" ]; then
      mkdir -p "$stage/$(dirname "$f")"
      cp "$HOME/$f" "$stage/$f"
      chmod 600 "$stage/$f"
      files+=("$f")
    fi
  done
  if [ "${#files[@]}" -gt 0 ]; then
    tar -C "$stage" --owner=1000 --group=1000 --numeric-owner -cf - "${files[@]}" | docker cp -a - "$cid:/home/node"
  fi
  rm -rf "$stage"
}

env_args() {
  local v
  E=(-e SANDBOX_HOSTS -e SANDBOX_MODELS -e SANDBOX_TARGET -e SANDBOX_PROMPT -e SANDBOX_CHECK -e SANDBOX_TIMEOUT
     -e SANDBOX_SESSION_MODEL -e SANDBOX_AUTH -e TERM)
  # Optional API keys and tokens pass through by name only, so values never appear on the command line.
  for v in ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN OPENAI_API_KEY CODEX_API_KEY COPILOT_GITHUB_TOKEN GH_TOKEN GITHUB_TOKEN; do
    [ -n "${!v:-}" ] && E+=(-e "$v")
  done
  return 0
}

export SANDBOX_MODELS=$model_list SANDBOX_TARGET=$target SANDBOX_PROMPT=$prompt SANDBOX_CHECK=$check
export SANDBOX_TIMEOUT=$timeout_s SANDBOX_SESSION_MODEL=$session_model SANDBOX_AUTH=$auth TERM=${TERM:-xterm-256color}

# One container: create, add credentials, start, copy /results out, remove.
container() {
  local mode=$1 label=$2 hostlist=$3 dest=$4 tty=$5 cid rc
  shift 5
  export SANDBOX_HOSTS=$hostlist
  env_args
  local flags=(--label smsai.sandbox=1 --name "smsai-sbx-$label-$stamp" --cap-drop ALL
               --security-opt no-new-privileges --pids-limit 4096 "${E[@]}")
  [ "$tty" = 1 ] && flags+=(-it)
  [ "$auth" = volume ] && flags+=(-v "$auth_volume:/auth")
  cid=$(docker create "${flags[@]}" "$image" "$mode" "$@")
  copy_auth "$cid"
  set +e
  if [ "$tty" = 1 ]; then docker start -ai "$cid"; else docker start -a "$cid"; fi
  rc=$?
  set -e
  mkdir -p "$dest"
  docker cp "$cid:/results/." "$dest/" >/dev/null 2>&1 || log "No results copied from $label"
  docker cp "$cid:/opt/sandbox/sandbox-meta.json" "$dest/image.json" >/dev/null 2>&1 || true
  if [ "$keep" = 1 ]; then log "Kept container smsai-sbx-$label-$stamp"; else docker rm -f "$cid" >/dev/null; fi
  return "$rc"
}

summarize() {
  printf '\n%-10s %-17s %-11s %-11s %-9s %-9s\n' HOST OUTCOME AGENT_EXIT CHECK DENIES CHANGED
  local d
  for d in "$out"/*/; do
    [ -f "$d/summary.json" ] || { printf '%-10s (no summary; see %sconsole.log)\n' "$(basename "$d")" "$d"; continue; }
    node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      console.log([s.host, s.outcome, s.agent_exit, s.check_exit, s.policy_denies, s.changed_files].map((v, i) => String(v).padEnd([11, 18, 12, 12, 10, 9][i])).join("") + (s.waiting_on ? `\n           waiting on: ${s.waiting_on}` : ""))' "$d/summary.json"
  done
  printf '\nSTOPPED-AT-GATE means smsai waited for a step only you may take; use chat + approve to go through it.\n'
  printf 'Details: %s/<host>/{summary.json,agent.log,diff.patch,check.log,trace.jsonl,agent-team/}\n' "$out"
}

case "$cmd" in
shell)
  container shell shell "$hosts" "$out/shell" 1 || true
  log "Shell results copied to $out/shell"
  ;;
chat)
  container chat "${host_list[0]}" "${host_list[0]}" "$out/${host_list[0]}" 1 "${host_list[0]}" || true
  summarize
  ;;
run)
  log "Task: ${task:-custom}  target: $target  hosts: $hosts  parallel: $parallel"
  printf '%s\n' "$prompt" > "$out/prompt.txt"
  if [ "$parallel" = 1 ]; then
    declare -A pids=()
    for h in "${host_list[@]}"; do
      mkdir -p "$out/$h"
      container run "$h" "$h" "$out/$h" 0 "$h" > "$out/$h/console.log" 2>&1 &
      pids[$h]=$!
      log "Started $h (log: $out/$h/console.log)"
    done
    for h in "${!pids[@]}"; do
      if wait "${pids[$h]}"; then log "$h finished"; else log "$h exited $?"; fi
    done
  else
    for h in "${host_list[@]}"; do
      mkdir -p "$out/$h"
      log "=== $h ==="
      container run "$h" "$h" "$out/$h" 0 "$h" 2>&1 | tee "$out/$h/console.log" || true
    done
  fi
  summarize
  ;;
esac
