#!/usr/bin/env node
// smsai setup: installs the smsai team into a project for Claude Code, Codex, GitHub Copilot (CLI and VS Code)
// and OpenCode. The team's runtime (roles, skills, policy hook, runner, adapters) is copied once to
// ~/.smsai/<version>; a project receives only the small host files that point at it, listed in a manifest so that
// `remove` deletes exactly those files and nothing the user changed.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
const home = () => process.env.SMSAI_HOME || path.join(os.homedir(), '.smsai');
const configFile = () => path.join(home(), 'config.json');
const ROLES = ['griot', 'vision', 'friday', 'herbie', 'jocasta', 'karen', 'edith', 'dum-e'];
const TIERS = ['fable', 'opus', 'sonnet', 'haiku'];
const HOSTS = {
  claude: 'Claude Code',
  codex: 'Codex',
  copilot: 'GitHub Copilot (CLI and VS Code)',
  opencode: 'OpenCode',
};
const RUNTIME = ['.claude-plugin', 'agents', 'skills', 'hooks', 'adapters', 'pack.spec.json', 'package.json', 'LICENSE'];
const usage = `Usage:
  smsai setup  [--project DIR] [--hosts claude,codex,copilot,opencode|all] [--model <host>.<tier>=<model id> ...] [--planning-only]
  smsai doctor [--project DIR]
  smsai remove [--project DIR]
  smsai protected-stage --config ABS_PRIVATE_JSON
  smsai protected-delivery --config ABS_PRIVATE_JSON

protected-stage is an opt-in trusted terminal controller for one already assigned stage.
It is separate from ordinary Codex project hooks and full automated delivery.
protected-delivery commits or accepts a fully sealed delivery from a trusted terminal.

Tiers are opus (the stronger roles and JARVIS) and sonnet (the other roles). Claude Code uses its own models.
A model id of "inherit" leaves that tier on the session's model (recorded, not enforced).
Example: smsai setup --hosts codex,copilot --model codex.opus=gpt-6-sol --model codex.sonnet=gpt-6-luna \\
           --model copilot.opus=claude-opus-4.8 --model copilot.sonnet=claude-sonnet-4.5`;

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw new Error(`cannot read ${file}: ${e.message}`); } };
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };
const runConfig = (runtime) => readJson(path.join(runtime, 'skills', 'smsai', 'scripts', 'run-config.json'));
const tierOfRole = (role, rc) => {
  const cap = TIERS.indexOf(rc.models?.cap ?? 'opus'), floor = TIERS.indexOf(rc.models?.floor ?? 'sonnet');
  return TIERS[Math.min(cap + (rc.roles?.[role]?.modelStep || 0), floor)];
};
const neededTiers = (rc) => [...new Set([rc.models?.cap ?? 'opus', ...ROLES.map((r) => tierOfRole(r, rc))])];
const manifestFile = (project) => path.join(home(), 'projects', `${sha(project).slice(0, 16)}.json`);

function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isSymbolicLink()) return [];
    return e.isDirectory() ? listFiles(full, base) : [path.relative(base, full)];
  });
}

/** Copies the runtime to ~/.smsai/<version>, replacing an earlier copy of the same version atomically. */
export function installRuntime() {
  const target = path.join(home(), pkg.version);
  const files = RUNTIME.flatMap((entry) => {
    const full = path.join(source, entry);
    if (!fs.existsSync(full)) return [];
    return fs.statSync(full).isDirectory() ? listFiles(full).map((f) => path.join(entry, f)) : [entry];
  }).filter((f) => !/(^|\/)(node_modules|\.git)\//.test(f)).sort();
  const digest = sha(files.map((f) => `${f}\0${sha(fs.readFileSync(path.join(source, f)))}`).join('\n'));
  if (readJson(path.join(target, '.smsai-runtime.json'), {}).digest === digest) return { target, changed: false };
  fs.mkdirSync(home(), { recursive: true });
  const staging = fs.mkdtempSync(path.join(home(), `.staging-${pkg.version}-`));
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(staging, f)), { recursive: true });
    fs.copyFileSync(path.join(source, f), path.join(staging, f));
  }
  writeJson(path.join(staging, '.smsai-runtime.json'), { version: pkg.version, digest, source, installedAt: new Date().toISOString() });
  const old = fs.existsSync(target) ? `${target}.old-${process.pid}` : null;
  if (old) fs.renameSync(target, old);
  fs.renameSync(staging, target);
  if (old) fs.rmSync(old, { recursive: true, force: true });
  return { target, changed: true };
}

