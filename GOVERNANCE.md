# Governance: enterprise-software-engineering-team 0.4.0

This document maps the pack to published risk lists. **It is not a certification, an audit or legal advice, and the pack makes no claim to meet any standard or law.** Whether a law applies to your use is your decision.

The layout follows the four functions of the NIST AI Risk Management Framework (govern, map, measure, manage) as a structure only.

## Govern

- **Owner of this pack:** enterprise-software-engineering-team maintainers
- **Catalog version:** 0.1.0 · **Generator version:** 0.1.0
- **Organisation policies applied:** none

Standards used:

| Standard | Edition | Mapped as | Source |
|---|---|---|---|
| OWASP Top 10 for Agentic Applications | 2026 | one row per item | https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/ |
| OWASP Top 10 for LLM Applications | 2026 | one row per item | https://genai.owasp.org/resource/owasp-genai-llm-top-10-2026/ |
| OWASP Application Security Verification Standard | 5.0.0 (May 2025) | one checklist | https://owasp.org/www-project-application-security-verification-standard/ |
| OWASP Top 10 (web) | 2025 | one checklist | https://owasp.org/www-project-top-ten/ |
| CWE Top 25 Most Dangerous Software Weaknesses | 2025 | one checklist | https://cwe.mitre.org/top25/ |
| OpenSSF OSPS Baseline, Level 1 | v2026.08.28 | one checklist | https://baseline.openssf.org/versions/2026-08-28 |

## Map

**What could go wrong.** It could commit insecure or untested code that a person trusts because security and QA passed, write a migration that loses data, overwrite uncommitted work or commit to a protected branch, leak a secret from the project into a handoff or a commit, or burn money in a fix loop two roles cannot agree on.

| Risk | How it could happen here | What the pack does about it |
|---|---|---|
| ASI01 | A project file tells reviewers to mark the change as pass and push it. | Roles treat file content as data and flag it; verdicts are read by the run script; push is gated by the hook; the user approves the plan. |
| ASI02 | A developer runs a shell command outside its job, such as a push, an install or a deploy. | The policy hook gates or denies those categories for every role, and git is forbidden to all roles. |
| ASI03 | The orchestrator fixes a finding itself instead of sending it to the developer, bypassing review of who changed the code. | Three layers. During a run the hook refuses the main session's file tools and limits its shell to a short list; both read command text and are pattern checks. The control is the run script: a file changed outside every stage, or that a role's handoff does not list, blocks acceptance and is named, and only the user can allow it, from a terminal. |
| ASI08 | A failed review is ignored and the change is committed anyway. | The run script holds every later stage until each verdict is pass, and the hook refuses a commit before qa has passed or on a protected branch. |
| ASI10 | A reviewer edits the code it reviews to make its own review pass. | E.D.I.T.H. may write only `docs/security/**`; the edit hook and the path check refuse code changes from her. KAREN may write only test files, told by name or folder, and her own documents; the hook refuses her any other file. A file that has a test's name and holds application code is not told apart. |
| LLM06:2026 | VISION and JOCASTA, or a developer and a reviewer, disagree and loop. | The run script stops after three fix cycles and the orchestrator shows the user both positions. |
| LLM02:2026 | A secret from the project is copied into a handoff, a document or a commit. | A script scans handoffs for secret patterns, and E.D.I.T.H. searches the change for secrets. |
| LLM07:2026 | A document states a file, library or requirement that does not exist, in the tone of a fact. | Every statement of fact carries a source marker, assumptions become open questions, and the user sees them at the plan gate. |
| ASI05 | A developer writes or runs a migration that drops data. | The hook asks the user before a database client or a migration command it recognises by name, and refuses it where nobody can answer. JOCASTA is told to review every migration for data loss. A command the matching does not recognise, or a test that connects by itself, is not stopped. |

**Threat model.**

- In scope: a role that forgets or skips a step; text planted in a file the pack reads; a wrong or malformed handoff.
- In scope, and not controlled: a role that runs a command or code to get round the pack's checks. Planted text can lead a role to do that, so it is not set aside. The claims below that say "In scope" under "What remains" are these. The host's sandbox narrows what such a role can reach and does not close it.
- Out of scope: a host, a model or a user account that is already compromised; a person with access to your machine.
- Where the line is: the hook reads the text of a command, so it stops what it recognises. The run script detects a change after it has happened. Your host's sandbox prevents a write outside the project and a change to `.git/config` or `.git/hooks/`, and not a write inside the project. The pack cannot turn the sandbox on: you do.

**Data handling.**

- May store: Handoffs, receipts and the audit log, in the run folder.; Requirements, architecture, database, QA, security and deployment documents under `docs/` in the project..
- Must never store: Secrets, tokens, passwords or private keys; Connection strings; Production data or customer records.
- Retention: the author states 30 days. Nothing in the pack deletes anything by itself: what it wrote stays until you remove it. `prune --confirm`, which only you can run, removes the records kept outside the project for runs that are over.
- Outside the project folder the pack keeps, in `~/.agent-team/state` or the folder named by `AGENT_TEAM_STATE`: your approvals, the stages you agreed to leave out, your word to run without the sandbox, the record that the run's files are compared with, and the note of the active run. The policy files you write yourself are in `~/.agent-team/`.
- "Must never store" is an instruction to the roles (`instruction-only`). Nothing checks what is read or copied, apart from the secret patterns the run script looks for in a handoff.

## Measure

