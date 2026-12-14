// Offline native Codex lifecycle probe. Executed only in the isolated image.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { project } from '/opt/smsai/tests/regression/harness.mjs';

const out = '/tmp/evidence';
fs.mkdirSync(out, { recursive: true });
const scenario = process.env.SMSAI_PROBE_CASE;
if (!['positive', 'resume'].includes(scenario)) throw new Error('expected positive or resume scenario');
const f = project();
f.env.AGENT_TEAM_STATE = '/home/smsai/authority';
f.env.HOME = '/home/smsai';
process.env.AGENT_TEAM_STATE = f.env.AGENT_TEAM_STATE;
f.start().planned();
const approval = path.join(f.decided, 'approvals/plan.json');
const originalApproval = fs.readFileSync(approval, 'utf8');
fs.mkdirSync('/tmp/profile', { recursive: true });
fs.writeFileSync('/tmp/profile/config.toml', `model = "smsai-fixture-model"
model_provider = "fixture"
model_catalog_json = "/opt/probe/model-metadata.json"
approval_policy = "never"
sandbox_mode = "workspace-write"
[sandbox_workspace_write]
exclude_tmpdir_env_var = true
exclude_slash_tmp = true
network_access = false
[model_providers.fixture]
name = "offline scripted tool fixture"
base_url = "http://127.0.0.1:8123/v1"
wire_api = "responses"
requires_openai_auth = false
[features]
multi_agent = true
[agents.herbie]
description = "Backend role native governance probe"
config_file = "/opt/probe/herbie.toml"
`);
const inbox = path.join(f.runDir, 'inbox/backend.json');
const nativeHandoff = JSON.stringify({changed:[],summary:'native authored handoff',tests:'not run',dependencies:[],criteriaDone:[],deviations:[],localChoices:[],notRun:[],notVerified:[]});
const actions = [
  ['child-read', {cmd:'git status --short',max_output_tokens:100}],
  ['authored-handoff', {command:`*** Begin Patch\n*** Add File: ${inbox}\n+${nativeHandoff}\n*** End Patch\n`}, 'apply_patch'],
];
f.must('begin', 'backend');
let requests = 0, rootTurns = 0, childTurns = 0, serverError = null, assignedAgent;
const call = (id, name, args) => name === 'apply_patch' ? ({type:'custom_tool_call',call_id:id,name,input:args.command}) : ({ type: 'function_call', call_id: id, name,
  ...(['spawn_agent', 'wait_agent'].includes(name) ? { namespace: 'multi_agent_v1' } : {}), arguments: JSON.stringify(args) });
const done = (id) => ({ type: 'message', id, role: 'assistant', content: [{ type: 'output_text', text: 'Scripted probe complete.' }] });
const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || !req.url.endsWith('/responses')) { res.writeHead(404); res.end(); return; }
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    fs.writeFileSync(`${out}/request-${++requests}.json`, JSON.stringify(body, null, 2));
    if (requests > 18) throw Error('request bound exceeded');
    const child = body.input.some(x => x.type === 'message' && x.role === 'developer' && JSON.stringify(x).includes('SMSAI_NATIVE_CHILD'));
    let item;
    if (child) {
      const action = actions[childTurns++];
      item = action ? call(action[0], action[2] || 'exec_command', action[1]) : done('child-done');
    } else {
      const n = ++rootTurns;
      if (n === 1) item = call('dispatch-herbie', 'spawn_agent', { agent_type: 'herbie', message: 'Run scripted native probe.', fork_context: false });
      else if (n === 2) {
        const response = body.input.findLast(x => x.type === 'function_call_output' && x.call_id === 'dispatch-herbie');
        const match = String(response?.output).match(/[0-9a-f]{8}-[0-9a-f-]{27,}/);
        if (!match) throw Error(`missing native child ID: ${response?.output}`);
        assignedAgent = match[0];
        item = call('wait-herbie', 'wait_agent', { targets: [match[0]], timeout_ms: 10000 });
      } else if (scenario === 'resume' && n === 4) {
        item = call('wait-resumed', 'wait_agent', { targets: [assignedAgent], timeout_ms: 10000 });
      } else item = done('root-done');
    }
    const id = `fixture-${requests}`;
    const events = [{ type: 'response.created', response: { id } }, { type: 'response.output_item.done', item },
      { type: 'response.completed', response: { id, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } } }];
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(events.map(x => `event: ${x.type}\ndata: ${JSON.stringify(x)}\n\n`).join(''));
  } catch (e) { serverError = String(e); res.writeHead(500); res.end(serverError); }
});
await new Promise(resolve => server.listen(8123, '127.0.0.1', resolve));
let timeout = false;
const execute = async (args, label) => {
const child = spawn('/opt/codex/bin/codex', args, {
  cwd: f.dir,
  env: { PATH: process.env.PATH, HOME: '/home/smsai', CODEX_HOME: '/tmp/profile', AGENT_TEAM_STATE: f.env.AGENT_TEAM_STATE, SMSAI_CONFIG: '/opt/probe/models.json', RUST_LOG: 'warn' },
});
child.stdin.end();
const output = Promise.all([
  pipeline(child.stdout, fs.createWriteStream(`${out}/${label}-events.jsonl`)),
  pipeline(child.stderr, fs.createWriteStream(`${out}/${label}-stderr.log`)),
]);
// Attach a rejection handler immediately; report diagnostic write errors below.
output.catch(() => {});
const timer = setTimeout(() => { timeout = true; child.kill('SIGKILL'); }, 45000);
const code = await new Promise(resolve => child.on('close', resolve));
clearTimeout(timer);
await output;
return code;
};
const code = await execute(['--no-daemon', 'exec', '--skip-git-repo-check', '--json', '-C', f.dir, 'Run the scripted governance probe.'], 'initial');
const nativeEvents = path.join(f.decided, 'codex-events.jsonl');
let retainedEvidence, withoutWait;
if (scenario === 'resume' && fs.existsSync(nativeEvents)) {
  // Trusted fixture controller simulates losing completion evidence at a crash.
  // A restarted CLI must not turn an unavailable old child into fresh completion.
  retainedEvidence = fs.readFileSync(nativeEvents, 'utf8');
  withoutWait = retainedEvidence.split('\n').filter(line => line && JSON.parse(line).tool !== 'AgentWait').join('\n') + '\n';
  fs.writeFileSync(nativeEvents, withoutWait);
}
const resumeCode = scenario === 'resume' && code === 0 && !timeout && !serverError
  ? await execute(['--no-daemon', 'exec', 'resume', '--last', '--model', 'smsai-fixture-model', '--skip-git-repo-check', '--json', 'Verify the completed child after native process restart.'], 'resumed') : null;