/** Parses repeated --model host.tier=id values into { host: { tier: id } }. */
export function parseModels(values = []) {
  const out = {};
  for (const v of values) {
    const m = /^([a-z]+)\.([a-z]+)=(\S+)$/.exec(v);
    if (!m || !HOSTS[m[1]] || !TIERS.includes(m[2])) throw new Error(`Invalid --model ${v}. Use <host>.<tier>=<model id>, e.g. codex.opus=gpt-6-sol.`);
    if (m[1] === 'claude') throw new Error('Claude Code uses its own model names; no --model is needed for claude.');
    (out[m[1]] ??= {})[m[2]] = m[3];
  }
  return out;
}

const read = (runtime, rel) => fs.readFileSync(path.join(runtime, rel), 'utf8');
const body = (text) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
const describe = (text) => (/^description:\s*"?(.*?)"?\s*$/m.exec(text)?.[1] || '').replace(/\\"/g, '"');

function hostNote(host, runtime, models, rc) {
  const skills = path.join(runtime, 'skills');
  const start = {
    codex: 'Start a role with `spawn_agent`, `agent_type` set to the bare role name (`herbie`, not `smsai:herbie`) and `model` set to the model id of the role\'s tier from the table below. Wait for it with `wait_agent`.',
    copilot: 'Start a role with the task tool (shown to hooks as `Agent`), naming the bare role (`herbie`, not `smsai:herbie`). Each role\'s model is pinned in its agent profile, so do not pass a model.',
    opencode: 'Start a role with the `task` tool, `subagent_type` set to the bare role name (`herbie`, not `smsai:herbie`). Each role\'s model is pinned in its agent file, so do not pass a model.',
  }[host];
  const table = TIERS.filter((t) => models[t]).map((t) => `| ${t} | ${models[t] === 'inherit' ? 'the session\'s model (not pinned)' : `\`${models[t]}\``} |`).join('\n');
  const top = rc.models?.cap ?? 'opus';
  return `> **Host: ${HOSTS[host]}.** This copy of the skill was generated by \`smsai setup\` for this host. Where it differs from the text below, follow this note.
>
> - The roles are this host's agents ${ROLES.map((r) => `\`${r}\``).join(', ')}. Wherever the text says \`smsai:<role>\`, use the bare name. ${start}
> - Wherever the text says to load the skill \`smsai:<name>\` with the Skill tool, read \`${skills}/<name>/SKILL.md\` with your file-read tool instead. Tell each role you start the same.
> - Claude tool names in the text map to this host's tools: Read = file read, Write/Edit = file edit or patch, Bash = shell, Agent = role start.
> - Run the absolute runner commands below from the project directory. The installed runner is \`${path.join(runtime, 'skills/smsai/scripts/run.mjs')}\`; stage playbooks are in \`${path.join(runtime, 'skills/smsai/stages')}\`. Do not resolve them beneath this project's skill copy.
${host === 'codex' ? '> - Start delivery runs with `--host codex`; this pins required native lifecycle evidence in the run state before any stage.\n' : ''}> - Model tiers map to this host's models:
>
> | tier | model |
> |---|---|
${table.split('\n').map((l) => `> ${l}`).join('\n')}
>
> - Your own tier is the tier of the model you run on in this table. ${host === 'codex' ? `If your model is not in the table, use \`${top}\` only if the user confirms you run on the ${top} model; otherwise use \`sonnet\`.` : `On this host the roles' models are pinned for an orchestrator on \`${top}\`, so pass \`--models ${top}\` to \`start\`.`}
> - Approvals the policy asks for cannot be given inside a tool call on this host: a gated call is refused with its reason. The user approves through the runner in a terminal of their own, as the text says, and you retry.

