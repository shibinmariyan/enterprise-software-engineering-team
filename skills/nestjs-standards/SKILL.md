---
name: nestjs-standards
description: "A short NestJS checklist covering modules, controllers and providers, dependency injection, guards, interceptors, pipes, exception handling, DTO validation, auth and testing, with links to the official NestJS documentation. Use when writing or reviewing NestJS code."
license: MIT
---
# nestjs-standards

A short NestJS checklist covering modules, controllers and providers, dependency injection, guards, interceptors, pipes, exception handling, DTO validation, auth and testing, with links to the official NestJS documentation. Use when writing or reviewing NestJS code.

## When to use

- Writing or reviewing code in a NestJS project.

## Procedure

1. The project's own conventions come first; use this list only where the project is silent.
2. Keep controllers thin and put logic in providers injected through the module.
3. Validate every request body with a DTO and a validation pipe.
4. Protect routes with guards, and map errors with exception filters.
5. Test providers with the NestJS testing module; for detail, consult the official NestJS documentation.

## Checks before you finish

- Every new route has a DTO and the project's guard where one is needed.
- No business logic sits in a controller.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
