# Offline Codex controller-to-runner correctness fixture

This fixture drives Codex CLI **0.175.0**, its native backend child and the actual
SMSAI runner through a loopback scripted Responses transport. The `workflow` case
continues through distinct native Edith and Karen children and real security/QA
receipts. It makes no provider
calls and measures no model performance. Earlier stages, plan approval and the
runner's sandbox acknowledgement are synthetic. It is a regression fixture,
not a production launcher or full-team delivery acceptance.

From the repository root, use an already installed local image containing Node
22+, Git and `/opt/codex/bin/codex` 0.175.0:

```bash
bash benchmarks/v0.5/native-codex/controller/run.sh LOCAL_CODEX_IMAGE bound
bash benchmarks/v0.5/native-codex/controller/run.sh LOCAL_CODEX_IMAGE workflow
node --test benchmarks/v0.5/native-codex/controller/attempt-guard.test.mjs
```

The runner requires Linux Docker containers, Python 3, GNU tar, `sha256sum` and
Docker's legacy builder. It resolves the supplied image locally before building
a disposable derivative with managed hooks. It disables image pulls and build
networking; it does not install tools or modify host configuration. The derived
image is removed on exit. Evidence remains in the printed temporary directory.

Each container has no network, host mounts or credentials; its root filesystem
is read-only. A root controller has only SETUID/SETGID capabilities. Native Codex
and its relays run as UID/GID 65532, without privilege escalation. The controller
owns the source, approval authority, launch configuration and relay code. Native
runtime storage is writable separately. This separation is part of this fixture;
ordinary `smsai setup` does not activate it.

The fixture imports the shared `skills/smsai/scripts/controller-effects.mjs`
runtime. The runner and controller use the same approved-file matcher. The
fixture also imports `controller-codex.mjs` for dispatch/hook/MCP identity
correlation against its protected backend assignment. The shared validator checks
stage-role pairs against the runner configuration; all configured stages have
unit coverage; `workflow` executes Herbie, Edith and Karen sequentially. Completion
must match every applied argument, including the expected revision. Only trusted
host ingestion may supply those envelopes. The shared `codexStageCompletion`
validator checks the matching parent wait hooks and native wait item, root exit,
transport outcome and current settled source/handoff effects before stage end;
the validator does not authenticate tool-supplied metadata by itself. The
runtime requires a trusted caller to establish native identity, supply immutable
assignments and return explicit canonical-policy acknowledgement. Its project,
authority, runtime and parent directories must be protected from the native UID;
the module alone does not establish OS isolation or activate a launcher.

The controller binds a request to the actual native dispatch, child, session,
call, role, active runner attempt, approved path and expected file revision.
A physical effect requires explicit canonical policy acknowledgement, a durable
claim and protected file checks. Further effects and stage completion require
matched successful native completion. The bound case must produce the real
backend receipt. Every negative case must preserve approval and refuse a receipt.

| Case | Deliberate fault and required outcome |
| --- | --- |
| `bound` | Reject outside-path request; apply assigned edit and handoff; complete native wait and backend receipt. |
| `multi-file` | Reject outside-path request; edit source, create an approved file larger than 4 KB, revise source using its acknowledged hash, and submit one handoff; require the real backend receipt. |
| `test-job` | Native child selects a protected assigned test job after its edit; foreground host broker runs the exact snapshot in a sibling isolated container. Require native result acknowledgement, verified cleanup and the backend receipt. |
| `test-job-no-post` | Omit test completion ingestion after actual successful execution; preserve the unfinished claim, reject the handoff and refuse the backend receipt. |
| `workflow-test` | Backend must acknowledge its assigned Docker test before its handoff; continue to distinct security/QA children and same-revision receipts. Backend denies the secret read outside its two-file snapshot scope; review stages exercise canonical secret-policy denial. Decisions remain scripted. |
| `workflow` | Sequential backend, security review and QA dispatch/wait/receipts; review assignments are handoff-only and reject source mutation. Each role reads its exact assigned source revision; canonical policy denies a deliberately scoped seeded `.env` read. Review verdicts are scripted, with no claim of semantic review or application QA. |
| `unbound` | Drop controlled-tool hook ingestion; zero effects. |
| `wrong-child` | Corrupt the controller's received child metadata; zero effects. This is an ingestion fault, not proof of model spoofing resistance. |
| `stale-attempt` | Assign an obsolete attempt; zero effects. |
| `policy-noop` | Omit explicit pre-policy acknowledgement; zero effects. |
| `post-noop` | Omit post-policy acknowledgement; retain the first effect as failed, block subsequent effects and completion. |
| `missing-wait` | Drop completed-wait ingestion; effects may remain but no receipt. |
| `loss` | Destroy all three real gateway connections; require corresponding disconnects in native tool output and zero effects. The controller itself stays alive. |
| `replay` | Replay the captured source request; reject duplicate effect and completion. |
| `missing-native-post` | Drop first write's native Post ingestion; retain one effect and block the handoff and receipt. |
| `failed-native-post` | Inject failed native completion at controller ingestion; retain one effect, latch recovery and block the handoff and receipt. |
| `native-timeout` | Stall the first transport request; kill native process group, verify no live group members, and retain no effect or receipt. |

