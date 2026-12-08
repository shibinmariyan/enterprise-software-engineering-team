# Changelog

## Unreleased

- Tests: the pack now carries tests for its hook and run script (`tests/regression/`), run against the published files, with the harness they share. `npm test` runs them with the policy layers tests. A workflow runs `npm test` on Node 22 for every push and pull request. The larger regression suite follows once the secret-scanning exception below is on the default branch.
- New cases, `tests/regression/hidden-commands.test.mjs`: a command that hides what it runs is asked about for a role and refused for the main session during a run. No test covered that decision before.
- `README.md`: a Tests section, the test count, and `tests/` and `.github/` in the list of files written by hand.
- `.github/secret_scanning.yml` leaves one file out of secret scanning: `tests/regression/fixtures/secret-samples.mjs`, which holds made-up samples for the pack's own secret scan.

## Unreleased

- Policy layers: an organisation file, a project file (`agent-team.policy.json`) and per-developer approvals adjust the pack's policy inside a fixed floor. See `POLICY-LAYERS.md`. New: `scripts/policy-layers.mjs` (`show`, `approve`), `run.mjs policy`, `tests/`. Changed: `hooks/policy.mjs`, `scripts/run.mjs`.
- This change was made directly in the pack and is not yet in Agent Factory. Do not regenerate the pack over it.

## 0.4.0-pre.1

- Generated from `pack.spec.json` with Agent Factory 0.1.0, catalog 0.1.0.
- The roles are the same as in 0.3.0. The hook and the run script gain what is listed below.
- `GOVERNANCE.md` now splits each item into claims, one for each thing that could happen. A claim's label is that of its strongest control whose tests have a recorded pass, and an item takes the label of its weakest claim. Before, an item took the label of its strongest control, with no test result behind it.
- Most items are labelled lower than in 0.3.0. LLM06 and LLM08 stay `scripted`. No control was removed or weakened: the documents said more than the tests show.
- From `enforced` to `scripted`: ASI02, ASI04, ASI07, LLM02, LLM04.
- From `enforced` to `instruction-only`: ASI01, ASI03, ASI05, ASI10, LLM01, LLM03, OSPS Baseline. Each has a claim that only an instruction covers.
- From `scripted` to `instruction-only`: ASI06, ASI08, ASI09. Each has a claim that only an instruction covers.
- From `enforced` to `unproved`: LLM10 (no test yet shows that the review stage is required).
- From `scripted` to `unproved`: LLM07, ASVS, OWASP Top 10 and CWE Top 25 (no test yet shows that the review stage is required).
- 10 of the 58 claims are below their minimum, which is set from what each event costs if it happens. This and later versions are pre-releases until that number is zero.
- New in `GOVERNANCE.md`: a threat model, a column for an install with the host's sandbox on, and the tests behind each label.
- The sandbox was tested for the first time (Claude Code 2.1.339 on Linux). It stopped a shell command from changing `.git/config` and `.git/hooks/` and from writing outside the project. It did not stop a write inside the project, the run folder included. The documents no longer call the sandbox a full control.
- The run script checks at `start` and at each `begin` whether it is inside the sandbox, and `status` prints the result.
- The hook refuses a shell command that asks to run outside the sandbox: from a role always, from the main session during a run.
- `verify.mjs --sandbox` prints what your settings files say about the sandbox. You run it in a terminal; the hook refuses it to the team during a run.
- New: `run.mjs commit`. During a run the commit is made by the run script and not by J.A.R.V.I.S. It takes no arguments and reads the message from `commit-msg.md` in the run folder, so a message may have several lines and any punctuation. It stages exactly the files the stages of the run changed, deletions included, and nothing else. It refuses before QA has passed, on a protected or wrongly named branch, and when the run's log does not check out.
- New: before it commits, the run script reads the message and the added lines of the staged change for secret patterns. On a match it unstages, refuses, and names the file and line, never the value. It uses the same patterns as the handoff check.
- During a run the hook now refuses `git add` and `git commit` to J.A.R.V.I.S.
- A reason no longer travels on the command line, where the hook refused any punctuation: J.A.R.V.I.S. writes it to `notes/skip.md` or `notes/flag-<stage>.md` in the run folder and the run script reads it once.
- Fixed: a role was refused `ls`, `cat` and `grep` on its own code when a path held a word such as `approvals` or `ACTIVE`, with a false reason. The hook now decides from the paths a command names. A role's command that holds a command substitution (`$(...)` or backticks) is refused, where before the hook asked you.
- Fixed: the secret check missed a database address with a password, an Azure Storage or Service Bus connection string, a Stripe key and a Google API key. It now knows them, in a handoff, a note, a commit message and a staged change. An address whose password is a stand-in (`${VAR}`, `<password>`, `***`, `changeme`) is not taken for a secret. The check is by shape: a secret in a form no pattern knows is not seen.
- Fixed: the run folder showed in `git status`. `start` now adds `.agent-factory/` to `.git/info/exclude`, a file of your repository that is not committed. Your `.gitignore` is not touched.
- Fixed: a build cache written during a stage failed the stage. The run script no longer checks `.nx/`, `dist/`, `build/`, `.turbo/` and `.next/` at the top of the project, or any `*.tsbuildinfo` file. A role that writes there through the shell is not noticed, and those files are not committed by the pack.
- New: the hook refuses a role's plain shell write outside its write paths (`sed -i`, `cp`, `mv`, `rm`, `tee`, `touch`, `mkdir`, a redirect), with the same message its file tools get. It reads only a target written out in full. A wildcard, a variable or a script is not read here: the run script's changed-file check finds that change when the stage ends, and does not prevent it.
- Data handling: the 30 days of retention is the author's stated period. Nothing in the pack deletes anything, and the document now says so. "Must never store" is labelled as an instruction.
- The source of the OSPS Baseline is now the page of the version used.
