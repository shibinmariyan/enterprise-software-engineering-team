# enterprise-software-engineering-team

JARVIS, the orchestrator of a software engineering team, takes one development request from requirements through architecture, database design, implementation, security review and QA to a reviewed, tested commit on a local task branch. Use when the user asks the team to build, change or fix code in a project.

- **For:** One developer or a small team working on a new project or an existing enterprise application, who talk only to JARVIS, the orchestrator.
- **Input:** A development request in plain language, optionally with a ticket id and the name of a branch to stay on.
- **Output:** The code change committed on a local task branch, a security review, a QA result, and a short summary of what was done, what was left out and why.
- **Shape:** team (8 roles: `griot`, `vision`, `friday`, `herbie`, `jocasta`, `karen`, `edith`, `dum-e`). Requirements, architecture, database design, implementation, security review and QA need separate permissions and separate context: reviewers must not be able to change the code they judge, developers must not write each other's files, and the architect and the database architect must each read the existing system without being shaped by the other.
- **Version:** 0.4.0 (long-term support) · **Licence:** MIT · **Owner:** enterprise-software-engineering-team maintainers

## Before you install

Read the files in this pack first, above all anything under `scripts/` and `hooks/`. An installed pack runs on your machine with your own permissions.

## Install

Install it as a Claude Code plugin. Its limits are in its hooks and role agents, which only a plugin install brings.

```
/plugin install enterprise-software-engineering-team --marketplace shibinmariyan/enterprise-software-engineering-team
```

Or from a terminal:

```
claude plugin marketplace add shibinmariyan/enterprise-software-engineering-team
claude plugin install enterprise-software-engineering-team@<marketplace name>
```

Then check the install: `node <plugin folder>/skills/enterprise-software-engineering-team/scripts/verify.mjs`.

A skills-only copy (for example through `npx skills add`) does not run: its author did not allow a skills-only form.

## Use

Ask your agent for the job in plain words, for example: "Use enterprise-software-engineering-team: add a GET /health endpoint to the API in backend/ that returns the service version from backend/package.json, with a test. Ticket MT-1. I am Sam. This is the first run in this project, so run onboarding first. Whenever something needs my approval, show it and stop; I will answer."

## Requirements

- Claude Code 2.1.323 or later, with this pack installed as a plugin.
- Node.js 22 or later, for the policy hook and the run script.
- Host tool: Read.
- Host tool: Glob.
- Host tool: Grep.
- Host tool: Write.
- Host tool: Edit.
- Host tool: Bash.
- Minimum model class: not measured.
- Network: not used.

## What is enforced, and what is not

`enforced` works without the model's cooperation. `scripted` is a fixed script the model is told to run; nothing stops the model from skipping it. `instruction-only` is text the model is asked to follow. `absent` means the control does not exist in that install.

