# Design note: a records folder with a tracker, state, templates and tickets

Status: proposed, for the owner's approval. No code is written. Date: 2026-12-09.

## The problem

The team keeps no board and no status of work in progress. Its documents are written per ticket, so no single document says how a feature works now. A later task finds earlier work only through a flat list of finished tickets. The record of which files a ticket changed is spread over handoffs and receipts in a run folder that is local and named by a run id.

## The proposal in one line

Give every project one records folder, laid out the same way everywhere, that holds the tracker, the state the scripts use, the templates, and one folder for each open ticket. Keep the feature documents in the project's `docs/`, one per feature, with a change record for each ticket.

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
      feature-brd.md  feature-lld.md  change-record.md
      brd-INDEX.md  lld-INDEX.md  changes-INDEX.md
    tickets/
      <ticket-id>/             while the ticket is open
        plan.md  decisions.md  tasks.md  approved-files.json
        status.jsonl           one line for each status change, written by the run script
    metrics/                   usage figures and status events, written by the run script
  runs/                        as today: handoffs, receipts, snapshots and the audit log of each run

docs/
  brd/   INDEX.md, F-<nnn>-<name>.md              one BRD for each feature
  lld/   INDEX.md, F-<nnn>-<name>.md              one LLD for each feature; older change records in
         F-<nnn>-<name>.history.md
  changes/  INDEX.md, <ticket-id>.md              one change record for each closed ticket
