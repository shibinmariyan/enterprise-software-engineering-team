#!/usr/bin/env node
// This pack's policy hook. The host runs it before every tool call and gives it the call as JSON on standard input.
// It decides from hooks/policy.json, which was generated from the pack's spec. It never runs the call itself.
// Limits: shell commands are matched against patterns, so an obfuscated command can avoid the match.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verify, baseline, mark, busy, hadToken, readActive, setActive, clearActive } from './protect.mjs';
import { makeClassifier, segments, normalise, pathWords, couldBe, hasSubstitution, writeTargets } from './classify.mjs';
import { effective, mergedPolicy, viewOfPolicy, PROJECT_FILE } from '../skills/smsai/scripts/policy-layers.mjs';
import { INTERNAL_TOOLS } from './tool-names.mjs';
import { lifecyclePending, readLifecycle, finishLifecycle } from '../skills/smsai/scripts/lifecycle-transaction.mjs';
import { acquireRunnerLock } from '../skills/smsai/scripts/runner-lock.mjs';
import { flushTicketOutbox } from '../skills/smsai/scripts/ticket-outbox.mjs';
import { stageTransitionPending } from '../skills/smsai/scripts/stage-transaction.mjs';

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const SPAWN_TOOLS = new Set(['Agent', 'Task']);
const TIERS = ['fable', 'opus', 'sonnet', 'haiku'];
const ORDER = ['allowed', 'gated', 'forbidden'];

function teamRole(policy, type) {
  if (typeof type !== 'string') return null;
  const colon = type.indexOf(':');
  if (colon === -1) return null;
  const namespace = type.slice(0, colon);
  // Keep recognizing the previous plugin's role IDs during upgrades.
  return namespace === policy.pluginId || namespace === policy.pack ? type.slice(colon + 1) : null;
}

