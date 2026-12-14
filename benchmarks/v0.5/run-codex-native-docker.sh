#!/bin/bash
set -euo pipefail

if [[ $# -ne 1 || $1 == --help ]]; then
  printf '%s\n' 'Usage: bash benchmarks/v0.5/run-codex-native-docker.sh LOCAL_CODEX_IMAGE' \
    'Image must contain /opt/codex/bin/codex and its bundled bubblewrap.' \
    'Offline scripted transport only: no authentication, provider calls, or host mounts.'
  [[ $# -eq 1 && $1 == --help ]] || exit 64
  exit 0
fi

repo_root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$repo_root"
umask 077
results=$(mktemp -d "${TMPDIR:-/tmp}/smsai-codex-native-XXXXXXXX")
printf 'Results directory: %s\n' "$results"
docker version --format 'Docker server: {{.Server.Version}}'
base_id=$(docker image inspect --format '{{.Id}}' -- "$1")
[[ $base_id =~ ^sha256:[a-f0-9]{64}$ ]] || exit 2
image="smsai-codex-native:${results##*-}"
image=${image,,}
# BuildKit parses a bare sha256 ID as a registry name in FROM. Give the
# already-inspected local image a unique tag so resolution stays local.
base_alias="smsai-codex-native-base:${results##*-}"
base_alias=${base_alias,,}
docker tag "$base_id" "$base_alias"
mkdir "$results/build"
cat > "$results/build/Dockerfile" <<EOF
FROM $base_alias
COPY runtime /opt/smsai
COPY probe /opt/probe
COPY --chmod=0644 preflight.sh /opt/probe/preflight.sh
COPY --chmod=0644 hooks.json /etc/codex/hooks.json
USER 65532:65532
EOF
cat > "$results/build/hooks.json" <<'JSON'
{"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"node /opt/probe/hook.mjs"}]}],"PostToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"node /opt/probe/hook.mjs"}]}]}}
JSON
cp benchmarks/v0.5/offline-container-preflight.sh "$results/build/preflight.sh"
node --input-type=module - "$results/build" <<'JS'
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const target = process.argv[2], hashes = {};
// Explicit source inventory excludes repository history, credentials and local state.
for (const entry of ['package.json', 'pack.spec.json', 'hooks', 'adapters', 'agents', 'skills', 'tests']) {
  fs.cpSync(entry, path.join(target, 'runtime', entry), { recursive: true, dereference: false, filter: file => {
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error(`symbolic source refused: ${file}`);
    if (fs.statSync(file).isFile()) hashes[file] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    return true;
  } });
}
fs.cpSync('benchmarks/v0.5/native-codex', path.join(target, 'probe'), { recursive: true });
// Host evidence stays private; image fixtures must be readable by UID 65532.
const readable = (file) => {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) throw new Error(`symbolic source refused: ${file}`);
  fs.chmodSync(file, stat.isDirectory() ? 0o755 : 0o644);
  if (stat.isDirectory()) for (const name of fs.readdirSync(file)) readable(path.join(file, name));
};
readable(path.join(target, 'runtime'));
readable(path.join(target, 'probe'));
const fixtureHashes = {};
const hashFixture = (file) => {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) throw new Error(`symbolic fixture refused: ${file}`);
  if (stat.isDirectory()) for (const name of fs.readdirSync(file)) hashFixture(path.join(file, name));
  else fixtureHashes[path.relative(target, file)] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
};
for (const entry of ['probe', 'preflight.sh', 'hooks.json', 'Dockerfile']) hashFixture(path.join(target, entry));
fs.writeFileSync(path.join(target, '../fixture-hashes.json'), JSON.stringify(fixtureHashes, null, 2) + '\n');
fs.writeFileSync(path.join(target, '../source-hashes.json'), JSON.stringify(hashes, null, 2) + '\n');
JS
docker build --network=none --pull=false --tag "$image" "$results/build" > "$results/build.log" 2>&1 || {
  cat "$results/build.log" >&2; exit 2;
}
image_id=$(docker image inspect --format '{{.Id}}' "$image")
printf 'Base: %s\nProbe image: %s (%s)\n' "$base_id" "$image" "$image_id" | tee "$results/environment.txt"

for scenario in positive resume; do
  mkdir "$results/$scenario"
  status=0
  docker run --rm --pull=never --network=none --read-only \
    --cap-drop=ALL --security-opt=no-new-privileges --user=65532:65532 \
    --memory=768m --cpus=2 --pids-limit=128 \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=128m \
    --tmpfs /home/smsai:rw,noexec,nosuid,nodev,uid=65532,gid=65532,mode=0700,size=64m \
    --env SMSAI_PROBE_CASE="$scenario" --entrypoint /bin/bash "$image_id" -euo pipefail -c '
      exec 3>&1
      exec 1>&2
      source /opt/probe/preflight.sh
      test "$(/opt/codex/bin/codex --version)" = "codex-cli 0.175.0" || blocked "fixture expects Codex 0.175.0"
      status=0
      timeout 70s node /opt/probe/probe.mjs || status=$?
      tar -C /tmp/evidence -cf - . >&3
      exit "$status"
    ' > "$results/$scenario/evidence.tar" 2> "$results/$scenario/container.log" || status=$?
  if [[ $status != 0 ]]; then
    cat "$results/$scenario/container.log" >&2
    printf 'FAILED: %s (container exit %s); evidence retained in %s\n' "$scenario" "$status" "$results" >&2
    exit 2
  fi
  # Export only the fixed summary. The archive retains full native traces for review.
  tar -xOf "$results/$scenario/evidence.tar" ./result.json > "$results/$scenario/result.json"
  node --input-type=module - "$results/$scenario/result.json" <<'JS'
import fs from 'node:fs';
const result = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
console.log(JSON.stringify({ scenario: result.scenario, checks: result.checks, passed: result.passed }, null, 2));
if (result.passed !== true || !Object.values(result.checks).every(value => value === true)) process.exit(2);
JS
done
printf '%s\n' 'PASS: native lifecycle and completion evidence checks; not full host delivery acceptance.'
