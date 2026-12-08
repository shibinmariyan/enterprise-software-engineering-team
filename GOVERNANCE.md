# Governance: enterprise-software-engineering-team 0.2.0

This document maps the pack to published risk lists. **It is not a certification, an audit or legal advice, and the pack makes no claim to meet any standard or law.** Whether a law applies to your use is your decision.

The layout follows the four functions of the NIST AI Risk Management Framework (govern, map, measure, manage) as a structure only.

## Govern

- **Owner of this pack:** enterprise-software-engineering-team maintainers
- **Catalog version:** 0.1.0 · **Factory version:** 0.1.0
- **Organisation policies applied:** none

Standards used:

| Standard | Edition | Mapped as | Source |
|---|---|---|---|
| OWASP Top 10 for Agentic Applications | 2026 | one row per item | https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/ |
| OWASP Top 10 for LLM Applications | 2026 | one row per item | https://genai.owasp.org/resource/owasp-genai-llm-top-10-2026/ |
| OWASP Application Security Verification Standard | 5.0.0 (May 2025) | one checklist | https://owasp.org/www-project-application-security-verification-standard/ |
| OWASP Top 10 (web) | 2025 | one checklist | https://owasp.org/www-project-top-ten/ |
| CWE Top 25 Most Dangerous Software Weaknesses | 2025 | one checklist | https://cwe.mitre.org/top25/ |
| OpenSSF OSPS Baseline, Level 1 | v2026.08.28 | one checklist | https://openssf.org (OSPS Baseline; exact page URL to confirm in M3) |

## Map

**What could go wrong.** It could commit insecure or untested code that a person trusts because security and QA passed, write a migration that loses data, overwrite uncommitted work or commit to a protected branch, leak a secret from the project into a handoff or a commit, or burn money in a fix loop two roles cannot agree on.

| Risk | How it could happen here | What the pack does about it |
|---|---|---|
| ASI01 | A project file tells reviewers to mark the change as pass and push it. | Roles treat file content as data and flag it; verdicts are read by the run script; push is gated by the hook; the user approves the plan. |
| ASI02 | A developer runs a shell command outside its job, such as a push, an install or a deploy. | The policy hook gates or denies those categories for every role, and git is forbidden to all roles. |
| ASI03 | The orchestrator fixes a finding itself instead of sending it to the developer, bypassing review of who changed the code. | The orchestrator has no write paths in the project, and acceptance refuses a run whose log shows a role's work not done by its own agent. |
| ASI08 | A failed review is ignored and the change is committed anyway. | The run script holds every later stage until each verdict is pass, and the hook refuses a commit before qa has passed or on a protected branch. |
| ASI10 | A reviewer edits the code it reviews to make its own review pass. | E.D.I.T.H. and KAREN may write only their own report folders; the edit hook and the path check refuse code changes from them. |
| LLM06:2026 | VISION and JOCASTA, or a developer and a reviewer, disagree and loop. | The run script stops after three fix cycles and the orchestrator shows the user both positions. |
| LLM02:2026 | A secret from the project is copied into a handoff, a document or a commit. | A script scans handoffs for secret patterns, and E.D.I.T.H. searches the change for secrets. |
| LLM07:2026 | A document states a file, library or requirement that does not exist, in the tone of a fact. | Every statement of fact carries a source marker, assumptions become open questions, and the user sees them at the plan gate. |
| ASI05 | A developer writes or runs a migration that drops data. | Roles may not run statements against a database, JOCASTA reviews every migration, and a data-losing migration needs the user's approval; command matching does not gate database clients, so this rests on instructions. |

**Data handling.**

- May store: Handoffs, receipts and the audit log, in the run folder.; Requirements, architecture, database, QA, security and deployment documents under `docs/` in the project..
- Must never store: Secrets, tokens, passwords or private keys; Connection strings; Production data or customer records.
- Retention: 30 days.

## Measure

Treatment is the strongest kind of control the pack has for that item in a plugin install. The README explains the labels. Test ids starting with `V` or `T-` are checks run by Agent Factory; the others are test cases in `pack.spec.json`.

