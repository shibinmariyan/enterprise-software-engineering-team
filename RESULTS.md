# Measured results

This page records, for each version, what happened when the team was run on a real request and what it cost. A version's section holds only runs made on that version. The automated tests are described in [README.md](README.md#tests).

## 0.4.0

No live run has been made on this version, and no token use has been measured. The files of the team are those of 0.4.0-pre.2.

The automated tests of the hook and the run script pass, 304 of 304 (`npm test`). They show that a rule answers as written, not how a live run behaves.

## 0.4.0-pre.2

No live run has been made on this version, and no token use has been measured.

The automated tests of the hook and the run script pass, 303 of 303 (`npm test`). They show that a rule answers as written, not how a live run behaves.

## 0.4.0-pre.1

No live run of the team was recorded on this version.

## 0.3.0

One run is an indication, not an average.

**Sonnet run, all roles on Sonnet** (2026-12-08, Claude Code 2.1.337, a one-route change):

- It passed the security review and QA, with 3 of 3 acceptance criteria verified.
- It stopped before the commit. The hook refused three of JARVIS's own commands, each stop needed an answer, and the run's money cap was reached. The last refusal was the `git commit` itself: its message held quotes and braces, and the hook read that as a command that hides what it runs.
- The pack's behavioural test therefore records 0 of 1.
- Since then the commit is made by the run script, which reads its message from a file. That is checked by the regression tests in this repository, not yet by a live run.
- The deterministic checks of the generated pack (validator, reproducible build, hook and run-script tests) passed.

Tokens for that run, read by the run script from the host's records, up to the QA pass:

| Who | Stage | Out | Cache read | Cache write |
|---|---|---:|---:|---:|
| JARVIS | whole run | 17,422 | 1,994,414 | 59,931 |
| VISION | onboarding | 9,867 | 185,601 | 41,110 |
| KAREN | test plan | 4,126 | 65,787 | 21,492 |
| H.E.R.B.I.E. | backend | 3,769 | 113,514 | 30,199 |
| E.D.I.T.H. | security review | 5,422 | 67,535 | 30,868 |
| KAREN | QA | 7,641 | 207,031 | 26,776 |
| KAREN | QA, fix cycle 1 | 4,489 | 76,307 | 23,135 |
| **Total** | | **52,736** | **2,710,189** | **233,511** |

JARVIS used 69% of the tokens.

## 0.2.0

One run was made with JARVIS on Opus (2026-12-08, a one-route change with 7 role starts). It stopped at QA, had no fix cycle and did not reach the commit.

Tokens for that run, by model tier. Fresh input was under 200 tokens in all.

| Tier | Out | Cache read | Cache write |
|---|---:|---:|---:|
| Opus | 85,873 | 4,284,016 | 270,876 |
| Sonnet | 7,056 | 201,421 | 62,539 |

JARVIS's own line in that run was 41,040 out, 3,602,906 cache read and 87,792 cache write.

A budget of about 1.5 times that measurement was published with 0.2.0 and carried unchanged in the documents of later versions: Opus tier 130,000 out, 6,500,000 cache read and 410,000 cache write; Sonnet tier 11,000 out, 300,000 cache read and 95,000 cache write. It was never enforced, and it does not apply to later versions.
