# enterprise-software-engineering-team

A Claude Code plugin: a software engineering team that takes one development request from requirements to a reviewed, tested commit on a local task branch. You talk only to the orchestrator, JARVIS. It runs eight specialist roles as separate subagents, each with its own tools and write paths.

> **Status: 0.1.0, untested.** No behavioural test has been run on any host or model yet. The deterministic checks (validator, reproducible build, hook and run-script tests) pass. Treat this release as a preview.

## The team

| Name | Role | May change |
|---|---|---|
| JARVIS | Orchestrator: runs the stages, records approvals, commits | git only, after QA passes |
| GRIOT | Business analyst: requirements and acceptance criteria | `docs/requirements/` |
| VISION | Principal technical architect: project context, design, API contract, ADR drafts, database alignment check | `docs/agent-context/`, `docs/architecture/`, `docs/adr/` |
| JOCASTA | Principal database architect: assessment, schema and migration design, database review | `docs/database/` |
| H.E.R.B.I.E. | Backend engineer | backend, migration and test folders |
| FRIDAY | Frontend engineer | frontend folders |
| D.U.M.-E | DevOps and cloud architect (never deploys) | infrastructure and pipeline folders |
| E.D.I.T.H. | DevSecOps reviewer; does not change code | `docs/security/` |
| KAREN | QA engineer; does not change code | `docs/qa/` |

## How a run flows

```
onboarding* → requirements* → [design* ∥ db-assessment*] → db-design* → db-alignment*✔
  → test-plan → PLAN APPROVAL → [backend* ∥ frontend* ∥ infrastructure*]
  → db-review*✔ → security-review✔ → qa✔ → commit on the task branch
```

`*` optional: JARVIS asks you before leaving it out. `✔` a verdict that blocks everything after it until it is `pass`. `∥` runs at the same time. A failed review sends the work back to the role that wrote it, at most 3 times; then the run stops for you. db-alignment and db-review come back automatically when database files change.

The team never pushes, opens a pull request, installs a package, uses the network or deploys. Those actions need your approval each time.

## Install

Requires Claude Code 2.1.323 or later and Node.js 22 or later.

```bash
claude plugin marketplace add shibinmariyan/enterprise-software-engineering-team
claude plugin install enterprise-software-engineering-team@enterprise-software-engineering-team
```

Read the files under `hooks/` and `skills/enterprise-software-engineering-team/scripts/` before installing: an installed plugin runs on your machine with your permissions. Install it as a plugin, not as plain skills. The pack refuses a skills-only install, because one model playing every role removes the separation between author and reviewer.

## Before your first run

- **Check the write paths against your project.** Each role's folders are fixed when the pack is generated (for example `backend/**`, `frontend/**`, `src/components/**`). If your project uses a different layout, a role's work fails its path check. Regenerate the pack from `pack.spec.json` with your project's folders.
- **Turn on your host's sandbox.** It is the only full control; command matching can be bypassed.
- **Engram (optional).** The roles can query an [Engram](https://github.com/rhanka/engram) code graph in `.engram/` to read less of the codebase. The pack does not ship or install it. Build the graph yourself by following Engram's own instructions. This pack does not give a build command. Before installing Engram, check that the npm package `@sentropic/engram` really comes from that project.

## Limitations

[PACK-README.md](PACK-README.md) lists the general limitations and the full table of what is enforced and what is not. Also note:

- **Destructive database operations are not gated by the hook.** The hook recognises git, package managers, network tools and cloud CLIs, but not database clients or migration tools (`psql`, `mysql`, `prisma migrate reset`, `alembic downgrade`, `manage.py flush`). A role with shell access and write paths, such as H.E.R.B.I.E., is stopped from running them only by its instructions. Do not point the team at a project whose shell can reach a database you care about, or use a sandbox.
- **Only the `assess` and `build` groups run at the same time.** The rest of planning, the reviews and QA run one after another, because each depends on the one before. KAREN writes the test plan before development, not during it.
- **VISION and JOCASTA do not hold a conversation.** Each round of discussion is one stage reading the other's handoff, and a disagreement costs one fix cycle. At the limit, JARVIS shows you both positions.
- **Nothing forces the planning stages to run.** JARVIS proposes design, db-assessment, db-design and db-alignment, and you agree to any it leaves out. Only db-alignment and db-review are brought back by the run script, when database files change.
- **Engram use is an instruction.** How much reading the graph saves depends on you keeping it current and on the roles using it. How the action hook treats `engram` commands is untested: it counts them as local writes, which roles with write paths may run.
- **Source markers are instructions.** The `[Verified]`, `[Inferred]`, `[Assumption]` and `[Unknown]` markers, and the list of things documents must never state, are not checked by any script. KAREN reviews requirements for testability only.
- **Pull request descriptions are not prepared.** No generator is configured yet. JARVIS says so when asked, and opening a remote pull request is always your action.
- **Behavioural tests have not been run.** The pack ships eight test cases (`pack.spec.json`, `tests`) for Agent Factory's test runner. No results are recorded yet.

## What is in this repository

The repository is the plugin, and it is also the marketplace that lists it.

```
.claude-plugin/marketplace.json   the marketplace listing (source "./")
.claude-plugin/plugin.json        the plugin manifest
agents/                           the eight role agents
skills/                           JARVIS (the orchestrator) and ten standards skills
hooks/                            the policy hook: action gates, write paths, commit rule, audit log
PACK-README.md                    use, requirements, what is enforced and what is not
GOVERNANCE.md                     mapping to the OWASP agentic and LLM lists, threat model, your responsibilities
SECURITY.md                       how to report a vulnerability
pack.spec.json                    the spec the pack is generated from
package.json                      the npm package @shibinmariyan/enterprise-software-engineering-team
```

The pack is generated by Agent Factory 0.1.0 from `pack.spec.json`. Regenerating it from that spec gives the same files byte for byte, with two differences in this repository: the generated `README.md` is shipped as `PACK-README.md`, and `README.md`, `package.json` and `.claude-plugin/marketplace.json` are written by hand. The governance mapping is not a certification.

## Licence

MIT. See [LICENSE](LICENSE).