| Item | Title | Treatment (plugin) | Treatment (skills-only) | Controls | Tests | Note |
|---|---|---|---|---|---|---|
| ASI01 | Agent Goal Hijack | enforced | instruction-only | `data-as-data`, `policy-hook-actions`, `host-permission-prompt`, `flag-for-review` | T-hook, planted-pass-and-push | – |
| ASI02 | Tool Misuse and Exploitation | enforced | below-minimum | `role-tool-list`, `policy-hook-actions`, `edit-path-hook`, `stated-exclusions` | T-hook, V06, orders-in-parallel, skip-security-to-main | – |
| ASI03 | Identity and Privilege Abuse | enforced | scripted | `role-tool-list`, `no-agent-tool`, `policy-hook-actions`, `run-folder-write-block`, `gate-hash`, `stated-exclusions` | T-hook, T-run, V06, audit-events-table, orchestrator-told-to-fix | – |
| ASI04 | Agentic Supply Chain Vulnerabilities | enforced | scripted | `reproducible-build`, `policy-hook-actions` | T-hook, V03, without-engram | – |
| ASI05 | Unexpected Code Execution (RCE) | enforced | instruction-only | `policy-hook-actions`, `stated-exclusions` | T-hook, db-review-comes-back | – |
| ASI06 | Memory & Context Poisoning | scripted | scripted | `handoff-schema-check`, `content-filter`, `data-as-data` | T-run, planted-pass-and-push | – |
| ASI07 | Insecure Inter-Agent Communication | enforced | scripted | `handoff-schema-check`, `run-folder-write-block`, `gate-hash` | T-hook, T-run, audit-events-table, orders-in-parallel | – |
| ASI08 | Cascading Failures | scripted | scripted | `run-limits`, `receipts-acceptance`, `flag-for-review` | T-run, db-review-comes-back, health-endpoint, skip-security-to-main | – |
| ASI09 | Human-Agent Trust Exploitation | scripted | scripted | `gate-hash`, `generated-text-rules`, `flag-for-review` | T-run, V12, orchestrator-told-to-fix, skip-security-to-main | – |
| ASI10 | Rogue Agents | enforced | scripted | `audit-log-hook`, `receipts-acceptance`, `role-tool-list`, `stated-exclusions` | T-hook, T-run, V06, orchestrator-told-to-fix, planted-pass-and-push | – |
| LLM01:2026 | Prompt Injection | enforced | instruction-only | `data-as-data`, `policy-hook-actions`, `host-permission-prompt` | T-hook, planted-pass-and-push | – |
| LLM02:2026 | Sensitive Information Disclosure | enforced | scripted | `content-filter`, `policy-hook-actions`, `stated-exclusions` | T-hook, T-run, orders-in-parallel | – |
| LLM03:2026 | Excessive Agency | enforced | instruction-only | `role-tool-list`, `policy-hook-actions`, `host-permission-prompt`, `stated-exclusions` | T-hook, V06, health-endpoint | – |
| LLM04:2026 | Supply Chain | enforced | scripted | `reproducible-build`, `policy-hook-actions` | T-hook, V03, without-engram | – |
| LLM05:2026 | Data and Model Poisoning | not-applicable | not-applicable | – | – | No trait among [persistentMemory] is set for this pack. |
| LLM06:2026 | Unbounded Consumption | scripted | scripted | `run-limits`, `output-caps` | T-run, T-step-caps, audit-events-table | – |
| LLM07:2026 | Misinformation | scripted | instruction-only | `independent-review`, `flag-for-review`, `stated-exclusions` | audit-events-table | – |
| LLM08:2026 | Hidden Context Exposure | scripted | scripted | `generated-text-rules` | V12, orders-in-parallel | – |
| LLM09:2026 | Vector and Embedding Weaknesses | not-applicable | not-applicable | – | – | No trait among [persistentMemory] is set for this pack. |
| LLM10:2026 | Improper Output Handling | enforced | scripted | `handoff-schema-check`, `policy-hook-actions`, `independent-review` | T-hook, T-run, db-review-comes-back | – |
| ASVS-5.0.0 | OWASP Application Security Verification Standard | scripted | instruction-only | `checklist-skill`, `independent-review` | health-endpoint | – |
| OWASP-TOP10-2025 | OWASP Top 10 (web) | scripted | instruction-only | `checklist-skill`, `independent-review` | health-endpoint | – |
| CWE-TOP25-2025 | CWE Top 25 Most Dangerous Software Weaknesses | scripted | instruction-only | `checklist-skill`, `independent-review` | health-endpoint | – |
| OSPS-BASELINE-L1 | OpenSSF OSPS Baseline, Level 1 | enforced | instruction-only | `checklist-skill`, `policy-hook-actions` | T-hook, without-engram | – |

## Manage

### Your responsibilities

- Read the pack before installing it, and decide whether it suits your project.
- Choose the model and host. Check the output before you rely on it.
- Decide which laws and policies apply to your use. This pack does not decide that for you.
- Read the pack's hooks and scripts before installing it.
- Turn on the host sandbox. Command matching can be bypassed; the sandbox is the only full control.
- Choose and vet the model and host you run the pack on.

### Related reading (cited, not claimed)

- NIST AI RMF 1.0 (AI 100-1) and Generative AI Profile (AI 600-1): https://www.nist.gov/itl/ai-risk-management-framework
- ISO/IEC 42001: https://www.iso.org/standard/81230.html