The attempt-guard tests exercise real SIGKILL at five persistence/effect
boundaries, duplicate calls, unknown completion, unsafe authority paths and
competing controller processes. An existing attempt is refused on restart;
automatic reconciliation or successful recovery is not implemented here.

Every run retains the exact `payload.tar` sent into Docker, its SHA-256 and a
per-file source manifest, fixture snapshots, image/build records, raw native and
controller events, final source, runner evidence and `result.json`. The outer
`manifest.json` hashes retained artifacts. Verify individual checks, process exit
status and hashes together; native CLI exit zero alone is not acceptance.

After all thirteen commands exit successfully, pass their printed attempt directories
(the parents of `evidence/`) to `python3
benchmarks/v0.5/native-codex/controller/verify-matrix.py DIR...`. The verifier
requires every case exactly once, checks retained artifact hashes and the actual
tar payload against its source manifest, and refuses differing executed sources
or wrappers across cases. Redirect its JSON output to retain an aggregate result.
These checks establish local evidence consistency, not independent authenticity.

Verify the separate `workflow` attempt with `python3
benchmarks/v0.5/native-codex/controller/verify-workflow.py DIR`. It requires three
distinct children, one run and unchanged approval, exact assignment/handoff
receipt matches and the same final source revision in security/QA snapshots. For read-enabled runs it also checks native returned bytes, read claims/completions, secret-policy denial and absence of the literal random secret shape in retained artifacts. Read journals store metadata; native completion traces necessarily contain the permitted source.
Native runtime storage is retained between stages until container teardown; this
does not establish privacy between children. The workflow uses the strongest
orchestrator tier table to match the generated role profiles. Its decisions are
scripted; it produces no delivery commit and is not release acceptance.

This does not establish real-model decisions, application QA, all roles, new and
existing project delivery commits, escaped process-group handling, supervisor
crash recovery, other CLI versions or other hosts. See [host parity](../../../../docs/host-parity.md)
for the remaining release acceptance gates.

The assigned-test cases and `workflow-test` require `SMSAI_TEST_DOCKER_SOCKET` set to an explicit
absolute local Unix socket path. The foreground host broker accesses this socket;
it is never mounted into either the native controller container or test container.
The broker accepts only this fixture's fixed command, image and two-file snapshot.
Private request/response files are fully written before atomic publication.

```bash
SMSAI_TEST_DOCKER_SOCKET=/absolute/path/docker.sock bash benchmarks/v0.5/native-codex/controller/run.sh LOCAL_CODEX_IMAGE test-job
SMSAI_TEST_DOCKER_SOCKET=/absolute/path/docker.sock bash benchmarks/v0.5/native-codex/controller/run.sh LOCAL_CODEX_IMAGE test-job-no-post
python3 benchmarks/v0.5/native-codex/controller/verify-test-job.py ATTEMPT_DIRECTORY
```

Use the verifier separately for each printed attempt directory. It verifies
retained artifact hashes, executed payload against current source, host/native
result equality and digest, exact receipt source/test revisions for success, and
an unfinished test claim with no receipt for missing completion. Both cases
require verified container cleanup. They are separate from the thirteen-case
matrix and remain synthetic correctness evidence. The broker is a bounded fixture,
not a production controller, automatic recovery supervisor or real-project benchmark.

Run the combined lifecycle with the same explicit local socket and pinned image,
using `workflow-test`. Verify its printed attempt with `verify-workflow.py`; this
also invokes the assigned-test verifier for the backend, requiring current source,
exact result acknowledgement, test/source receipt hashes and cleanup identity.
The combined fixture establishes three native role receipts after the actual test.
It produces no delivery commit and does not establish semantic security review,
application QA, production activation or cross-stage runtime privacy.

Protected stage completion uses the maintained `controller-stage.mjs` seam. Each
workflow stage retains its exclusive completion intent and durable seal. The
workflow verifier checks their hashes and binds the seal to exact retained
assignment bytes, native child, runner receipt, state and handoff. This is a
trusted-parent integration fixture; it does not establish ordinary launcher
activation, protected delivery authorization or interrupted-attempt recovery.
