# Offline native Codex lifecycle probe

From the repository root:

```bash
bash benchmarks/v0.5/run-codex-native-docker.sh LOCAL_CODEX_IMAGE
```

Use a locally prepared image containing Node 22+, Git, `/opt/codex/bin/codex`
0.175.0 and its bundled bubblewrap. The image produced by
`check-codex-docker-runtime.sh` has this layout. No image is pulled. The runner
builds a snapshot of current source and records runtime and fixture hashes and
image IDs. Evidence directories and uniquely tagged images are retained for review.

Each disposable container has networking disabled, a read-only root, no host
mounts, no capabilities and a nonroot user. A loopback scripted Responses server
drives the real Codex CLI and its native child. No credentials or provider model
calls are used. The synthetic catalog selects direct tools and multi-agent v1;
this fixture does not certify other native tool modes or CLI versions.

The positive case requires an actual dispatch, a child-authored handoff, a
completed wait and acceptance by the real runner. The resume case restarts the
native CLI after the child finishes. It verifies that the old child is unavailable,
that missing completion evidence causes refusal, and that retained completion
evidence allows the runner to finish. A trusted fixture controller removes and
restores evidence to exercise this boundary; this is not automatic recovery of
an interrupted child. Each case fails unless all its checks pass.

The printed results directory contains `source-hashes.json`,
`fixture-hashes.json`, `environment.txt`, build logs and per-case `result.json`
plus `evidence.tar`. The archive contains native requests, hook events, decisions,
runner state and audit evidence from synthetic projects only. Inspect a summary:

```bash
tar -xOf /path/to/positive/evidence.tar ./result.json
```

This covers one backend attempt with no application code changes. It does not
cover interrupted child recovery, all roles and stages, an accepted delivery
commit, fresh-project onboarding, real model decisions, or other hosts. Release
acceptance remains pending in [host parity](../../../docs/host-parity.md).

The [controller-to-runner correctness fixture](controller/README.md) additionally
covers an actual bounded source replacement, protected authority/configuration,
matched native completions, durable effect claims, negative cases and native
process deadlines. It remains separate from model benchmarks and full delivery.
