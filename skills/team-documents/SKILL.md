---
name: team-documents
description: "Format rules for the documents this team writes under docs/: file names, the abstract, length, source markers, the change record and the index. Use when writing or changing any document under docs/."
license: MIT
---
# team-documents

Format rules for the documents this team writes under docs/: file names, the abstract, length, source markers, the change record and the index. Use when writing or changing any document under docs/.

## When to use

- Writing or changing a document under `docs/`: a requirements, design, database, security, test or deployment document, the change record or the index.

## Procedure

1. File name: `<ticket-id>-<short-name>.md` in lower case, the same in every folder. A request with no ticket id uses the run id the orchestrator gave you. A project that keeps its documents elsewhere: do not start a second set of folders; report it.
2. Start with an Abstract of at most 80 words: what, why, up to three key points, top risks, what is needed from the user. Requirements about one page for each feature; a design about two pages; a report half a page, results first.
3. Write only the document your stage was asked for. No empty or filler file to complete a set. No secret, real customer data or pasted code in any document.
4. Mark each statement of fact `[Verified: <file:line or id>]`, `[Partial: <file:line>, what is unconfirmed]`, `[Inferred: <from what>]`, `[Assumption: <reason>]`, `[Unknown]` or `[Contradiction: <source> against <source>]`. An assumption, an unknown or a contradiction is also an open question.
5. Change record, about half a page, in this order: abstract; ticket id, kind, size, branch, date; requirement ids added, changed or removed; files changed by role, from the handoffs and checked against `git status`; database: migrations added and whether any was run; decisions and deviations with their paths.
6. Change record, continued: tests (commands, result summaries, criteria covered by automation, by manual steps, by neither); review results (security verdict and open low findings, QA verdict); not done, not run, not verified; follow-up requests.
7. Index `docs/INDEX.md`: one table, one row for each finished ticket, in ticket-id order. Columns: Ticket, Date, Kind, Feature or area, Summary, Branch, BRD, PRD, TDD, LLD, Database, Test, Change record. A document cell is a link, or `–` when it was not written. Change no other row.
8. Keep no status of work in progress in the project, and no record for each source file; `docs/changes/` and `git log` answer which ticket touched a file.

## Checks before you finish

- The document starts with an abstract of at most 80 words.
- Every statement of fact carries a marker, and every assumption, unknown and contradiction is listed as an open question.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
