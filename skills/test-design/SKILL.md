---
name: test-design
description: "Writes a test strategy and test cases from requirements and checks requirements for testability, then validates a change by running the project's tests. Use when planning or running QA."
license: MIT
---
# test-design

Writes a test strategy and test cases from requirements and checks requirements for testability, then validates a change by running the project's tests. Use when planning or running QA.

## When to use

- Planning tests for a change, or validating one.

## Procedure

1. The project's own conventions come first, including its test runner and folder layout.
2. Write at least one test case per acceptance criterion, plus its edge cases.
3. Run the project's test commands yourself and record each command and result.
4. Report each defect with steps to reproduce, expected and actual result, and the responsible role.
5. One automated test for each acceptance criterion, named with the criterion's id. A criterion with no test is a defect, reported as one.
6. When no PRD was written, write the acceptance criteria into the test document from the request's own expected result, each with an id, for the user to confirm at the plan approval.
7. For a bug fix, confirm the regression test fails without the fix and passes with it; if you cannot, report it as not verified. On a new project record `no baseline, new project`; every check must then pass outright.
8. For every action also cover an empty result and the first and last page of a list. No fixed waits: wait for a condition. Follow the project's existing test structure, fixtures and selectors.

## Checks before you finish

- Every acceptance criterion has a test case and a result.
- No result is reported for a command that did not run.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
