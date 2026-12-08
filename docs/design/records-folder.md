# Design note: a records folder with a tracker, state, templates and tickets

Status: approved by the owner on 2026-12-09. Steps 1 and 2 are built: the tickets, their status, the tracker and the board; features, Part B of the ticket's LLD and the ticket line in the commit. Step 3 is built except for the logging setting: the file list of Part A is approved with the plan gate and a role then writes only what is on it. Step 4 is built as a warning, not as a claims file.

## The problem

This section describes the team before this work. Step 1 has since given it a board and a status for each ticket, kept by the run script and readable by every role.

Before step 1 the team kept no board and no status of work in progress. Its documents are written per ticket, so no single document says how a feature works now. A later task finds earlier work only through a flat list of finished tickets. The record of which files a ticket changed is spread over handoffs and receipts in a run folder that is local and named by a run id.

## The design in one line

Give every project one records folder, laid out the same way everywhere, that holds the tracker, the state the scripts use, the templates, and one folder for each open ticket. Keep the documents that people read in the project's `docs/`: one BRD for each feature, and one LLD for each ticket, which names its features in a header. Each LLD has two parts: Part A is the plan, Part B is the log of what was changed.

## Four rules behind the design

1. **A record that can be worked out is generated, not maintained.** The tracker is built from each ticket's status log. It cannot disagree with the runs, and it can be deleted and built again.
2. **A ticket writes only files that no other ticket writes.** So a pull request does not conflict on these documents.
3. **Git is the proof; the documents are the summary.** Every commit the team prepares carries the ticket id, so the history of a ticket or a file comes from `git log`.
4. **A plan is checked, not trusted.** What was done is measured by the run script and set beside what was planned.

## Layout

```
.agent-team/
  records/
    TRACKER.md                 the board. Generated; never edited
    state/
      active-ticket.json       the approved file lists of the active tickets
      claims.json              which open ticket holds which file, across worktrees
    templates/                 copied from the pack at the first run, never edited by a role
      plan.md  decisions.md  tasks.md
      feature-brd.md  feature-overview.md  ticket-lld.md
    tickets/
      <ticket-id>/             while the ticket is open
        plan.md  decisions.md  tasks.md  approved-files.json
        status.jsonl           one line for each status change, written by the run script
    metrics/                   usage figures, written by the run script
  runs/                        as today: handoffs, receipts, snapshots and the audit log of each run

docs/
  brd/<feature>.md             one BRD for each feature
  lld/<ticket-id>.md           one LLD for each ticket: a header, Part A the plan, Part B the change log
  lld/features/<feature>.md    the feature's current design, changed only when the design changes
```

There is no index file in `docs/`. `board --feature <feature>` reads the headers of the ticket LLDs and lists every ticket that touched the feature, with titles and dates.

## Who writes what

| File | Written by | How |
|---|---|---|
| `status.jsonl`, `state/*`, `metrics/*` | The run script only | New commands: `ticket new`, `ticket move`, `ticket set`, `ticket close` |
| `TRACKER.md` | The run script only | Built again from every `status.jsonl` after each status change |
| `plan.md`, `decisions.md` | JARVIS | With the Write tool, as today, in the ticket folder |
| `tasks.md`, `approved-files.json` | VISION | At the end of the design stage |
| Feature BRD | GRIOT | One file for each feature; a later ticket updates it |
| Ticket LLD, Part A | VISION | At the design stage. Fixed once the user approves the design |
| Ticket LLD, Part B | The run script fills the file table from git; the role that did the work adds the reason for each entry | At each stage end, and before the commit, so that the log goes into the same commit as the code |
| Feature design, `docs/lld/features/<feature>.md` | VISION | Only when the ticket changes the feature's design |

No role writes the tracker or the state files. The hook refuses it, as it refuses the run folder today.

Every role may read them. The board is the team's own: JARVIS reads it with `board` at the start of a task and gives each role the ticket id and the tracker's path, and a role opens the tracker or a ticket's status log with its Read tool when it needs to know what else is open or what was done before. One writer, many readers: that is what keeps the board true.

## Status flow

A full run: `NEW` → `REQUIREMENTS` → `DESIGN` → `PLAN_REVIEW`* → `PLAN_APPROVED` → `IN_DEV` → `IN_REVIEW` → `IN_QA` → `READY_FOR_USER` → `DONE` → `CLOSED`

