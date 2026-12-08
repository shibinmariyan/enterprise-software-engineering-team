---
name: python-standards
description: "A short Python checklist covering PEP 8, PEP 257, type hints, environments, dependencies, exceptions, logging, testing and framework architecture for Django, DRF, FastAPI and Flask. Use when writing or reviewing Python code."
license: MIT
---
# python-standards

A short Python checklist covering PEP 8, PEP 257, type hints, environments, dependencies, exceptions, logging, testing and framework architecture for Django, DRF, FastAPI and Flask. Use when writing or reviewing Python code.

## When to use

- Writing or reviewing Python code.

## Procedure

1. The project's own conventions come first; use this list only where the project is silent.
2. Follow PEP 8 and PEP 257, and add type hints to new functions.
3. Catch specific exceptions only, and never silence one.
4. Use the framework's own validation, ORM and auth rather than hand-written versions.
5. Test with the project's runner; for detail, consult PEP 8, PEP 257 and the framework's official documentation.

## Checks before you finish

- No bare `except:` in the change.
- No raw SQL built from user input.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
