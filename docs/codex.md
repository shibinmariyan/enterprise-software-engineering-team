# smsai planning in Codex, Claude Code, and OpenCode

> To install the full team (roles, policy hooks and runner) on Codex, Copilot, OpenCode or Claude Code in any project, use `smsai setup`. See [Install in any project](host-parity.md#install-in-any-project). This page covers the planning-only skill.

The Codex edition uses the model selected in your Codex session. It packages JARVIS as an agent skill for discovery and planning. It does not need a separate API key or provider adapter beyond the authentication already required by your Codex client.

| Starting point | Result |
|---|---|
| New product or prototype | A brief for one testable workflow with confirmed scope, acceptance examples, and open decisions. |
| Existing application | A cited account of the current behavior and proposed change, or an orientation map. If you provide expected workflows, the brief can also identify gaps and distinguish absent evidence from missing behavior. |

## Install from the checkout

Run these commands from the repository root. They were checked with Codex CLI 0.175.0.

```bash
codex plugin marketplace add "$PWD"
codex plugin add smsai@smsai-local
codex plugin list --json
```

Start a fresh Codex session in the project you want to assess. For discovery, launch it with `codex --sandbox read-only`. Select `smsai:smsai` in the skill picker or ask, for example:

- “Use smsai to turn this proposal into one testable first feature.”
- “Use smsai to map the orders workflow against these requirements. Cite the code and note any gaps.”

Review the brief before handing it into a delivery run. To remove the local installation, use `codex plugin remove smsai@smsai-local`. To remove the catalog, use `codex plugin marketplace remove smsai-local`.

## Use the same planning skill in Claude Code and OpenCode

Copy the same `SKILL.md` used by the Codex plugin into the project where you want to plan. From the smsai checkout, set `smsai_project` to that project's absolute path, then run the command for your host.

```bash
smsai_project=/absolute/path/to/your/project
# Claude Code project skill
install -D plugins/smsai/skills/smsai/SKILL.md "$smsai_project/.claude/skills/smsai/SKILL.md"
# OpenCode project skill
install -D plugins/smsai/skills/smsai/SKILL.md "$smsai_project/.opencode/skills/smsai/SKILL.md"
```

Open a fresh session in that project. In Claude Code invoke `/smsai`. In OpenCode ask the agent to load the `smsai` skill or use `@smsai` where supported. Codex uses `smsai:smsai` through the local plugin install above. Each host uses the model selected in its session. The skill asks each host to keep planning read-only. Use the host permissions to enforce that boundary. [Claude Code skills](https://code.claude.com/docs/en/skills) · [OpenCode skills](https://opencode.ai/docs/skills/)

## Delivery support

The Codex package has a single skill and inherits the session's permissions. The read-only sandbox constrains shell commands. Separately installed tools follow their own permissions. This edition does not execute Claude Code's runner or emulate its approval gates. Use the Claude Code edition for work that needs specialist delegation, build, review, QA, and commits.

The [full team host parity work](host-parity.md) covers roles, skills, instructions, rules, and delivery on Claude Code, Codex, and OpenCode. The Codex adapter needs verified role identity, approved scope, execution permissions, and independently checked receipts.

## Trusted terminal controller (unreleased)

The separate `smsai protected-stage --config /absolute/private/stage.json` entry runs one already assigned Codex stage. Start it from a trusted terminal. Ordinary Codex sessions and planning-skill installations do not acquire this protection. This entry does not automatically plan, approve, commit or accept an entire delivery.

The controller keeps provider credentials and canonical project files on the host. The coding container has no host mounts or external network. It receives the trusted task, public assignment, role instructions and stage playbook; file contents enter only through revision-bound controlled reads. Explicit read/write manifests cannot grant access to the credential and private-runtime path floors. Approvals remain owned by the user.

Use canonical absolute paths and private, owner-only, single-link regular files for the JSON config, assignment, native model catalog and credential. Keep these outside the project and installed runtime. The config has `version: 1`, `project`, a fresh private per-launch `authority`, optional shared `deliveryAuthority`, `assignmentFile`, `approvalFile`, `environment` with exactly `HOME`, `AGENT_TEAM_STATE` and `AGENT_TEAM_RECORDS`, `models` with explicit `opus` and `sonnet` IDs, `modelCatalogFile`, a bounded `task`, `provider` and optional `timeoutMs`. The native catalog must contain the configured IDs and their actual native metadata. Renaming fixture metadata does not establish compatibility with a real model.

`provider` contains an exact HTTPS Responses `endpoint`, `credentialFile` and optional per-request `timeoutMs` (100–30000 milliseconds, default 15000). Redirects are refused. The broker permits at most 32 requests per launch, two concurrently, and 1 MiB per request or response. `allowLoopbackTest: true` additionally permits an explicit `http://127.0.0.1/.../responses` fixture endpoint; it is for offline correctness tests. Credentials remain in the controller and are not copied into Docker, native configuration or launch evidence.

A transient supervisor owns the Docker clients through cleanup when the terminal parent exits. Interrupted or uncertain cleanup leaves evidence unresolved and blocks successful completion. Explicit resource reconciliation requires the matching durable stopped-command record; a dead PID or empty Docker query alone is insufficient. Retain the launch authority and any reported context directory for inspection. Supervisor loss and arbitrary machine/power failure do not have a verified automatic recovery guarantee.

Linux, the maintained Node22 controller runtime, the pinned offline Docker image and a compatible native Codex catalog are required by this implementation. Scripted local Responses tests check mediation and lifecycle behavior; they do not establish real provider compatibility, semantic security review, application QA or performance. See [the current acceptance boundary](host-parity.md).

## Public directory

OpenAI accepts skills-only packages for review in the directory shared by ChatGPT and Codex. The existing Claude Code delivery edition depends on lifecycle hooks, which public ZIP submissions exclude. The planning package below contains only the public-facing skill, manifest, icon, README, and license. [OpenAI submission requirements](https://developers.openai.com/plugins/deploy/submission)

Build the ZIP outside the plugin folder to avoid packaging a previous archive. From the repository root:

```bash
smsai_zip_dir=$(mktemp -d)
(cd plugins/smsai && zip "$smsai_zip_dir/smsai-codex.zip" \
  plugin.json README.md LICENSE assets/smsai.svg skills/smsai/SKILL.md)
printf '%s\n' "$smsai_zip_dir/smsai-codex.zip"
```

Upload the ZIP to the [OpenAI Plugins dashboard](https://platform.openai.com/plugins) under a verified developer identity. The publisher needs organization owner access or Apps Management Write. Confirm the listing's publisher information and planning-only scope, complete validation and review, then publish after approval. OpenAI currently does not allow adding MCP to an existing skills-only listing. If a future public delivery edition needs MCP, plan a separate listing or decide the release scope before submitting this draft. [OpenAI submission workflow](https://developers.openai.com/plugins/deploy/submission)
