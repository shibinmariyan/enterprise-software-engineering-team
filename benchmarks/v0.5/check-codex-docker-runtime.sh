#!/bin/bash
set -euo pipefail

if [[ $# -ne 1 || $1 == --help ]]; then
  printf '%s\n' 'Usage: bash benchmarks/v0.5/check-codex-docker-runtime.sh CODEX_LINUX_VENDOR_DIR'
  [[ $# -eq 1 && $1 == --help ]] || exit 64
  exit 0
fi

vendor=$(cd -- "$1" && pwd -P)
[[ -x $vendor/bin/codex && -x $vendor/codex-resources/bwrap ]] || {
  printf '%s\n' 'BLOCKED: the vendor directory must contain the Codex CLI and its bundled bubblewrap.' >&2
  exit 2
}

script_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
context=$(mktemp -d "${TMPDIR:-/tmp}/smsai-codex-runtime-XXXXXXXX")
image="smsai-codex-runtime:${context##*-}"
image=${image,,}
cat > "$context/Dockerfile" <<'EOF'
FROM node:24-bookworm
COPY bin/codex /opt/codex/bin/codex
COPY codex-resources/bwrap /opt/codex/codex-resources/bwrap
RUN groupadd --gid 65532 smsai && useradd --uid 65532 --gid 65532 --create-home smsai
USER 65532:65532
EOF

base_id=$(docker image inspect --format '{{.Id}}' node:24-bookworm)
printf 'Local base image: %s\n' "$base_id"
tar -C "$context" -cf - Dockerfile -C "$vendor" bin/codex codex-resources/bwrap |
  docker build --network=none --pull=false --tag "$image" -
image_id=$(docker image inspect --format '{{.Id}}' "$image")
printf 'Probe image: %s (%s)\n' "$image" "$image_id"

preflight=$(<"$script_dir/offline-container-preflight.sh")
probe=$(cat <<'BASH'
cd /tmp
/opt/codex/bin/codex --version
if ! /opt/codex/bin/codex --sandbox read-only sandbox -- /bin/true; then
  blocked 'Codex could not start a nested read-only sandbox under the current Docker isolation.'
fi
test ! -e /tmp/smsai-sandbox-write || blocked 'unexpected pre-existing sandbox probe file'
if /opt/codex/bin/codex --sandbox read-only sandbox -- /bin/sh -c 'printf probe > /tmp/smsai-sandbox-write'; then
  blocked 'the nested read-only sandbox accepted a write'
fi
test ! -e /tmp/smsai-sandbox-write || blocked 'the nested sandbox write changed the fixture'
printf '%s\n' 'PASS: offline Codex nested sandbox probe. Live model calls remain NOT RUN.'
BASH
)

docker run --rm --pull=never --network=none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --user=65532:65532 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=32m \
  --tmpfs /home/smsai:rw,noexec,nosuid,nodev,uid=65532,gid=65532,mode=0700,size=32m \
  --entrypoint /bin/bash "$image_id" -euo pipefail -c "$preflight"$'\n'"$probe"