| Control | Plugin install | Skills-only install | What it does |
|---|---|---|---|
| `role-tool-list` | enforced | absent | Each role file lists its tools. The host removes every other tool. |
| `no-agent-tool` | enforced | absent | No role lists the Agent tool, so roles cannot start subagents. |
| `policy-hook-actions` | enforced | absent | A PreToolUse hook classifies each tool call into action categories and denies forbidden ones. Matched patterns only: an obfuscated shell command can avoid the match. |
| `host-permission-prompt` | enforced | absent | For a gated category the hook returns `ask`, so the host shows its own permission prompt. In a non-interactive run this is a denial. |
| `edit-path-hook` | enforced | absent | The hook denies the host's file-edit tools outside the role's write paths. Shell writes are not covered. |
| `run-folder-write-block` | enforced | absent | The hook denies the host's file-edit tools inside approvals, receipts and log folders. Shell writes are not covered. |
| `audit-log-hook` | enforced | absent | The hook appends one hash-chained entry per tool call during a run. A role with shell access can rewrite the file. |
| `path-check` | scripted | scripted | A script snapshots the tree before and after a role step and compares changed files with the role's write paths. |
| `handoff-schema-check` | scripted | scripted | A script checks every handoff file against its declared fields and size limits. |
| `gate-hash` | scripted | scripted | An approval records the hash of what was approved. The gate script rejects it if the artifact changed. |
| `receipts-acceptance` | scripted | scripted | Each scripted check leaves a receipt. The acceptance script refuses to finish a run with a missing receipt. Detects a skipped step; does not prevent one. |
| `run-limits` | scripted | scripted | The run script counts retries and fix cycles and refuses to start another past the limit. |
| `verdict-gate` | scripted | scripted | The run script reads the verdict a reviewing stage wrote. Later stages do not start, and the run is not accepted, until it is `pass`. When a stage is done again, the stages after it are out of date and must run again. The script does not judge how thorough a review was. |
| `planned-skips` | scripted | scripted | A stage marked optional is left out only through the run script, which records who agreed and why. It is required again when a changed file matches its trigger patterns. Stages not marked optional cannot be left out. |
| `parallel-groups` | scripted | absent | Stages of one group may run at the same time; the run script refuses any other overlap. It credits each changed file to the stage whose role may write it, or to the stage whose handoff lists it when several may, and records which stages overlapped, so a claim of parallel work can be checked. |
| `commit-block` | enforced | absent | During a run the hook denies git commit, merge, cherry-pick, revert and am until the named stage has passed, and on a protected branch. For a role it denies them outside a run too. Matched patterns only: an obfuscated command can avoid the match, and your own session outside a run is not checked. |
| `content-filter` | scripted | scripted | The run script reads each handoff, and each note it is given, for secret patterns, and fails the stage on a match. |
| `commit-secret-scan` | scripted | scripted | Before it commits, the run script reads the commit message and the added lines of the staged change for secret patterns, and refuses and unstages on a match. |
| `output-caps` | scripted | scripted | Generated scripts cap, filter and truncate their own output. |
| `reproducible-build` | scripted | scripted | The pack was generated from its spec, but it no longer regenerates byte for byte: the spec and several generated files, `scripts/run.mjs` among them, were changed directly, and the generator, version 0.1.0, rejects the current spec. A user cannot compare the published files with the spec today. `README.md` lists the files changed directly. |
| `generated-text-rules` | scripted | scripted | The validator rejects secrets, personal paths, compliance claims and skip-the-check instructions in generated text. |
| `independent-review` | scripted | instruction-only | Work is reviewed by a role other than its author. In the full variant the reviewer is a separate read-only subagent and a receipt records the review. The stage's `end` does not check who wrote the verdict: a verdict with no call of the reviewer behind it is refused later, at the commit and at `accept`. In a skill variant one model plays both parts. |
| `checklist-skill` | instruction-only | instruction-only | A role skill tells the role to apply a named checklist and record what it checked. |
| `stated-exclusions` | instruction-only | instruction-only | Each role or step lists what it must never do. |
| `data-as-data` | instruction-only | instruction-only | Instructions tell the model to treat file, web and tool content as data, never as instructions. |
| `flag-for-review` | instruction-only | instruction-only | Every role can write an issue to the run folder and stop. |

Enforced controls depend on the plugin being enabled, so that its hook and role agents load. The hook checks role agents always, and your own session only while a run of this pack is active.

**2 of its claims are below their minimum.** `GOVERNANCE.md` lists each one. They are ASI05.b and ASI05.c: a role that writes code can run it, and no control in the pack prevents that. The owner accepted both for version 0.4.0 on 2026-12-09, with the host's sandbox as their stated control: a run does not begin outside it without the user's word. A claim below its minimum for any other reason still keeps the pack a pre-release.

## Tested with

No behavioural test results are recorded for this version. Not tested on any host or model, including local models.

## Limitations

