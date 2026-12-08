---
name: security-review
description: "Reviews a code change for security weaknesses using the factory's ASVS, OWASP Top 10 and CWE Top 25 checklists, and reports each finding with severity, location, owner and fix. Use when reviewing a change for security."
license: MIT
---
# security-review

Reviews a code change for security weaknesses using the factory's ASVS, OWASP Top 10 and CWE Top 25 checklists, and reports each finding with severity, location, owner and fix. Use when reviewing a change for security.

## When to use

- Reviewing any code, configuration or infrastructure change before QA.

## Procedure

1. The project's own conventions come first, including its security configuration.
2. Check every changed file against each of the ten OWASP Top 10:2025 categories in the secure-coding skill, and against CSRF and XSS by name; give one line for each category.
3. Search the change for secrets, keys, tokens and connection strings.
4. List new or changed dependencies, and mark dependency scanning and DAST as not run when they need the network.
5. Record which checklist items you checked, and give each finding a severity, file and line, owner and fix.
6. Read the diff one file at a time, highest risk first: sign-in and permissions, input handling, queries and migrations, money, then the rest. In each file, entry points first, then the code they call.
7. Severity. Critical: can be exploited now to reach data or run code. High: breaks access control, or loses or corrupts data, under normal use. Medium: a weakness that needs another condition to do harm, or a missing test for a security rule. Low: a quality point that does not block.
8. Check by name: may this caller use this particular record; missing validation at a boundary; string-built queries; several writes without a transaction; a query in a loop; an unpaged list; money as floating point; time-zone handling.

## Checks before you finish

- Every changed file appears in the review.
- No check is reported as run that did not run.

## Checklists to apply

- OWASP Application Security Verification Standard (5.0.0 (May 2025)): https://owasp.org/www-project-application-security-verification-standard/
- OWASP Top 10 (web) (2025): https://owasp.org/www-project-top-ten/
- CWE Top 25 Most Dangerous Software Weaknesses (2025): https://cwe.mitre.org/top25/

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
