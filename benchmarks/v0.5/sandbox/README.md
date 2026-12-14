# smsai sandbox

Test the smsai installer and team on a copy of a real project, in Docker. The project is not changed.

`sandbox.sh` does the following:

- Copies the project into an image. The default application workspace is `/var/www/html/inapp/metaltech/metaltech-omega2/metaltech`, inside the user-selected Git repository `/var/www/html/inapp/metaltech/metaltech-omega2`; change it with `--source` or `SMSAI_SANDBOX_SOURCE`.
  - It copies tracked and untracked files that git does not ignore.
  - `.env*` files, keys and certificates are not copied.
- Installs Claude Code, Codex, Copilot CLI and OpenCode in the image, at the same versions as this machine. Use `--latest` for the newest versions.
- Installs the project's dependencies.
- Installs smsai from this checkout with `npm pack`.
- Runs `smsai setup` in each new container, then runs a task.
- Copies the results to `~/.smsai-sandbox/results/<time>-<task>/<host>/`.

## First use

```bash
cd benchmarks/v0.5/sandbox
./sandbox.sh build                  # first build takes a while; later builds reuse cached layers
./sandbox.sh login --hosts all      # sign each host in once (see below)
./sandbox.sh auth-status --hosts all
```

## Sign-in

`login` runs each host's own sign-in inside the sandbox:

| Host | Command it runs | What you do |
|---|---|---|
| Claude Code | `claude auth login` | Open the URL, approve, and paste the code back. |
| Codex | `codex login --device-auth` | Open the URL and enter the code. |
| Copilot CLI | `copilot login --device-code` | Open the URL and enter the code. If asked, keep the token in the plain-text file, because the sandbox has no keychain. |
| OpenCode | Nothing by default | The default free `opencode/*` models need no account. To use a provider's models instead, add `--opencode-provider <id>` (for example `github-copilot`), then open the URL and enter the code. |

The sign-ins are saved in the Docker volume `smsai-sandbox-auth`. They are not saved in the image or in your home folder. Every later run uses them, including parallel runs. If a host refreshes a token during a run, the new token is saved back. `./sandbox.sh logout` deletes the volume.

Other ways to sign in:

- **Environment variables.** These are passed in by name when set: `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`), `OPENAI_API_KEY`, `CODEX_API_KEY`, `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` and `GITHUB_TOKEN`. For Copilot, use a fine-grained token with the "Copilot Requests" permission.
- **`--auth-from-host`.** This copies this machine's Claude, Codex and OpenCode sign-in files into the container, and they are removed with the container. A token the container refreshes can sign out the CLI on this machine, so `login` is the safer choice.

## Run tasks

```bash
./sandbox.sh tasks                                            # list the task presets
./sandbox.sh run  --task fixture-medium --hosts all --parallel # one container per host, all at once
./sandbox.sh run  --task metaltech-simple --hosts codex,opencode
./sandbox.sh chat --task metaltech-complex --hosts claude      # interactive; you answer the approvals
./sandbox.sh shell --hosts all                                 # a shell with smsai installed; start a host yourself
./sandbox.sh run  --prompt "Use smsai to ..." --hosts copilot --check "npx jest --ci"
```

- **`fixture-*`** runs the V5-01 benchmark prompts from [the Claude benchmark](../../../docs/v0.5-claude-benchmark.md) on the synthetic fixture.
- **`metaltech-*`** runs on the copied application workspace. Its `apps/` and `libs/` paths are relative to `metaltech/` in the source repository. `metaltech-assess` follows the read-only V5-06 pattern from [the Codex verification](../../../docs/v0.5-codex-verification.md).
- **`run`** works unattended:
  - Claude runs with `--dangerously-skip-permissions`.
  - Codex runs with `--dangerously-bypass-approvals-and-sandbox --dangerously-bypass-hook-trust`.
  - Copilot runs with `--allow-all --no-ask-user`.
  - The container is the sandbox, and smsai's policy hooks still apply.
  - smsai has steps that only you may take, from a terminal the agent did not start. They are `allow-unsandboxed` (always needed here, because the container has no host sandbox), `skip`, `approve` and `accept`. An unattended run stops at the first of these and is reported as `STOPPED-AT-GATE`, not as a failure.

### Going through the human-only steps

```bash
./sandbox.sh chat --task fixture-medium --hosts codex   # terminal 1: the agent
./sandbox.sh approve --hosts codex                      # terminal 2: when the agent prints a command for you
```

`approve` opens a shell in the running container, in the target repository, with `$R` set to the smsai runner. Run the command the agent printed, for example `node $R allow-unsandboxed --by shibin`. Then type `exit` and tell the agent to continue.

### Models

The defaults are below. Change them with `--model host.tier=id`, which you can repeat.

| Host | `opus` tier | `sonnet` tier |
|---|---|---|
| Codex | `gpt-6.1-sol` | `gpt-6-luna` |
| Copilot | `inherit` | `inherit` |
| OpenCode | `opencode/big-pickle` (free) | `opencode/mimo-v2.6-flash-free` (free) |

- Claude Code uses its own model names.
- The OpenCode defaults are free models that need no sign-in. Others that answered here: `opencode/flint-v1.1-free`, `opencode/hy4-flash-free` and `opencode/nemotron-3.5-super-vl-free`. `opencode/deepseek-v4.1-flash-free` returned a server error. Free models are weaker at multi-step tool use, so a run may stop earlier or need more retries than on a paid model. List them all with `opencode models opencode`.
- The orchestrator runs on the host's `opus` model unless you pass `--session-model`. On Codex the prompt also states that model, because the smsai skill asks the user to confirm it before JARVIS takes the opus tier.
- `inherit` keeps the session's model. The tier is recorded but not enforced.

## Results

Each host's folder contains:

| File | Contents |
|---|---|
| `summary.json` | `outcome` (PASS, STOPPED-AT-GATE, FAIL, TIMEOUT or NO-CHECK), `waiting_on` (the step it stopped at), the agent and check exit codes, the number of policy denials during the run (doctor's self-test is not counted), the number of changed files, and image metadata. |
| `agent.log` | The agent's output. |
| `diff.patch` | All changes since the `sandbox-baseline` tag. |
| `check.log` | The acceptance check output. |
| `trace.jsonl` | Each hook decision. |
| `agent-team/` | smsai run records. |
| `setup.txt`, `doctor*.txt` | Output of `smsai setup` and `smsai doctor`. |

`run` prints a table of the results at the end.

## Notes

- Containers run as the `node` user with all Linux capabilities removed and `no-new-privileges`. No host folders or Docker socket are mounted. The network is available, because the hosts need their model providers.
- After you change smsai, run `./sandbox.sh build` (`run`, `shell` and `chat` also build by default). Only the smsai layers are rebuilt. `--rebuild` rebuilds everything; `--no-build` requires matching source-path/revision labels, a clean image source snapshot, and a clean source working tree; older or mismatched images must be rebuilt. Reuse also compares the current packed SMSAI payload and Dockerfile/entry/fixture hashes, so application HEAD alone cannot admit an older SMSAI build. Packing for this check is offline and disables package scripts.
- `./sandbox.sh clean` removes the image and any containers kept with `--keep`.

Offline launcher regressions (no Docker daemon, provider calls or benchmark runs):

```bash
python3 benchmarks/v0.5/sandbox/provenance.test.py
```