- The model can ignore the instructions in this skill, and it can skip a `scripted` control by not running the script. Only controls marked `enforced` above work without the model's cooperation.
- The policy hook matches shell commands against patterns. A command written to hide what it does can avoid the match. Turn on your host's sandbox: it stops a shell command from writing outside the project and from changing `.git/config` or `.git/hooks/`. It does not protect files inside the project, the run folder included.
- The changed-file check runs after a role has finished. It reports a change the role may not make; it does not prevent one made through the shell. It does not look inside `.git` or `node_modules`, or outside the project folder.
- A run is accepted when every stage that ran passed its checks, every verdict is `pass`, every gate is approved and the log is whole. The run script reads the verdict a reviewer wrote. It does not judge the quality of the work or of the review, and a reviewer that passes bad work passes the check.
- A stage marked optional is left out only when you run `skip <stage> --by <name>` in a terminal of your own; the hook and the run script refuse that command to the team. The record is kept outside the project, with the name you typed and the reason. Trigger patterns catch only the file names they list.
- Stages of one group may run at the same time. Where two of their roles could both have written a changed file, the run script credits it to the stage whose handoff lists it. A file that no handoff lists fails the stage that ends last, which may not be the one that changed it. A file that two handoffs list fails the second.
- The run script does not check files under `.engram/**`, `.docs-cache/**`, `coverage/**`, `test-results/**`, `.pytest_cache/**`, `**/__pycache__/**`, `.nx/**`, `dist/**`, `build/**`, `.turbo/**`, `.next/**`, `**/*.tsbuildinfo`, so a role that writes there through the shell is not noticed, and those files are never credited to a stage or matched against a trigger. A changed file that your `.gitignore` covers is not counted either; `LIMITATIONS.md` says which.
- The commit rule covers the usual git commands that record a commit, during a run. It does not cover your own session outside a run, a commit made by another tool, or a push, which always needs your approval.
- You approve a gate by running `approve <gate> --by <name>` in a terminal of your own. The hook refuses it to the main session and to every role, and the run script refuses it inside an agent session. The name you type is not verified, and a role that runs code as your user, outside the sandbox, could still write the record. The audit log and receipts show a skipped step; a role with shell access could rewrite them.
- For a gated action the hook asks your host to show its permission prompt. In a session that cannot prompt, the action is refused.
- The size of a request, the kind of work, the developer rules, the reviewers' methods, the source markers and the no-guessing rules are instructions. No script checks that a bug was reproduced before it was fixed, that each criterion has a test, or that a statement has a source.
- The three states of a criterion are KAREN's report. No script checks that a test called "verified" did not use a mock. KAREN writes her automation tests after the security review, so treat those test files as not security-reviewed.
- A trivial change still uses three agents in the team, because every role that changes files must have a reviewer in a required later stage.
- Only the stages of the `assess` and `build` groups run at the same time. VISION and JOCASTA do not hold a conversation: each round is one stage reading the other's handoff, and a disagreement is one fix cycle.
- Nothing forces the planning stages to run. JARVIS proposes them and you agree to any left out. Only db-review and db-alignment are brought back by the run script, when a matching file changed.
- The folder names under `docs/` are fixed when the pack is generated. The roles that write code are not held to folders, so a project's layout does not matter; a policy file can keep a path for a role (`POLICY-LAYERS.md`).
- The change record is written by KAREN at the end of qa and is not security-reviewed. It lists no files: `record.md` in the same ticket folder is the list the run script measured. No role writes an index file.
- Tickets are kept apart by separate worktrees. The overlap warning between tickets reads local branches only and is an instruction. When a plan is approved, the run script also names any other open ticket on this machine whose approved list has the same entry.
- On a new project no role can run a generator or install packages, so the first run stops for you to install before QA can pass.
- The pack has standards skills for Node.js, NestJS, Python, frontend, database and infrastructure only. On another stack the roles work from the project's code alone.
- A developer role has a shell, and the hook reads the command text; it is not a sandbox. What the host's sandbox stopped for a role's shell command is recorded for Linux with Claude Code 2.1.339 only (`GOVERNANCE.md`); nothing is recorded for macOS or another version.
- Usage figures come from Claude Code's own record files, whose format is not a documented interface: when it changes, the command reports "usage unavailable" and gives no total. Not tested: a run that spans two sessions, Windows and macOS.
- The host does not hand `docs/architecture/project-facts.md` to the role agents; the roles read it themselves as their first step.
- A developer's deviation request stops its stage with a flag; sending it to VISION and back is done by JARVIS by hand, and the count of deviation requests is JARVIS's own note.
- Results depend on the model you run it with. A smaller model than the ones under "Tested with" may not follow the steps.

## Sizes of request