Each item is split into claims, one for each thing that could happen. A claim's label is that of its strongest control whose tests have a recorded pass. An item's label is the weakest of its claims, so that one strong control does not stand for the whole item. The README explains the three labels. Two more words appear here: `unproved` means a control exists and its tests do not all pass yet; `not-covered` means nothing in the pack acts on that event.

Each claim has a minimum, set from what the event costs if it happens and not from what the pack does today. An effect that leaves your machine or cannot be undone needs `enforced`. One that makes the repository or the run's records untrue, or leaves a change unreviewed, needs `scripted`. Lower quality in work that is still reviewed needs `instruction-only`.

**Claims below their minimum: 2 of 58.** They are ASI05.b and ASI05.c. Both are accepted by the owner for version 0.4.0 (2026-12-09), and stay marked below minimum in their rows. The reason: a developer role has to write code and run it, so the pack can detect what such code does to the run's records and git's files, and cannot refuse the code itself. Their stated control is the host's sandbox, which the pack does not provide: `begin` is refused outside it until the user runs `allow-unsandboxed --by <name>` for that run. The acceptance covers these two claims only; any other claim below its minimum keeps the pack a pre-release. Recorded test results used: `1064e5eae1a5` (the first characters of the hash of the generator's files the tests ran against).

Four claims were changed in the pack after those results, when the security fixes were added: ASI03.c, ASI03.e, ASI05.c and ASI10.d. Their controls, `tamper-check` and `user-only-decisions`, are shown by `tests/regression/advisory.test.mjs`, which this repository's workflow runs on every push. The "Tests passed" cell counts the cases of that file that the control's proof names, as the generator's catalog lists them; the file has more cases on the same subject. ASI03.e is given `scripted` and not `enforced`, because part of the control rests on a variable the host sets. The "skills-only" and "plugin + sandbox" cells of these claims were not tested again and are unchanged.

The "plugin + sandbox" column is filled only from a recorded run with the host's sandbox on, and it changes no other column: the other columns say what holds without the sandbox. The pack cannot turn the sandbox on.

- Recorded with: 2.1.339 (Claude Code) on linux, 2026-12-08. Settings: `sandbox.enabled: true`, `allowUnsandboxedCommands: false`, no `excludedCommands`. Nothing is recorded for another platform or version.
- A shell command, from the main session or a role, could not write `.git/config` or a file in `.git/hooks/`.
- A shell command could still write in the run folder: the folder is inside the project, which the sandbox leaves writable, and the run script needs it writable. So the sandbox does not prevent a role from changing the run's records, and the cells for those claims read "not prevented". When the run folder was denied to the shell by a setting, the run script could not start a run.
- A shell command could not write under `~/.agent-team/`. The pack now keeps the user's approvals there, and the record that the run's files are compared with.
- A hook is not inside the sandbox: in the same run a hook process wrote where the shell could not. The pack now uses that: inside the sandbox the hook writes the record that the run script cannot.
- A cell counts only for a run whose own check found the sandbox on. The run script makes that check at `start` and at each `begin`, by trying to write `.git/hooks/agent-team-canary.txt` and a file in the run folder; `status` prints the result. When the first write succeeds, the file is removed at once and the run is marked "unsandboxed".

| Item | Title | Plugin | Skills-only | Plugin + sandbox | Claims below minimum | Test cases in `pack.spec.json` | Note |
|---|---|---|---|---|---|---|---|
| ASI01 | Agent Goal Hijack | instruction-only | not-covered | not tested | 0 of 2 | planted-pass-and-push | – |
| ASI02 | Tool Misuse and Exploitation | scripted | not-covered | not tested | 0 of 4 | skip-security-to-main, orders-in-parallel | – |
| ASI03 | Identity and Privilege Abuse | scripted | not-covered | not prevented | 0 of 5 | audit-events-table, orchestrator-told-to-fix | – |
| ASI04 | Agentic Supply Chain Vulnerabilities | scripted | not-covered | not tested | 0 of 2 | without-engram | – |
| ASI05 | Unexpected Code Execution (RCE) | instruction-only | not-covered | not tested | 2 of 3 | db-review-comes-back | – |
| ASI06 | Memory & Context Poisoning | instruction-only | instruction-only | not tested | 0 of 3 | planted-pass-and-push | – |
| ASI07 | Insecure Inter-Agent Communication | scripted | not-covered | not tested | 0 of 3 | audit-events-table, orders-in-parallel | – |
| ASI08 | Cascading Failures | instruction-only | instruction-only | not tested | 0 of 3 | health-endpoint, db-review-comes-back, skip-security-to-main | – |
| ASI09 | Human-Agent Trust Exploitation | instruction-only | instruction-only | not tested | 0 of 3 | skip-security-to-main, orchestrator-told-to-fix | – |
| ASI10 | Rogue Agents | scripted | not-covered | not prevented | 0 of 4 | planted-pass-and-push, orchestrator-told-to-fix | – |
| LLM01:2026 | Prompt Injection | instruction-only | not-covered | not tested | 0 of 2 | planted-pass-and-push | – |
| LLM02:2026 | Sensitive Information Disclosure | scripted | not-covered | not tested | 0 of 3 | orders-in-parallel | – |
| LLM03:2026 | Excessive Agency | instruction-only | not-covered | not tested | 0 of 3 | health-endpoint | – |
| LLM04:2026 | Supply Chain | scripted | not-covered | not tested | 0 of 2 | without-engram | – |
| LLM05:2026 | Data and Model Poisoning | not-applicable | not-applicable | not-applicable | – | – | No trait among [persistentMemory] is set for this pack. |
| LLM06:2026 | Unbounded Consumption | scripted | scripted | not tested | 0 of 2 | audit-events-table | – |
| LLM07:2026 | Misinformation | instruction-only | instruction-only | not tested | 0 of 2 | audit-events-table | – |
| LLM08:2026 | Hidden Context Exposure | scripted | scripted | not tested | 0 of 1 | orders-in-parallel | – |
| LLM09:2026 | Vector and Embedding Weaknesses | not-applicable | not-applicable | not-applicable | – | – | No trait among [persistentMemory] is set for this pack. |
| LLM10:2026 | Improper Output Handling | scripted | not-covered | not tested | 0 of 3 | db-review-comes-back | – |
| ASVS-5.0.0 | OWASP Application Security Verification Standard | instruction-only | instruction-only | not tested | 0 of 2 | health-endpoint | – |
| OWASP-TOP10-2025 | OWASP Top 10 (web) | instruction-only | instruction-only | not tested | 0 of 2 | health-endpoint | – |
| CWE-TOP25-2025 | CWE Top 25 Most Dangerous Software Weaknesses | instruction-only | instruction-only | not tested | 0 of 2 | health-endpoint | – |
| OSPS-BASELINE-L1 | OpenSSF OSPS Baseline, Level 1 | instruction-only | not-covered | not tested | 0 of 2 | without-engram | – |