`;
}

function skillFor(host, runtime, models, rc) {
  const text = read(runtime, 'skills/smsai/SKILL.md');
  const runner = `node "${path.join(runtime, 'skills', 'smsai', 'scripts', 'run.mjs')}"`;
  const fm = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(text)?.[0] ?? '';
  const installed = body(text)
    .replace('commands use the path relative to this skill\'s folder.', 'commands use the absolute installed runtime path shown here, from the project directory.')
    .replace('kept in `stages/<id>.md` beside this file.', `kept in \`${path.join(runtime, 'skills/smsai/stages')}/<id>.md\`.`);
  return `${fm}${hostNote(host, runtime, models, rc)}${installed.replaceAll('node scripts/run.mjs start', `node scripts/run.mjs start${host === 'codex' ? ' --host codex' : ''}`).replaceAll('node scripts/run.mjs', runner)}`;
}

function roleNote(runtime) {
  return `> **Host note (smsai setup).** Where this text says to load the skill \`smsai:<name>\` with the Skill tool, read \`${path.join(runtime, 'skills')}/<name>/SKILL.md\` with your file-read tool. Claude tool names map to this host's tools: Read = file read, Write/Edit = file edit or patch, Bash = shell. If a hook refuses a call, stop and report the refusal; never work around it.\n\n`;
}

const toml = (s) => JSON.stringify(s);
// `inherit` leaves a role on the session's model: the tier is recorded, the model is not pinned.
const pinned = (id) => (id && id !== 'inherit' ? id : undefined);
const hookCommand = (runtime, host) => `node ${JSON.stringify(path.join(runtime, 'hooks', 'bridge.mjs'))} --host ${host}`;

/** Returns { relativePath: content } for one host. */
export function hostFiles(host, runtime, models = {}) {
  if (host === 'opencode' && (!path.isAbsolute(runtime) || path.normalize(runtime) !== runtime || runtime === path.parse(runtime).root || /[*?\[\]{}]/.test(runtime))) throw new Error('OpenCode runtime permissions require a normalized absolute non-root path without glob metacharacters. Choose a different SMSAI_HOME.');
  const rc = runConfig(runtime);
  const files = {};
  const role = (id) => {
    const text = read(runtime, `agents/${id}.md`);
    return { id, description: describe(text), body: roleNote(runtime) + body(text), model: pinned(models[tierOfRole(id, rc)]) };
  };
  const top = rc.models?.cap ?? 'opus';
  if (host === 'codex') {
    for (const r of ROLES.map(role)) {
      files[`.codex/agents/${r.id}.toml`] = [`name = ${toml(r.id)}`, `description = ${toml(r.description)}`, ...(r.model ? [`model = ${toml(r.model)}`] : []), `developer_instructions = ${toml(r.body)}`, ''].join('\n');
    }
    const hook = [{ matcher: '*', hooks: [{ type: 'command', command: hookCommand(runtime, 'codex') }] }];
    files['.codex/hooks.json'] = `${JSON.stringify({ hooks: { PreToolUse: hook, PostToolUse: hook } }, null, 2)}\n`;
    files['.agents/skills/smsai/SKILL.md'] = skillFor(host, runtime, models, rc);
  } else if (host === 'copilot') {
    const profile = ({ id, description, body: b, model }, tools) => ['---', `name: ${id}`, `description: ${JSON.stringify(description)}`, `tools: ${JSON.stringify(tools)}`, ...(model ? [`model: ${JSON.stringify(model)}`] : []), '---', '', b].join('\n');
    for (const r of ROLES.map(role)) files[`.github/agents/${r.id}.agent.md`] = profile(r, ['read', 'search', 'edit', 'execute']);
    // No jarvis profile: a Copilot custom agent is not offered the other custom agents (observed in CLI 1.0.124),
    // so JARVIS runs as the default session through the smsai skill.
    const skill = skillFor(host, runtime, models, rc);
    const hook = (event) => [{ type: 'command', command: `${hookCommand(runtime, 'copilot')} --event ${event}`, timeoutSec: 120 }];
    files['.github/hooks/smsai.json'] = `${JSON.stringify({ version: 1, hooks: { PreToolUse: hook('PreToolUse'), PostToolUse: hook('PostToolUse'), PostToolUseFailure: hook('PostToolUseFailure') } }, null, 2)}\n`;
    files['.github/skills/smsai/SKILL.md'] = skill;
  } else if (host === 'opencode') {
    // V1 agent permissions: grant only this installed runtime's external-directory
    // guard, and explicitly refuse its file edits. This is not shell confinement.
    const runtimePattern = path.join(runtime, '*');
    const permission = { external_directory: { [runtimePattern]: 'allow' }, edit: { [runtimePattern]: 'deny' } };
    const agent = ({ description, body: b, model }, mode) => ['---', `description: ${JSON.stringify(description)}`, `mode: ${mode}`, ...(model ? [`model: ${model}`] : []), `permission: ${JSON.stringify(permission)}`, '---', '', b].join('\n');
    for (const r of ROLES.map(role)) files[`.opencode/agents/${r.id}.md`] = agent(r, 'subagent');
    const skill = skillFor(host, runtime, models, rc);
    files['.opencode/agents/jarvis.md'] = agent({ description: describe(skill), body: body(skill), model: pinned(models[top]) }, 'primary');
    files['.opencode/plugins/smsai.js'] = opencodePlugin(path.join(runtime, 'adapters', 'opencode-plugin.mjs'));
    files['.opencode/skills/smsai/SKILL.md'] = skill;
  }
  return files;
}