```

## Who writes what

| File | Written by | How |
|---|---|---|
| `TRACKER.md`, `status.jsonl`, `state/*`, `metrics/*` | The run script only | New commands: `ticket new`, `ticket move`, `ticket set`, `ticket close`, `board` |
| `plan.md`, `decisions.md` | JARVIS | With the Write tool, as today, in the ticket folder |
| `tasks.md`, `approved-files.json` | VISION | At the end of the design stage |
| Feature BRD and its index rows | GRIOT | One file for each feature; a later ticket updates it |
| Feature LLD, its change records and its index rows | VISION | Part A is the current design. Part B holds one change record for each ticket |
| Change record in `docs/changes/` | The run script fills the file list and the commits from git; KAREN adds the results | At close |
| Index totals | The run script | `recount` |

No role writes the tracker or the state files. The hook refuses it, as it refuses the run folder today.

## Status flow

`NEW` → `PLAN_REVIEW`* → `REQUIREMENTS` → `DESIGN` → `DESIGN_REVIEW`* → `IN_DEV` → `IN_REVIEW` → `IN_QA` → `READY_FOR_USER` → `DONE`

Side states: `REVIEW_CHANGES`, `QA_FAILED`, `WAITING_FOR_USER`, `BLOCKED`. A star marks a gate that only the user passes.

The run script already knows every stage, gate and verdict of a run. So it sets the status itself when a stage begins or ends. JARVIS does not type a status. `ticket move` exists for the side states only, and follows a transition table.

## The tracker row

| Ticket | Priority | Title | Features | Size | Status | With | Open risks | Questions to user | Review loops | QA loops | Updated |

Below the table: an activity log, one line for each status change, with the time, the ticket, the two states, who, and the reason.

`board` prints, in at most 15 lines: what waits for the user's approval, what waits for the user otherwise, what is in progress and with whom, the top open risks, and what was finished since the last look. It changes nothing.

## Tracking what was done to each file

For each ticket, three records, all keyed by the ticket and its feature:

1. **Planned.** The ticket's change record in the feature LLD has a mandatory section "Affected code areas": each file, endpoint or table, with new, modify, delete or read-only, and the indirect impact on callers. `approved-files.json` holds the same list in a form the scripts read, with the owner role of each file.
2. **Allowed.** After the user approves the list at the design gate, the run script puts it in `state/active-ticket.json`. During the run the hook lets a role write only the files on the list that it owns. Today the limit is a folder; this makes it a file.
3. **Done.** At each stage end the run script already measures the changed files. It compares them with the approved list and writes any difference into the ticket's `decisions.md` as a deviation. At close it writes the change record's file table from the commit.

`claims.json` records which open ticket holds which file, so two tickets in two worktrees are refused the same file.

## Light path

A change of one or two files does not get a BRD, an LLD or an approved-file document. JARVIS states the files in `plan.md`, the user approves the plan, and the run script uses that short list. The ticket still gets a tracker row, a ticket folder and a change record that names its feature.

## Three choices where this differs from the pattern it follows, and why

1. **The folder is `.agent-team/records/`, not under `.claude/`.** No member of this team may read or write `.claude/`. That rule protects the host's settings and hooks, and it should not be loosened for bookkeeping.
2. **An approval is a command the user runs in a terminal**, not the user's last message read from the session record. A message event does not prove who typed the text.
3. **The run folder is kept at close.** It holds the audit log and the receipts. The ticket folder's working files (`plan.md`, `decisions.md`, `tasks.md`) are removed at close, once the change record is written.

## One thing the owner must decide: what is committed

| Choice | For | Against |
|---|---|---|
| A. `docs/` committed; `.agent-team/records/` local, as today's run folder is | No merge conflict on the tracker. Nothing of the team's working state enters the project's history | The tracker and open tickets have no backup, and a teammate does not see them |
| B. Everything committed | A teammate sees the board. History is kept | Every ticket branch edits `TRACKER.md`, and the branches conflict on merge |
| C. `docs/` committed; one status file for each ticket committed; `TRACKER.md` generated from them and not committed | A teammate sees status. No two branches edit the same file | One more generated file to explain |

I recommend A for the first version, because it matches how the team keeps its run folder now, and C when more than one person uses the team on one project.

## What changes in the pack

- `scripts/run.mjs`: the `ticket` commands, `board`, `recount`, status set at `begin` and `end`, the planned-against-done comparison, the change record's file table.
- `hooks/policy.mjs`: no role writes `records/TRACKER.md`, `records/state/` or `records/metrics/`; a role's writes are narrowed to the approved list when one is active.
- `agents/griot.md`, `agents/vision.md`, `agents/karen.md`, the orchestrator's `SKILL.md` and `skills/team-documents/SKILL.md`: feature documents in place of ticket documents, the change record in the LLD, the file list.
- New files: the nine templates.

## What it overlaps with

- **Policy layers** already let a project add write paths. The approved file list narrows a role's paths for one ticket. Both must go through one function, so that one cannot widen what the other narrowed. The floor stays: nothing under `.git/`, `.claude/`, `.agent-team/` or a secret path.
- **Projects that used earlier versions** have documents named by ticket. They stay as an archive. Feature documents start with the next ticket; the index gets a column that points to the older files.

## Tests that would show it

- A stage begin and end moves the ticket's status, and the tracker row and the activity log show it.
- A role's write to `TRACKER.md` or to `state/` is refused.
- With an approved list active, a role's write to a file on the list passes, and to a file in its folder that is not on the list is refused.
- A file changed outside the list is written into `decisions.md` as a deviation at the stage end.
- Two tickets that name the same file: the second is refused at activation.
- `close` refuses without a change record that names a feature and matches the commit's files.
- `board` changes no file.

## Order of work, one pull request each

1. The folder, the templates, the tracker and the `ticket` and `board` commands. Status follows the run. No role file changes yet.
2. Feature documents: BRD and LLD by feature, the indexes, the change record inside the LLD.
3. The approved file list, the narrower write paths and the planned-against-done check.
4. Claims across worktrees.

Step 1 alone gives the board and the status history. Step 3 is the one that changes a control, and it needs the closest review.

## Open questions for the owner

1. What is committed: A, B or C above?
2. Feature ids: `F-001` numbered in order, or a short name?
3. Should the light path need a feature id, or may a small fix name only a module?
4. Priority (P1, P2, P3): does JARVIS suggest it and the user confirm, as in the pattern followed?
