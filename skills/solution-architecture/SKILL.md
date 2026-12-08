---
name: solution-architecture
description: "Designs a technical approach that fits the existing system: components, integration points, an API contract, database requirements and ADR drafts with alternatives. Use when designing how a change fits the architecture."
license: MIT
---
# solution-architecture

Designs a technical approach that fits the existing system: components, integration points, an API contract, database requirements and ADR drafts with alternatives. Use when designing how a change fits the architecture.

## When to use

- Designing a change, writing an API contract, or checking a database design against the architecture.

## Procedure

1. The project's own conventions come first: reuse the patterns the repository already shows.
2. Write the API contract as a list of endpoints or interfaces, each with method, path or name, input, output and errors.
3. Write each ADR draft as one row: decision, options considered, choice, rationale, requirement id.
4. State database requirements as data, readers and writers, volume, consistency and availability; never as tables.
5. Say how each database connects to the application's components and services: which component reads and writes what, and through which layer.
6. For a modification, list every caller of what changes. Mark a conflict between two sources `[Contradiction: <source> against <source>]`; it is also an open question.

## Checks before you finish

- Every endpoint the change needs is in the contract.
- Every ADR draft lists at least two options.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