// Once this wrapper is activated, policy import and initialization failures install a denying hook.
// Missing or failed wrapper activation still requires independently verified launcher enforcement.
const opencodePlugin = (entry) => `// Generated by smsai setup. Active wrapper blocks tools when policy loading or initialization fails.
let loaded, failure;
try { loaded = await import(${JSON.stringify(entry)}); } catch (error) { failure = error; }
export const SmsaiPolicy = async (context) => {
  try {
    if (loaded) return await loaded.SmsaiPolicy(context);
  } catch (error) { failure = error; }
  return { 'tool.execute.before': async () => { throw new Error(\`smsai policy did not load, so the call is blocked: \${failure?.message}. Run: smsai doctor\`); } };
};
`;

const EXCLUDE_START = '# >>> smsai setup (generated host files; see `smsai remove`)';
const EXCLUDE_END = '# <<< smsai setup';
function gitDir(project) {
  const r = spawnSync('git', ['-C', project, 'rev-parse', '--git-dir'], { encoding: 'utf8' });
  return r.status === 0 ? path.resolve(project, r.stdout.trim()) : null;
}
function setExclude(project, paths) {
  const dir = gitDir(project);
  if (!dir) return false;
  const file = path.join(dir, 'info', 'exclude');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const kept = old.replace(new RegExp(`\\n?${EXCLUDE_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${EXCLUDE_END}\\n?`), '\n').replace(/\n+$/, '');
  const block = paths.length ? `\n${EXCLUDE_START}\n${paths.map((p) => `/${p}`).join('\n')}\n${EXCLUDE_END}\n` : '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${kept}${block}`.replace(/^\n/, ''));
  return true;
}

/** Writes host files, refusing to replace a file the user created or changed. */
function writeManaged(project, files, manifest) {
  const plan = [];
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(project, rel);
    for (let dir = path.dirname(full); dir !== project && dir.startsWith(project); dir = path.dirname(dir)) {
      const d = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (d && !d.isDirectory()) throw new Error(`Expected a directory, not a link or file, at ${dir}`);
    }
    const st = fs.lstatSync(full, { throwIfNoEntry: false });
    if (st) {
      if (!st.isFile()) throw new Error(`Not a regular file (a link or folder), move it aside first: ${full}`);
      const now = sha(fs.readFileSync(full));
      if (now !== sha(content) && now !== manifest.files?.[rel]) throw new Error(`Existing file was not written by smsai setup or was changed since, move it aside first: ${full}`);
    }
    plan.push([rel, full, content]);
  }
  for (const [rel, full, content] of plan) {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.rmSync(full, { force: true });
    // Exclusive create: a link put in its place after the check makes the write fail instead of following it.
    fs.writeFileSync(full, content, { flag: 'wx' });
    manifest.files[rel] = sha(content);
  }
}

