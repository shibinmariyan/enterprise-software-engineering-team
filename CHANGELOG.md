# Changelog

## 0.4.0-pre.2

- Version number: this release was first numbered 0.4.1-pre.1 on `main`. No tag of that number was made. It is renumbered 0.4.0-pre.2, because the next stable version is 0.4.0.
- New: tickets and a board. `ticket new` makes a ticket, and `start --ticket <id>` records a run under it. The run script sets the ticket's status when a stage begins or ends, at an approval, at the commit, and when the run is accepted or stopped. Each change is one line in `.agent-team/records/tickets/<id>/status.jsonl`.
- New: `.agent-team/records/TRACKER.md` is generated from the status logs after every change. `board` prints the state of all tickets in at most 15 lines and writes nothing; `board --rebuild` writes the tracker again.
- New: by hand a ticket moves only to `WAITING_FOR_USER` or `BLOCKED`, and back with `RESUME`. `ticket close` closes a ticket that is `DONE`, `ABORTED` or `NEW`.
- A ticket id is the user's own, or the date and the title. No counter is used, because the records folder is local.
- A ticket is the team's local record, not a ticket in Jira, ClickUp, Zoho Sprints or another system. Its id has two sources: the user gives it, or JARVIS reads it before the run through a connector the user set up. The pack ships no connector, and nothing is written back. `ticket new --source <name>` records where the id came from, and the tracker shows it.
- The changed-file check leaves out `.agent-team/records/`, as it leaves out the run folder. A change there by a route the hook does not read is not detected.
- A run started without `--ticket` is unchanged.
- One sentence was added to the first step in `SKILL.md`, so that the orchestrator makes the ticket and reads the board. No role file changed.
- This change was made directly in the pack. Regenerating the pack removes it.
- Every role may read the tracker and a ticket's status log, and JARVIS gives each role the ticket id. Only the run script writes them.
- New: a ticket may name features. A feature name is taken only when it is already in use; a new one is asked for with `--new-feature`. `board --feature <name>` lists the tickets that named it.
- New: at the commit the run script writes Part B of the ticket's LLD, `docs/lld/<ticket-id>.md`, from what each stage was measured to change, and commits it with the code. On the light path it makes the file and keeps the approved plan in Part A. A change to that file after the commit is found at `accept`.
- New: a run with a ticket commits only when the message has the line `Ticket: <ticket-id>`.
- `skills/team-documents`: rule 8 no longer says the project keeps no status of work, and a new rule 9 gives the LLD its three header lines and its Part A. `SKILL.md`: features at `ticket new`, and the ticket line in the commit message.
- Not changed: `docs/INDEX.md` and the change record KAREN writes. Two branches that both add an index row can still conflict.
- 29 new tests in `tests/regression/tickets.test.mjs`.
- JARVIS loads less at its start. The text of each stage that applies after `begin` (which role to start, with which model, what it reads and writes, how the stage ends, the verdict rule) moved, word for word, from `SKILL.md` to `stages/<stage>.md`. `begin` prints that text when the stage starts, and so does `end --begin`. `SKILL.md` keeps every rule, the sizing, how to leave a stage out, the group order and each `begin` command. It is 31,727 characters; it was 45,395.
- `begin` refuses, and records nothing, when a stage's text is missing or empty.
- No rule was shortened or removed. What this saves in tokens is not measured yet: it needs a live run.
- This change was made directly in the pack. Regenerating the pack removes it.
- Renamed: the run folder in a project is now `.agent-team/` (it had the earlier folder name), and the home folder is now `~/.agent-team/` (organisation policy and per-developer approvals). The environment variables that began with the earlier name now begin with `AGENT_TEAM_` (the only one the pack reads is `AGENT_TEAM_RECORDS`), and the sandbox check file is now `.git/hooks/agent-team-canary.txt`. The hook protects `.agent-team/` as it protected the earlier folder. A run, or an organisation policy file, made by an earlier version under the earlier folder name is not read: move the files to the new folder, or start the run again.
- Documents, written by hand: the README's quick start now shows a request in an existing project and in a new one, and lists what JARVIS expects in a request. `SECURITY.md` gains a checklist of nine steps for checking that the protections are on, with the sandbox settings and the commands, and a section on how files and sensitive data are handled; the README carries a short summary of each. The README's status warning is removed, and the same facts are under Limitations. The README section "Measured results" is now "Results for this version".
- Token budget: the budget taken from the one run on 0.2.0 is removed from `PACK-README.md` and `pack.spec.json`, because it was not measured on this version. No budget is set until this version has a live run. `RESULTS.md` is new and keeps the results and token figures of each version under its own heading; the README reports this version only. Changed by hand in both files with the same text.
- Generated from `pack.spec.json` with its generator, version 0.1.0, catalog 0.1.0.
- The regeneration changed no file of the team. `GOVERNANCE.md` changed: five claims now have tests behind them. The changes made by hand are listed above.
- From `unproved` to `scripted`: LLM07, LLM10, ASVS, OWASP Top 10 and CWE Top 25. Five tests now show that the security review cannot be left out, that its role is not the author and cannot change the code, that QA and the commit wait for its pass, and that a run or a commit is refused without the reviewer's receipt and the reviewer's own calls.
- What the tests also showed: `end` of the review stage accepts a verdict that no call of the reviewer stands behind. QA may then begin. The commit and `accept` refuse it. This is stated under the claims.
- The published repository gains tests of its own for the hook and the run script, a workflow that runs them, a rewritten README, and `LIMITATIONS.md` and `CONTRIBUTING.md`. These are written by hand and are not generated.
- Tests: `tests/regression/` holds the regression suite for the hook and the run script, 141 cases, run against the published files. `npm test` runs it with the 22 policy layers tests, and a workflow runs `npm test` on Node 22 for every push and pull request. 13 of the cases are new: a command that hides what it runs is asked about for a role and refused for the main session during a run. No test covered that decision before.
- `.github/secret_scanning.yml` leaves one file out of secret scanning: `tests/regression/fixtures/secret-samples.mjs`, which holds made-up samples for the pack's own secret scan.
- Policy layers (see 0.4.0-pre.1) is kept: `hooks/policy.mjs` and `scripts/run.mjs` are the hand-changed files of 0.4.0-pre.1, laid over the generated pack again.
- This work was numbered 0.4.0-pre.2 before release. Nothing was published under that number.
- 5 of the 58 claims are below their minimum. This is still a pre-release.

