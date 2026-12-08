---
name: requirements-analysis
description: "Writes requirements a team can build and test: functional and non-functional requirements, user stories and acceptance criteria, each traced to the request by an id. Use when turning a request into requirements."
license: MIT
---
# requirements-analysis

Writes requirements a team can build and test: functional and non-functional requirements, user stories and acceptance criteria, each traced to the request by an id. Use when turning a request into requirements.

## When to use

- Turning a request into BRD, PRD, user stories or acceptance criteria.

## Procedure

1. The project's own conventions come first: follow any existing requirements format in the repository.
2. Give each requirement an id, a source marker and at least one acceptance criterion written as Given, When, Then.
3. Write non-functional requirements with a measurable threshold, or raise a question asking for one.
4. List what is out of scope and every open question.
5. For a modification or revamp, write the current behaviour and the wanted behaviour side by side, each current line cited as `file:line`. Anything the request does not mention stays as it is.
6. Mark a conflict between two sources `[Contradiction: <source> against <source>]` and a half-confirmed fact `[Partial: <file:line>, what is unconfirmed]`; each contradiction is also an open question.

## Checks before you finish

- No requirement lacks an id or an acceptance criterion.
- No requirement appears that the request did not state.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