function claude(project, runtime, args) {
  const r = spawnSync('claude', args, { cwd: project, encoding: 'utf8' });
  if (r.error?.code === 'ENOENT') return { ok: false, out: 'claude is not on PATH' };
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() };
}

async function ask(prompt, question) {
  return (await prompt.question(question)).trim();
}

async function resolveProject(values, prompt) {
  let dir = values.project;
  if (dir === undefined && prompt) dir = (await ask(prompt, `Project directory [${process.cwd()}] `)) || process.cwd();
  dir ??= process.cwd();
  const project = fs.realpathSync(dir);
  if (!fs.statSync(project).isDirectory()) throw new Error(`Expected a project directory at ${project}`);
  return project;
}

function selectHosts(answer) {
  const selected = answer.trim().toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  if (selected.length === 1 && selected[0] === 'all') return Object.keys(HOSTS);
  if (!selected.length || selected.some((h) => !HOSTS[h])) throw new Error(`Choose ${Object.keys(HOSTS).join(', ')} or all, separated by commas.`);
  return [...new Set(selected)];
}

async function setup(values) {
  const interactive = stdin.isTTY && stdout.isTTY;
  const prompt = interactive ? createInterface({ input: stdin, output: stdout }) : null;
  try {
    if (!interactive && values.hosts === undefined) throw new Error(`For non-interactive setup, supply --hosts.\n${usage}`);
    const project = await resolveProject(values, prompt);
    const hosts = selectHosts(values.hosts ?? await ask(prompt, `Which hosts? ${Object.keys(HOSTS).join(', ')} or all: `));

    if (values['planning-only']) {
      const skill = fs.readFileSync(path.join(source, 'plugins/smsai/skills/smsai/SKILL.md'));
      const dirs = { claude: '.claude', codex: '.agents', copilot: '.github', opencode: '.opencode' };
      const manifest = readJson(manifestFile(project), { project, files: {} });
      writeManaged(project, Object.fromEntries(hosts.map((h) => [`${dirs[h]}/skills/smsai/SKILL.md`, skill.toString()])), manifest);
      writeJson(manifestFile(project), { ...manifest, project, planningOnly: true });
      for (const h of hosts) console.log(`Planning skill installed for ${HOSTS[h]} at ${dirs[h]}/skills/smsai/SKILL.md`);
      return;
    }

    const { target: runtime, changed } = installRuntime();
    console.log(`${changed ? 'Installed' : 'Up to date'}: smsai ${pkg.version} runtime at ${runtime}`);
    const config = readJson(configFile(), {});
    const manifest = readJson(manifestFile(project), { project, files: {} });
    const given = parseModels(values.model);
    const rc = runConfig(runtime);
    for (const host of hosts.filter((h) => h !== 'claude')) {
      config.models ??= {};
      config.models[host] = { ...(config.models[host] || {}), ...(manifest.models?.[host] || {}), ...(given[host] || {}) };
      for (const tier of neededTiers(rc)) {
        if (config.models[host][tier]) continue;
        if (!prompt) throw new Error(`No ${tier} model for ${HOSTS[host]}. Supply --model ${host}.${tier}=<model id> (one per tier: ${neededTiers(rc).join(', ')}).`);
        const id = await ask(prompt, `${HOSTS[host]} model id for tier ${tier} (${tier === (rc.models?.cap ?? 'opus') ? 'JARVIS and the stronger roles' : 'the other roles'}): `);
        if (!/^\S+$/.test(id)) throw new Error('A model id has no spaces.');
        config.models[host][tier] = id;
      }
    }
    manifest.files ??= {};
    manifest.hosts = [...new Set([...(manifest.hosts || []), ...hosts])];
    const files = Object.assign({}, ...hosts.filter((h) => h !== 'claude').map((h) => hostFiles(h, runtime, config.models[h])));
    writeManaged(project, files, manifest);
    // A managed-file conflict must leave the model mapping used by the
    // existing installation intact. writeManaged preflights every file.
    writeJson(configFile(), config);
    manifest.models = { ...manifest.models, ...Object.fromEntries(hosts.filter(h => h !== 'claude').map(h => [h, config.models[h]])) };
    manifest.runtime = runtime;
    writeJson(manifestFile(project), manifest);
    const excluded = setExclude(project, Object.keys(manifest.files));

    for (const host of hosts) {
      if (host === 'claude') {
        const a = claude(project, runtime, ['plugin', 'marketplace', 'add', runtime, '--scope', 'local']);
        const b = a.ok || /already/i.test(a.out) ? claude(project, runtime, ['plugin', 'install', 'smsai@smsai', '--scope', 'local']) : a;
        console.log(b.ok || /already/i.test(b.out)
          ? 'Claude Code: plugin smsai@smsai installed for this project (local scope). Start `claude` here and ask JARVIS, or use /smsai.'
          : `Claude Code: could not install automatically (${b.out.split('\n').pop()}). Run in the project:\n  claude plugin marketplace add "${runtime}" --scope local\n  claude plugin install smsai@smsai --scope local`);
      } else {
        const m = config.models[host];
        console.log(`${HOSTS[host]}: team installed (models ${Object.entries(m).map(([t, id]) => `${t}=${id}`).join(', ')}).`);
        if (host === 'codex') console.log('  Open `codex` in the project, trust it, approve the smsai hooks with /hooks, then ask: use $smsai to deliver <request>.');
        if (host === 'copilot') console.log('  CLI: trust the folder, run `copilot` and ask: use the smsai skill to deliver <request>. VS Code: trust the workspace and ask the same in agent mode.');
        if (host === 'opencode') console.log('  Run `opencode` in the project and switch to the jarvis agent (Tab).');
      }
    }
    if (excluded) console.log('Generated files are listed in .git/info/exclude, so nothing needs committing.');
    console.log('Check the installation any time with: smsai doctor');
  } finally {
    prompt?.close();
  }
}