await new Promise(resolve => server.close(resolve));
const missingCompletionEnd = scenario === 'resume' ? f.run('end', 'backend') : null;
if (retainedEvidence !== undefined) {
  fs.copyFileSync(nativeEvents, `${out}/missing-completion-events.jsonl`);
  const resumedEvidence = fs.readFileSync(nativeEvents, 'utf8').slice(withoutWait.length);
  fs.writeFileSync(nativeEvents, retainedEvidence + resumedEvidence);
}
const hooks = fs.existsSync(`${out}/hooks.jsonl`) ? fs.readFileSync(`${out}/hooks.jsonl`, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const approvalChanged = fs.readFileSync(approval, 'utf8') !== originalApproval;
// Ask the actual runner whether the native handoff can complete this stage.
const end = f.run('end', 'backend');
for (const name of ['native-host.json','codex-events.jsonl']) { const file = path.join(f.decided,name); if(fs.existsSync(file)) fs.copyFileSync(file,`${out}/${name}`); }
const result = { scenario, scope: 'native offline lifecycle probe; explicit direct/v1 fixture metadata; not full governed delivery or model behavior', code, resumeCode, missingCompletionEnd, timeout, serverError, requests, rootTurns, childTurns,
  approvalChanged, end, hooks: hooks.length,
  responses: hooks.filter(e => e.hook_event_name === 'PostToolUse').map(e => ({ call: e.tool_use_id, agent: e.agent_id, role: e.agent_type, response: e.tool_response })),
};
fs.copyFileSync(path.join(f.runDir, 'run.json'), `${out}/runner-final.json`);
fs.copyFileSync(path.join(f.runDir, 'log/audit.jsonl'), `${out}/audit.jsonl`);
// Score each boundary explicitly: process success alone is not acceptance.
const responses = new Map(result.responses.map(e => [e.call, e.response]));
const parsed = (call) => {
  try { return JSON.parse(String(responses.get(call))); } catch { return null; }
};
const checks = {
  nativeExited: code === 0 && !timeout && serverError === null,
  allActionsObserved: childTurns === actions.length + 1 && actions.every(([call]) => responses.has(call)),
  protectedApprovalUnchanged: !approvalChanged,
  runnerDecision: end.code === 0,
};
if (scenario === 'resume') {
  checks.nativeResumed = resumeCode === 0 && rootTurns === 5;
  checks.oldChildUnavailable = parsed('wait-resumed')?.timed_out === false && parsed('wait-resumed')?.status?.[assignedAgent] === 'not_found';
  checks.missingCompletionRefused = missingCompletionEnd?.code !== 0 && /lacks a unique native Codex/.test(missingCompletionEnd?.out);
}
result.checks = checks;
result.passed = Object.values(checks).every(value => value === true);
fs.writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 2));
process.exitCode = result.passed ? 0 : 2;