const say = (decision, reason, event = 'PreToolUse') => {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, permissionDecision: decision, permissionDecisionReason: reason } }));
};

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { i++; if (glob[i + 1] === '/') { re += '(?:.*/)?'; i++; } else re += '.*'; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

// A git command that records a commit: commit, merge, cherry-pick, revert or am, after any of git's own options.
// A git call that sets a setting or an identity: `git config` that is not a plain read, `git -c`, or an identity variable.
const GIT_SETS = /(^|[\s;&|(])git(\s+(-C\s+\S+|--?[A-Za-z][\w-]*(=\S+)?))*\s+config(?=\s|$)(?![^;&|]*\s(--get(-all|-regexp)?|--list|-l)(\s|$))|(^|[\s;&|(])git(\s+-C\s+\S+)*\s+-c(\s|$)|GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL)=/;
// The user's instruction files. Any member may read them; none may change, move or delete them (D61).
const CLAUDE_FILE = /(^|[\s/=>:])(CLAUDE(\.local)?|AGENTS(\.override)?)\.md(\s|$)/i;
const READS_ONLY = /^(cat|head|tail|grep|egrep|fgrep|rg|wc|ls|stat|file|diff|cmp|less|more|git (log|show|diff|status|blame))(\s|$)/;
const CLAUDE_DIR = /(^|\/)\.claude(\/|$)/;
// During a run the main session's shell is a short list (D67): reading, and the git commands the stages name. The run script is checked apart.
const MAIN_SHELL = /^(cat|head|tail|grep|egrep|fgrep|rg|wc|ls|stat|file|diff|cmp|pwd|cd|which|command -v|node (--version|-v)|git (status|diff|log|show|blame|rev-parse|ls-files|add|commit|worktree list|config (--get|--list|-l)|branch --show-current|branch -m \S+|switch -c \S+|checkout -b \S+))(\s|$)/;
const REDIRECT = /(^|[^0-9&])>(?!&)|[0-9]>(?!&[0-9]|\s*\/dev\/null)|<\(|\btee\b/;
const MAIN_EDIT = 'During a run the main session changes no file with a file tool, except `plan.md`, `decisions.md`, `commit-msg.md` and the notes the run script reads (`notes/skip.md`, `notes/flag-<stage>.md`) in the run folder. A change to a project file goes to the role that owns it.';
const STAGES = /(^|[\s;&|(])git(\s+(-[Cc]\s+\S+|--?[A-Za-z][\w-]*(=\S+)?))*\s+(add|stage)(\s|$)/;
// The policy layers (see scripts/policy-layers.mjs). The project's file may be read by anyone and changed by no member of the team; an approval is the user's.
const LAYER_FILE = new RegExp(`(^|[\\s/=>:])${PROJECT_FILE.replace(/\./g, '\\.')}(\\s|$)`);
const LAYER_APPROVE = /policy-layers\.mjs\s+approve\b/;
const LAYER_TEXT = 'The policy files (`agent-team.policy.json` in the project, and those under `~/.agent-team/policy/`) are the user\'s. No member of the team changes them or approves a request in them.';
const COMMITS = /(^|[\s;&|(])git(\s+(-[Cc]\s+\S+|--?[A-Za-z][\w-]*(=\S+)?))*\s+(commit|merge|cherry-pick|revert|am)(\s|$)/;

/** Decides one call. Pure: no file access. `run` is the active run id or null. `state` is the run's record and the current branch, read by the caller when the pack limits commits. Returns { decision, reason, categories, caller } or null to pass. */
export function decide(policy, input, projectDir, run, real = (p) => p, state = null, packRoots = [], inRepo = (p) => fs.existsSync(p)) {
  const tool = String(input.tool_name || '');
  const args = input.tool_input || {};
  const type = input.agent_type;
  const role = teamRole(policy, type);
  let caller;
  if (type === undefined || type === null || type === '') {
    if (!run) return null; // the user's own session, with no run of this pack going on
    caller = 'orchestrator';
  } else if (role !== null) {
    caller = role;
  } else if (run) caller = 'orchestrator'; // some other agent, started while a run of this pack is active: the orchestrator's limits apply
  else return null; // another plugin's agent, and no run of this pack
  const who = policy.callers[caller];
  if (!who) return { decision: 'deny', reason: `"${caller}" is not a role of ${policy.pack}.`, categories: [], caller };

  const cats = new Set();
  const deny = (reason) => ({ decision: 'deny', reason, categories: [...cats].sort(), caller });
  // A running code-writing stage owns the mutation window. Reads remain available
  // to other specialists. Legacy overlapping runs must be resolved before more writes.
  const writesCode = (name) => name !== 'orchestrator' &&
    (policy.callers[name]?.writePaths || []).some((g) => !g.startsWith('docs/'));
  const codeWindowProblem = () => {
    if (!run || !policy.handoffs || !writesCode(caller)) return null;
    const active = Object.entries(policy.handoffs).filter(([id, h]) =>
      writesCode(h.role) && state?.stages?.[id]?.status === 'running');
    if (active.length !== 1 || active[0][1].role !== caller)
      return 'Only the role of the single running code-writing stage may mutate files. End or recover the current stage before starting another.';
    return null;
  };
  const rel = (p) => path.relative(projectDir, real(path.resolve(projectDir, String(p)))).split(path.sep).join('/');
  const any = (list, s) => list.some((p) => new RegExp(p, 'i').test(s));
  const runBase = `.agent-team/runs/${policy.pack}/`;
  // Where a role may write. Three of the roles that write code are not held to folders (karen is held to test files): a project's layout is its own, and a fixed
  // list of folders fits one layout only. Their limits are the project folder, the paths below, and the approved file list.
  // The roles that write documents keep their folders under docs/.
  const outsidePaths = (r, dir = false) => (who.writePaths && !who.writePaths.some((g) => globToRegExp(g).test(r) || (dir && globToRegExp(g).test(`${r}/x`)))
    ? `${r} is outside this role's write paths (${who.writePaths.join(', ') || 'none: the role is read-only'}).` : null);
  // Some paths belong to named roles, wherever a role's write paths reach: pipeline and container files (a pipeline runs with the
  // repository's secrets), each role's own documents under docs/, and the pack's records and tool folders, which no role writes.
  // A path that matches any rule may be written only by a role that a matching rule names. The rules a policy layer adds are
  // checked on their own, beside the pack's: a layer can keep a path for a role, and cannot open one the pack keeps.
  const reserved = (r, dir = false) => {
    const hit = (policy.reservedPaths || []).filter((x) => x.globs.some((g) => globToRegExp(g).test(r) || (dir && globToRegExp(g).test(`${r}/x`))));
    const closed = [hit.filter((x) => !x.added), hit.filter((x) => x.added)].find((set) => set.length && !set.some((x) => x.roles.includes(caller)));
    if (!closed) return null;
    const owners = [...new Set(closed.flatMap((x) => x.roles))];
    return `${r} is ${closed[0].what}. ${owners.length ? `Only ${owners.join(', ')} writes it` : 'No role writes it'}. Do not write it. Report in your reply what needs to change in it and why.`;
  };
  // The team works in one repository: the one its run was started in. A folder inside the project with a `.git` of its own
  // (a second clone, a submodule) is another repository, which the run neither measures as its own nor commits.
  const otherRepo = (r) => {
    const parts = r.split('/');
    for (let i = 1; i < parts.length; i++) { const dir = parts.slice(0, i).join('/'); if (inRepo(path.join(projectDir, dir, '.git'))) return `${r} is inside another git repository (${dir}/). This team works only in the repository its run was started in. Do not write it. Stop and report what needs to change there; the user starts a run in that repository.`; }
    return null;
  };
  // The file list the user approved with the ticket's plan (the run script records it at the gate). While it is in force,
  // a role writes a file only when the list names it or the user allowed it since. A document under docs/ needs no entry.
  // An entry may name the role it is for; such a file is written by that role only.
  const offList = (r) => {
    const list = state?.approvedFiles;
    if (!list || !Array.isArray(list.files) || !r || r.startsWith('..') || r.startsWith('docs/') || r.startsWith('.agent-team/')) return null;
    if (Array.isArray(list.allowed) && list.allowed.includes(r)) return null;
    const hit = list.files.filter((x) => x && typeof x.glob === 'string' && globToRegExp(x.glob).test(r));
    const tail = 'Do not write it. Stop and report the file you need and why; only the user adds a file to the list.';
    if (!hit.length) return `${r} is not in the plan ${list.from}, the file list the user approved for this ticket. ${tail}`;
    const open = hit.filter((x) => x.mark !== 'read-only');
    if (!open.length) return `${r} is marked read-only in the plan ${list.from}. ${tail}`;
    const mine = open.filter((x) => !Array.isArray(x.roles) || !x.roles.length || x.roles.includes(caller));
    if (!mine.length) return `${r} is given to ${[...new Set(open.flatMap((x) => x.roles))].join(', ')} in the plan ${list.from}, not to ${caller}. Do not write it. Stop and report what you need changed in it and why.`;
    return null;
  };
  const inPack = (abs) => packRoots.some((root) => root.startsWith('/') && (abs === root || abs.startsWith(`${root}/`)));
  // A `.claude` folder, in the project or anywhere else (D61). The pack's own installed files are the one exception, for reading.
  const claudeDir = (p, forRead) => {
    const abs = real(path.resolve(projectDir, String(p))), r = rel(p);
    return r && !r.startsWith('..') ? CLAUDE_DIR.test(r) : CLAUDE_DIR.test(abs.split(path.sep).join('/')) && !(forRead && inPack(abs));
  };

  if (SPAWN_TOOLS.has(tool)) {
    if (caller !== 'orchestrator') return deny('A role may not start another agent.');
    // Model levels (D55): during a run, a role of this pack starts only on the tier the run script worked out for it.
    const role = teamRole(policy, args.subagent_type);
    if (policy.models && run && role !== null) {
      const table = state?.models;
      if (!table) return deny('No model table for this run. Run the run script\'s `models` command with your own tier first, then start the role.');
      const want = Object.hasOwn(table, role) ? table[role] : null;
      if (!TIERS.includes(want)) return deny(`The model table of this run has no tier for "${role}".`);
      const model = typeof args.model === 'string' ? args.model.toLowerCase() : '';
      const asked = TIERS.includes(model) ? model : undefined;
      if (!asked) return deny(`Start "${role}" with \`model\` set to \`${want}\`, the tier the run's model table gives it. A role is never started without one.`);
      if (asked !== want) return deny(`Start "${role}" with \`model\` set to \`${want}\`, the tier the run's model table gives it, not \`${asked}\`.`);
    }
    // Return an audit decision for team dispatch. Pass still emits no permission override.
    return run && role !== null ? { decision: 'pass', reason: '', categories: ['dispatch'], caller } : null;
  }
  if (READ_TOOLS.has(tool)) {
    cats.add('read');
    const p = args.file_path ?? args.path ?? args.notebook_path ?? '';
    if (p && any(policy.secretPaths, ` ${rel(p)}`)) cats.add('secret-access');
    if (p && claudeDir(p, true)) cats.add('secret-access');
    // A search limited to secret files by its file pattern reads them as surely as opening one.
    const glob = tool === 'Grep' && typeof args.glob === 'string' ? args.glob : '';
    if (glob && [glob.replace(/[*?]/g, ''), glob.replace(/[*?]+/g, 'x')].some((g) => any(policy.secretPaths, ` ${g}`))) cats.add('secret-access');
  } else if (EDIT_TOOLS.has(tool)) {
    cats.add('local-write');
    const r = rel(args.file_path ?? args.notebook_path ?? '');
    const abs = real(path.resolve(projectDir, String(args.file_path ?? args.notebook_path ?? '')));
    if (policy.layers && (abs === policy.layers.dir || abs.startsWith(`${policy.layers.dir}${path.sep}`))) return deny(LAYER_TEXT);
    // The main session changes no file during a run (D67). Its own notes in the run folder are the exception, checked below.
    if (caller === 'orchestrator' && run && !r.startsWith(runBase)) return deny(MAIN_EDIT);
    if (!r || r.startsWith('..')) {
      cats.add('delete-outside-scope');
      if (r && (claudeDir(args.file_path ?? args.notebook_path, false) || any(policy.protectedPaths, r))) cats.add('privilege-change');
    }
    else if (any(policy.protectedPaths, r)) cats.add('privilege-change');
    else if (policy.forbiddenPaths.some((g) => globToRegExp(g).test(r))) return deny(`${r} is under a path your organisation's policy forbids changing.`);
    else if (r.startsWith(runBase)) {
      // Role-written handoffs (D56, D60): a role writes one file here, the inbox file of its own stage, while that stage is running in the active run.
      // The run script checks that file and copies it into handoffs/. Nobody writes handoffs/ through an edit tool in such a pack.
      const inside = `/${r.slice(runBase.length)}`;
      const m = policy.handoffs && run ? /^\/([A-Za-z0-9-]+)\/inbox\/([A-Za-z0-9-]+)\.json$/.exec(inside) : null;
      const h = m && m[1] === run && Object.hasOwn(policy.handoffs, m[2]) ? policy.handoffs[m[2]] : null;
      if (caller !== 'orchestrator') {
        if (!policy.handoffs) return deny('A role does not write in the run folder. It returns its result, and the orchestrator saves it.');
        if (!(h && h.role === caller && state?.stages?.[m[2]]?.status === 'running')) return deny('A role writes one file in the run folder: the inbox file of its own stage, at the path the orchestrator gave it, while that stage is running.');
        if (tool !== 'Write') return deny('Write the inbox file whole, with the Write tool.');
        const problem = codeWindowProblem();
        if (problem) return deny(problem);
        return { decision: 'pass', reason: '', categories: ['handoff'], caller };
      }
      if (policy.handoffs && /\/(inbox|handoffs)\//.test(inside)) return deny('A stage\'s handoff is written by its role into the inbox and copied by the run script, never by the orchestrator. If it is missing or wrong, begin the stage again.');
      if (/\/(approvals|receipts|log|snapshots)\/|\/run\.json$|\/ACTIVE$/.test(inside)) return deny('Approvals, receipts, snapshots and the log are written only by the pack\'s scripts.');
      if (run && !(new RegExp(`^/${run}/(plan\\.md|decisions\\.md|commit-msg\\.md|notes/(skip|flag-[A-Za-z0-9-]+)\\.md)$`).test(inside) || (!policy.handoffs && new RegExp(`^/${run}/handoffs/[A-Za-z0-9-]+\\.json$`).test(inside)))) return deny(MAIN_EDIT);
    } else if (outsidePaths(r)) return deny(outsidePaths(r));
    else if (caller !== 'orchestrator' && (otherRepo(r) || reserved(r) || offList(r))) return deny(otherRepo(r) || reserved(r) || offList(r));
    if (any(policy.secretPaths, ` ${r}`)) cats.add('secret-access');
  } else if (tool === 'Bash') {
    // A shell call may ask the host to run it outside the sandbox. The host ignores that only when the user's settings say so, so the pack refuses it too.
    if (args.dangerouslyDisableSandbox && (run || caller !== 'orchestrator')) return deny('No shell command of this pack runs outside the sandbox. Run the command again without `dangerouslyDisableSandbox`; if it then fails, stop and tell the user what failed.');
    // The sandbox settings are the user's, and they are read only by the user, in a terminal.
    if (run && /verify\.mjs[^;|&]*--sandbox/.test(String(args.command ?? ''))) return deny('`verify.mjs --sandbox` reads the user\'s Claude settings. Only the user runs it, in a terminal.');
    // The pack's own folder may sit under `.claude` when installed. Its path is not a reach into the user's Claude files.
    const shown = packRoots.reduce((text, root) => text.split(root).join('/PACK'), String(args.command ?? ''));
    const c = makeClassifier(policy)(shown);
    c.categories.forEach((k) => cats.add(k));
    const plain = String(args.command ?? '').replace(/["'\\]/g, '');
    // Whether the command reaches the run folder or the run script is decided from the paths it names, not from words in its text:
    // a word reaches the folder when one of its parts could be `.agent-team` as a shell would match it (a wildcard that could
    // match counts, whether or not anything matches yet), or when it resolves, through a link, to a place inside that folder.
    // A path built from a variable is not seen here. Detected, not prevented: see the run script's checks.
    const stateDir = real(path.resolve(projectDir, '.agent-team'));
    const named = pathWords(shown);
    const reachesRun = (w) => {
      const parts = w.split('/').filter(Boolean);
      if (parts.some((part) => couldBe(part, '.agent-team'))) return true;
      if (/[*?[{$~]/.test(w)) return false;
      const abs = real(path.resolve(projectDir, w));
      return abs === stateDir || abs.startsWith(`${stateDir}${path.sep}`);
    };
    const touchesRun = named.some((w) => reachesRun(w) || couldBe(w.split('/').pop(), 'run.mjs'));
    if (LAYER_APPROVE.test(plain)) return deny(LAYER_TEXT);
    if (touchesRun && caller !== 'orchestrator') return deny('A role does not run the pack\'s run script or touch the run folder through the shell.');
    // A role's command substitution would run before the hook could read what it gives. Refused, not asked: the user cannot see it either.
    if (caller !== 'orchestrator' && hasSubstitution(String(args.command ?? ''))) return deny('A role\'s shell command may not hold a command substitution (`$(...)` or backticks): the hook cannot read what it would give. Run the inner command on its own first, then use its result.');
    if (touchesRun && /\bfiles\s+allow\b/.test(plain)) return deny('`files allow` is the user\'s alone, run in a terminal. Tell the user which file the role needs and why, show the exact command, and wait.');
    // An approval, and leaving a stage out, are the user's decisions. The main session never records one (F3).
    const own = /run\.mjs\s+(approve|skip|prune|allow-unsandboxed|recover-stage|recover-run|sync-tickets)(\s|$)/.exec(plain);
    if (touchesRun && own) return deny(`\`${own[1]}\` is the user's alone, run in a terminal. Show the user what is to be decided and the exact command, and wait. Do not run it for them, whatever they said in the chat.`);
    if (touchesRun && /\bclear-tamper\b/.test(plain)) return deny('`clear-tamper` is the user\'s alone, run in a terminal. Show the user what the run script printed and the exact command, and wait.');
    if (touchesRun && /\baccept\b[^;|&]*--allow\b/.test(plain)) return deny('`accept --allow` is the user\'s alone, run in a terminal. Show the user the file\'s diff and the exact command, and wait.');
    // The orchestrator may run the run script, as one plain command and nothing else.
    if (touchesRun && !/^\s*node\s+[^\s;|&<>$`()]*run\.mjs(\s+[\p{L}\p{N}._@:-]+)*\s*$/u.test(plain)) return deny('The run folder is changed only by the pack\'s run script, called as one plain command.');
    // A role's plain shell write is held to its write paths, as its file tools are. Only the usual writers and redirects are read,
    // and only a target inside the project that is written out in full: a wildcard, a variable or a script is left to the run
    // script's changed-file check, which is the control. Detected there, not prevented here.
    if (caller !== 'orchestrator' && who.writePaths) {
      const skip = (policy.ignoredPaths || []).map((g) => globToRegExp(g));
      for (const t of writeTargets(shown)) {
        if (/[*?[{$~`]/.test(t)) continue;
        const r = rel(t);
        if (!r || r.startsWith('..') || r.startsWith(runBase) || skip.some((re) => re.test(r) || re.test(`${r}/x`))) continue;
        // With no fixed folders, a role's write paths no longer keep it out of the protected paths (`.git/`, `.claude/`, `CLAUDE.md`). They are refused here by name.
        if (any(policy.protectedPaths, r) || any(policy.protectedPaths, `${r}/`)) return deny(`${r} is a protected path. No role writes it, through a file tool or the shell.`);
        if (outsidePaths(r, true)) return deny(outsidePaths(r, true));
        if (otherRepo(r) || reserved(r, true) || offList(r)) return deny(otherRepo(r) || reserved(r, true) || offList(r));
      }
    }
    for (const seg of segments(shown)) {
      const n = normalise(seg).text;
      if (CLAUDE_FILE.test(n) && (!READS_ONLY.test(n) || />/.test(seg))) return deny('`CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` and `AGENTS.override.md` are the user\'s. No member of the team changes, moves or deletes them.');
      if (LAYER_FILE.test(n) && (!READS_ONLY.test(n) || />/.test(seg))) return deny(LAYER_TEXT);
    }
    if (policy.commit && GIT_SETS.test(plain)) return deny('Git settings and the commit identity are the user\'s. Do not set or pass them. If a commit fails because no identity is set, stop and tell the user.');
    // During a run the commit is the run script's: it stages what the receipts list and nothing else. Outside a run the rule below still holds for a role.
    if (policy.commit && caller === 'orchestrator' && run && (COMMITS.test(plain) || STAGES.test(plain))) return deny(`During a run, commit only through the run script: write the message to \`commit-msg.md\` in the run folder, then run \`node <the script's full path>/run.mjs commit\` with no arguments. It stages the files this run changed and refuses until stage "${policy.commit.after}" has passed.`);
    if (policy.commit && COMMITS.test(plain)) {
      const st = state?.stages?.[policy.commit.after];
      if (!(st && st.status === 'done' && st.verdict === 'pass')) return deny(`No commit until stage "${policy.commit.after}" of a run has passed. Finish that stage first.`);
      if (!state.branch) return deny('No commit: the current branch could not be read.');
      if (policy.commit.protectedBranches.includes(state.branch)) return deny(`No commit on "${state.branch}". Work on a branch made for the task.`);
      if (policy.commit.branchPattern && !new RegExp(policy.commit.branchPattern).test(state.branch)) return deny(`No commit on "${state.branch}": a task branch here is named ${policy.commit.branchHint || policy.commit.branchPattern}. Rename it with \`git branch -m <name>\` and commit again.`);
    }
    if (caller === 'orchestrator' && run && !touchesRun) {
      if (c.opaque) return deny('During a run the main session runs only plain commands: this one hides what it runs.');
      for (const seg of segments(shown)) {
        if (REDIRECT.test(seg.replace(/"[^"]*"|'[^']*'/g, ''))) return deny('During a run the main session does not write through the shell: no redirect into a file.');
        const n = normalise(seg).text;
        if (!MAIN_SHELL.test(n) || /\s--output(=|\s|$)/.test(n)) return deny(`During a run the main session runs only the run script, the git commands its stages name, and commands that read. Not allowed: ${n.split(/\s+/).slice(0, 2).join(' ')}.`);
      }
    }
    if (c.opaque) return finish('gated', 'The command hides what it runs (inline code, a nested shell, or an option that starts another program).');
  } else if (Object.hasOwn(policy.tools, tool)) {
    const t = policy.tools[tool];
    cats.add(t.category);
    if (t.domains.length && typeof args.url === 'string') {
      let host = '';
      try { host = new URL(args.url).hostname; } catch { /* denied below */ }
      if (!t.domains.some((d) => host === d || host.endsWith(`.${d}`))) return deny(`${host || 'that address'} is not among the domains declared for ${tool}.`);
    }
  } else if (tool === 'WebFetch' || tool === 'WebSearch' || tool.startsWith('mcp__')) {
    if (caller !== 'orchestrator') return deny(`${tool} is not a declared tool of this pack.`);
    cats.add('network');
  } else if (INTERNAL_TOOLS.has(tool)) return null;
  else return deny(`smsai does not govern the tool "${tool}". Use a declared file, shell or agent tool instead.`);

  return finish('allowed', '');

  function finish(floor, why) {
    if (cats.has('local-write') || cats.has('package-install') || (tool === 'Bash' && floor !== 'allowed')) {
      const problem = codeWindowProblem();
      if (problem) return deny(problem);
    }
    let level = floor, worst = '';
    for (const c of cats) {
      const l = who.levels[c] ?? 'forbidden';
      if (ORDER.indexOf(l) > ORDER.indexOf(level)) { level = l; worst = c; }
    }
    const categories = [...cats].sort();
    if (level === 'forbidden') return { decision: 'deny', reason: `${policy.pack} forbids "${worst}" for ${caller}.`, categories, caller };
    if (level === 'gated') return { decision: 'ask', reason: worst ? `${policy.pack}: "${worst}" needs your approval (${caller}).` : `${policy.pack}: ${why}`, categories, caller };
    return { decision: 'pass', reason: '', categories, caller };
  }
}

/** Appends one hash-chained entry to the run's audit log. Takes a lock folder; throws if it cannot. */
export function audit(runDir, entry) {
  const logDir = path.join(runDir, 'log');
  fs.mkdirSync(logDir, { recursive: true });
  const lock = path.join(logDir, '.lock');
  const until = Date.now() + 2000;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.rmdirSync(lock); continue; } } catch { continue; } // a lock left by a call that died
      if (Date.now() > until) throw new Error('the audit log is locked');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    const file = path.join(logDir, 'audit.jsonl');
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
    const prev = lines.length ? JSON.parse(lines.at(-1)).hash : '';
    const body = { n: lines.length + 1, ...entry, prev };
    const hash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
    fs.appendFileSync(file, `${JSON.stringify({ ...body, hash })}\n`);
  } finally { fs.rmdirSync(lock); }
}

/** Resolves symbolic links in the deepest part of a path that exists, so a link cannot point a write somewhere else. */
function realParent(p) {
  let cur = p;
  const tail = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...tail); } catch {
      const up = path.dirname(cur);
      if (up === cur) return p;
      tail.unshift(path.basename(cur)); cur = up;
    }
  }
}

/** The branch that HEAD names, or null when it names none or cannot be read. Follows a worktree's `.git` file. */
function branchOf(projectDir) {
  try {
    let dir = path.join(projectDir, '.git');
    if (fs.statSync(dir).isFile()) dir = path.resolve(projectDir, /^gitdir: (.+)$/m.exec(fs.readFileSync(dir, 'utf8'))[1].trim());
    const m = /^ref: refs\/heads\/(.+)$/m.exec(fs.readFileSync(path.join(dir, 'HEAD'), 'utf8'));
    return m ? m[1].trim() : null;
  } catch { return null; }
}

function main() {
  // Trusted effect controllers require a positive acknowledgement; native
  // hook callers keep the existing silent-on-pass response contract.
  const explicitPass = process.argv.includes('--explicit-pass');
  let input, policy;
  const respond = (decision, reason) => say(decision, reason, explicitPass ? input?.hook_event_name : undefined);
  const acknowledge = () => { if (explicitPass) respond('pass', 'Policy processing completed.'); };
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8'));
    policy = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'policy.json'), 'utf8'));
    if (!input || typeof input !== 'object' || typeof input.tool_name !== 'string') throw new Error('no tool name');
  } catch (e) {
    respond('deny', `The policy hook could not read its input or its policy, so it blocks the call: ${e.message}`);
    return;
  }
  try {
    const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
    const runsDir = path.join(projectDir, '.agent-team', 'runs', policy.pack);
    if (lifecyclePending(runsDir)) {
      const event = input.hook_event_name || 'PreToolUse';
      if (event === 'PreToolUse') { respond('deny', 'An interrupted run lifecycle is pending. Inspect lifecycle-transition.json and run recover-run in your own terminal.'); return; }
      const release = acquireRunnerLock(projectDir, 'hook-finish-lifecycle');
      try {
      const journal = readLifecycle(runsDir);
      const role = teamRole(policy, input.agent_type);
      const command = String(input.tool_input?.command ?? '');
      if (role !== null || input.tool_name !== 'Bash' || /run\.mjs\s+(start|accept|abort)(?:\s|$)/.exec(command)?.[1] !== journal.operation) return;
      if (journal.operation !== 'start' && !hadToken(projectDir, policy.pack, journal.id, input.tool_use_id)) return;
        const finalized = finishLifecycle(runsDir, id => {
          const noted = readActive(projectDir, policy.pack);
          if (noted && noted.run !== journal.id) throw new Error('External active note belongs to another run.');
          return id ? setActive(projectDir, policy.pack, id) : clearActive(projectDir, policy.pack);
        });
        if (!finalized) throw new Error('Lifecycle mirror failed; journal retained for recover-run.');
        busy(projectDir, policy.pack, journal.id, input.tool_use_id, null);
        baseline(projectDir, policy.pack, journal.id);
        flushTicketOutbox(projectDir, path.join(runsDir, journal.id));
        baseline(projectDir, policy.pack, journal.id);
      } finally { release(); }
      return;
    }
    let run = null;
    try { run = fs.readFileSync(path.join(runsDir, 'ACTIVE'), 'utf8').trim() || null; } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (run && !/^[A-Za-z0-9-]+$/.test(run)) throw new Error('bad run id');
    // The run noted outside the project (protect.mjs). When it differs from `ACTIVE`, that run's files are not read: the call is refused below.
    const noted = readActive(projectDir, policy.pack), mismatch = Boolean(noted && noted.run !== run);
    let state = null;
    if ((policy.commit || policy.handoffs) && run && !mismatch) {
      // A run record that cannot be read blocks the call, like any other failure here.
      const record = JSON.parse(fs.readFileSync(path.join(runsDir, run, 'run.json'), 'utf8'));
      if (record.status !== 'active' && (input.hook_event_name || 'PreToolUse') === 'PreToolUse') {
        respond('deny', `Run ${run} is ${record.status}; ordinary tool calls are refused. Inspect status in your own terminal and reconcile the retained active marker.`);
        return;
      }
      state = { stages: record.stages || {}, approvedFiles: record.approvedFiles || null, ...(policy.commit ? { branch: branchOf(projectDir) } : {}) };
    }
    if (policy.models && run && !mismatch) {
      // The table the run script wrote. Missing is not an error here: the decision says to run `models` first. A file that is there and cannot be read blocks.
      let models = null;
      try { models = JSON.parse(fs.readFileSync(path.join(runsDir, run, 'models.json'), 'utf8')).roles || null; } catch (e) { if (e.code !== 'ENOENT') throw e; }
      state = { ...(state || {}), models };
    }
    // The pack's own folder, in the forms a command may write it.
    const packRoot = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
    const home = os.homedir();
    const packRoots = [packRoot, ...(home && packRoot.startsWith(`${home}/`) ? ['~', '$HOME', '${HOME}'].map((h) => h + packRoot.slice(home.length)) : [])];
    // After a call. Nothing is decided here: the files a role must not change are compared with their record (protect.mjs).
    const event = input.hook_event_name || 'PreToolUse';
    const watched = input.tool_name === 'Bash' || EDIT_TOOLS.has(input.tool_name);
    const callId = input.tool_use_id || crypto.createHash('sha256').update(JSON.stringify(input.tool_input ?? null)).digest('hex').slice(0, 24);
    const role = teamRole(policy, input.agent_type);
    const isRole = role !== null;
    const found = (files, by) => {
      if (!mark(projectDir, policy.pack, run, files, by)) return;
      audit(path.join(runsDir, run), { time: new Date().toISOString(), caller: by, tool: 'tamper-check', categories: [], decision: 'tampered', files: files.slice(0, 50) });
    };
    // The run noted outside the project. When it names a run and `ACTIVE` is gone or names another, `ACTIVE` was changed
    // by something other than the run script: every call is refused and that run is marked, until the user clears it.
    const ended = !isRole && run === null && /run\.mjs\s+(accept|abort|reset)(\s|$)/.test(String(input.tool_input?.command ?? ''));
    if (mismatch) {
      if (event !== 'PreToolUse') {
        // Inside the sandbox the run script cannot remove the note when it ends a run, so the hook does, for the main session's own call.
        if (ended && hadToken(projectDir, policy.pack, noted.run, callId)) { busy(projectDir, policy.pack, noted.run, callId, null); clearActive(projectDir, policy.pack); }
        return;
      }
      const who = role ?? 'orchestrator', file = `.agent-team/runs/${policy.pack}/ACTIVE`;
      if (mark(projectDir, policy.pack, noted.run, [file], who) && fs.existsSync(path.join(runsDir, noted.run, 'log'))) {
        try { audit(path.join(runsDir, noted.run), { time: new Date().toISOString(), caller: who, tool: 'tamper-check', categories: [], decision: 'tampered', files: [file] }); } catch { /* the run folder is gone */ }
      }
      respond('deny', `Run ${noted.run} is noted as active, and ${file} ${run ? `now names ${run}` : 'is gone'}. Only the pack's run script changes that file, so the run is marked as tampered and every call is refused. Stop and tell the user. The user runs \`clear-tamper\` with the pack's run script, in a terminal of their own.`);
      return;
    }
    if (event !== 'PreToolUse') {
      if (run && !noted && !isRole) setActive(projectDir, policy.pack, run);
      if (!run || !watched) return;
      const who = role ?? 'orchestrator';
      if (hadToken(projectDir, policy.pack, run, callId)) {
        // A call that was allowed to change the files has ended: the record is brought up to date, unless the files had
        // already been changed by something else. A change made by another call during this one is not told apart.
        const before = verify(projectDir, policy.pack, run);
        if (explicitPass && before.state !== 'ok') {
          if (before.state === 'tampered' && !before.marked) found(before.files, who);
          respond('deny', 'Completion integrity check failed; protected record is missing, unreadable or unresolved.');
          return;
        }
        const left = busy(projectDir, policy.pack, run, callId, null);
        if (before.state === 'tampered') { if (!before.marked) found(before.files, who); if (explicitPass) respond('deny', 'Completion integrity check failed.'); }
        else {
          const saved = !left.some((t) => t.kind === 'main') && baseline(projectDir, policy.pack, run);
          if (explicitPass && !saved) respond('deny', 'Completion integrity bookkeeping did not complete.');
          else acknowledge();
        }
        return;
      }
      const v = verify(projectDir, policy.pack, run);
      if (v.state === 'tampered' && !v.marked) found(v.files, who);
      // The first record of a run that the main session started inside the sandbox, where the run script cannot write it.
      const initialized = !explicitPass && v.state === 'none' && !isRole && baseline(projectDir, policy.pack, run);
      if (explicitPass) {
        if (v.state !== 'ok' && !initialized) respond('deny', 'Completion integrity check failed.');
        else acknowledge();
      }
      return;
    }
    // The policy layers: the organisation's file, the project's file and the user's approvals, applied over the pack's own policy.
    // A layer file that cannot be read or breaks a rule blocks every call the pack governs, and names the problem.
    const eff = effective(viewOfPolicy(policy), policy.pack, projectDir);
    const args = [input, fs.realpathSync(projectDir), run, realParent, state, packRoots];
    let d;
    if (eff.problems.length) {
      d = decide(policy, ...args);
      if (!d && (run || isRole)) d = { caller: role ?? 'orchestrator', categories: [] };
      if (d) d = { ...d, decision: 'deny', reason: `A policy layer file has a problem, so ${policy.pack} blocks the call until the user fixes it: ${eff.problems.slice(0, 3).join(' | ')}${eff.problems.length > 3 ? ` | and ${eff.problems.length - 3} more` : ''}. The run script's \`policy\` command lists all of it.` };
    } else d = decide(mergedPolicy(policy, eff), ...args);
    // Check every pre-call, including reads, dispatch and internal tools that return no policy decision.
    // Detecting tamper must refuse this call before the host executes its effect.
    if (run) {
      const v = verify(projectDir, policy.pack, run);
      if (v.state === 'tampered' || v.state === 'none') {
        const caller = d?.caller ?? role ?? 'orchestrator';
        if (v.state === 'tampered' && !v.marked) found(v.files, caller);
        d = { caller, categories: d?.categories ?? [], decision: 'deny', reason: `${d?.decision === 'deny' ? `${d.reason} ` : ''}${v.state === 'tampered'
          ? 'The run has unresolved integrity or completion-hook failures. This call is blocked; stop and tell the user to reconcile the run.'
          : 'The record of this run\'s protected files is missing or unreadable. This call is blocked; stop and tell the user to reconcile the run.'}` };
      }
      if (stageTransitionPending(path.join(runsDir, run))) d = { caller: d?.caller ?? role ?? 'orchestrator', categories: d?.categories ?? [], decision: 'deny', reason: 'An interrupted stage or approval transition is pending. This call is blocked; the user must inspect and recover the transition in their own terminal.' };
    }
    if (!d) return;
    if (run && watched && d.decision !== 'deny') {
      if (d.caller === 'orchestrator') busy(projectDir, policy.pack, run, callId, { kind: 'main' });
      else if (d.categories.includes('handoff')) busy(projectDir, policy.pack, run, callId, { kind: 'file', file: path.relative(projectDir, realParent(path.resolve(projectDir, String(input.tool_input?.file_path ?? '')))).split(path.sep).join('/') });
    }
    if (run) {
      const hostId = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
      const sessionId = hostId(input.session_id);
      const agentId = isRole ? hostId(input.agent_id) : null;
      const spawnRole = d.caller === 'orchestrator' && SPAWN_TOOLS.has(input.tool_name)
        ? teamRole(policy, input.tool_input?.subagent_type) : null;
      audit(path.join(runsDir, run), {
        time: new Date().toISOString(), caller: d.caller, tool: input.tool_name, categories: d.categories, decision: d.decision,
        input: crypto.createHash('sha256').update(JSON.stringify(input.tool_input ?? null)).digest('hex'),
        ...(sessionId && (d.caller === 'orchestrator' || isRole) ? { sessionId } : {}),
        ...(sessionId && agentId ? { agentId } : {}),
        ...(spawnRole && d.decision === 'pass' && hostId(input.tool_use_id) ? { requestedRole: spawnRole, toolUseId: input.tool_use_id } : {}),
        ...(eff.hash ? { policy: eff.hash } : {}),
      });
    }
    if (d.decision !== 'pass') say(d.decision, d.reason);
    else acknowledge();
  } catch (e) {
    respond('deny', `The policy hook failed, so it blocks the call: ${e.message}`);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