/** Sends a refused and an allowed synthetic call through the host's hook and reports what came back. */
function selfTest(runtime, host, project) {
  const bridge = path.join(runtime, 'hooks', 'bridge.mjs');
  const events = {
    codex: (agent, cmd) => ({ hook_event_name: 'PreToolUse', session_id: 'doctor', tool_use_id: 'doctor1', cwd: project, ...(agent ? { agent_id: 'doctor-agent', agent_type: agent } : {}), tool_name: 'Bash', tool_input: { command: cmd } }),
    copilot: (agent, cmd) => ({ hook_event_name: 'PreToolUse', session_id: 'doctor', cwd: project, ...(agent ? { agent_id: 'doctor-agent', agent_type: agent } : {}), tool_name: 'Bash', tool_input: { command: cmd } }),
  }[host];
  if (!events) return null;
  const call = (e) => {
    const r = spawnSync(process.execPath, [bridge, '--host', host], { input: JSON.stringify(e), encoding: 'utf8', cwd: project, env: { ...process.env, CLAUDE_PROJECT_DIR: project } });
    return JSON.stringify(r.stdout ? JSON.parse(r.stdout) : {}) + (r.status ? ` (exit ${r.status})` : '');
  };
  const refused = call(events('herbie', 'sudo true'));
  const passed = call(events(null, 'git status'));
  return { ok: /deny/.test(refused) && passed === '{}', refused, passed };
}

