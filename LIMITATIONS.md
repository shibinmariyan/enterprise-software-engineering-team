# Limitations

This page lists what the team does not do, does not check, or has not been tested for. Read it before you rely on a run. [PACK-README.md](PACK-README.md) has the general limitations and the table of controls, and [GOVERNANCE.md](GOVERNANCE.md) has the label and the test behind every claim.

This is a pre-release, and no run has reached a commit yet. [README.md](README.md#results-for-this-version) says what has been run.

## Setup and environment

- **Check the write paths against your project.** Each role's folders are fixed when the pack is generated (for example `backend/**`, `frontend/**`, `src/components/**`). If your project uses a different layout, a role's work fails its path check. An organisation or project policy file can add a folder to a role that already writes code, and an addition in the project file needs each developer's approval (see [POLICY-LAYERS.md](POLICY-LAYERS.md)); a larger change of layout means regenerating the pack from `pack.spec.json` with your project's folders.
- **Turn on your host's sandbox.** Command matching can be bypassed. With the sandbox on, a shell command from the team could not write outside the project, or change `.git/config` or a file in `.git/hooks/` (recorded on Linux with Claude Code 2.1.339; `GOVERNANCE.md` has the record, and nothing is recorded for macOS yet). The sandbox does not protect files inside your project: a role that runs code can still change them, the run folder and its records included. The pack cannot turn the sandbox on. On Linux, Claude Code runs commands with no sandbox, after a warning, when `bubblewrap` or `socat` is missing; set `sandbox.failIfUnavailable` to stop that. The record was made with `sandbox.allowUnsandboxedCommands: false` and no `excludedCommands`. `run.mjs status` prints whether each stage of a run began inside the sandbox, and `verify.mjs --sandbox`, run by you in a terminal, prints what your settings files say.
- **Local test servers are allowed.** H.E.R.B.I.E., FRIDAY and KAREN may start the project's own application bound to `127.0.0.1` for a test, and must stop it afterwards. Connecting to a database, or to any service the test did not start, needs your approval. This is an instruction: the hook reads command text and cannot fully enforce "127.0.0.1 only". In the Sonnet run KAREN's HTTP tests bound to `127.0.0.1` and closed their servers. Roles are told to check an endpoint through the project's test runner, never from the shell with a command-line client, because the hook asks before such a command.
- **Project facts live in `docs/architecture/project-facts.md`.** VISION writes that file at onboarding and every role reads it first. The team does not write `CLAUDE.md` or `CLAUDE.local.md`.
- **Engram (optional).** The roles can query an [Engram](https://github.com/rhanka/engram) code graph in `.engram/` to read less of the codebase. The pack does not ship, install, build or refresh it; you do, in a terminal, following Engram's own instructions. Before installing Engram, check that the npm package `@sentropic/engram` really comes from that project. [PACK-README.md](PACK-README.md) also describes an optional local documentation folder and skills from framework maintainers.
- **Database commands go through you.** If a member tries one, the hook asks you first, and refuses where nobody can answer. The hook matches command names (`psql`, `mysql`, `prisma migrate`, `alembic`, `manage.py migrate` and similar). It cannot see a test run that connects to a database whose address is in the shell's environment, so run the team in a shell that holds no database credentials, or use a sandbox.
- **Secret files and your Claude files are closed to every member.** Secret files (`.env`, keys, certificates, `secrets.*`, credential files, Terraform variables and state) are refused. `CLAUDE.md` and `CLAUDE.local.md` may be read and never changed. No member reads or writes a `.claude/` folder, in the project or in your home folder. A folder-wide search such as `grep -r` can still read a secret file; only a sandbox stops that.

## Tickets, the board and the file list

- **A ticket here is a local record, not a ticket in your ticketing system.** The pack connects to no ticketing system and writes nothing to one. JARVIS can read a ticket only through a connector you set up yourself, and only before a run starts without asking you.
- **Text from a ticket is untrusted.** Anyone who can write on your board can put instructions in a ticket. JARVIS is told to treat that text as data and to show you what it read. That is an instruction, not a check.
- **The records are local and have no backup.** `.agent-team/records/` is left out of git with the run folder. Another machine starts with an empty board. The ticket LLDs under `docs/lld/` are committed, so finished work can still be found by feature.
- **A ticket id is checked against nothing.** It is a label. Two people who make the same id on two machines get two unrelated records.
- **The file list is only as complete as Part A.** If VISION leaves out a file a developer needs, the developer's write is refused and you must allow the file from a terminal. Expect this in the first runs on a project.
- **The file list is strict, with no softer setting yet.** There is no option that only logs a file outside the list.
- **A hidden write is found late.** The hook reads a file tool call and a plain shell write. A write made by a script the role runs is found only when the stage ends, and the stage then fails. Detected, not prevented.
- **A ticket with no LLD has no file list.** On the light path each role keeps its folders, as before.
- **Part B lists what the run script measured.** A file changed by a route the changed-file check does not see is not in it.
- **The team writes no index file.** A project that used an earlier version keeps its `docs/INDEX.md` as an archive; nobody adds to it.
- **Two tickets that change the same file are warned about, not stopped.** When a file list is approved, the run script names any other open ticket on this machine whose approved list has the same entry. It compares entries as written, so a pattern in one ticket and a file under it in another are not matched, and it does not see a ticket on another machine or in another worktree. Git reports the conflict when the second branch merges.
- **Nothing verifies who approved the file list.** It is approved with the plan gate, and that approval is a command JARVIS can also run. This is the gap already listed for approvals in `GOVERNANCE.md` (ASI03.e); the file list inherits it.
- **A design stage always writes the ticket's LLD.** That is what puts a file list in force. On the light path, where the design stage is left out, there is no list.
- **None of this has been through a live run.** It is shown by the automated tests only.

## How a run behaves

- **Only the `assess` and `build` groups run at the same time.** The rest of planning, the reviews and QA run one after another, because each depends on the one before. KAREN writes the test plan before development, not during it.
- **VISION and JOCASTA do not hold a conversation.** Each round of discussion is one stage reading the other's handoff, and a disagreement costs one fix cycle. At the limit, JARVIS shows you both positions.
- **Nothing forces the planning stages to run.** JARVIS proposes design, db-assessment, db-design and db-alignment, and you agree to any it leaves out. Only db-alignment and db-review are brought back by the run script, when database files change.
- **A file changed outside every stage blocks the run.** The run script hashes the project at each stage end. A file a role changed without listing it, or a file changed between stages, is named and the run is not accepted. If you made the change yourself, run the `accept --allow <file>` command JARVIS shows you, in a terminal; the team cannot run it. If a tool writes a cache or report folder, add it to the pack's ignored-paths list and regenerate. This check detects a change; it does not prevent one, and it has not been run live.
- **Nothing checks when an approval was written.** JARVIS is told that an approval counts only after the thing approved was shown, and that it refuses a request to leave out the security review or QA. Both are instructions. JARVIS records the approval itself, so nothing proves a person gave it.
- **Pull request descriptions are not prepared.** No generator is configured yet. JARVIS says so when asked, and opening a remote pull request is always your action.

## Things that are instructions, not checks

- **Engram use is an instruction.** How much reading the graph saves depends on you keeping it current and on the roles using it. How the hook treats `engram` commands is untested.
- **Source markers are instructions.** The `[Verified]`, `[Inferred]`, `[Assumption]` and `[Unknown]` markers, and the list of things documents must never state, are not checked by any script. KAREN reviews requirements for testability only.
- **The reply limit is measured, not held.** Roles are told to reply to JARVIS in at most 2,000 characters. That limit is an instruction that is measured and flagged, not refused. In the Opus run all five replies were longer, from 2,650 to 3,798 characters; in the Sonnet run all five were within the limit. The run script now records each reply's length and flags one over the limit in `usage.json`; it does not refuse it. A handoff field over its length is refused.

## Measurement

- **Behavioural tests: one case run once, and it did not pass.** The pack ships eight test cases (`pack.spec.json`, `tests`) for the generator's test runner. Only `health-endpoint` has been run, with the result under [Results for this version](README.md#results-for-this-version). The other seven, including the refusal cases, have not been run.
- **The run script reads this project's session records.** To report usage and reply length, it reads this project's own session records under `~/.claude/projects/`, read-only. It reads no other project's records, writes nothing there and sends nothing anywhere. No role may read that folder.
- **Token use is reported, not capped.** Each role writes its handoff to a file and gives JARVIS a short reply. A `usage` command totals tokens for each role, stage and tier from the host's records. Nothing in the pack stops a run on token use; the host caps a run in money only. No token use has been measured for this version, and [RESULTS.md](RESULTS.md) has the figures of earlier versions.
