---
name: infra-standards
description: "A short infrastructure and pipeline checklist for Dockerfiles, Kubernetes, Terraform and CI/CD on AWS, Azure or GCP, covering least privilege, secrets, monitoring, cost and reliability. Use when writing or reviewing infrastructure changes."
license: MIT
---
# infra-standards

A short infrastructure and pipeline checklist for Dockerfiles, Kubernetes, Terraform and CI/CD on AWS, Azure or GCP, covering least privilege, secrets, monitoring, cost and reliability. Use when writing or reviewing infrastructure changes.

## When to use

- Writing or reviewing infrastructure, pipeline or deployment files.

## Procedure

1. The project's own conventions come first, including its provider and tools.
2. Reference secrets from the provider's secret store; never write a value into a file.
3. Pin image and action versions, and run containers as a non-root user.
4. Grant the least privilege each component needs.
5. State the cost and reliability effect, and write every manual deployment step.

## Checks before you finish

- No secret value appears in any changed file.
- Every manual step is in the deployment notes.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