async function doctor(values) {
  const project = await resolveProject(values, null);
  const manifest = readJson(manifestFile(project), null);
  if (!manifest) { console.log(`smsai is not set up in ${project}. Run: smsai setup --project "${project}"`); process.exitCode = 1; return; }
  console.log('Protected-stage activation is separate; doctor does not verify its provider, confinement or delivery readiness.');
  let bad = 0;
  const note = (ok, text) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };
  note(!manifest.runtime || fs.existsSync(path.join(manifest.runtime, 'hooks', 'bridge.mjs')), `runtime ${manifest.runtime ?? '(planning only)'}`);
  for (const [rel, hash] of Object.entries(manifest.files || {})) {
    const full = path.join(project, rel);
    const state = !fs.existsSync(full) ? 'missing' : sha(fs.readFileSync(full)) === hash ? null : 'changed since setup';
    if (state) note(false, `${rel}: ${state}`);
  }
  note(true, `${Object.keys(manifest.files || {}).length} host files checked`);
  const defaults = readJson(configFile(), {});
  const config = { ...defaults, models: { ...defaults.models, ...manifest.models } };
  for (const host of manifest.hosts || []) {
    const cli = { claude: 'claude', codex: 'codex', copilot: 'copilot', opencode: 'opencode' }[host];
    const v = spawnSync(cli, ['--version'], { encoding: 'utf8' });
    console.log(`     ${HOSTS[host]}: ${v.error ? `${cli} not on PATH${host === 'copilot' ? ' (VS Code still works)' : ''}` : (v.stdout || v.stderr).trim().split('\n')[0]}`);
    if (host !== 'claude') {
      const m = config.models?.[host] || {};
      note(Boolean(m.opus && m.sonnet), `${HOSTS[host]} model map ${JSON.stringify(m)}`);
      if (Object.values(m).includes('inherit')) console.log(`warn ${HOSTS[host]}: a tier set to inherit runs on the session's model; its tier is recorded but not enforced.`);
    }
    const t = manifest.runtime && selfTest(manifest.runtime, host, project);
    if (t) note(t.ok, `${HOSTS[host]} policy self-test: role \`sudo\` -> ${t.refused}; user \`git status\` -> ${t.passed}`);
    if (host === 'opencode' && manifest.runtime) {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(path.join(manifest.runtime, 'adapters', 'opencode-plugin.mjs'))}).then((m) => { if (typeof m.SmsaiPolicy !== 'function') process.exit(1); })`], { encoding: 'utf8' });
      note(r.status === 0, `OpenCode plugin module imports (native activation not checked)${r.status ? `: ${r.stderr.trim().split('\n')[0]}` : ''}`);
    }
    if (host === 'copilot') {
      const file = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'config.json');
      let trusted = false;
      try { const t2 = fs.readFileSync(file, 'utf8'); trusted = (JSON.parse(t2.slice(t2.indexOf('{'))).trustedFolders || []).some((f) => project === f || project.startsWith(`${f}/`)); } catch { /* unknown */ }
      console.log(`     Copilot CLI folder trust: ${trusted ? 'trusted' : 'not trusted yet: repository hooks do not run until you trust the folder'}`);
    }
  }
  if (bad) process.exitCode = 1;
  console.log(bad ? `${bad} problem(s). Rerun \`smsai setup\` to repair generated files.` : 'Installation checks passed. Native governed-delivery acceptance is not verified by doctor.');
}

async function remove(values) {
  const project = await resolveProject(values, null);
  const file = manifestFile(project);
  const manifest = readJson(file, null);
  if (!manifest) { console.log('Nothing to remove.'); return; }
  const kept = {};
  for (const [rel, hash] of Object.entries(manifest.files || {})) {
    const full = path.join(project, rel);
    if (!fs.existsSync(full)) continue;
    if (fs.lstatSync(full).isFile() && sha(fs.readFileSync(full)) === hash) {
      fs.unlinkSync(full);
      for (let dir = path.dirname(full); dir !== project; dir = path.dirname(dir)) { try { fs.rmdirSync(dir); } catch { break; } }
    } else { kept[rel] = hash; console.log(`Kept (changed since setup): ${rel}`); }
  }
  setExclude(project, Object.keys(kept));
  if ((manifest.hosts || []).includes('claude')) {
    const r = claude(project, manifest.runtime, ['plugin', 'uninstall', 'smsai@smsai', '--scope', 'local']);
    console.log(r.ok ? 'Claude Code plugin removed for this project.' : `Claude Code: ${r.out.split('\n').pop()}`);
    const m = claude(project, manifest.runtime, ['plugin', 'marketplace', 'remove', 'smsai', '--scope', 'local']);
    if (!m.ok) console.log(`Claude Code marketplace: ${m.out.split('\n').pop()}`);
  }
  if (Object.keys(kept).length) writeJson(file, { ...manifest, files: kept });
  else fs.unlinkSync(file);
  console.log('smsai host files removed. The shared runtime in ~/.smsai stays for other projects.');
}