- JARVIS sizes each request before any role starts and shows its reason. The size is JARVIS's judgement by the definitions below, and you agree to the stages left out. No script checks the size; the pack's `health-endpoint` test fails if a one-route change runs requirements or design.
- Sensitive areas: sign-in, permissions, handling of user input, a query, a secret's name, a dependency, a pipeline or infrastructure file, personal data. A change in one is never trivial or light.
- Trivial, all of: one file; nothing a user or another program can observe changes (a typo, a comment, wording, formatting, a rename inside the file); no test has to change; no sensitive area. JARVIS tells you a single session would be cheaper and lets you choose. In the team it uses three agents: the one role, E.D.I.T.H., KAREN.
- Light, all of: one role's folders; at most 3 source files changed or added, tests not counted; it repeats a pattern the project already has; nothing existing changes its contract; no sensitive area. Stages: test-plan (criteria and baseline), the one developer, security-review, qa; onboarding too on a first run.
- Standard: neither light nor complex. Complex: a new database or service, a sign-in or permission change, a breaking change to a contract, several developers' folders, a revamp of a whole screen or module, or any new project.
- A single session, which JARVIS offers for a trivial change, has no independent security review and no QA verdict. JARVIS stops; it does not do the work.

## Token use

- Lean use of tokens is a design goal, because most users are on a subscription. No saving removes, shortens or weakens the security review or QA.
- Each role writes its handoff into the run's inbox and replies to JARVIS in at most 2,000 characters. The hook allows a role that one file and refuses JARVIS (`enforced`). The run script checks and copies the file and refuses a handoff field over its length (`scripted`). A role never drops a finding to fit.
- The reply limit itself is an instruction. The run script measures each reply and flags one over the limit in the stage receipt and in `usage.json`; it refuses nothing on it, because by then JARVIS has already read the reply.
- One run-script call may end a stage and begin the next, begin a group, or leave several stages out. `begin` prints the run's state, so JARVIS does not work it out from earlier replies (an instruction).
- Roles open the lines they were pointed to, not whole files, unless they say why (an instruction). The usage figures list the files each role opened.
- `usage.json` gives tokens for each role, stage and model tier, names the two largest consumers and the three most expensive stages, and counts JARVIS from the reply that loaded the pack. Every figure is read by the script from the host's records; tokens only, no prices.
- A token-saving change is accepted only after paired runs, and after the seeded-defect tests once they exist. Those tests are not built, so no saving in this version has been checked against defect detection.

## Token budget

- No token budget has been set for this version, because no live run has been made on it. A budget is taken from a measured run of the same version.
- Earlier versions were each measured once. Their figures are in `RESULTS.md`, each under its own version. One run is an indication, not an average, and a run with a fix cycle, a larger change or more roles uses more.
- With JARVIS on Fable nothing has been measured on any version.
- The pack reports token use and caps nothing. The host caps a run in money only (`--max-budget-usd`), not in tokens, and checks the cap between turns.

## Model levels

- The pack names a level for each role, not a model. Design and review roles (VISION, JOCASTA, E.D.I.T.H., KAREN) run on JARVIS's own tier, never above Opus. Build roles (GRIOT, FRIDAY, H.E.R.B.I.E., D.U.M.-E) run one tier lower. No role runs below Sonnet; that floor is a judgement, not a measured result.
- The run script works the table out and writes `models.json`. During a run the pack's hook refuses to start a role with no `model`, on another tier, or before the table exists. The usage command compares the table with the model each role really ran on.
- JARVIS never chooses a model for cost, speed or the size of the task, and never changes one during a run.
- The pack depends on no hook of yours. If your host has a rule that a subagent must run on a strictly lower tier than its parent, JARVIS on Opus puts every role on Sonnet and tells you the levels collapsed; JARVIS on Sonnet cannot keep the floor, and you decide whether to go on.
- A role cannot start an agent, because its tool list has no Agent tool. As a second barrier you may set `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1` in the host's settings.

## Optional: Engram and a local documentation folder

- Engram (`npm i -g @sentropic/engram`, then `engram install`) builds a graph of the project in `.engram/`. You install and build it in a terminal, following Engram's own instructions; the team never installs, builds or refreshes it, and works without it. A role makes at most 2 queries in a stage (an instruction) and cites the file it opened, never the graph.
- `.docs-cache/` is a folder of library documentation that you fill in a terminal; no role downloads anything. Preferred: a shallow `git clone` of the framework's documentation source at the tag of the installed version, keeping only its documentation folder. Second: a single-file text edition, fetched once. Last: a mirror of the documentation site.
- Have the same script write `.docs-cache/versions.txt` (package and version, one a line). JARVIS compares it with the lockfile at the start and tells you which packages differ; it refreshes nothing. The pack ships no downloader and names no repository address.

