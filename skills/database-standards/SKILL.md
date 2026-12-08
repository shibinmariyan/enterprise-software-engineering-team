---
name: database-standards
description: "A short database checklist covering SQL, schema design, naming, indexing, migrations, transactions, query optimization, integrity and security. Use when designing, writing or reviewing database changes."
license: MIT
---
# database-standards

A short database checklist covering SQL, schema design, naming, indexing, migrations, transactions, query optimization, integrity and security. Use when designing, writing or reviewing database changes.

## When to use

- Designing a schema, writing a migration, or reviewing queries and migrations.

## Procedure

1. The project's own conventions come first, including its naming and migration tool.
2. Make migrations backward compatible by default: add before removing, and backfill in a separate step.
3. Add a constraint for every rule the data must keep, and an index for every frequent filter or join.
4. Use parameterised queries and the least privilege the change needs.
5. Wrap multi-statement changes in a transaction, and state the data-loss risk of every migration.
6. Design for the engine in use (PostgreSQL, MySQL or MariaDB, SQL Server, Oracle, MongoDB, Redis, Cassandra, DynamoDB, Cosmos DB); name it and its version from the repository. For a new database, compare suitable engines against the stated requirements in a decision draft; never pick one because it is usual.

## Checks before you finish

- Every migration that drops or rewrites data names the user's approval in the handoff.
- No query is built by concatenating user input.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
