# Design note: a records folder with a tracker, state, templates and tickets

Status: proposed, for the owner's approval. No code is written. Date: 2026-12-09.

## The problem

The team keeps no board and no status of work in progress. Its documents are written per ticket, so no single document says how a feature works now. A later task finds earlier work only through a flat list of finished tickets. The record of which files a ticket changed is spread over handoffs and receipts in a run folder that is local and named by a run id.

## The proposal in one line

Give every project one records folder, laid out the same way everywhere, that holds the tracker, the state the scripts use, the templates, and one folder for each open ticket. Keep the documents that people read in the project's `docs/`: one BRD for each feature, and one LLD for each ticket, filed under its feature. Each LLD has two parts: Part A is the plan, Part B is the log of what was changed.

## Layout

```
.agent-team/
  records/
    TRACKER.md                 the board: one row for each ticket, and a timed activity log
    state/
      active-ticket.json       the approved file lists of the active tickets
      claims.json              which ticket holds which file, across worktrees
    templates/                 copied from the pack at the first run, never edited by a role
      plan.md  decisions.md  tasks.md
      feature-brd.md  feature-overview.md  ticket-lld.md
    tickets/
      <ticket-id>/             while the ticket is open
        plan.md  decisions.md  tasks.md  approved-files.json
        status.jsonl           one line for each status change, written by the run script
    metrics/                   usage figures and status events, written by the run script
  runs/                        as today: handoffs, receipts, snapshots and the audit log of each run

docs/
  brd/   <feature>.md                        one BRD for each feature
  lld/   <feature>/
           overview.md                            the feature's current design, changed only when the design changes
           <ticket-id>.md                         one LLD for each ticket: Part A the plan, Part B the change log
```

There is no index file in `docs/`. The feature folder is the index: its listing shows every ticket that touched the feature. `board --feature <feature>` prints the same list with titles and dates.

## Who writes what

| File | Written by | How |
|---|---|---|
| `TRACKER.md`, `status.jsonl`, `state/*`, `metrics/*` | The run script only | New commands: `ticket new`, `ticket move`, `ticket set`, `ticket close`, `board` |
| `plan.md`, `decisions.md` | JARVIS | With the Write tool, as today, in the ticket folder |
| `tasks.md`, `approved-files.json` | VISION | At the end of the design stage |
| Feature BRD | GRIOT | One file for each feature; a later ticket updates it |
| Ticket LLD, Part A | VISION | At the design stage. Fixed once the user approves the design |
| Ticket LLD, Part B | The run script fills the file table from git; the role that did the work adds the reason for each entry | At each stage end, and before the commit, so that the log goes into the same commit as the code |
| Feature `overview.md` | VISION | Only when the ticket changes the feature's design |

No role writes the tracker or the state files. The hook refuses it, as it refuses the run folder today.

## Status flow

`NEW` → `PLAN_REVIEW`* → `REQUIREMENTS` → `DESIGN` → `DESIGN_REVIEW`* → `IN_DEV` → `IN_REVIEW` → `IN_QA` → `READY_FOR_USER` → `DONE`

Side states: `REVIEW_CHANGES`, `QA_FAILED`, `WAITING_FOR_USER`, `BLOCKED`. A star marks a gate that only the user passes.

The run script already knows every stage, gate and verdict of a run. So it sets the status itself when a stage begins or ends. JARVIS does not type a status. `ticket move` exists for the side states only, and follows a transition table.

## The tracker row

| Ticket | Priority | Title | Features | Size | Status | With | Open risks | Questions to user | Review loops | QA loops | Updated |

Below the table: an activity log, one line for each status change, with the time, the ticket, the two states, who, and the reason.

`board` prints, in at most 15 lines: what waits for the user's approval, what waits for the user otherwise, what is in progress and with whom, the top open risks, and what was finished since the last look. It changes nothing.

## The ticket LLD: Part A and Part B

One file for each ticket, at `docs/lld/<feature>/<ticket-id>.md`.

**Part A, the plan.** Written by VISION at the design stage.

- The files that need to change: each file, endpoint or table, marked new, modify, delete or read-only, with the role that owns it and the indirect effect on callers.
- The proposed activities: the ordered steps, each with the files it touches and how it will be checked.
- The design decisions and the risks.

The user approves Part A at the design gate. The run script then records a hash of Part A and copies its file list to `approved-files.json` and to `state/active-ticket.json`. A later edit to Part A changes the hash, and the run script reports it at the next stage end. This is detected, not prevented.

**Part B, the change log.** Empty until work starts. One entry for each stage that changed files:

| When | Stage | Role | File | Change | In Part A? | Reason |

The run script writes every column except the reason, from the files it already measures at each stage end. A file that was changed and is not in Part A is written with "no" in the sixth column, and the same line goes into the ticket's `decisions.md` as a deviation. A file in Part A that was never changed is listed at close as "planned, not done".

So the three records of a ticket are:

1. **Planned.** Part A.
2. **Allowed.** The approved list in `state/active-ticket.json`. During the run the hook lets a role write only the files on the list that it owns. Today the limit is a folder; this makes it a file.
3. **Done.** Part B.

`claims.json` records which open ticket holds which file, so two tickets in two worktrees are refused the same file.

### Why one LLD for each ticket, and not one for each feature

The aim is that a pull request never conflicts on these documents. That holds only when a ticket writes a file that no other ticket writes.

| Layout | Two tickets on one feature at the same time |
|---|---|
| One LLD for each feature, each ticket adding to its Part B | Both branches add lines at the end of the same file. Git reports a conflict on the second merge |
| One LLD for each ticket, in the feature's folder | Each branch adds its own file. No conflict |

