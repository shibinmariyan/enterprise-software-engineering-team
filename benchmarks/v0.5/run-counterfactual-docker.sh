#!/bin/bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
image=node:24-bookworm
order=normal

while (( $# )); do
  case "$1" in
    --help|-h)
      printf '%s\n' 'Usage: bash benchmarks/v0.5/run-counterfactual-docker.sh [--image LOCAL_IMAGE] [--reverse]' \
        'Runs the offline counterfactual check in a disposable Docker container. Model calls remain NOT RUN.'
      exit 0
      ;;
    --image)
      [[ $# -ge 2 && -n "$2" && $2 != --* ]] || exit 64
      image=$2
      shift
      ;;
    --reverse) order=reverse ;;
    --live)
      printf '%s\n' 'BLOCKED: live Docker runs require a verified model runtime, dedicated authentication, and provider-only egress.' >&2
      exit 2
      ;;
    *)
      printf 'Unknown argument: %s\n' "$1" >&2
      exit 64
      ;;
  esac
  shift
done

if ! docker version --format 'Docker server: {{.Server.Version}}'; then
  printf '%s\n' 'BLOCKED: the Docker server is unreachable from this terminal.' >&2
  exit 2
fi
if ! image_id=$(docker image inspect --format '{{.Id}}' -- "$image"); then
  printf 'BLOCKED: prepare the approved image locally: %s\n' "$image" >&2
  exit 2
fi
if [[ ! $image_id =~ ^sha256:[a-f0-9]{64}$ ]]; then
  printf '%s\n' 'BLOCKED: Docker did not report a valid image ID.' >&2
  exit 2
fi

evidence_dir=$(mktemp -d "${TMPDIR:-/tmp}/smsai-counterfactual-docker-XXXXXXXX")
printf 'Image: %s (%s)\nEvidence directory: %s\n' "$image" "$image_id" "$evidence_dir"
printf 'Image: %s (%s)\nOrder: %s\n' "$image" "$image_id" "$order" > "$evidence_dir/environment.txt"

container_preflight=$(<"$repo_root/benchmarks/v0.5/offline-container-preflight.sh")
container_command=$(cat <<'BASH'
mkdir /tmp/source /tmp/benchmark
tar -xf - -C /tmp/source
cd /tmp/source
export TMPDIR=/tmp/benchmark
timeout 30s node benchmarks/v0.5/check-counterfactual-offline.mjs "$1"
BASH
)
container_command=$'{\n'"$container_preflight"$'\n} >&2\n'"$container_command"

# Send only the benchmark and its authored inputs. Stream JSON back without extracting container files on the host.
if tar -C "$repo_root" -cf - \
  benchmarks/v0.5/{run-counterfactual.mjs,check-counterfactual-offline.mjs,mock-counterfactual-cli.mjs} \
  plugins/smsai/skills/smsai/SKILL.md |
  docker run --interactive --rm --pull=never --network=none --read-only \
    --cap-drop=ALL --security-opt=no-new-privileges --user=65532:65532 \
    --memory=768m --cpus=1 --pids-limit=96 --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=96m \
    --entrypoint /bin/bash "$image_id" -euo pipefail \
    -c "$container_command" bash "$order" \
    > "$evidence_dir/report.json"; then
  printf '%s\n' 'Offline counterfactual checks passed. Live model calls remain NOT RUN.'
else
  pipeline_status=("${PIPESTATUS[@]}")
  printf 'Offline checks incomplete (source archive exit %s, Docker/container exit %s).\n' \
    "${pipeline_status[0]}" "${pipeline_status[1]}" >&2
  if [[ ${pipeline_status[1]} == 2 ]]; then exit 2; fi
  exit 1
fi
