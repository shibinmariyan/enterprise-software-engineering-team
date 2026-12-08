---
name: secure-coding
description: "Secure coding rules for developers, one for each category of the OWASP Top 10:2025, applied while writing code and checked against the diff before replying. Use when writing or reviewing application, database or infrastructure code."
license: MIT
---
# secure-coding

Secure coding rules for developers, one for each category of the OWASP Top 10:2025, applied while writing code and checked against the diff before replying. Use when writing or reviewing application, database or infrastructure code.

## When to use

- Writing or changing code, a migration, a pipeline or an infrastructure file.
- Reviewing a change against the same ten categories.

## Procedure

1. Edition: OWASP Top 10:2025, as published at top10.owasp.org, read 2026-12-08 (CC BY 3.0). The project's own security conventions come first. These are coding rules only; they prove nothing about the project as a whole.
2. A01 Broken Access Control: every route, query and action checks on the server who is asking and whether this record is theirs. Deny by default. Never trust an id, role or tenant sent by the client.
3. A02 Security Misconfiguration: no debug mode, default account, open CORS, verbose error or unused feature left on. Security headers as the project sets them.
4. A03 Software Supply Chain Failures: a new package needs the user's approval first. Never change a lockfile by hand. Pinned versions for images and pipeline actions.
5. A04 Cryptographic Failures: the project's existing library for hashing, encryption and tokens; never your own. No secret, key or password in code, tests, logs or client code.
6. A05 Injection: parameterised queries or the ORM only. No string-built SQL, shell command, template or HTML from input. Output encoded by the framework; no raw HTML from user or API data.
7. A06 Insecure Design: build what the design says about limits, rate limits and trust boundaries. A missing limit in the design is a deviation request, not a silent addition or a silent gap.
8. A07 Authentication Failures: the project's existing auth mechanism only. No home-made session, token or password check. No credential in a URL.
9. A08 Software or Data Integrity Failures: validate data from outside before using or deserialising it. No code or configuration loaded from a source the project does not already trust.
10. A09 Security Logging and Alerting Failures: log sign-in, permission failures and changes to important data through the project's logger. Never log a secret, token, password or personal data.
11. A10 Mishandling of Exceptional Conditions: every error path is handled and fails closed. No empty catch. No stack trace or internal detail in a response. Resources released on failure.

## Checks before you finish

- Each category your files touch is named in your reply, with what you did for it.
- A category the task cannot meet as designed was raised as a deviation request, not worked around.

## Checklists to apply

- None.

Record which checklist items you checked and what you found. A checklist is a reading aid; applying it does not show that the work meets that standard.

Part of the `enterprise-software-engineering-team` pack, generated from `pack.spec.json` by its generator, version 0.1.0. These are instructions to the model, not technical limits.
