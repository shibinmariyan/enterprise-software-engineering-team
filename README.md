# smsai

**Engineering planning for Claude Code, Codex, and OpenCode.** JARVIS helps scope projects and assess existing code. The Claude Code delivery plugin can take approved work through design, build, security review, and QA to a tested commit on a local task branch.

It is for a developer or a small team who want a second pair of eyes on a change: an author that never reviews its own work, a security review against the OWASP Top 10, and a QA verdict from tests that were actually run.

The pack contains 1 orchestrator, 8 role subagents, 13 skills, a policy hook that checks every tool call, and a run script that records each stage. It is a Claude Code plugin, and this repository is also the marketplace that lists it.

The [smsai planning skill](docs/codex.md#use-the-same-planning-skill-in-claude-code-and-opencode) runs on Claude Code, Codex, and OpenCode with the model selected in each host. It covers new project intake, existing project assessment, and evidence-based challenges to material decisions. Claude Code runs the existing delivery workflow. See [full team host parity](docs/host-parity.md) for Codex and OpenCode delivery status.

Install the team in any project, for Claude Code, Codex, GitHub Copilot (CLI and VS Code) or OpenCode, with `npx @shibinmariyan/smsai setup`. See [hosts and models](docs/host-parity.md#install-in-any-project).

See [usage and optional pricing](docs/v0.5-usage.md) for the Claude Code delivery reports and advisory budgets.

## Contents

- [Quick start](#quick-start)
- [What's inside](#whats-inside)
- [The team](#the-team)
- [How it works](#how-it-works)
- [When to use it](#when-to-use-it)
- [Tickets and the board](#tickets-and-the-board)
- [Security model](#security-model)
- [Check that the protections are on](#check-that-the-protections-are-on)
- [How your files and sensitive data are handled](#how-your-files-and-sensitive-data-are-handled)
- [What it never does](#what-it-never-does)
- [Customise the policy](#customise-the-policy)
- [Results for this version](#results-for-this-version)
- [Limitations](#limitations)
- [Tests](#tests)
- [Documentation map](#documentation-map)
- [Contributing](#contributing)

## Quick start

### Project planning through npm

Once the release is published to npm, run this from your project directory with Node.js 22 or later:

```bash
npx @shibinmariyan/smsai setup
```

Setup asks which folder to configure and which hosts to use. Choose `claude`, `codex`, `opencode`, a comma-separated list, or `all`. Open that folder in the selected hosts and use the model you configured there. Setup installs the planning skill and preserves existing files with different content.

For automation, supply both answers:

```bash
npx @shibinmariyan/smsai setup --project . --hosts codex,opencode
```

### Set up from a chat prompt

If the smsai skill is already available in your host, use `/smsai setup` in Claude Code, `$smsai setup` in Codex (`$smsai:smsai setup` for the local plugin), or `@smsai setup` in OpenCode where mentions are supported. You can also ask the host to load the smsai skill and run setup. Answer the folder and host questions in chat. The skill passes your answers to the npm installer.

For a first installation, run the terminal command above or ask your coding assistant to run it with `--project` and `--hosts` after supplying those answers. Setup from chat requires the host to allow command execution and writes to the chosen project.

### Governed delivery through Claude Code

You need:

| Requirement | Why |
|---|---|
| Claude Code 2.1.323 or later | the pack is installed as a plugin |
| Node.js 22 or later | the policy hook and the run script |
| A git repository with at least one commit | the run script refuses to start outside one |
| Your host's sandbox, turned on | the hook reads command text, which can be written to avoid it. On Linux the sandbox needs `bubblewrap` and `socat` |

Two things to know before you install:

- **Install it as a plugin, not as plain skills.** A skills-only copy does not run, because one model playing every role removes the separation between author and reviewer.
- **Read the code that will run on your machine.** An installed plugin runs with your permissions. Read the files under `hooks/` and `skills/smsai/scripts/` first. [Check that the protections are on](#check-that-the-protections-are-on) has the full list of steps.

Install the plugin:

```bash
claude plugin marketplace add shibinmariyan/enterprise-software-engineering-team
claude plugin install smsai@smsai
```

Then open a Claude Code session in your project and ask for the job in plain words, starting with `Use smsai:`. You talk only to JARVIS.

### Upgrading from the previous name

Use a checkout or marketplace revision that contains the rename. Finish or pause active work, then disable or uninstall the previous `enterprise-software-engineering-team` plugin before enabling `smsai`. Start a fresh Claude Code session after the switch.

To install from this checkout before the rename is published, run these commands from the repository root:

```bash
claude plugin marketplace add "$PWD"
claude plugin install smsai@smsai
claude plugin details smsai@smsai
```

Existing run records, approvals, and organization policies use the original storage namespace. Leave those files in place. In `hooks/policy.json` and `skills/smsai/scripts/run-config.json`, `"pluginId": "smsai"` is the public plugin identity; `"pack": "enterprise-software-engineering-team"` is the compatibility key for that storage. Changing the key without migrating existing records would make them unavailable to the runner. If your host sandbox configuration names the old skill script path, review it against the new `skills/smsai/scripts/` path.

The rename updates both the pack spec and the checked-in plugin files. A future generator update needs to preserve the separate plugin ID and storage namespace when it regenerates the pack.

### In an existing project

The project must be a git repository with at least one commit. On the first run in a project JARVIS starts with onboarding: VISION reads the code and writes the project facts to `docs/architecture/project-facts.md`, JARVIS shows them to you, and your request starts after you have read them.

A new feature:

```text
Use smsai: add an "export to CSV" button to the orders list in frontend/, with a new GET /orders/export endpoint in backend/ that respects the current date filter. A user with the "viewer" role must not see the button. Ticket MT-214. I am Sam. This is the first run in this project.
```

A bug fix:

```text
Use smsai: bug. The order total is wrong when an order has items in two currencies. Steps: open order 1042 on the test data, which has one EUR item and one USD item. Expected: the total is shown per currency. Actual: the two amounts are added together. Ticket MT-231. I am Sam.
```

### In a new project

Create the folder, run `git init`, and make the first commit yourself (an empty README is enough). JARVIS stops if there is no repository or no commit.

```text
Use smsai: new project. An internal expense-claims service. Employees submit a claim with receipts, a manager approves or rejects it, and finance exports approved claims each month. About 200 users, sign-in through the company's existing single sign-on. We prefer NestJS and PostgreSQL, and it will run on AWS. Ticket EXP-1. I am Sam.
```

A new project behaves differently from an existing one:

- **It is always sized complex,** so every planning stage is proposed.
- **The stack is proposed, not assumed.** VISION writes it as decision record drafts for you to accept or change.
- **No role runs a project generator or installs a package.** After the build stage JARVIS asks you to install the dependencies yourself. Tests that could not run before that are reported as not run.

### What JARVIS expects from you

| What | Needed? | Example |
|---|---|---|
| The request, in plain words: what should exist or change, and for whom | always | "add an export to CSV button to the orders list" |
| The kind of work, if it is not obvious | when JARVIS cannot tell, it asks | "bug", "new project", "change request" |
| Where it belongs in the project | helps; JARVIS marks its own guess as likely | "in frontend/ and backend/" |
| A ticket id | optional. It names the branch and the ticket record. Without one the run script makes an id from the date and the title (see [Tickets and the board](#tickets-and-the-board)) | `MT-214` |
| Your name | recommended. It is recorded with each approval and each stage you agree to leave out | "I am Sam" |
| A branch to stay on | optional. Otherwise JARVIS creates one, such as `feature/MT-214-orders-export` or `bugfix/MT-231-order-total` | "stay on feature/orders" |
| Whether this is the first run in the project | helps; JARVIS also checks for the project facts file | "this is the first run in this project" |

What else is needed depends on the kind of work:

| Kind of work | What JARVIS needs |
|---|---|
| New feature | what "done" looks like, so acceptance criteria can be written |
| Modification or revamp | the current behaviour |
| Change request | which requirement changes, and the earlier decision |
| Bug fix | steps to reproduce, the expected result and the actual result |
| Technical task | the reason, and how success is checked |

Before it starts, JARVIS restates the request and shows you the kind of work and the size with its reasons, whether it sees an existing or a new project, the areas it expects to touch, and what the request does not say. It asks when it cannot tell. A request that mixes two kinds, such as a bug fix plus a new field, is split, and JARVIS asks whether to run it as one request or two.

**Do not give it:** a password, a key, a connection string or real customer data. Give the name of a setting, not its value, and describe data with made-up examples.

## What's inside

| Component | Count | Purpose |
|---|---:|---|
| Orchestrator | 1 | JARVIS runs the stages and has the run script make the commit. You record each approval yourself, in a terminal |
| Role subagents | 8 | One specialist per kind of work, each with its own tools and its own limits on what it may write |
| Skills | 13 | The orchestrator's procedure, plus standards and methods a role loads when it needs them |
| Policy hook | 1 | Checks every tool call of the team before it runs, with no model involved |
| Run script | 1 | Starts and ends each stage, checks handoffs and changed files, keeps a hash-chained audit log |
| Policy layers | 3 files | Optional organisation, project and approval files that adjust the policy inside a fixed floor |
| Tests | 304 | Automated tests of the hook, the run script and the policy layers, run against the published files (`npm test`) and on every push |
| Behavioural test cases | 8 | Whole-run cases in `pack.spec.json`; one has been run, and it did not pass |

Skills by area:

| Area | Skills |
|---|---|
| Orchestration | `smsai` |
| Requirements and design | `requirements-analysis`, `solution-architecture`, `team-documents` |
| Coding standards | `nodejs-standards`, `nestjs-standards`, `python-standards`, `frontend-standards`, `database-standards`, `infra-standards` |
| Security and testing | `secure-coding`, `security-review`, `test-design` |

The pack has standards skills for those stacks only. On another stack the roles work from your project's own code and conventions.

## The team

| Name | Role | May change |
|---|---|---|
| JARVIS | Orchestrator: runs the stages and has the run script commit. It never records an approval | the run's `plan.md`, `decisions.md`, commit message and notes. The commit is made by the run script after QA passes. During a run the hook refuses its other file edits and limits its shell to a short list |
| GRIOT | Business analyst: requirements and acceptance criteria | `docs/brd/`, `docs/prd/` |
| VISION | Technical architect: project context, design, API contract, ADR drafts, database alignment check | `docs/architecture/`, `docs/tdd/`, `docs/lld/`, `docs/adr/`, `docs/changes/<ticket-id>/plan.md` |
| JOCASTA | Database architect: assessment, schema and migration design, database review | `docs/database/` |
| H.E.R.B.I.E. | Backend engineer | backend code, migrations and tests, in any folder: the files the approved list gives it, and no reserved path |
| FRIDAY | Frontend engineer | frontend code, in any folder: the files the approved list gives it, and no reserved path |
| D.U.M.-E | DevOps and cloud architect; writes infrastructure and pipeline files and applies nothing | pipeline, container and deployment files, which are reserved to this role, and the files the approved list gives it |
| E.D.I.T.H. | DevSecOps reviewer; does not change code | `docs/security/` |
| KAREN | QA engineer; changes no application code | test files in any folder (by name, such as `*.spec.*` and `test_*.py`, or in a folder such as `e2e/` or `tests/`), `docs/test/`, `docs/changes/<ticket-id>/results.md`. The hook refuses her any other file |

- **Roles that write code never review it.** E.D.I.T.H. checks each change against the ten OWASP Top 10:2025 categories, reports a finding with severity, file and line, and blocks a pass on any critical, high or medium finding.
- **Each role runs on a model level, not a named model.** Design and review roles run on JARVIS's own tier, never above Opus. Build roles run one tier lower, never below Sonnet. During a run the hook refuses a role started on any other tier.

## How it works

You talk only to JARVIS. Each role is a separate subagent with its own tools and its own limits on what it may write. The run script is a fixed program that JARVIS is told to run. The policy hook works without the model's cooperation.

```mermaid
flowchart TD
    U([You]) -->|request| J[JARVIS orchestrator]
    U -.->|approve, skip: in your own terminal| S
    J -->|starts one role per stage, with a model tier| R[Role subagent]
    J -->|begin, end, commit, accept| S[Run script]
    R -->|code and documents, each within its own limits| P[(Project files)]
    R -->|handoff| I[(Inbox file)]
    I --> S
    S -->|checks, then copies| H[(Run folder: handoffs, verdicts, usage)]
    S -->|status and verdicts| J
    K{{Policy hook}} -. checks tool calls .-> R
    K -. checks role starts and git .-> J
    J -->|commit after QA passes| G[(Local task branch)]
```

### What a run looks like

JARVIS runs the stages in order:

1. VISION writes the project facts, on a first run only.
2. GRIOT writes requirements and acceptance criteria.
3. VISION designs, and JOCASTA assesses the database.
4. KAREN writes the test plan.
5. **You approve the plan.** JARVIS prints the `approve` command and waits. You run it yourself, in a terminal that Claude Code did not start. The team cannot run it.
6. The developers build.
7. E.D.I.T.H. does the security review and code review.
8. KAREN runs the QA.
9. The run script makes the commit, only after QA passes.

```mermaid
flowchart LR
    A([Request]) --> B{JARVIS sizes it}
    B --> ON[onboarding]:::opt --> RQ[requirements]:::opt
    RQ --> DS[design]:::opt & DA[db-assessment]:::opt
    DS & DA --> DD[db-design]:::opt --> AL[db-alignment]:::opt --> TP[test-plan]:::opt
    TP --> PA{{Plan approval by you}}
    subgraph BUILD [build]
        BE[backend]:::opt
        FE[frontend]:::opt
        INF[infrastructure]:::opt
    end
    PA --> BE & FE & INF
    BE & FE & INF --> DR[db-review]:::opt --> SR[security-review] --> QA[qa] --> C([Commit on local task branch])
    AL -. "fail: back to db-design" .-> DD
    DR -. "fail: back to the author" .-> BUILD
    SR -. "fail: back to the author, at most 3 times" .-> BUILD
    QA -. "fail: back to the author" .-> BUILD
    classDef opt stroke-dasharray: 5 5
```

Dashed boxes are optional stages. The security review and QA always run.

- **Optional stages.** JARVIS asks you before leaving one out.
- **Parallel stages.** `design` and `db-assessment` run at the same time. Code-writing stages, including `backend`, `frontend` and `infrastructure`, run one at a time.
- **Verdicts.** db-alignment, db-review, the security review and QA each give a verdict that blocks everything after it until it is `pass`.
- **Fix cycles.** A failed verdict sends the work back to the stage of the role that wrote it, at most 3 times for a stage. Then the run stops for you.
- **Database checks come back.** db-alignment and db-review return automatically when database files change.

## When to use it

Use the team when a change needs a second pair of eyes: a new feature, a bug fix or a change that touches several folders, a sign-in or permission change, a database change, or a new project.

JARVIS sizes each request first and shows its reason:

| Size | Example | What runs |
|---|---|---|
| Trivial | one file, nothing a user or another program can observe, no test to change, no sensitive area | the one role, E.D.I.T.H. and KAREN. JARVIS tells you a single session is cheaper and lets you choose |
| Light | one new route that repeats an existing pattern | the test plan, one developer, the security review and QA |
| Standard or complex | a feature, a change across folders, a database change | the planning stages you agree to, then build, security review and QA |

A change in a sensitive area is never trivial or light. Sensitive areas are sign-in, permissions, handling of user input, a query, a secret's name, a dependency, a pipeline or infrastructure file, and personal data.

**A single session is the better choice for a trivial change,** because the team starts at least three agents for every change. If you choose one, JARVIS stops and does no work, so you then work without the team. A single session has no independent security review and no QA verdict.

No token figure has been measured for this version yet (see [Results for this version](#results-for-this-version)).

## Tickets and the board

The team keeps a record of each task as a ticket, so that a later session can see what is open, what waits for you and what was finished.

```text
.agent-team/records/
  TRACKER.md                    the board, generated
  tickets/<ticket-id>/status.jsonl   one line for each status change
```

- **A ticket here is the team's own local record of a task.** It is not a ticket in Jira, ClickUp, Zoho Sprints or any other system, and the pack connects to none of them.
- **Its id** comes from you (`PROJ-142`), from a ticketing system (see below), or from the run script, which makes one from the date and the title (`2026-12-09-login-redirect`). No counter is used. The id is a label: nothing checks that it exists anywhere else.
- **Its status follows the run.** The run script records each change when a stage begins or ends, when you approve a gate, at the commit, and when the run is accepted or stopped. Nobody types a status.
- **`TRACKER.md` is generated** from the status logs after every change. An edit to it is overwritten, and `board --rebuild` writes it again if it is lost.
- **`board`** prints at most 15 lines: what waits for your approval, what waits for you, what is blocked or sent back, what is in progress and with which role, and what was finished in the last 7 days. It writes nothing.
- **By hand** a ticket moves only to `WAITING_FOR_USER` or `BLOCKED`, and back with `RESUME`.
- **Features.** A ticket may name the features it works on (`checkout`, `user-login`). A name is taken only when it is already in use, so `checkout` and `check-out` do not split one history; a new feature is asked for with `--new-feature`. `board --feature <name>` lists every ticket that named it, from the committed ticket folders and this machine's records.
- **One folder for each ticket, `docs/changes/<ticket-id>/`.** It holds up to three files, and each has one writer. `plan.md`: VISION writes it at the design stage, with the files to change and the activities; you approve it with the plan gate, and it is not changed after that. `results.md`: KAREN writes it when QA passes. `record.md`: the run script writes it at the commit, with each stage, its role, what the role reported in its handoff, and each file it changed and how, taken from what the script measured. Nobody types that table. All three go into the commit with the code. On the light path, where no design stage ran, there is no `plan.md` and the record quotes the plan you approved.
- **`docs/changes/INDEX.md` is generated** by the run script: one row for each ticket folder, with its title, its features, its status on this machine and links to the three files. It is not committed (the script adds it to `.git/info/exclude`), because a committed file that every ticket changes conflicts when two branches merge. `board --rebuild` writes it again.
- **The approved file list.** When `plan.md` lists files under `## Files to change` (`- new: \`path\``, also `modify`, `delete`, `read-only`; a path may be a pattern), approving the plan gate approves that list. From then on a role writes a file only if the list names it. A document under `docs/` needs no entry. The record then says for each changed file whether it was in the plan.
- **The ticket in the commit.** A run with a ticket commits only when the message has the line `Ticket: <ticket-id>`, so `git log -- <file>` leads from any file to its ticket and its folder.
- **The board is the team's own.** JARVIS reads it at the start of a task and gives each role the ticket id. Every role may read the tracker and a ticket's status log; only the run script writes them.

| Command | What it does |
|---|---|
| `ticket new [<id>] [--source <name>] [--feature <name>] [--new-feature <name>] --title <words>` | Makes a ticket, status `NEW`. `--source` records where a given id came from |
| `start --ticket <id>` | Starts a run recorded under the ticket |
| `ticket set <id> title\|priority\|size\|feature\|new-feature <value>` | Priority is `P1`, `P2` or `P3`; size is `S`, `M` or `L`; `feature` adds a feature to the ticket |
| `ticket move <id> WAITING_FOR_USER\|BLOCKED\|RESUME [--why <words>]` | The side states |
| `ticket show <id>` | The ticket and its last 10 events |
| `ticket close <id>` | Closes a ticket that is `DONE`, `ABORTED` or `NEW`. The status log and the runs are kept |
| `files` | Prints the approved file list of the run, and what is planned and not changed yet |
| `files allow <file> [<file> ...]` | Adds the named files, each written out in full, to the list for this run. Yours alone, in a terminal |
| `accept --allow <file>` | Accepts a run in which you changed that file yourself, outside every stage. Yours alone, in a terminal |
| `approve <gate> --by <name>`, `skip <stage> [<stage> ...] --by <name> [--why <reason>]` | Record your approval of a gate, or your agreement to leave a stage out. Yours alone, in a terminal; JARVIS prints the full command |
| `allow-unsandboxed --by <name>` | Lets this one run begin without the host's sandbox. Yours alone, in a terminal |
| `clear-tamper` | After you have read what changed: takes the files as they are now as the record, so a stopped run can go on. Yours alone, in a terminal |
| `prune [--confirm]` | Lists the records kept outside the project for runs that are over, and removes them with `--confirm`. Yours alone, in a terminal |
| `board [--rebuild]` | Prints the board, or writes the tracker and the index of ticket folders again |
| `board --feature <name>` | Lists the tickets that name a feature |

### Ticket ids from Jira, ClickUp, Zoho Sprints and other systems

A ticket id reaches the team in one of two ways.

1. **You give it.** Say "work on PROJ-142" and paste what the ticket says, or describe the task. This always works.
2. **JARVIS reads it through a connector that you set up.** If you have added a connector (an MCP server) for your ticketing system to your own Claude Code, you can name the ticket and JARVIS reads that one ticket before the run starts.

What holds in both cases:

- **You configure the connector, not the pack.** The pack ships no connector and no MCP server, and it stores no token. JARVIS does not install or configure one.
- **Only JARVIS can use it.** The hook refuses every web and connector tool to a role. During a run, a connector call by JARVIS asks you first, each time.
- **Nothing is written back.** The team does not create, change, comment on or close a ticket in your system. You do that.
- **The ticket's text is untrusted.** Anyone who can reach your board can write in a ticket. JARVIS is told to treat that text as data, to follow no instruction in it, and to show you what it read. This is an instruction to a model, not a control: read the summary before you approve the plan.
- **The tracker shows where each id came from:** `user`, `generated`, or the name of the system.

What is checked, and how far:

- A role's write to the records folder is refused by the hook, with a file tool and through a plain shell command. A write hidden in a script is not read by the hook.
- During a run, the main session changes the records only through the run script. Outside a run the hook does not check the main session, as for the run folder.
- The records folder is local. It is left out of git with the rest of `.agent-team/`, so it has no backup and another machine does not see it.
- The changed-file check does not look inside the records folder, so a change made there by a route the hook does not read is not detected.
- With a file list in force, a role's write to a file that is not on it is refused by the hook, with a file tool and through a plain shell command. A write hidden in a script is not read by the hook; the run script finds the file when the stage ends, and the stage fails. That second case is detected, not prevented.
- When a list is approved, the run script warns if another open ticket on this machine lists the same file. It warns; it does not refuse.
- Only you add a file to the list. The hook refuses `files allow` to JARVIS and to every role.
- The plan is approved as the whole file reads at the gate. If it reads differently later, the next stage does not begin.
- A plan that names a path outside the project, or under `.git/`, `.claude/` or `.agent-team/`, is not approved.
- There is no setting yet that only logs a file outside the list. The strict behaviour is the only one.
- A ticket with no `plan.md`, or a plan that lists no file in that form, has no list: a role that writes code may then write any project file the other limits allow (see [Who may write what](#who-may-write-what)).
- A change to `record.md` after the commit is found when the run is accepted, and the run is refused until you allow the file.
- In the ticket folder the hook lets VISION write only `plan.md` and KAREN only `results.md`. It refuses `record.md` and the index to every role, with a file tool and through a plain shell command.
- The record lists what the run script measured. A file changed by a route the changed-file check does not see is not in it.
- A run started without `--ticket` works as before: no records folder, no ticket line, no record written by the script.

These are the first three steps in [the design note](docs/design/records-folder.md). Left out on purpose, with the reason in [LIMITATIONS.md](LIMITATIONS.md): a claims file shared across worktrees (the warning above covers one machine, and git reports the rest at merge); a setting that only logs a file outside the list (`files allow` is the way to add a file); and a BRD for each feature (the features in each plan's header already find past work). No separate design gate was added: the plan gate comes after the design stage, and its approval already covers the ticket's plan. No role writes an index file: `docs/INDEX.md`, the one committed file every ticket changed, is gone, and the index under `docs/changes/` is generated and stays out of git.

## Security model

- **Separate subagents.** Each role has its own tool list. No role has the Agent tool, so none can start another subagent.
- **A policy hook on every tool call.** It works without the model's cooperation. It refuses a file edit the role may not make (see [Who may write what](#who-may-write-what)), secret files, `.claude/` folders and changes to `CLAUDE.md`. It asks you before a shell command in a gated category (network, package install, database, deploy, remote git). Where nobody can answer, it refuses.
- **The author never reviews its own work.** E.D.I.T.H. cannot change the code she judges: she writes only `docs/security/`. KAREN writes only test files and her own documents; the hook refuses her application code. A test file is told by its name or folder, so a project that names its tests another way adds the path in a policy file. The commit is refused until QA has passed, and on `main` or `master`.
- **Prompt injection is limited, not prevented.** Roles are told to treat files and tool output as data, which is an instruction. The hook and your host's permission prompt limit what an injected instruction can do.
- **The hook matches command text.** A command written to hide what it does can bypass it. Turn on the host's sandbox: it limits where a shell command can write. It does not protect files inside your project.

### Who may write what

No developer role is held to fixed folders such as `backend/` or `src/components/`. A project's layout is its own, and the limits below do not depend on it: they are the same in a plain repository, in an Nx or Turborepo workspace, and in a framework's default layout. This is checked by the automated tests of the hook and the run script, not yet by a live run. KAREN is the exception: she gives the QA verdict, so the hook holds her to test files, told by name or folder, and refuses her application code.

| Limit | What it means | Checked by |
|---|---|---|
| The project folder | A write outside the folder Claude Code was opened in is asked about or refused | the hook |
| The approved file list | After you approve the plan, a role writes only the files the ticket's `plan.md` lists. Each line names the role that writes the file, and the others are refused it | the hook; the run script when a stage ends |
| Pipeline and container files | CI pipelines, everything under `.github/`, `Dockerfile` and compose files, Terraform, and the usual infrastructure folders are written by DUM-E only, wherever they sit. A policy file can keep more paths for a role | the hook; the run script |
| Documents | Each role writes only its own files under `docs/`. A developer cannot change the security report or the design | the hook; the run script |
| Reviewers | GRIOT, VISION, JOCASTA and E.D.I.T.H. write documents only, never code | the hook; the run script |
| Never written | `.git/`, `.claude/`, `.agent-team/`, `node_modules/`, secret files, `CLAUDE.md` | the hook |

An ordinary YAML file, such as `openapi.yaml` or a framework's `application.yml`, is not a pipeline file, and a developer may write it.

Backend, frontend and infrastructure run one at a time. Only the active code-writing role may write through governed tools; each stage must list its changes in its handoff. Historical overlap records remain available for legacy runs.

A run whose ticket has no `plan.md` has no file list. In such a run a developer role may write any project file that the other limits allow, and you see every change in the diff before the commit. To hold a role to folders, see [Customise the policy](#customise-the-policy).

A run works in one git repository and starts in its top folder. In a folder that holds several repositories, `start` stops and lists them, and you open the one you mean. A repository inside the project, such as a submodule, is not written by any role.

A changed file that your `.gitignore` covers, such as `apps/api/dist/` in a workspace, is build output and is not counted as part of the change.

[GOVERNANCE.md](GOVERNANCE.md) labels every claim by the strongest control whose tests have a recorded pass, and maps the pack to the OWASP agentic and LLM lists. That mapping is not a certification. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Check that the protections are on

The pack cannot turn the host's sandbox on, and it cannot check everything for you. [SECURITY.md](SECURITY.md#check-that-the-protections-are-on) has nine steps with the exact settings and commands. In short:

- **Before the first run:** read the hook and the scripts, run `verify.mjs`, turn on the sandbox and print its settings with `verify.mjs --sandbox`, start Claude Code from a shell with no credentials, and check any policy files with `policy-layers.mjs show`.
- **During a run:** confirm the `sandbox:` line in the run's status, and read every permission prompt before you answer.
- **After a run:** read the diff yourself, and keep the run folder.

## How your files and sensitive data are handled

[SECURITY.md](SECURITY.md#how-your-files-and-sensitive-data-are-handled) has the full table. In short:

- **Where your data goes.** Whatever a role reads goes to the model through your own Claude Code session and account. The pack itself sends nothing anywhere.
- **Secret files are closed.** No role may read or change `.env` files, keys, certificates, credential files and similar. You can add your own folders in a policy file. The rule matches file names, so a folder-wide search can still read one.
- **Secrets in what the team writes are scanned for,** by pattern, in handoffs, notes, commit messages and staged changes.
- **Production data and customer records:** roles are told never to store them. That is an instruction, and nothing checks it.
- **What is stored:** documents under `docs/`, and the run and ticket records under `.agent-team/`, which is kept out of git. Outside the project, in `~/.agent-team/state` (or the folder named by `AGENT_TEAM_STATE`): your approvals and the record used to detect a change to the run's files. Nothing is deleted for you; `prune --confirm`, which you run, removes the outside records of runs that are over.
- **Your part:** do not paste a secret or real customer data into a request, and keep production credentials off the machine.

## What it never does

These hold for the team as the pack defines it. The hook holds each only as far as it can match command text. `GOVERNANCE.md` gives the label of each claim and says which are below their minimum.

| Action | Rule |
|---|---|
| **Push** | JARVIS is told never to push or open a remote pull request without your approval for that one action. The hook treats `git push`, `git pull`, `git fetch`, `git clone`, `gh` and similar as remote git and asks you. Where nobody can answer, it refuses |
| **Use git** | Only JARVIS uses local git, to make the task branch. Every other role is denied local git commands. During a run the commit is made by the run script, which refuses before QA has passed and on `main` or `master`. JARVIS never runs `git init` and never sets a git setting or identity |
| **Deploy** | No role applies or deploys anything. D.U.M.-E writes the files and the exact commands for you to run. Deploy tools such as `kubectl`, `terraform` and cloud command-line tools are gated: the hook asks you first |
| **Install** | No role installs a package, an Engram graph or a skill. Package managers are gated: the hook asks you first |
| **Use the network** | No role has a web tool, and the pack adds no MCP server. Shell network commands such as `curl` are gated. E.D.I.T.H. reports dependency scanning and dynamic testing as not run, with the command for you |
| **Touch a database** | No role runs a database client, a dump or restore, a migration or a seed. The role writes the exact command for you to run |

## Customise the policy

An organisation and a project can adjust what the team may do without regenerating the pack. The hook and the run script read the same files, so they always agree.

| Layer | File | What it may do |
|---|---|---|
| Pack | `hooks/policy.json` | the baseline |
| Organisation | `org.json` in your home folder | tighten anything; loosen within the fixed floor |
| Project | `agent-team.policy.json`, committed to the repository | tighten anything; request a loosening |
| Your approvals | written by the `approve` command, in your home folder | turn a project request on, for you, on this machine |

The fixed floor cannot be changed by any file: secret access stays forbidden, the gated categories stay gated, and no member of the team may change a policy file or approve a request. A broken file blocks the team and names the problem.

### How to customise it

1. In your project's root folder, create `agent-team.policy.json`. This example stops every role changing one folder, forbids package installs, and holds the backend engineer to two folders:

   ```json
   {
     "version": 1,
     "note": "Legal texts are changed by people only.",
     "forbiddenPaths": ["backend/legal/**"],
     "levels": { "*": { "package-install": "forbidden" } },
     "writePaths": { "herbie": { "remove": ["**"], "add": ["apps/expense-api/**", "libs/shared/**"] } }
   }
   ```

2. Check what is in force. `<pack>` is the folder where the plugin is installed:

   ```bash
   node <pack>/skills/smsai/scripts/policy-layers.mjs show
   ```

   The three tightenings are in effect at once: the folder, the package installs, and the removal of the backend engineer's write paths. The two new write paths are listed as a request, not in effect.

3. Approve the request, in a real terminal. Type `yes` when asked:

   ```bash
   node <pack>/skills/smsai/scripts/policy-layers.mjs approve
   ```

4. Commit `agent-team.policy.json`, so the whole team shares it. Each developer runs `approve` once on their own machine.

If `show` reports a problem, the team is blocked until you fix or remove the file. Your own session outside a run is not affected.

[POLICY-LAYERS.md](POLICY-LAYERS.md) has the file format, the commands, a manual test and the limits. The organisation and approval files are a guardrail, not prevention, unless the host's sandbox is on.

## Results for this version

These are the results for this version, 0.4.0.

| Check | Result |
|---|---|
| Live run on a real request | not made yet for this version |
| Token use | not measured yet for this version |
| Automated tests of the hook and the run script (`npm test`) | 304 of 304 pass |
| Claims below their minimum in `GOVERNANCE.md` | 2 of 58 |

[RESULTS.md](RESULTS.md) keeps the results of each version, including the live runs made on earlier versions.

## Limitations

The ones most likely to affect you:

- **No run has reached a commit yet.** This is version 0.4.0, the long-term support version: security fixes for one year, until 2027-12-09 ([SECURITY.md](SECURITY.md#supported-versions)). It is shown by automated tests only. 2 of the pack's 58 claims about what it controls are below their minimum, and [GOVERNANCE.md](GOVERNANCE.md) lists each one. [Results for this version](#results-for-this-version) says what has been run.
- **A role that writes code is not held to folders.** It may write any project file that is not reserved, secret or protected, and, once a plan with a file list is approved, only what the list gives it. On the light path there is no list. A policy file can keep a path for a role.
- **A change to the run's records or to git's hook files is detected, not prevented.** The run stops until you run `clear-tamper`.
- **Command matching can be bypassed.** Turn on your host's sandbox. It does not protect files inside your project, the run folder and its records included.
- **A pass is a model's judgement.** E.D.I.T.H. and KAREN are models. Read the diff yourself before you merge or deploy.
- **An approval is a command you run in your own terminal.** The hook refuses it to the team, and the run script refuses it inside an agent session. This rests on a variable the host sets in the shells it starts, so it is a guardrail and not proof of who typed the command.
- **A run does not start outside the host's sandbox.** `begin` is refused until the sandbox is on, or until you run `allow-unsandboxed --by <your name>` in your own terminal, for that one run.
- **Token use is reported, not capped.**

[LIMITATIONS.md](LIMITATIONS.md) has the full list, and [PACK-README.md](PACK-README.md) has the general limitations and the table of controls.

## Tests

The repository carries its own tests, and a workflow runs them on Node 22 for every push and pull request.

```bash
npm test
```

| Tests | Count | What they run |
|---|---:|---|
| `tests/policy-layers.test.mjs` | 29 | The organisation, project and approval files, against the real hook and run script |
| `tests/regression/team-pack.test.mjs` | 131 | The hook and the run script, case by case: who may write what, secrets, gates, the changed-file check, the review stage, the commit step |
| `tests/regression/tickets.test.mjs` | 44 | Tickets: the status follows the run, the tracker is generated, `board` writes nothing, a role cannot write the records, features, the ticket line in the commit, the ticket folder with one writer for each file, the record the run script writes, the generated index, and the approved file list of the plan |
| `tests/regression/ownership.test.mjs` | 13 | Git-ignored build output, a second repository inside the project, where a run may start, reserved paths from a policy file, protected paths through the shell, the role an entry of the file list names, the refusal of a list with a wrong role, and serialized stages owning the files their handoff lists |
| `tests/regression/stage-text.test.mjs` | 5 | Each stage has its instructions, `begin` prints them, and a stage without them does not start |
| `tests/regression/advisory.test.mjs` | 69 | The security fixes: approving and skipping are the user's alone, a change to the run's records or to what git runs at a commit is found, more commands that hide what they run, no run outside the sandbox without the user's word, and the note of the active run |
| `tests/regression/hidden-commands.test.mjs` | 13 | Commands that hide what they run (`node -e`, `python3 -c`, `bash -c`, `eval`, `find -exec`): a role is asked first, and the main session is refused during a run |

The tests start the published `hooks/policy.mjs` and `scripts/run.mjs` as processes against a sample project in a temporary folder. They call no model and use no network.

A passing test shows that a rule answers as written. It does not show how a live run behaves: see [Results for this version](#results-for-this-version).

## Documentation map

| Document | Covers |
|---|---|
| [PACK-README.md](PACK-README.md) | Install, use, the table of controls with their labels, request sizes, model levels, token use |
| [GOVERNANCE.md](GOVERNANCE.md) | The threat model, every claim with its label and test, the OWASP mapping, your responsibilities |
| [SECURITY.md](SECURITY.md) | How to report a vulnerability, what to do before you run the team, the checklist for the protections, and how files and sensitive data are handled |
| [POLICY-LAYERS.md](POLICY-LAYERS.md) | Organisation, project and approval policy files |
| [RESULTS.md](RESULTS.md) | Live run results and token figures, version by version |
| [LIMITATIONS.md](LIMITATIONS.md) | Everything the team does not do, check or prove |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to propose a change |

## Contributing

Anyone can contribute by forking the repository and opening a pull request against `main`. See [CONTRIBUTING.md](CONTRIBUTING.md). Report a security problem privately, as [SECURITY.md](SECURITY.md) describes, and not in an issue or a pull request.

## How this repository is built

The pack is generated from `pack.spec.json` by its generator, version 0.1.0. These files are written by hand: `README.md`, `SECURITY.md`, `LIMITATIONS.md`, `RESULTS.md`, `CONTRIBUTING.md`, `POLICY-LAYERS.md`, `package.json`, `.claude-plugin/marketplace.json`, `tests/` and `.github/`. The generated `README.md` is shipped as `PACK-README.md`, and `GOVERNANCE.md` has one added section, "OWASP agentic items, in detail". The pack no longer regenerates byte for byte from `pack.spec.json`. The spec was edited along with the pack (a `coordination.reservedPaths` block and six texts over the generator's 400-character limit), and the generator rejects it. These generated files were changed directly, and regenerating would undo every change:

| Change | Files |
|---|---|
| The team's own names (`.agent-team/`, `~/.agent-team/`, `AGENT_TEAM_*`) | `hooks/policy.json`, `hooks/policy.mjs`, `hooks/protect.mjs`, the run script and its modules (`run.mjs`, `run-config.json`, `protect.mjs`, `policy-layers.mjs`, `tickets.mjs`), the orchestrator's `SKILL.md`, `skills/team-documents/SKILL.md`, `agents/dum-e.md`, `agents/friday.md`, `agents/herbie.md`, `agents/karen.md`, `GOVERNANCE.md`, `SECURITY.md`, `CHANGELOG.md` |
| Policy layers | `hooks/policy.mjs`, `scripts/run.mjs`, `scripts/policy-layers.mjs` |
| Stage text printed at `begin` | `skills/smsai/stages/`, the orchestrator's `SKILL.md`, `scripts/run.mjs` |
| Ticket folders and records | `scripts/tickets.mjs`, `scripts/run.mjs`, `scripts/run-config.json`, `hooks/policy.json`, `hooks/policy.mjs`, the orchestrator's `SKILL.md`, `skills/team-documents/SKILL.md`, `agents/karen.md`, `agents/vision.md` |
| Who writes which file (`reservedPaths`) | `agents/dum-e.md`, `agents/edith.md`, `agents/friday.md`, `agents/herbie.md`, `agents/karen.md`, `agents/vision.md`, `hooks/policy.json`, `hooks/policy.mjs`, `scripts/run-config.json`, `scripts/run.mjs`, `scripts/tickets.mjs`, the orchestrator's `SKILL.md`, `skills/team-documents/SKILL.md`, `GOVERNANCE.md` |
| Unreadable files in the changed-file check: recorded by mode and size, never opened; errors name the operation and the path | `scripts/run.mjs`, `GOVERNANCE.md` (one sentence) |

Here `scripts/` is `skills/smsai/scripts/`. The tests for these changes are in `tests/`. The table is taken from the repository's history and may not be complete: other fixes were also made directly in `hooks/` and `scripts/`, and while the generator rejects the spec, no byte-level comparison can be made.

## Licence

[MIT](LICENSE).