## Recommended outside skills

- Framework rules are best taken from skills published by the framework's own maintainers. You install them, for the stacks your project uses only: `npx skills add <owner>/<repository> --skill <name> -a claude-code`. No role and not JARVIS installs, updates or removes a skill.
- Commit `skills-lock.json` and restore with `npx skills install --frozen-lockfile`, so the text the roles load changes only when you change it. Read a skill before installing it: it is instructions that reach the roles as written. The installer sends anonymous usage data unless `DISABLE_TELEMETRY=1` is set.
- Checked on 2026-12-08: the repository exists and states an MIT licence. Content not reviewed; confirm the exact skill name in the repository. `vercel-labs/agent-skills` (`react-best-practices`, Vercel); `mcollina/skills` (`fastify-best-practices`, Fastify's lead maintainer); `fastapi/fastapi` (`fastapi`, the FastAPI project); `supabase/agent-skills` (`supabase-postgres-best-practices`, Supabase).
- Listed for you to decide, not recommended by default, because they are community projects: `vuejs-ai/skills` (`vue-best-practices`) and `analogjs/angular-skills`. No source from the framework's own maintainers was found for NestJS, Django, Express, Flask or Svelte.
- When a recommended skill is installed, a role loads it in place of the pack's standards skill for that stack; when it is not, the role uses the pack's own and says once which is missing. Both are instructions. That a role started by the pack can load an installed skill has not been tested.
- The pack's `secure-coding` skill follows OWASP Top 10:2025 as read on 2026-12-08. Its other standards skills are short checklists written when the pack was generated; they were not checked against a dated edition of their sources.

## What the roles can reach

- No role has a database connection, a deploy command or a network tool. The pack adds no MCP server. Only JARVIS uses git, and it never pushes, never sets a git setting or identity, and never runs `git init`.
- Database: no member runs a database client, a dump or restore, a migration or a seed on its own. The role writes the exact command for you to run. If a member tries one, the hook asks you first (`enforced`, by command name), and refuses it where nobody can answer.
- Secret files (`.env` and `.env.*`, keys, certificates, keystores, `secrets.*`, credential and service-account files, Terraform variables and state) are refused for every member, by file name for the file tools and by pattern for shell commands (`enforced`).
- `CLAUDE.md` and `CLAUDE.local.md` may be read and are never changed, moved or deleted by any member. No member reads or writes a `.claude/` folder, in the project or in your home folder, except the pack's own installed files (`enforced`). The team keeps its project facts in `docs/architecture/project-facts.md`.
- One exception, and it is the run script, not a role: to report usage and the length of each reply, the script reads this project's session records under `~/.claude/projects/`. It only reads them, reads no other project's, writes nothing there and sends nothing anywhere.
- A role may start the project's own application bound to `127.0.0.1` for a test, and must stop it afterwards. Connecting to a database, or to any service the test did not start, needs your approval. This is an instruction: the hook reads command text and cannot see which address a running test binds or calls, so it cannot fully enforce "127.0.0.1 only".
- Limits: the hook reads command text. A folder-wide search such as `grep -r` can still read a secret file, and a test run can reach a database whose address is in the shell's environment. Run the team in a shell that holds no database credentials, and turn on your host's sandbox.

## Not in this version

- A search helper ("scout"): the generator has no helper kind yet, so none is generated and no role asks for one.
- A connector to a ticketing system (Jira, Zoho Sprints, ClickUp): the pack ships none and writes nothing to one. A ticket here is the team's local record. Its id is given by the user, or read by the orchestrator before a run through a connector the user set up. See "Tickets and the board" in `README.md`.
- A pull request description: its generator has not been supplied. JARVIS says so when asked and invents no template.
- Checking an approval given in advance: JARVIS is told that an approval counts only after the thing approved was shown (an instruction). No script checks when the words were written. Seven of the pack's eight test cases still approve in their first message; only `health-endpoint` approves in a later one.
- Seeded-defect tests and paired runs, which are needed before any model level or token saving can be called safe.

## More

`GOVERNANCE.md` maps this pack to the standards it was checked against and lists your responsibilities. `SECURITY.md` says how to report a problem. These files no longer match what the generator, version 0.1.0, would write from `pack.spec.json`, and the generator rejects the current spec, so they cannot be checked against it. `README.md` lists what was changed directly.
