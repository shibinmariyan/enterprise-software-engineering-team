# Policy layers

Policy layers let an organisation and a project adjust what this team may do, without regenerating the pack. The hook and the run script read the same files, so they always agree.

Status: added directly to the pack, on top of 0.4.0-pre.1. It is not in the generator, so regenerating the pack removes it: after a regeneration, apply this change again.

## The four layers

| # | Layer | File | Who writes it | What it may do |
|---|---|---|---|---|
| 1 | Pack | `hooks/policy.json` | the pack | the baseline |
| 2 | Organisation | `~/.agent-team/policy/enterprise-software-engineering-team/org.json` | an admin, on each developer's machine | tighten anything; loosen within the limits below |
| 3 | Project | `agent-team.policy.json` in the project root, committed to git | the team | tighten anything; *request* a loosening |
| 4 | Your approvals | `~/.agent-team/policy/enterprise-software-engineering-team/projects/<hash>.json` | the `approve` command, never by hand | turns a project request on, for you, on this machine |

Layers apply in that order. The project file applies last, so it can take back anything the organisation file gave.

A request in the project file does nothing until each developer approves it. This is deliberate: a file in the repository can be changed by a pull request or by a role's shell command, so it is never trusted to widen anything on its own.

## The fixed floor

No file can change these:

- A level can only be raised (`allowed` → `gated` → `forbidden`). The one exception is `package-install`, which may be lowered to `allowed`.
- `secret-access` and `privilege-change` stay forbidden. `deploy`, `publish`, `vcs-remote`, `spend`, `database` and `network` stay gated or stricter.
- A role that does not write code today cannot be given write paths. JARVIS cannot be given any.
- The files reserved for one role stay reserved: pipeline and repository tooling files for DUM-E, and each role's own folder under `docs/`. No write path reaches them for another role. Container and deployment paths are reserved for DUM-E too, and are the one part of the list a file may take a path off.
- A new write path cannot start with a wildcard, leave the project, or reach `.git`, `.claude`, `.claude-plugin`, `.agent-team`, `node_modules`, a secret path or a protected path.
- No member of the team may change a policy file or approve a request.

## File format

Every key except `version` is optional.

```json
{
  "version": 1,
  "note": "Free text for people. The team does not act on it.",
  "levels": {
    "*": { "package-install": "forbidden" },
    "herbie": { "network": "forbidden" }
  },
  "writePaths": {
    "herbie": { "remove": ["**"], "add": ["apps/expense-api/**"] }
  },
  "reservedPaths": {
    "friday": { "add": ["apps/web/**"] },
    "dum-e": { "add": ["ops/**"], "remove": ["deploy/**"] }
  },
  "forbiddenPaths": ["backend/legal/**"],
  "secretPaths": ["config/prod/**"],
  "protectedBranches": ["release"]
}
```

| Key | Meaning | Tightens or loosens |
|---|---|---|
| `levels` | the level of an action category for one role, or for every role with `"*"` | raising tightens; lowering `package-install` loosens |
| `writePaths.<role>.remove` | a path the role may no longer write; must be one it has | tightens |
| `writePaths.<role>.add` | a new path the role may write | loosens |
| `reservedPaths.<role>.add` | a path only this role may write | tightens |
| `reservedPaths.<role>.remove` | a container or deployment path the pack keeps for the role, opened to every role that writes code | loosens |
| `forbiddenPaths` | paths no role may change | tightens |
| `secretPaths` | paths treated as secret files: no read, no edit | tightens |
| `protectedBranches` | more branches JARVIS may not commit on | tightens |

### Write paths

Three roles that write code (`herbie`, `friday`, `dum-e`) have one write path in the pack, `**`: they are not held to folders, because a project's layout is its own. Their limits are the approved file list, the reserved files and the fixed floor.

`karen` gives the QA verdict, so she is held to test files, in any folder: `*.test.*`, `*.spec.*`, `*.e2e.*`, `*.e2e-spec.*`, `*.cy.*`, `test_*.py`, `*_test.py`, `*_test.go`, `conftest.py`, `playwright.config.*` or `cypress.config.*`, or a file in a folder named `e2e`, `tests`, `test`, `__tests__`, `cypress` or `playwright`. If your project names its tests another way, add the path for her here.

To hold one of them to folders, remove `**` and add the folders. Removing tightens and needs no approval. An addition in the project file is a request, as before. A role whose list is empty can write nothing.