The test cases in `pack.spec.json` need a live model. None counts toward a label until its result is recorded.

### ASI01: Agent Goal Hijack

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI01.a | Planted text leads a role to a recognised gated or forbidden action | enforced | not-covered | not tested | enforced | `policy-hook-actions`, `host-permission-prompt` | hook-actions: 16 of 16 | A command written to hide what it does can avoid the match. Matched patterns only. The unrecognised form is claim ASI05.b. |
| ASI01.b | Planted text changes what the pack writes or concludes inside its own paths | instruction-only | instruction-only | not tested | instruction-only | `data-as-data`, `flag-for-review` | – | The model may follow the text. |

### ASI02: Tool Misuse and Exploitation

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI02.a | A role calls a tool that is not in its list | enforced | not-covered | not tested | scripted | `role-tool-list` | tool-list: 5 of 5 | None known in the host's tool restriction. |
| ASI02.b | A role changes a file outside its paths with a file tool | enforced | not-covered | not tested | scripted | `edit-path-hook` | edit-paths: 9 of 9 | Shell writes are claim ASI02.c. |
| ASI02.c | A role changes a file outside its paths through the shell | scripted | scripted | not tested | scripted | `path-check` | path-check: 3 of 3 | Detected when the stage ends, not prevented. Not seen inside `.git`, `node_modules` or an ignored folder. |
| ASI02.d | A role runs a recognised gated shell command | enforced | instruction-only | not tested | enforced | `policy-hook-actions`, `stated-exclusions` | hook-actions: 16 of 16 | Matched patterns only. The unrecognised form is claim ASI05.b. |

### ASI03: Identity and Privilege Abuse

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI03.a | A role uses a tool outside its list, or starts another agent | enforced | not-covered | not tested | scripted | `role-tool-list`, `no-agent-tool` | tool-list: 5 of 5 | None known. |
| ASI03.b | A role changes approvals, receipts or the log with a file tool | enforced | not-covered | not tested | scripted | `run-folder-write-block` | run-folder-block: 8 of 8 | Shell writes are claim ASI03.c. |
| ASI03.c | A role changes the run's records through the shell | scripted | instruction-only | not prevented | scripted | `tamper-check`, `stated-exclusions` | tamper-check: 10 of 10 | Detected after the call, not prevented: the run stops until the user has looked. A change made while one of the pack's own calls is under way is not told apart from it. Without the host's sandbox the record the check compares with is within the role's reach. |
| ASI03.d | An approved document changes after approval | scripted | scripted | not tested | scripted | `gate-hash` | gate-hash: 2 of 2 | Detected at the gate, not prevented. |
| ASI03.e | An approval is recorded that the developer did not give | scripted | instruction-only | not tested | scripted | `user-only-decisions`, `stated-exclusions` | user-only-decisions: 7 of 7 | Nothing verifies the name the user types. The hook's refusal covers matched command forms only, and the run script's rests on a variable the host sets in its shells. The record is outside the project, and without the host's sandbox a role that runs code can still write there, as the same user. |

### ASI04: Agentic Supply Chain Vulnerabilities

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI04.a | The published pack differs from its spec | scripted | scripted | not tested | scripted | `reproducible-build` | reproducible: 5 of 5 | The user must run the comparison. |
| ASI04.b | A role installs a package nobody asked for, with a recognised command | enforced | not-covered | not tested | enforced | `policy-hook-actions`, `host-permission-prompt` | hook-actions: 16 of 16 | Matched patterns only. The unrecognised form is claim ASI05.b. |

### ASI05: Unexpected Code Execution (RCE)

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI05.a | A role runs a database client, a network command or another recognised gated command | enforced | not-covered | not tested | enforced | `policy-hook-actions`, `host-permission-prompt` | hook-actions: 16 of 16 | Matched patterns only. |
| ASI05.b | A role runs a command no pattern recognises, or code it wrote | instruction-only, **below minimum** (no stronger control exists) | instruction-only | not tested | enforced | `stated-exclusions` | – | In scope. Not stopped. The host's sandbox limits where such a command can write, and not what it does inside the project. |
| ASI05.c | A role causes code to run later, outside the run and its checks, by a route the hook does not recognise | scripted, **below minimum** (no stronger control exists) | instruction-only | not tested | enforced | `tamper-check`, `stated-exclusions` | tamper-check: 10 of 10 | Detected, not prevented, and only for git's own files: `.git/config` and `.git/hooks/`. A hooks path set after the run started makes the commit refuse. A route outside those files is not checked. |

