---
name: nodejs-standards
description: "A short Node.js checklist covering structure, errors, async code, logging, security, performance and testing, with links to the official Node.js documentation. Use when writing or reviewing Node.js code."
license: MIT
---
# nodejs-standards

A short Node.js checklist covering structure, errors, async code, logging, security, performance and testing, with links to the official Node.js documentation. Use when writing or reviewing Node.js code.

## When to use

- Writing or reviewing Node.js code.

## Procedure

1. The project's own conventions come first; use this list only where the project is silent.
2. Handle every rejected promise and every error path; never swallow an error.
3. Validate input at the boundary, and never build a query or a shell command from user input.
4. Log without secrets or personal data.
5. Test new behaviour with the project's test runner; for detail, consult the official Node.js API documentation.

## Checks before you finish

- No unhandled promise or empty catch block in the change.
- No secret or credential in code or logs.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
