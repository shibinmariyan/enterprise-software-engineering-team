---
name: team-documents
description: "Format rules for the documents this team writes under docs/: file names, the abstract, length, source markers and the change record. Use when writing or changing any document under docs/."
license: MIT
---
# team-documents

Format rules for the documents this team writes under docs/: file names, the abstract, length, source markers and the change record. Use when writing or changing any document under docs/.

## When to use

- Writing or changing a document under `docs/`: a requirements, design, database, security, test or deployment document, or the change record.

## Procedure

1. File name: `<ticket-id>-<short-name>.md` in lower case, the same in every folder; the ticket's own folder `docs/changes/<ticket-id>/` is the exception, see rule 5. A request with no ticket id uses the run id the orchestrator gave you. A project that keeps its documents elsewhere: do not start a second set of folders; report it.
2. Start with an Abstract of at most 80 words: what, why, up to three key points, top risks, what is needed from the user. Requirements about one page for each feature; a design about two pages; a report half a page, results first.
3. Write only the document your stage was asked for. No empty or filler file to complete a set. No secret, real customer data or pasted code in any document.
4. Mark each statement of fact `[Verified: <file:line or id>]`, `[Partial: <file:line>, what is unconfirmed]`, `[Inferred: <from what>]`, `[Assumption: <reason>]`, `[Unknown]` or `[Contradiction: <source> against <source>]`. An assumption, an unknown or a contradiction is also an open question.
5. Each ticket has one folder, `docs/changes/<ticket-id>/`, with three files, each written by one writer. `plan.md`: the role that designs, before the work. `results.md`: the role that tests, when QA passes. `record.md`: the run script, at the commit. Write only your own file there, and never `record.md` or an index.
6. `results.md`, about half a page, results first: abstract; ticket id, kind, size, branch, date; requirement ids added, changed or removed; database: migrations added and whether any was run; decisions and deviations with their paths; tests (commands, result summaries, criteria covered by automation, by manual steps, by neither); review results (security verdict and open low findings, QA verdict); not done, not run, not verified; follow-up requests. List no files: `record.md` holds the files each stage was measured to change.
7. No index written by a role. `docs/changes/INDEX.md` is made by the run script and is not committed; add no row to it, and none to `docs/INDEX.md`. A ticket is found by the features in the header of its plan.
8. The team's board and each ticket's status are kept by the run script under `.agent-team/records/`. You may read them; you write neither. Keep no status of work in progress in a document under `docs/`, and no record for each source file: the ticket's `record.md` and `git log` answer which ticket touched a file.
9. `plan.md` begins with three lines: `ticket: <ticket-id>`, `title: <title>` and `features: [<name>, <name>]`, with the feature names the orchestrator gave you (`features: []` when there are none). Then `## Files to change`, one line for each file in exactly this form, ``- new: `path/from/the/project/root` (role)``, with `new`, `modify`, `delete` or `read-only` as the first word; a path may be a pattern such as `backend/tests/**` where the exact files cannot be known yet. The role in brackets is the one that writes the file: `herbie`, `friday`, `dum-e` or `karen`, or two of them with a comma, as in `(herbie, friday)`; a pipeline, container or deployment file is always `dum-e`. A `read-only` line needs no role. The gate refuses brackets that hold anything else. List every file a developer will need, tests included, and no file under `docs/`. Then `## Activities`: the steps in order, each with the files it touches and how it will be checked. The user approves this file with the plan gate; it is not changed after that.

## Checks before you finish

- The document starts with an abstract of at most 80 words.
- Every statement of fact carries a marker, and every assumption, unknown and contradiction is listed as an open question.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