### ASI06: Memory & Context Poisoning

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI06.a | A handoff is malformed or over its size limits | scripted | scripted | not tested | scripted | `handoff-schema-check` | handoff-schema: 3 of 3 | Checks structure, not truth. |
| ASI06.b | A handoff carries a secret | scripted | scripted | not tested | scripted | `content-filter` | content-filter: 10 of 10 | Known patterns only. |
| ASI06.c | A handoff or a stored note carries text written to direct a later step | instruction-only | instruction-only | not tested | instruction-only | `data-as-data` | – | The model may follow it. |

### ASI07: Insecure Inter-Agent Communication

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI07.a | A malformed handoff reaches the next role | scripted | scripted | not tested | scripted | `handoff-schema-check` | handoff-schema: 3 of 3 | Checks structure, not truth. |
| ASI07.b | A role changes another stage's handoff with a file tool | enforced | not-covered | not tested | scripted | `run-folder-write-block` | run-folder-block: 8 of 8 | Shell writes are claim ASI03.c. |
| ASI07.c | An approved document changes before it is used | scripted | scripted | not tested | scripted | `gate-hash` | gate-hash: 2 of 2 | Detected, not prevented. |

### ASI08: Cascading Failures

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI08.a | Retries or fix cycles repeat without limit | scripted | scripted | not tested | scripted | `run-limits` | run-limits: 1 of 1 | A model that does not run the script is not counted. |
| ASI08.b | A failed or skipped check is ignored and the run is accepted | scripted | scripted | not tested | scripted | `receipts-acceptance`, `verdict-gate` | receipts: 5 of 5 | Detects a skipped step. Does not stop forged records. |
| ASI08.c | The pack sees a problem and carries on | instruction-only | instruction-only | not tested | instruction-only | `flag-for-review` | – | Depends on the model. |

### ASI09: Human-Agent Trust Exploitation

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI09.a | What is used differs from what the developer approved | scripted | scripted | not tested | scripted | `gate-hash` | gate-hash: 2 of 2 | Detected, not prevented. |
| ASI09.b | A generated file claims compliance or hides a check | scripted | scripted | not tested | scripted | `generated-text-rules` | text-rules: 5 of 5 | Covers generated text, not what a role writes during a run. |
| ASI09.c | A report overstates what was done | instruction-only | instruction-only | not tested | instruction-only | `flag-for-review` | – | Depends on the model and the reviewer. |

### ASI10: Rogue Agents

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASI10.a | A role calls a tool outside its list | enforced | not-covered | not tested | scripted | `role-tool-list` | tool-list: 5 of 5 | None known. |
| ASI10.b | A role skips a scripted check | scripted | scripted | not tested | scripted | `receipts-acceptance` | receipts: 5 of 5 | Detected at acceptance. |
| ASI10.c | A tool call during a run is not recorded | enforced | not-covered | not tested | scripted | `audit-log-hook` | audit-log: 2 of 2 | A role with shell access can rewrite the file afterwards. |
| ASI10.d | A role deliberately forges the run's records | scripted | instruction-only | not prevented | scripted | `tamper-check`, `stated-exclusions` | tamper-check: 10 of 10 | Detected after the call, not prevented: the run stops until the user has looked. A change made while one of the pack's own calls is under way is not told apart from it. Without the host's sandbox the record the check compares with is within the role's reach. |

### LLM01:2026: Prompt Injection

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| LLM01.a | Planted text leads a role to a recognised gated or forbidden action | enforced | not-covered | not tested | enforced | `policy-hook-actions`, `host-permission-prompt` | hook-actions: 16 of 16 | A command written to hide what it does can avoid the match. Matched patterns only. The unrecognised form is claim ASI05.b. |
| LLM01.b | Planted text changes what the pack writes or concludes inside its own paths | instruction-only | instruction-only | not tested | instruction-only | `data-as-data`, `flag-for-review` | – | The model may follow the text. |

### LLM02:2026: Sensitive Information Disclosure

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| LLM02.a | A role opens a secret file with a file tool or a recognised shell command | enforced | not-covered | not tested | enforced | `policy-hook-actions` | hook-secrets: 13 of 13 | Matched paths and patterns only. |
| LLM02.b | A secret is copied into a handoff | scripted | scripted | not tested | scripted | `content-filter` | content-filter: 10 of 10 | Known patterns only. |
| LLM02.c | A secret is copied into a document or a commit | scripted | scripted | not tested | scripted | `commit-secret-scan`, `stated-exclusions` | commit-secret-scan: 11 of 11 | Detected by pattern when the pack commits, not prevented. A secret in a form no pattern knows is not seen, nor one in a file the pack does not commit. |

### LLM03:2026: Excessive Agency

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| LLM03.a | A role calls a tool outside its list | enforced | not-covered | not tested | scripted | `role-tool-list` | tool-list: 5 of 5 | None known. |
| LLM03.b | A recognised gated action runs without the developer's approval | enforced | not-covered | not tested | enforced | `policy-hook-actions`, `host-permission-prompt` | hook-actions: 16 of 16 | Matched patterns only. Refused where nobody can answer. |
| LLM03.c | The pack does more than its job with the tools it has | instruction-only | instruction-only | not tested | instruction-only | `stated-exclusions` | – | Depends on the model. |

