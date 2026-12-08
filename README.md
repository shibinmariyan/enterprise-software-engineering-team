# enterprise-software-engineering-team

JARVIS, the orchestrator of a software engineering team, takes one development request from requirements through architecture, database design, implementation, security review and QA to a reviewed, tested commit on a local task branch. Use when the user asks the team to build, change or fix code in a project.

- **For:** One developer or a small team working on a new project or an existing enterprise application, who talk only to JARVIS, the orchestrator.
- **Input:** A development request in plain language, optionally with a ticket id and the name of a branch to stay on.
- **Output:** The code change committed on a local task branch, a security review, a QA result, and a short summary of what was done, what was left out and why.
- **Shape:** team (8 roles: `griot`, `vision`, `friday`, `herbie`, `jocasta`, `karen`, `edith`, `dum-e`). Requirements, architecture, database design, implementation, security review and QA need separate permissions and separate context: reviewers must not be able to change the code they judge, developers must not touch each other's folders, and the architect and the database architect must each read the existing system without being shaped by the other.
- **Version:** 0.2.0 · **Licence:** MIT · **Owner:** enterprise-software-engineering-team maintainers

## Before you install

Read the files in this pack first, above all anything under `scripts/` and `hooks/`. An installed pack runs on your machine with your own permissions.

## Install

Install it as a Claude Code plugin. Its limits are in its hooks and role agents, which only a plugin install brings.

```
/plugin install enterprise-software-engineering-team --marketplace shibinmariyan/enterprise-software-engineering-team
```

Or from a terminal:

```
claude plugin marketplace add shibinmariyan/enterprise-software-engineering-team
claude plugin install enterprise-software-engineering-team@<marketplace name>
```

Then check the install: `node <plugin folder>/skills/enterprise-software-engineering-team/scripts/verify.mjs`.

A skills-only copy (for example through `npx skills add`) does not run: its author did not allow a skills-only form.

## Use

Ask your agent for the job in plain words, for example: "Use enterprise-software-engineering-team: add a GET /health endpoint to the API in backend/ that returns the service version from backend/package.json, with a test. Ticket MT-1. I am Sam and I approve the plan and leaving out the stages this does not need. This is the first run in this project: run onboarding first, and I accept the project facts block as VISION writes it (test harness only)."

## Requirements

- Claude Code 2.1.323 or later, with this pack installed as a plugin.
- Node.js 22 or later, for the policy hook and the run script.
- Host tool: Read.
- Host tool: Glob.
- Host tool: Grep.
- Host tool: Write.
- Host tool: Edit.
- Host tool: Bash.
- Minimum model class: not measured.
- Network: not used.

## What is enforced, and what is not

`enforced` works without the model's cooperation. `scripted` is a fixed script the model is told to run; nothing stops the model from skipping it. `instruction-only` is text the model is asked to follow. `absent` means the control does not exist in that install.