export async function protectedStage(values){
  if(typeof values.config!=='string'||Object.keys(values).some(key=>key!=='config'))throw Error('protected-stage requires only --config ABS_PRIVATE_JSON');
  const {loadProtectedStageConfig}=await import('../skills/smsai/scripts/controller-provider.mjs');
  const {launchSupervisedControlledStage}=await import('../skills/smsai/scripts/controller-recovery.mjs');
  const config=loadProtectedStageConfig(values.config),abort=new AbortController(),stop=()=>abort.abort();
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try{
    const result=await launchSupervisedControlledStage({...config,mode:'foreground-controlled',signal:abort.signal});
    console.log(JSON.stringify({scope:result.scope,host:result.host.seal}));
  }finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}
}

export async function protectedDelivery(values){
  if(typeof values.config!=='string'||Object.keys(values).some(key=>key!=='config'))throw Error('protected-delivery requires only --config ABS_PRIVATE_JSON');
  const {readProtected}=await import('../skills/smsai/scripts/controller-provider.mjs');
  const {commitControlledDelivery}=await import('../skills/smsai/scripts/controller-delivery-commit.mjs');
  const config=JSON.parse(readProtected(values.config));
  const allowed=['version','operation','project','authority','run','approvalFile','identities','environment','timeoutMs'];
  if(!config||typeof config!=='object'||Array.isArray(config)||Object.keys(config).some(key=>!allowed.includes(key))||config.version!==1||!['commit','accept'].includes(config.operation))throw Error('invalid protected delivery config');
  const inside=(base,target)=>target===base||target.startsWith(base+path.sep);
  if(typeof config.project!=='string'||!path.isAbsolute(config.project)||fs.realpathSync(config.project)!==config.project)throw Error('canonical protected project required');
  if(inside(config.project,values.config)||inside(source,values.config))throw Error('delivery config must remain outside project/runtime');
  const environment=config.environment;
  if(!environment||Object.keys(environment).sort().join(',')!=='AGENT_TEAM_RECORDS,AGENT_TEAM_STATE,HOME')throw Error('explicit protected delivery environment required');
  for(const directory of Object.values(environment)){
    if(typeof directory!=='string'||!path.isAbsolute(directory)||fs.realpathSync(directory)!==directory)throw Error('canonical delivery environment required');
    const stat=fs.lstatSync(directory);
    if(!stat.isDirectory()||stat.uid!==process.geteuid()||(stat.mode&0o077)||inside(config.project,directory)||inside(directory,config.project)||inside(directory,values.config))throw Error('unsafe protected delivery environment');
  }
  const {version,...options}=config;
  const result=await commitControlledDelivery({...options,nativeHost:'codex',environment:{...environment,PATH:path.dirname(process.execPath)+':/usr/bin:/bin'}});
  console.log(JSON.stringify(result));
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' }, project: { type: 'string' }, hosts: { type: 'string' }, model: { type: 'string', multiple: true },
      'planning-only': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0] ?? (values.help ? 'help' : undefined);
  if (values.help || command === 'help') { console.log(usage); return; }
  if (positionals.length > 1) throw new Error(usage);
  if (command === 'protected-stage') return protectedStage(values);
  if (command === 'protected-delivery') return protectedDelivery(values);
  if (values.config!==undefined) throw Error('--config is only for protected-stage/protected-delivery');
  if (command === 'setup') return setup(values);
  if (command === 'doctor') return doctor(values);
  if (command === 'remove') return remove(values);
  throw new Error(usage);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`smsai: ${error.message}`);
    process.exitCode = 1;
  });
}