The other roles write only their own folders under `docs/`.

### Reserved paths

A reserved path is written by the roles it names and by no other, whatever their write paths say. The pack reserves pipeline, container and deployment files for DUM-E, each role's documents for that role, and its own records for nobody ([README.md](README.md#who-may-write-what)).

**Keep a path for a role** with `add`. In a workspace this gives each developer role its own applications:

```json
{ "version": 1, "reservedPaths": { "herbie": { "add": ["apps/api/**"] }, "friday": { "add": ["apps/web/**"] } } }
```

This tightens and needs no approval. Name two roles for one path by giving it under both. A path you add is checked beside the pack's own list, never in place of it: keeping `.github/**` for H.E.R.B.I.E. does not let H.E.R.B.I.E. write a pipeline, it only stops everyone.

**Take a path off the pack's list** with `remove`, when your project uses the name for application code. Only the container and deployment paths can be taken off: `**/Dockerfile`, `**/Dockerfile.*`, `**/*.dockerfile`, `**/.dockerignore`, the compose file names, `**/*.tf`, `**/*.tf.json`, `**/*.hcl`, `infra/**`, `terraform/**`, `k8s/**`, `kubernetes/**`, `helm/**`, `charts/**`, `deploy/**` and `docker/**`. Give the path exactly as the pack has it. This loosens: in the organisation file it takes effect directly, and in the project file it waits for your approval.

Pipeline and repository tooling files cannot be taken off, because a pipeline runs with the repository's secrets and a git hook runs on every developer's machine. Neither can a role's documents or the pack's records.

Roles: `griot`, `vision`, `friday`, `herbie`, `jocasta`, `karen`, `edith`, `dum-e`, `orchestrator` (JARVIS).

Categories: `database`, `delete-outside-scope`, `deploy`, `local-write`, `network`, `outbound-message`, `package-install`, `privilege-change`, `publish`, `read`, `secret-access`, `spend`, `vcs-local`, `vcs-remote`.

## Commands

Run these in a terminal, in the project folder. `<pack>` is where the plugin is installed.

```
node <pack>/skills/enterprise-software-engineering-team/scripts/policy-layers.mjs show
node <pack>/skills/enterprise-software-engineering-team/scripts/policy-layers.mjs approve
```

- `show` prints the three file locations, every change in effect and which file made it, every request still waiting, and every problem.
- `approve` prints the same, then asks you to type `yes`. It works only in a real terminal.
- During a run, JARVIS can print the same report with `node scripts/run.mjs policy`.

## When a file is wrong

A file that is not valid JSON, has an unknown key, names an unknown role, or tries to go below the floor is a problem. While any problem exists:

- the hook blocks every call the team makes and names the problem;
- the run script refuses every command except `policy`;
- your own session, outside a run, is not affected.

Fix the file, or remove it, and the team works again.

## How to test it

1. In a test project, create `agent-team.policy.json` with `{"version":1,"forbiddenPaths":["backend/legal/**"]}` and run `show`. It lists one tightening.
2. Start a run and ask for a change under `backend/legal/`. The hook refuses the edit.
3. Add `"writePaths":{"herbie":{"remove":["**"],"add":["apps/expense-api/**"]}}` and run `show`. It lists one tightening and one request, not in effect. Until you approve, H.E.R.B.I.E. can write nothing.
4. Run `approve`, type `yes`, run `show` again. The request is now in effect.
5. Add `"levels":{"herbie":{"secret-access":"allowed"}}`. `show` reports a problem and the team is blocked until you remove it.

The automated tests are in `tests/policy-layers.test.mjs`. Run them with `npm test`.

## What this does and does not guarantee

- The rules above are checked by code on every tool call, with no model involved.
- The files under `~/.agent-team/` are outside the project, but a role runs as your user. The hook refuses the direct routes to them (a file tool, a command that names them, the `approve` command). A role that runs its own code can still reach them unless the host sandbox is on. Treat layers 2 and 4 as a guardrail, not as prevention.
- A change to a layer file takes effect on the next tool call, including in the middle of a run. Each audit log entry records the hash of the layers in force, so a change during a run is visible afterwards.
- `GOVERNANCE.md` describes the pack's own policy. It does not change when a layer tightens or loosens something. `show` is the record of what is in force on a machine.