- The status while a stage runs comes from the stage: `onboarding` and `requirements` give `REQUIREMENTS`; `design`, the three database design stages and `test-plan` give `DESIGN`; `backend`, `frontend` and `infrastructure` give `IN_DEV`; `db-review` and `security-review` give `IN_REVIEW`; `qa` gives `IN_QA`.
- A star marks a gate that only the user passes. Its name comes from the gate: the gate `plan` gives `PLAN_REVIEW` and then `PLAN_APPROVED`. The design gate of step 3 will give `DESIGN_REVIEW` in the same way.
- Sent back: a failed verdict gives `REVIEW_CHANGES`, and from QA `QA_FAILED`. The loops in the tracker count these.
- `READY_FOR_USER` is set at the commit, `DONE` when the run is accepted, `ABORTED` when it is stopped.
- Side states, set by hand: `WAITING_FOR_USER` and `BLOCKED`, and back with `RESUME`.

The run script already knows every stage, gate and verdict of a run. So it sets the status itself. JARVIS does not type a status. `ticket move` exists for the side states only.

## The tracker

| Ticket | Priority | Title | Size | Status | With | Review loops | QA loops | Updated |

Step 2 adds the Features column. Open risks and questions to the user are not columns yet: nothing in a run counts them today.

Below the table: an activity log, one line for each status change, with the time, the ticket, the two states, who, and the reason.

The whole file is generated. The run script builds it from the `status.jsonl` of every ticket each time a status changes. Nobody edits a row. If the file is lost or damaged, `board --rebuild` writes it again: open tickets from their status logs, finished tickets from the committed LLD files.

`board` prints, in at most 15 lines: what waits for the user's approval, what waits for the user otherwise, what is blocked or sent back, what is in progress and with whom, and what was finished in the last 7 days. It changes nothing, so it cannot remember a "last look".

## The ticket LLD: Part A and Part B

One file for each ticket, at `docs/lld/<ticket-id>.md`. It begins with a header:

```
ticket: PROJ-142
title: Refuse an expired coupon at checkout
features: [checkout, coupons]
```

**Part A, the plan.** Written by VISION at the design stage.

- The files that need to change: each file or pattern, endpoint or table, marked new, modify, delete or read-only, with the role that owns it and the indirect effect on callers.
- The proposed activities: the ordered steps, each with the files it touches and how it will be checked.
- The design decisions and the risks.

The user approves Part A at the design gate. The run script then records a hash of Part A and copies its file list to `approved-files.json` and to `state/active-ticket.json`. A later edit to Part A changes the hash, and the run script reports it at the next stage end. This is detected, not prevented.

**Part B, the change log.** Empty until work starts. One entry for each stage that changed files:

| When | Stage | Role | File | Change | In Part A? | Reason |

The run script writes every column except the reason, from the files it already measures at each stage end. A file in Part A that was never changed is listed at close as "planned, not done". Part B is complete before the commit, so the log goes into the same commit as the code.

### A file that is not in Part A

A role often needs a file that nobody foresaw: a new test, a helper. Two settings decide what happens. The owner chose the strict one as the default.

| Setting | A write outside Part A, inside the role's own folders | Label |
|---|---|---|
| Default (strict) | Refused by the hook. The role stops and reports the file it needs. The user approves a changed Part A, and the run goes on | Refused by the hook |
| `logFileList` | Allowed. Written into Part B with "no" in the sixth column and into `decisions.md` as a deviation. Every deviation is listed for the user at the next gate, to accept or reject, before anything is committed | Detected, not prevented |

The strict default costs more stopped runs and gives a control in place of a detection. `logFileList` is set in the project's policy file, which no role can write. In both settings the floor is unchanged: nothing under `.git/`, `.claude/`, `.agent-team/` or a secret path, and nothing outside the role's own folders.

The hook reads a write made with a file tool, and a plain shell write whose target is written out in full. A write hidden in a script or behind a variable is not read by the hook; the run script finds that file at the stage end and records it in Part B as a deviation. So for those writes the strict setting also detects and does not prevent.

### Two tickets, one file

`claims.json` records which open ticket holds which file of its Part A. When a second ticket's Part A names a file that another open ticket holds, the run script refuses to activate it and names the other ticket. A claim is dropped when its ticket closes. The file is in the records folder of the main checkout, so every worktree of the project reads the same one. Two machines do not share it.