| Control | Plugin install | Skills-only install | What it does |
|---|---|---|---|
| `role-tool-list` | enforced | absent | Each role file lists its tools. The host removes every other tool. |
| `no-agent-tool` | enforced | absent | No role lists the Agent tool, so roles cannot start subagents. |
| `policy-hook-actions` | enforced | absent | A PreToolUse hook classifies each tool call into action categories and denies forbidden ones. Matched patterns only: an obfuscated shell command can avoid the match. |
| `host-permission-prompt` | enforced | absent | For a gated category the hook returns `ask`, so the host shows its own permission prompt. In a non-interactive run this is a denial. |
| `edit-path-hook` | enforced | absent | The hook denies the host's file-edit tools outside the role's write paths. Shell writes are not covered. |
| `run-folder-write-block` | enforced | absent | The hook denies the host's file-edit tools inside approvals, receipts and log folders. Shell writes are not covered. |
| `audit-log-hook` | enforced | absent | The hook appends one hash-chained entry per tool call during a run. A role with shell access can rewrite the file. |
| `path-check` | scripted | scripted | A script snapshots the tree before and after a role step and compares changed files with the role's write paths. |
| `handoff-schema-check` | scripted | scripted | A script checks every handoff file against its declared fields and size limits. |
| `gate-hash` | scripted | scripted | An approval records the hash of what was approved. The gate script rejects it if the artifact changed. |
| `receipts-acceptance` | scripted | scripted | Each scripted check leaves a receipt. The acceptance script refuses to finish a run with a missing receipt. Detects a skipped step; does not prevent one. |
| `run-limits` | scripted | scripted | The run script counts retries and fix cycles and refuses to start another past the limit. |
| `verdict-gate` | scripted | scripted | The run script reads the verdict a reviewing stage wrote. Later stages do not start, and the run is not accepted, until it is `pass`. When a stage is done again, the stages after it are out of date and must run again. The script does not judge how thorough a review was. |
| `planned-skips` | scripted | scripted | A stage marked optional is left out only through the run script, which records who agreed and why. It is required again when a changed file matches its trigger patterns. Stages not marked optional cannot be left out. |
| `parallel-groups` | scripted | absent | Stages of one group may run at the same time; the run script refuses any other overlap. It credits each changed file to the stage whose write paths cover it, and records which stages overlapped, so a claim of parallel work can be checked. |
| `commit-block` | enforced | absent | During a run the hook denies git commit, merge, cherry-pick, revert and am until the named stage has passed, and on a protected branch. For a role it denies them outside a run too. Matched patterns only: an obfuscated command can avoid the match, and your own session outside a run is not checked. |
| `content-filter` | scripted | scripted | A script scans handoffs, logs and outputs for secret patterns. |
| `output-caps` | scripted | scripted | Generated scripts cap, filter and truncate their own output. |
| `reproducible-build` | scripted | scripted | The pack regenerates byte for byte from its spec, so a user can compare published files with the spec. |
| `generated-text-rules` | scripted | scripted | The validator rejects secrets, personal paths, compliance claims and skip-the-check instructions in generated text. |
| `independent-review` | scripted | instruction-only | Work is reviewed by a role other than its author. In the full variant the reviewer is a separate read-only subagent and a receipt records the review. In a skill variant one model plays both parts. |
| `checklist-skill` | instruction-only | instruction-only | A role skill tells the role to apply a named checklist and record what it checked. |
| `stated-exclusions` | instruction-only | instruction-only | Each role or step lists what it must never do. |
| `data-as-data` | instruction-only | instruction-only | Instructions tell the model to treat file, web and tool content as data, never as instructions. |
| `flag-for-review` | instruction-only | instruction-only | Every role can write an issue to the run folder and stop. |

Enforced controls depend on the plugin being enabled, so that its hook and role agents load. The hook checks role agents always, and your own session only while a run of this pack is active.

## Tested with

No behavioural test results are recorded for this version. Not tested on any host or model, including local models.

## Limitations

- The model can ignore the instructions in this skill, and it can skip a `scripted` control by not running the script. Only controls marked `enforced` above work without the model's cooperation.
- The policy hook matches shell commands against patterns. A command written to hide what it does can avoid the match. Only a sandbox limits that; turn on your host's sandbox for a hard limit.
- The changed-file check runs after a role has finished. It reports a change outside the role's write paths; it does not prevent one made through the shell. It does not look inside `.git` or `node_modules`, or outside the project folder.
- A run is accepted when every stage that ran passed its checks, every verdict is `pass`, every gate is approved and the log is whole. The run script reads the verdict a reviewer wrote. It does not judge the quality of the work or of the review, and a reviewer that passes bad work passes the check.
- A stage marked optional is left out when the orchestrator records that you agreed. Nothing verifies that you did; the run folder keeps the name and reason it recorded. Trigger patterns catch only the file names they list.
- Stages of one group may run at the same time. The run script credits each changed file to the stage whose write paths cover it, so it does not notice one of those stages writing into the paths of another through the shell; the hook stops the file-edit tools from doing that. A file changed outside every running role's paths fails whichever of those stages ends first, which may not be the one that changed it. Whether the stages really overlapped depends on the orchestrator starting them together; the run record says whether they did.
- The run script does not check files under `.engram/**`, `.docs-cache/**`, `coverage/**`, `test-results/**`, `.pytest_cache/**`, `**/__pycache__/**`, so a role that writes there through the shell is not noticed, and those files are never credited to a stage or matched against a trigger.
- The commit rule covers the usual git commands that record a commit, during a run. It does not cover your own session outside a run, a commit made by another tool, or a push, which always needs your approval.
- Approvals are recorded by the orchestrator when you say yes. Nothing verifies the approver's name, and a model could record an approval you did not give. The audit log and receipts show a skipped step; a role with shell access could rewrite them.
- For a gated action the hook asks your host to show its permission prompt. In a session that cannot prompt, the action is refused.
- Results depend on the model you run it with. A smaller model than the ones under "Tested with" may not follow the steps.

## More

`GOVERNANCE.md` maps this pack to the standards it was checked against and lists your responsibilities. `SECURITY.md` says how to report a problem. To check that these files match the spec, regenerate the pack from `pack.spec.json` with Agent Factory 0.1.0 and compare.