## 0.4.0-pre.1

- Policy layers: an organisation file, a project file (`agent-team.policy.json`) and per-developer approvals adjust the pack's policy inside a fixed floor. See `POLICY-LAYERS.md`. New: `scripts/policy-layers.mjs` (`show`, `approve`), `run.mjs policy`, `tests/`. Changed: `hooks/policy.mjs`, `scripts/run.mjs`. This was made directly in the pack and is not in the generator.
- The roles are the same as in 0.3.0. The hook and the run script gain what is listed below.
- `GOVERNANCE.md` now splits each item into claims, one for each thing that could happen. A claim's label is that of its strongest control whose tests have a recorded pass, and an item takes the label of its weakest claim. Before, an item took the label of its strongest control, with no test result behind it.
- Most items are labelled lower than in 0.3.0. LLM06 and LLM08 stay `scripted`. No control was removed or weakened: the documents said more than the tests show.
- From `enforced` to `scripted`: ASI02, ASI04, ASI07, LLM02, LLM04.
- From `enforced` to `instruction-only`: ASI01, ASI03, ASI05, ASI10, LLM01, LLM03, OSPS Baseline. Each has a claim that only an instruction covers.
- From `scripted` to `instruction-only`: ASI06, ASI08, ASI09. Each has a claim that only an instruction covers.
- From `enforced` to `unproved`: LLM10 (no test yet shows that the review stage is required).
- From `scripted` to `unproved`: LLM07, ASVS, OWASP Top 10 and CWE Top 25 (no test yet shows that the review stage is required).
- 10 of the 58 claims are below their minimum, which is set from what each event costs if it happens. This and later versions are pre-releases until that number is zero.
- New in `GOVERNANCE.md`: a threat model, a column for an install with the host's sandbox on, and the tests behind each label.
- The sandbox was tested for the first time (Claude Code 2.1.339 on Linux). It stopped a shell command from changing `.git/config` and `.git/hooks/` and from writing outside the project. It did not stop a write inside the project, the run folder included. The documents no longer call the sandbox a full control.
- The run script checks at `start` and at each `begin` whether it is inside the sandbox, and `status` prints the result.
- The hook refuses a shell command that asks to run outside the sandbox: from a role always, from the main session during a run.
- `verify.mjs --sandbox` prints what your settings files say about the sandbox. You run it in a terminal; the hook refuses it to the team during a run.
- New: `run.mjs commit`. During a run the commit is made by the run script and not by J.A.R.V.I.S. It takes no arguments and reads the message from `commit-msg.md` in the run folder, so a message may have several lines and any punctuation. It stages exactly the files the stages of the run changed, deletions included, and nothing else. It refuses before QA has passed, on a protected or wrongly named branch, and when the run's log does not check out.
- New: before it commits, the run script reads the message and the added lines of the staged change for secret patterns. On a match it unstages, refuses, and names the file and line, never the value. It uses the same patterns as the handoff check.
- During a run the hook now refuses `git add` and `git commit` to J.A.R.V.I.S.
- A reason no longer travels on the command line, where the hook refused any punctuation: J.A.R.V.I.S. writes it to `notes/skip.md` or `notes/flag-<stage>.md` in the run folder and the run script reads it once.
- Fixed: a role was refused `ls`, `cat` and `grep` on its own code when a path held a word such as `approvals` or `ACTIVE`, with a false reason. The hook now decides from the paths a command names. A role's command that holds a command substitution (`$(...)` or backticks) is refused, where before the hook asked you.
- Fixed: the secret check missed a database address with a password, an Azure Storage or Service Bus connection string, a Stripe key and a Google API key. It now knows them, in a handoff, a note, a commit message and a staged change. An address whose password is a stand-in (`${VAR}`, `<password>`, `***`, `changeme`) is not taken for a secret. The check is by shape: a secret in a form no pattern knows is not seen.
- Fixed: the run folder showed in `git status`. `start` now adds `.agent-team/` to `.git/info/exclude`, a file of your repository that is not committed. Your `.gitignore` is not touched.
- Fixed: a build cache written during a stage failed the stage. The run script no longer checks `.nx/`, `dist/`, `build/`, `.turbo/` and `.next/` at the top of the project, or any `*.tsbuildinfo` file. A role that writes there through the shell is not noticed, and those files are not committed by the pack.
- New: the hook refuses a role's plain shell write outside its write paths (`sed -i`, `cp`, `mv`, `rm`, `tee`, `touch`, `mkdir`, a redirect), with the same message its file tools get. It reads only a target written out in full. A wildcard, a variable or a script is not read here: the run script's changed-file check finds that change when the stage ends, and does not prevent it.
- Data handling: the 30 days of retention is the author's stated period. Nothing in the pack deletes anything, and the document now says so. "Must never store" is labelled as an instruction.
- The source of the OSPS Baseline is now the page of the version used.
