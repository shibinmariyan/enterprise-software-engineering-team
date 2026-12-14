#!/bin/bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
smoke_image=node:24-bookworm
check=smoke

while (( $# )); do
  case "$1" in
    --help|-h)
      printf '%s\n' 'Usage: bash benchmarks/v0.5/run-docker-smoke.sh [--image LOCAL_IMAGE] [--regression]'
      exit 0
      ;;
    --image)
      [[ $# -ge 2 && -n "$2" && $2 != --* ]] || exit 64
      smoke_image=$2
      shift
      ;;
    --regression) check=regression ;;
    *)
      printf 'Unknown argument: %s\n' "$1" >&2
      exit 64
      ;;
  esac
  shift
done

if ! docker version --format 'Docker server: {{.Server.Version}}'; then
  printf '%s\n' 'BLOCKED: the Docker server is unreachable from this terminal.' >&2
  exit 1
fi
if ! image_id=$(docker image inspect --format '{{.Id}}' -- "$smoke_image"); then
  printf 'BLOCKED: prepare the approved image locally before the smoke check: %s\n' "$smoke_image" >&2
  exit 1
fi
if [[ ! $image_id =~ ^sha256:[a-f0-9]{64}$ ]]; then
  printf '%s\n' 'BLOCKED: Docker did not report a valid image ID.' >&2
  exit 1
fi
printf 'Smoke image: %s (%s)\n' "$smoke_image" "$image_id"
printf '%s\n' 'Starting the offline smoke container...'

source_paths=(
  benchmarks/v0.5/create-fixture.sh \
  hooks/policy.json hooks/protect.mjs \
  skills/smsai/scripts/{policy-layers.mjs,protect.mjs,run-config.json,run.mjs,secrets.mjs,tickets.mjs,usage-cost.mjs} \
  tests/regression/{usage-cost.test.mjs,usage-report.test.mjs}
)
if [[ $check == regression ]]; then
  source_paths=(package.json pack.spec.json hooks agents skills adapters bin plugins tests benchmarks/v0.5/create-fixture.sh)
fi

# Send test sources over stdin. No host directories or sockets are mounted.
container_preflight=$(<"$repo_root/benchmarks/v0.5/offline-container-preflight.sh")
if tar -C "$repo_root" -cf - "${source_paths[@]}" |
  docker run --interactive --rm --pull=never --network=none --read-only \
    --cap-drop=ALL --security-opt=no-new-privileges --user=65532:65532 \
    --memory=768m --cpus=1 --pids-limit=96 --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=96m \
    --env GIT_CONFIG_NOSYSTEM=1 --env GIT_CONFIG_GLOBAL=/dev/null --env GIT_TERMINAL_PROMPT=0 \
    --entrypoint /bin/bash "$image_id" -euo pipefail -c "$container_preflight"$'\n''
      printf "%s\n" "Preparing the synthetic fixture..."
      mkdir /tmp/source
      tar -xf - -C /tmp/source
      cd /tmp/source
      node --version
      git --version
      timeout 75s bash benchmarks/v0.5/create-fixture.sh /tmp/fixture
      printf "%s\n" "Running the offline fixture check..."
      (cd /tmp/fixture && timeout 75s node --test test/rooms.test.mjs)
      if [[ $1 == regression ]]; then
        printf "%s\n" "Running the full offline regression suite..."
        export HOME=/tmp/test-home
        mkdir "$HOME"
        timeout 600s npm test
      else
        printf "%s\n" "Running the offline usage checks..."
        timeout 75s node --test tests/regression/usage-cost.test.mjs tests/regression/usage-report.test.mjs
      fi
    ' bash "$check"; then
  if [[ $check == regression ]]; then
    printf '%s\n' 'Offline regression command completed successfully. See the test summary for passed and skipped cases.'
  else
    printf '%s\n' 'PASS: offline fixture and usage smoke checks. Live Claude benchmark not run.'
  fi
else
  pipeline_status=("${PIPESTATUS[@]}")
  printf 'Smoke run did not pass (source archive exit %s, Docker/container exit %s). See the output above for the failed step.\n' \
    "${pipeline_status[0]}" "${pipeline_status[1]}" >&2
  exit 1
fi