### The ticket id in the commit

The commit message the team prepares ends with the line `Ticket: <ticket-id>`. The developer still makes the commit. Then:

- `git log --grep "Ticket: PROJ-142"` lists every commit of a ticket.
- `git log -- <file>` lists every ticket that changed a file; each names its LLD.

### Why one LLD for each ticket, in one flat folder

The aim is that a pull request never conflicts on these documents. That holds only when a ticket writes a file that no other ticket writes.

| Layout | What goes wrong |
|---|---|
| One LLD for each feature, each ticket adding to its Part B | Two tickets on one feature both add lines at the end of the same file. Git reports a conflict on the second merge |
| One LLD for each ticket, in a folder named by its feature | No conflict. But a ticket that touches two features must pick one, and renaming a feature moves every file |
| One LLD for each ticket, flat, features named in the header | No conflict. A ticket may name several features, or none |

For the same reason there is no committed index: every ticket would add a row to it.

Two files can still conflict: the feature's BRD and its design file under `docs/lld/features/`. Both are changed only when the requirements or the design of the feature change. Two tickets that both change the design of one feature do conflict there, and that conflict is one a person should resolve.

## Names: features and tickets

**A feature is a short name**, in lower case with hyphens: `checkout`, `user-login`, `invoice-export`. It appears in the header of a ticket LLD, and it is the file name of the feature's BRD and design file.

Short names drift: one ticket writes `checkout`, the next writes `check-out`, and the history splits in two. So `ticket new --feature <name>` accepts only a name that is already known. A new feature needs `--new-feature <name>`, and the run script prints the known names first. The known names are read from the committed documents (the BRD file names and the headers of the ticket LLDs), so every machine sees the same list.

**A ticket id is the id from the user's own tracker when there is one**, for example `PROJ-142`. It reaches the team in one of two ways: the user gives it, or JARVIS reads the ticket before the run through a connector the user set up in their own Claude Code. The pack ships no connector, no role can use one, and nothing is written back to the ticketing system. The ticket record keeps where its id came from. When there is none, the run script makes one from the date and a short title: `2026-12-09-login-redirect`. It does not use a counter. The records folder is local, so two machines would both give out number 7, and the two LLD files would have the same name.

## Light path

A minor fix is tracked under its ticket id, with no BRD and no design stage. JARVIS states the files in `plan.md`, the user approves the plan, and the run script writes a short ticket LLD from it: Part A is that file list, Part B is filled as for any ticket. The ticket still gets a tracker row and a ticket folder.

Its header names the feature it touches, when that feature is already known. That costs one word, and the fix then shows in the feature's history. A fix that belongs to no feature (a build script, a dependency, a typing error in a shared file) has an empty feature list. A minor fix never creates a feature.

## Where this differs from the pattern it follows, and why

1. **The folder is `.agent-team/records/`, not under `.claude/`.** No member of this team may read or write `.claude/`. That rule protects the host's settings and hooks, and it should not be loosened for bookkeeping.
2. **An approval is a command the user runs in a terminal**, not the user's last message read from the session record. A message event does not prove who typed the text.
3. **The run folder is kept at close.** It holds the audit log and the receipts. The ticket folder's working files (`plan.md`, `decisions.md`, `tasks.md`) are removed at close, once Part B is complete.
4. **The tracker is generated, not edited.** See the first rule above.
5. **Two gates, not three.** The user approves the plan, and then the design: Part A of the LLD, with the BRD shown beside it. The BRD has no gate of its own. The design gate is new in this team; the light path has no design stage and so does not have it.

## What is committed

Decided by the owner: the board is for the agents, not for teammates.

- **Committed:** `docs/brd/` and `docs/lld/`. These are what a teammate reads in a pull request.
- **Local, not committed:** `.agent-team/records/` and `.agent-team/runs/`. The tracker, the state, the ticket folders and the metrics stay on the machine that runs the team.

What this costs: the tracker and the open tickets have no backup, and a second machine starts with an empty board. The ticket LLDs are committed, so the history of finished work is not lost. `board --rebuild` lists finished tickets again from the LLD files.

## What changes in the pack