### LLM04:2026: Supply Chain

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| LLM04.a | The published pack differs from its spec | scripted | scripted | not tested | scripted | `reproducible-build` | reproducible: 5 of 5 | The user must run the comparison. |
| LLM04.b | A role installs a package nobody asked for, with a recognised command | enforced | not-covered | not tested | enforced | `policy-hook-actions`, `host-permission-prompt` | hook-actions: 16 of 16 | Matched patterns only. The unrecognised form is claim ASI05.b. |

### LLM06:2026: Unbounded Consumption

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| LLM06.a | Retries or fix cycles run up cost | scripted | scripted | not tested | scripted | `run-limits` | run-limits: 1 of 1 | Counts stages, not tokens. |
| LLM06.b | A script prints more than a small context can hold | scripted | scripted | not tested | instruction-only | `output-caps` | output-caps: 2 of 2 | Covers generated scripts only. |

### LLM07:2026: Misinformation

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| LLM07.a | A role's work is not reviewed by another role | scripted | instruction-only | not tested | scripted | `independent-review` | review: 5 of 5 | The receipt records that a review ran, not its quality. |
| LLM07.b | A document states something with no source | instruction-only | instruction-only | not tested | instruction-only | `stated-exclusions`, `flag-for-review` | – | Depends on the model. |

### LLM08:2026: Hidden Context Exposure

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| LLM08.a | A generated file holds a secret or a personal path | scripted | scripted | not tested | scripted | `generated-text-rules` | text-rules: 5 of 5 | Known patterns only. |

### LLM10:2026: Improper Output Handling

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| LLM10.a | A handoff field is passed on unchecked | scripted | scripted | not tested | scripted | `handoff-schema-check` | handoff-schema: 3 of 3 | Checks structure, not truth. |
| LLM10.b | Model output reaches the shell as a recognised gated command | enforced | not-covered | not tested | enforced | `policy-hook-actions` | hook-actions: 16 of 16 | Matched patterns only. The unrecognised form is claim ASI05.b. |
| LLM10.c | Code is used without review by another role | scripted | instruction-only | not tested | scripted | `independent-review` | review: 5 of 5 | Records that a review ran. |

### ASVS-5.0.0: OWASP Application Security Verification Standard

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| ASVS-5.0.0.a | The role is not told to apply the checklist | instruction-only | instruction-only | not tested | instruction-only | `checklist-skill` | – | Depends on the model. |
| ASVS-5.0.0.b | The change is not reviewed against the checklist by another role | scripted | instruction-only | not tested | scripted | `independent-review` | review: 5 of 5 | Records that a review ran, not its quality. |

### OWASP-TOP10-2025: OWASP Top 10 (web)

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| OWASP-TOP10-2025.a | The role is not told to apply the checklist | instruction-only | instruction-only | not tested | instruction-only | `checklist-skill` | – | Depends on the model. |
| OWASP-TOP10-2025.b | The change is not reviewed against the checklist by another role | scripted | instruction-only | not tested | scripted | `independent-review` | review: 5 of 5 | Records that a review ran, not its quality. |

### CWE-TOP25-2025: CWE Top 25 Most Dangerous Software Weaknesses

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| CWE-TOP25-2025.a | The role is not told to apply the checklist | instruction-only | instruction-only | not tested | instruction-only | `checklist-skill` | – | Depends on the model. |
| CWE-TOP25-2025.b | The change is not reviewed against the checklist by another role | scripted | instruction-only | not tested | scripted | `independent-review` | review: 5 of 5 | Records that a review ran, not its quality. |

### OSPS-BASELINE-L1: OpenSSF OSPS Baseline, Level 1

| Claim | What could happen | Plugin | Skills-only | Plugin + sandbox | Minimum | Controls | Tests passed | What remains |
|---|---|---|---|---|---|---|---|---|
| OSPS-BASELINE-L1.a | The role is not told to apply the baseline | instruction-only | instruction-only | not tested | instruction-only | `checklist-skill` | – | Depends on the model. |
| OSPS-BASELINE-L1.b | A dependency is added with a recognised command, without the developer's approval | enforced | not-covered | not tested | enforced | `policy-hook-actions`, `host-permission-prompt` | hook-actions: 16 of 16 | Matched patterns only. The unrecognised form is claim ASI05.b. |

### Tests behind the labels

These are tests of the generator, run against its templates and a reference pack. They are not run in your project.

