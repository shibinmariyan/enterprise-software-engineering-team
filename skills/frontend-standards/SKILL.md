---
name: frontend-standards
description: "A short frontend checklist covering JavaScript and TypeScript, framework conventions, components, state, accessibility, performance, testing and error handling. Use when writing or reviewing frontend code."
license: MIT
---
# frontend-standards

A short frontend checklist covering JavaScript and TypeScript, framework conventions, components, state, accessibility, performance, testing and error handling. Use when writing or reviewing frontend code.

## When to use

- Writing or reviewing frontend code in any framework.

## Procedure

1. The project's own conventions come first; use this list only where the project is silent.
2. Build small reusable components in the project's framework, with state where the project keeps it.
3. Give every interactive element a label and keyboard access; for detail, consult the W3C WCAG guidelines.
4. Escape or sanitise anything rendered from data, and never insert raw HTML from user input.
5. Show loading and error states for every API call, and test them.

## Checks before you finish

- Every new interactive element is reachable by keyboard and labelled.
- No raw HTML is rendered from user input.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
