#!/bin/bash
set -euo pipefail
out=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
root=$(cd -- "$out/../../../.." && pwd)
if [[ $# -lt 1 || $# -gt 2 ]]; then echo 'Usage: bash run.sh LOCAL_CODEX_IMAGE [CASE]' >&2; exit 64; fi
base_image=$(docker image inspect --format '{{.Id}}' "$1")
[[ $base_image =~ ^sha256:[a-f0-9]{64}$ ]] || exit 64
mode=${2:-bound}
case ${mode} in bound|test-job|test-job-no-post|workflow|workflow-test|multi-file|unbound|wrong-child|stale-attempt|policy-noop|post-noop|missing-wait|loss|replay|missing-native-post|failed-native-post|native-timeout) ;; *) exit 64 ;; esac
attempt_dir=$(mktemp -d "${TMPDIR:-/tmp}/smsai-codex-controller-${mode}-XXXXXX")
mkdir "$attempt_dir/sources" "$attempt_dir/payload"
cp "$out/probe-runner.mjs" "$out/attempt-guard.mjs" "$out/scoped-gateway.mjs" "$out/run.sh" "$out/hook-relay.mjs" "$out/test-host-relay.mjs" "$out/host-test-broker.mjs" "$out/../model-metadata.json" "$attempt_dir/sources/"
cp "$attempt_dir/sources/"{probe-runner.mjs,attempt-guard.mjs,scoped-gateway.mjs,hook-relay.mjs,test-host-relay.mjs,host-test-broker.mjs,model-metadata.json} "$attempt_dir/payload/"
for entry in package.json pack.spec.json hooks adapters agents skills tests; do cp -a "$root/$entry" "$attempt_dir/payload/"; done
cp "$root/benchmarks/v0.5/offline-container-preflight.sh" "$attempt_dir/payload/"
python3 - "$attempt_dir" <<'HASH'
import sys,pathlib,json,hashlib,re
out=pathlib.Path(sys.argv[1]);root=out/'payload';rows=[]
for f in sorted(root.rglob('*')):
 if f.is_symlink():raise RuntimeError('Symbolic source refused: '+str(f))
 if f.is_file():rows.append({'path':str(f.relative_to(root)),'sha256':hashlib.sha256(f.read_bytes()).hexdigest()})
(out/'payload-source-manifest.json').write_text(json.dumps({'files':rows},indent=2)+'\n')
source=(root/'probe-runner.mjs').read_text()
config=re.search(r"fs.writeFileSync\('/tmp/profile/config.toml',`(.*?)`\);",source,re.S).group(1)
(out/'profile-config.toml').write_text(config.replace('${role}','herbie'))
(out/'profile-herbie.toml').write_text('model = "smsai-fixture-model"\ndeveloper_instructions = "SMSAI_CHILD Complete the bounded fixture using the controlled tool."\n')
HASH
tar -C "$attempt_dir/payload" -cf "$attempt_dir/payload.tar" .
sha256sum "$attempt_dir/payload.tar" > "$attempt_dir/payload.sha256"
python3 - "$attempt_dir" "$base_image" <<'IMAGE'
import pathlib,sys,json,uuid
out=pathlib.Path(sys.argv[1])
(out/'hooks.json').write_text(json.dumps({'hooks':{event:[{'matcher':'*','hooks':[{'type':'command','command':'node /tmp/input/hook-relay.mjs'}]}] for event in ['PreToolUse','PostToolUse']}})+'\n')
(out/'Dockerfile').write_text('FROM '+sys.argv[2]+'\nLABEL org.smsai.fixture.owner="'+str(uuid.uuid4())+'"\nCOPY hooks.json /etc/codex/hooks.json\n')
IMAGE
docker image ls --no-trunc --quiet > "$attempt_dir/preexisting-image-ids.txt"
tar -C "$attempt_dir" -cf - Dockerfile hooks.json | DOCKER_BUILDKIT=0 docker build --pull=false --network=none --iidfile "$attempt_dir/image-id.txt" - > "$attempt_dir/build.log" 2>&1
image_id=$(<"$attempt_dir/image-id.txt")
owned_image=true
while IFS= read -r prior_image; do
  if [[ $prior_image == "$image_id" ]]; then owned_image=false; break; fi