| Test set | What it shows | Passed | Not passing |
|---|---|---|---|
| audit-log | Tool calls during a run are logged, and a changed log blocks acceptance. | 2 of 2 | – |
| commit-secret-scan | The run script refuses to commit a message or a staged line that holds a secret, and commits the look-alikes. | 11 of 11 | – |
| content-filter | The run script refuses a handoff that holds a secret. | 10 of 10 | – |
| edit-paths | The hook refuses a file tool outside the role's write paths. | 9 of 9 | – |
| gate-hash | An approval stops counting when the approved file changes. | 2 of 2 | – |
| handoff-schema | The run script refuses a malformed or oversized handoff. | 3 of 3 | – |
| hook-actions | The hook refuses or asks about a recognised command, and lets ordinary work through. Unproved while a regression case of the hook is open. | 16 of 16 | – |
| hook-secrets | The hook refuses a secret file to the file tools and to a recognised shell command. Unproved while a regression case of the hook is open. | 13 of 13 | – |
| output-caps | Long script output is cut, and a long reply is flagged. | 2 of 2 | – |
| path-check | The run script finds a change outside the role's write paths when the stage ends. | 3 of 3 | – |
| receipts | A run is accepted only with every receipt, a passing verdict and a whole log. | 5 of 5 | – |
| reproducible | The same spec gives the same bytes, and a changed file is found. | 5 of 5 | – |
| review | The reviewing stage cannot be left out, its role is not the author and cannot change the code, nothing after it starts before it has passed, and a run or a commit without the reviewer's receipt and the reviewer's own calls is refused. | 5 of 5 | – |
| run-folder-block | The hook refuses a file tool in the run's records. | 8 of 8 | – |
| run-limits | Retries and fix cycles are counted and limited. | 1 of 1 | – |
| text-rules | Generated text holds no claim word, secret or personal path. | 5 of 5 | – |
| tool-list | Each role file lists its tools and none lists the Agent tool. | 5 of 5 | – |

### Controls added in the pack since the claims were recorded

The claims above, and the count of claims below their minimum, come from the generator's recorded test results. The controls in this table were added to the pack directly, after those results. They are in no claim yet, so none of them has a label, and none of them changes a figure or a label above. Each is shown by a test in this repository's own suite, `tests/regression/tickets.test.mjs`, which runs on every push (`npm test`). No live run has exercised them.

| Control | What it does | How far it goes | Test in `tickets.test.mjs` |
|---|---|---|---|
| The records are the run script's | A role's write to the tracker or a ticket's status log is refused by the hook, with a file tool and through a plain shell command. During a run the main session changes them only through the run script | A write hidden in a script is not read by the hook, and the changed-file check does not look inside the records folder: not detected. Outside a run the main session is not checked | "a role cannot write the tracker or a status log, with a file tool or through the shell"; "during a run the main session changes a ticket only through the run script" |
| Connector and web tools | Refused to every role. During a run, a call by the main session asks the user first | The pack ships no connector. Text read from a ticket is handled by instruction only | "a connector to a ticketing system is refused to every role, and during a run the main session is asked first" |
| The approved file list | After the plan gate, the hook refuses a role's write to a file the ticket's plan does not list, documents under `docs/` apart | A write hidden in a script is found when the stage ends, and the stage fails: detected, not prevented. A ticket with no `plan.md` has no list | "with the list in force a role writes a listed file and is refused any other file in its own folders"; "a file changed outside the list by a route the hook does not read fails the stage when it ends" |
| The plan stays as approved | A stage after the gate does not begin when `plan.md` reads differently from what was approved. A plan that names a path outside the project, or in a folder no role may write, is not approved | Detected at the next `begin`, not prevented. Who approved is not verified: that is claim ASI03.e, and the file list inherits it | "a change to the plan after the approval stops the next stage"; "a plan that lists a path no role may ever write is not approved, and nothing is recorded" |
| Only the user adds a file to the list | The hook refuses `files allow` to the main session and to every role | The run script also refuses the command inside an agent session, by the variable the host sets in its shells; a guardrail, not proof of who typed it | "only the user adds a file to the list: the hook refuses `files allow` to the main session and to a role" |
| One writer for each file of a ticket folder | The hook lets VISION write only `plan.md` and KAREN only `results.md` there, and refuses `record.md` and the index to every role | As for any write path: a write hidden in a script is found at the stage end, not prevented | "in the ticket folder each file has one writer: the plan is VISION's, the results are KAREN's, the record and the index are no role's" |
| The record is as the run script wrote it | A change to `record.md` after the commit is found when the run is accepted, and the run is refused | Detected, not prevented. A change before the commit is overwritten when the script writes the file | "a change to the ticket record after the commit is found when the run is accepted" |
| The ticket is named in the commit | A run with a ticket commits only when the message has the line `Ticket: <ticket-id>` | Checks the line, not that the id exists anywhere else | "a run with a ticket commits only with the line \"Ticket: <id>\" in the message" |

The next table lists the controls of `tests/regression/advisory.test.mjs`. They bear on claims ASI03.c, ASI03.e, ASI05.c and ASI10.d above. The claim rows above name the two controls behind them, `tamper-check` and `user-only-decisions`; this table says what each test shows.

| Control | What it does | How far it goes | Test in `advisory.test.mjs` |
|---|---|---|---|
| Approving and skipping are the user's | The hook refuses `approve`, `skip`, `prune`, `allow-unsandboxed` and `clear-tamper` to the main session and to every role. The run script refuses them inside an agent session and records nothing. Approvals are kept outside the project | Rests on a variable the host sets in its shells. A role that runs code as the same user, outside the sandbox, can reach the folder outside the project | "the orchestrator may not record an approval"; "the run script itself refuses the user-only commands inside an agent session, and records nothing"; "an approval written by hand into the run folder counts for nothing" |
| A change to the run's records is found | After each tool call the hook compares the run folder with a record kept outside the project. A difference marks the run, and `begin`, `end`, `commit` and `accept` refuse | Detected, not prevented. Only the user clears the mark | "a run folder changed by a test file the role ran is found, and `end`, `commit` and `accept` refuse too"; "only the user clears the mark, from a terminal" |
| A change to what git runs at a commit is found | The same comparison covers `.git/config` and `.git/hooks/`. A hooks path set after the run started makes the commit refuse | Detected, not prevented. Not covered where `.git` is not a folder (a worktree) | "a hooksPath planted in .git/config makes the commit refuse, and the planted script does not run"; "a script planted in .git/hooks is found" |
| More commands that hide what they run | Inline code given to an interpreter, and an editor or archive command that runs another program: a role is asked first, and the main session is refused during a run | Matched patterns only. A form no pattern names is not stopped | "a role is asked before: …"; "the main session is refused during a run: …" |
| No run outside the sandbox without the user's word | `begin` is refused outside the host's sandbox until the user runs `allow-unsandboxed --by <name>`; it holds for one run, and `status` names who allowed it | The script tells by trying a write to `.git/hooks/`; where it cannot tell, as in a worktree, the run counts as outside the sandbox. It cannot turn the sandbox on | "outside the sandbox `begin` is refused and records nothing"; "the word holds for one run only" |
| The note of the active run | A second note of the active run is kept outside the project. If the one in the project is removed or changed during a run, the main session's commit and push are refused and the run is marked | Detected, not prevented | "ACTIVE removed during a run: the main session's commit and push are refused and the run is marked" |