For the same reason there is no committed index: every ticket would add a row to it.

Two files can still conflict: the feature's BRD and its `overview.md`. Both are changed only when the requirements or the design of the feature change. Two tickets that both change the design of one feature do conflict there, and that conflict is one a person should resolve.

To find past work on a similar task: look in the feature's folder, or run `git log -- <file>` and open the ticket LLD named in the commit.

## Names: features and tickets

**A feature is a short name**, in lower case with hyphens: `checkout`, `user-login`, `invoice-export`. It is the folder name under `docs/lld/` and the file name under `docs/brd/`.

Short names drift: one ticket writes `checkout`, the next writes `check-out`, and the history splits in two. So `ticket new --feature <name>` accepts only a name that already has a folder. A new feature needs `--new-feature <name>`, and the run script prints the existing names first.

**A ticket id is the id from the user's own tracker when there is one**, for example `PROJ-142`. When there is none, the run script makes one from the date and a short title: `2026-12-09-login-redirect`. It does not use a counter. The records folder is local, so two machines would both give out number 7, and the two LLD files would have the same name.

Every ticket LLD is named by its ticket id. The folder it sits in is its feature.

## Light path

A minor fix is tracked under its ticket id, with no BRD and no design stage. JARVIS states the files in `plan.md`, the user approves the plan, and the run script writes a short ticket LLD from it: Part A is that file list, Part B is filled as for any ticket. The ticket still gets a tracker row and a ticket folder.

Where the file goes:

- The fix touches a feature that has a folder: `docs/lld/<feature>/<ticket-id>.md`. Naming the feature costs one word, and the fix then shows in that feature's history.
- It belongs to no feature (a build script, a dependency, a typing error in a shared file): `docs/lld/general/<ticket-id>.md`.

A minor fix never creates a feature.

## Three choices where this differs from the pattern it follows, and why

1. **The folder is `.agent-team/records/`, not under `.claude/`.** No member of this team may read or write `.claude/`. That rule protects the host's settings and hooks, and it should not be loosened for bookkeeping.
2. **An approval is a command the user runs in a terminal**, not the user's last message read from the session record. A message event does not prove who typed the text.
3. **The run folder is kept at close.** It holds the audit log and the receipts. The ticket folder's working files (`plan.md`, `decisions.md`, `tasks.md`) are removed at close, once Part B is complete.

## What is committed

Decided by the owner: the board is for the agents, not for teammates.

- **Committed:** `docs/brd/` and `docs/lld/`. These are what a teammate reads in a pull request.
- **Local, not committed:** `.agent-team/records/` and `.agent-team/runs/`. The tracker, the state, the ticket folders and the metrics stay on the machine that runs the team.

What this costs: the tracker and the open tickets have no backup, and a second machine starts with an empty board. The ticket LLDs are committed, so the history of finished work is not lost. `board --rebuild` can list finished tickets again from the LLD files.

## What changes in the pack

- `scripts/run.mjs`: the `ticket` commands, `board`, `recount`, status set at `begin` and `end`, the hash of Part A, the Part B entries, the planned-against-done comparison.
- `hooks/policy.mjs`: no role writes `records/TRACKER.md`, `records/state/` or `records/metrics/`; a role's writes are narrowed to the approved list when one is active.
- `agents/griot.md`, `agents/vision.md`, the orchestrator's `SKILL.md` and `skills/team-documents/SKILL.md`: the BRD by feature, the ticket LLD with its two parts, the file list.
- New files: the six templates.

## What it overlaps with

- **Policy layers** already let a project add write paths. The approved file list narrows a role's paths for one ticket. Both must go through one function, so that one cannot widen what the other narrowed. The floor stays: nothing under `.git/`, `.claude/`, `.agent-team/` or a secret path.
- **Projects that used earlier versions** have documents named by ticket. They stay as an archive. Feature documents start with the next ticket; the index gets a column that points to the older files.

## Tests that would show it

- A stage begin and end moves the ticket's status, and the tracker row and the activity log show it.
- A role's write to `TRACKER.md` or to `state/` is refused.
- With an approved list active, a role's write to a file on the list passes, and to a file in its folder that is not on the list is refused.
- A file changed outside the list is written into Part B with "no" and into `decisions.md` as a deviation at the stage end.
- An edit to Part A after the design gate is reported at the next stage end.
- Two branches from one commit, each with a ticket on the same feature, merge with no conflict under `docs/lld/`.
- Two tickets that name the same file: the second is refused at activation.
- `ticket new --feature` with a name that has no folder is refused; with `--new-feature` it passes.
- Two tickets made on the same day with different titles get different ids, with no shared counter.
- A minor fix with no feature writes its LLD under `docs/lld/general/`, and creates no feature folder.
- `close` refuses when Part B does not match the files the commit changes.
- `board` changes no file.

## Order of work, one pull request each

1. The folder, the templates, the tracker and the `ticket` and `board` commands. Status follows the run. No role file changes yet.
2. The documents: BRD by feature, the ticket LLD with Part A and Part B, the feature overview. Part B is filled by the run script.
3. The approved file list, the narrower write paths and the planned-against-done check.
4. Claims across worktrees.

Step 1 alone gives the board and the status history. Step 3 is the one that changes a control, and it needs the closest review.

## Open question for the owner

Priority (P1, P2, P3): the note assumes JARVIS suggests it in the plan and the user confirms it at the plan gate. Say so if it should work another way.