done < "$attempt_dir/preexisting-image-ids.txt"
trap 'if "$owned_image"; then docker image rm "$image_id" >/dev/null 2>&1 || true; fi' EXIT
container_command=$(cat <<'INNER'
mkdir -p /tmp/input /tmp/evidence
tar --no-same-owner -xf - -C /tmp/input
chmod 700 /tmp/evidence
trap 'tar -cf - -C /tmp/evidence .' EXIT
node -e 'const fs=require("node:fs"),{spawnSync}=require("node:child_process"); const status=fs.readFileSync("/proc/self/status","utf8"); if(process.getuid()!==0||!/^CapEff:\s*0*c0$/m.test(status)||!/^NoNewPrivs:\s*1$/m.test(status)) throw Error("unexpected controller privileges"); const r=spawnSync("bash",["-euo","pipefail","/tmp/input/offline-container-preflight.sh"],{uid:65532,gid:65532,encoding:"utf8"}); fs.writeFileSync("/tmp/evidence/preflight.txt",r.stdout+r.stderr); if(r.status!==0)process.exit(r.status||1); const v=spawnSync("/opt/codex/bin/codex",["--version"],{uid:65532,gid:65532,env:{PATH:process.env.PATH,HOME:"/tmp"},encoding:"utf8",timeout:20000}); fs.writeFileSync("/tmp/evidence/version.txt",v.stdout+v.stderr); if(v.status!==0||v.stdout.trim()!=="codex-cli 0.175.0")process.exit(v.status||1);'
mkdir /tmp/input/runtime
for entry in package.json pack.spec.json hooks adapters agents skills tests; do mv "/tmp/input/$entry" /tmp/input/runtime/; done
node /tmp/input/probe-runner.mjs "$SCOPE_MODE" >&2
INNER
)
set +e
if [[ $mode == test-job* || $mode == workflow-test ]]; then
  test_socket=${SMSAI_TEST_DOCKER_SOCKET:?Set the trusted local Docker socket for sibling tests}
  node "$attempt_dir/sources/host-test-broker.mjs" "$attempt_dir/controller.cid" "$attempt_dir/host-tests" "$attempt_dir/payload" "$base_image" "$test_socket" > "$attempt_dir/host-test-broker.log" 2>&1 &
  broker_pid=$!
fi
cat "$attempt_dir/payload.tar" |
docker run --cidfile "$attempt_dir/controller.cid" --env TEST_IMAGE="$base_image" --env SCOPE_MODE="${mode}" --interactive --rm --pull=never --network none --read-only --user 0:0 --cap-drop ALL --cap-add SETUID --cap-add SETGID --security-opt no-new-privileges --pids-limit 128 --memory 2g --cpus 2 --tmpfs /tmp:rw,exec,nosuid,nodev,size=1024m --entrypoint bash "$image_id" -euo pipefail -c "$container_command" > "$attempt_dir/evidence.tar" 2> "$attempt_dir/container.stderr"
status=$?
if [[ $mode == test-job* || $mode == workflow-test ]]; then
  wait "$broker_pid"
  broker_status=$?
  if [[ $broker_status != 0 ]]; then status=$broker_status; fi
fi
set -e
mkdir "$attempt_dir/evidence"
tar -xf "$attempt_dir/evidence.tar" -C "$attempt_dir/evidence"
if [ -f "$attempt_dir/evidence/result.json" ]; then cat "$attempt_dir/evidence/result.json"; else cat "$attempt_dir/container.stderr"; fi
printf '\nEvidence: %s\n' "$attempt_dir/evidence"

python3 - "$attempt_dir" <<'HASH'
import sys,pathlib,json,hashlib
p=pathlib.Path(sys.argv[1]); rows=[{'path':str(f.relative_to(p)),'sha256':hashlib.sha256(f.read_bytes()).hexdigest()} for f in sorted(p.rglob('*')) if f.is_file() and f.name!='manifest.json']
(p/'manifest.json').write_text(json.dumps({'scope':'offline native Codex runner integration fixture','files':rows},indent=2)+'\n')
HASH

exit "$status"