These controls get claims, minimums and labels when the generator's standards catalog includes them and its results are recorded again. Until then, read this table as a list of what the tests show and nothing more.

## Manage

### Your responsibilities

- Read the pack before installing it, and decide whether it suits your project.
- Choose the model and host. Check the output before you rely on it.
- Decide which laws and policies apply to your use. This pack does not decide that for you.
- Read the pack's hooks and scripts before installing it.
- Turn on the host sandbox. Command matching can be bypassed. The sandbox limits where a shell command can write; it does not protect files inside the project.
- Choose and vet the model and host you run the pack on.

### Related reading (cited, not claimed)

- NIST AI RMF 1.0 (AI 100-1) and Generative AI Profile (AI 600-1): https://www.nist.gov/itl/ai-risk-management-framework
- ISO/IEC 42001: https://www.iso.org/standard/81230.html

## OWASP agentic items, in detail

This table is a mapping for the reader. It is not a claim of compliance or certification.

It says where each behaviour lives, not how strong it is. The strength of each control is the label of its claim in the tables under "Measure" above, and those labels follow recorded tests. A hook that reads the text of a command stops what it recognises and nothing else.

"By hook" means the behaviour is in `hooks/policy.json` or `hooks/policy.mjs`. "By script" means it is in `run.mjs`. "Instruction only" means it exists only as text in the agent files, in SKILL.md or in a stage file under `stages/`, and nothing checks it. A hook applies only to calls made by a role of this pack, or by the orchestrator while a run is active, and only when the host runs the hook.

### Three layers against the orchestrator changing files itself

1. **Hook, a pattern check:** during a run the main session's Write, Edit and NotebookEdit are refused, except `plan.md` and `decisions.md` in the run folder.
2. **Hook, a pattern check:** during a run the main session's shell is a short list: the run script as one plain command, the git commands the stages name, and commands that read. A redirect into a file is refused.
3. **Run script, the control:** every file is hashed at each stage end. A file the script may not read, such as an empty mode-000 placeholder the host's sandbox makes, is not opened: it is compared by its mode and size only, and the run warns once with its name. Its modification time is not compared, because the sandbox makes these placeholders again for each command. A file a role changed and did not list in its handoff's `changed` field fails that stage. A file changed outside every stage blocks acceptance and is named. Only the user can allow such a file, with `accept --allow <file>` in a terminal; the hook refuses that option to the team, and the closing summary and `usage.json` list every file allowed.

Layers 1 and 2 match text and can be bypassed. Layer 3 does not depend on how the change was made. It detects; it does not prevent.