- `scripts/run.mjs`: the `ticket` commands, `board`, the generated tracker, status set at `begin` and `end`, the hash of Part A, the Part B entries, the planned-against-done comparison, the list of deviations at a gate, the design gate, the claims, the `Ticket:` line in the prepared commit message.
- `hooks/policy.mjs`: no role writes `records/TRACKER.md`, `records/state/` or `records/metrics/`; a role's writes are narrowed to the approved list, unless `logFileList` is set.
- `agents/griot.md`, `agents/vision.md`, the orchestrator's `SKILL.md` and `skills/team-documents/SKILL.md`: the BRD by feature, the ticket LLD with its two parts, the file list.
- New files: the six templates.

## What it overlaps with

- **Policy layers** already let a project add write paths. The approved file list narrows a role's paths for one ticket. Both must go through one function, so that one cannot widen what the other narrowed. The floor stays: nothing under `.git/`, `.claude/`, `.agent-team/` or a secret path.
- **Projects that used earlier versions** have documents named by ticket. They stay as an archive. The new layout starts with the next ticket.

## Tests that would show it

- A stage begin and end adds a line to the ticket's `status.jsonl`, and the generated tracker shows the new status.
- Deleting `TRACKER.md` and running `board --rebuild` gives the same table.
- A role's write to `TRACKER.md`, `status.jsonl` or `state/` is refused.
- Default setting: a role's write to a file in its folders that is not in Part A is refused; a write to a file in Part A passes.
- `logFileList` set: the same write passes, appears in Part B with "no", appears in `decisions.md`, and is listed at the next gate.
- A write the hook cannot read (through a script) to a file outside Part A is recorded as a deviation at the stage end, in both settings.
- Two tickets whose Part A name the same file: the second is refused at activation and told which ticket holds it. After the first closes, it passes.
- A full run stops at the design gate until the user approves; a light-path run has no design gate.
- In both settings a write outside the role's folders is refused as today.
- An edit to Part A after the design gate is reported at the next stage end.
- Two branches from one commit, each with a ticket on the same feature, merge with no conflict under `docs/lld/`.
- A ticket with two features is listed by `board --feature` for each of them.
- `ticket new --feature` with an unknown name is refused; with `--new-feature` it passes.
- Two tickets made on the same day with different titles get different ids, with no shared counter.
- A minor fix with no feature writes an LLD with an empty feature list, and makes no feature known.
- The prepared commit message ends with `Ticket: <ticket-id>`.
- `close` refuses when Part B does not match the files the commit changes.
- `board` changes no file.

## Order of work, one pull request each

1. **Built.** The folder, the per-ticket status log, the generated tracker and the `ticket` and `board` commands. Status follows the run. No role file changes. `plan.md` and `decisions.md` stay in the run folder, where the hook already lets JARVIS write them; the templates and the ticket's working files come with step 2.
2. **Built, in part.** Features with the name guard, the ticket LLD's header, Part B written by the run script at the commit, and the `Ticket:` line in the commit message. Built differently from this note: Part B is written once, at the commit, not at each stage end, because a file the script changes during a run would fail the run's own changed-file check; and it has no "In Part A?" column until step 3 can read Part A. Not built: the BRD by feature and the feature design file. The team's existing documents keep their names (`<ticket-id>-<short-name>.md`), and KAREN's change record is unchanged. The index file `docs/INDEX.md` is no longer written: it was the one file every ticket changed.
3. **Built, in part.** The Part A check: the list is approved with the gate, writes outside it are refused by the hook, a hidden write fails the stage at its end, a changed Part A stops the next stage, and `files allow` is the user's alone. Built differently from this note: no separate design gate was added, because the plan gate already comes after the design stage and its approval covers the LLD; a second stop a few minutes later would add a wait and no check. Not built: `logFileList`. It belongs in the project's policy file, and that file's rules for what a project may loosen have to be worked through first.
4. **Built as a warning.** When a file list is approved, the run script names any other open ticket on this machine that lists the same file. No claims file and no refusal: the records folder is local to one checkout, so a claims file could not be seen from another worktree, and git reports the conflict at merge.

Step 1 alone gives the board and the status history. Step 3 is the one that adds a gate and changes a control, and it needs the closest review.

## Open question for the owner

Priority (P1, P2, P3): the note assumes JARVIS suggests it in the plan and the user confirms it at the plan gate. Say so if it should work another way.