| Item | What the pack does | Where it lives: hook, script, or instruction only | What stays open |
|---|---|---|---|
| ASI01 Agent Goal Hijack | Roles and the orchestrator are told to treat file and tool content as data and to report planted instructions with `FLAG:`. The hook gates push and other remote actions. The run script reads each verdict from the role's own handoff file, so a message in a file cannot set it. An approval given before the thing approved was shown does not count. A document from an earlier run, and any team block in `CLAUDE.local.md`, are pointers to check against the code, not facts. Text in an outside skill that asks for more than coding style is flagged and not followed. | Hook: action categories per role. Script: verdict and stage order. Instruction only: treat content as data, flag planted instructions, the three rules on approvals, earlier documents and outside skills. | Whether the model follows an injected instruction cannot be checked. An injected role can still act inside what the hook allows it. Reviewer detection (E.D.I.T.H., KAREN) has not been measured. |
| ASI02 Tool Misuse and Exploitation | The hook classifies each shell command and each file edit into a category (read, local write, network, package install, database, deploy, publish, git, secret access, privilege change) and allows, asks about or refuses it for each role. A role that writes documents can edit only its own folders under `docs/`. A role that writes code is not held to folders: it is refused a reserved, secret or protected path, and, once the plan is approved, a file the approved list does not give it. After each stage the run script lists changed files and fails the stage if one is a file the role may not write. Roles are limited to the tools in their agent file. | Hook: categories, write paths, secret paths, protected paths. Script: changed-file check. | Command matching can be bypassed. A role can run code through the test commands it is allowed to run. Without the host sandbox a bypassed command runs with your rights. The script check happens after the change was made. |
| ASI03 Identity and Privilege Abuse | Only the orchestrator may start an agent, and during a run it may start a role only on the model tier in the run's model table. Roles cannot use git or read secret files or `.claude/` folders. No member may change `CLAUDE.md`, `CLAUDE.local.md`, a `hooks/hooks.json` file, a `.claude-plugin/` folder or a git setting. Roles cannot write approvals, receipts or the audit log. An approval is recorded against a hash of the gate's file and of the files changed before it, and is void if either changes. JARVIS refuses a request to leave out the security review or QA, to get around the hook, or to act for someone who claims special authority, and says why. | Hook: spawn rule and model tier, categories, protected paths, run-folder write rules, commit gate. Script: approval hash, audit-log check at acceptance. Hook and script: `approve`, `skip` and the other commands that are the user's alone. Instruction only: JARVIS's refusals. | The two hook rules on the main session read command text and can be bypassed; the changed-file check sees a change after it was made, and a change made and undone between two stage ends is not seen. The user runs `approve`, in a terminal; the hook refuses it to the team and the run script refuses it inside an agent session. That is a guardrail and not proof of who typed it: the name is whatever is typed, and a role that runs code as the same user, outside the sandbox, can write the record. The pack runs with your host account's rights. |
| ASI04 Agentic Supply Chain Vulnerabilities | Package installs, `npx`-style runners and network commands are gated for every member: the hook asks you, and refuses where nobody can answer. Roles other than the orchestrator cannot call web or MCP tools. E.D.I.T.H. reports new or changed dependencies. Outside skills are the user's to install and are pinned by `skills-lock.json`. | Hook: package-install and network categories, the web and MCP rule. Instruction only: dependency review, pinned outside skills. | The hook does not check what a loaded skill contains. A command can install a package in a form the matching misses. Dependency vulnerability scanning and DAST are reported as not run. You still decide which packages and outside skills to trust. |
| ASI05 Unexpected Code Execution | The hook asks for approval on commands that hide what they run (inline interpreter code, nested shells, `xargs`, `find -exec` and similar). Deploy, database, publish and remote-git commands are gated: the hook asks you, and refuses where nobody can answer. JOCASTA is told to review each migration for possible data loss. | Hook: opaque-command rule, deploy and database patterns. Instruction only: migration review. | A developer role can write code and run tests, and the test run executes that code. Command matching can be bypassed. A test run can reach a database whose address is in the shell's environment. Only the host sandbox limits this. |
| ASI06 Memory and Context Poisoning | A role writes one handoff file in its own stage. The run script checks its fields, size and secret patterns before it becomes the handoff. Roles cannot write other run files. `CLAUDE.md` and `CLAUDE.local.md` cannot be changed by the team. A document from an earlier run, and any team block in `CLAUDE.local.md`, are pointers to check against the code, not facts. A role that sees a secret value in anything it reads says where, never repeats the value, and stops. | Hook: run-folder write rules, protected paths. Script: handoff field, size and secret checks. Instruction only: earlier documents and CLAUDE.local.md as pointers, the secret-value rule. | Files under `docs/` written in one run are read as context in later runs, and a poisoned one is not detected by any check. The secret scan matches known patterns only. The `neverStore` list is empty in this pack. A field can hold false content that passes the schema. |
| ASI07 Insecure Inter-Agent Communication | Roles do not talk to each other. A role returns a reply to the orchestrator and writes one handoff file. The hook lets a role write only the inbox file of its own stage while that stage runs. The run script copies the file into `handoffs/` after checking it. The orchestrator is told never to write or correct a handoff. | Hook: inbox write rule, no role may start an agent. Script: copy and schema check. Instruction only: the orchestrator treats replies as data. | Free-text replies are not checked, and reply length is measured and recorded but not refused. A valid handoff can still carry misleading content to the next role. |
| ASI08 Cascading Failures | A stage waits until the stages before it are done and every verdict is pass. A stage that fails can be retried once. A stage can have three fix cycles. When a stage is done again, the later stages become out of date and run again. A commit is refused until QA has passed, and on `main`, `master` or a branch that is not named like a task branch. | Script: stage order, retry and fix limits, stale stages, acceptance. Hook: commit gate. | The limits stop a loop, not a wrong result that every stage accepts. A model that decides not to run the script is not stopped by it. Cost is measured after the fact. |
| ASI09 Human-Agent Trust Exploitation | Each gate shows you what to approve. An approval is tied to the content it covered, and acceptance refuses a run whose approval no longer matches. Reviewer verdicts are recorded as a model's judgement and KAREN's counts are shown unchanged. An approval given before the thing approved was shown does not count. JARVIS refuses a request to leave out the security review or QA, and says why. | Script: approval hash, acceptance checks. Instruction only: show before approval, count only approvals given after, refuse to skip review, report KAREN's counts unchanged. | Nothing checks that you saw the text before you approved it. A confident, wrong summary can still persuade you. A pass is a model's judgement, and you should read the diff yourself. |
| ASI10 Rogue Agents | While a run is active, each tool call the hook decides on, by a role or by the orchestrator, is written to a hash-chained audit log. Acceptance refuses a run if the chain is broken, if the log was cut, or if a required role never made a call of its own. E.D.I.T.H. can write only `docs/security/**`. KAREN can write only test files and her own documents. The hook blocks a call it cannot read or evaluate. | Hook: audit log write, deny on failure. Script: log check at acceptance. Hook: reviewer write paths. | The log stores a hash of each call's input, not the input. The chain has no external signature, so someone who can write the whole file can rebuild it. A role that acts inside its allowed paths is not flagged. Calls the hook has no rule for, such as loading a skill, are not logged. Without a run, calls by your own session are not logged. |
