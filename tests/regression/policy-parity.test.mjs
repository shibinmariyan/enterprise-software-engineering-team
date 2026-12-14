import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { project, PACK } from './harness.mjs';
import { PROJECT_FILE } from '../../skills/smsai/scripts/policy-layers.mjs';

const ready = (f) => f.start().planned().stage('backend').stage('security-review').stage('qa').note('commit-msg.md', 'Implement approval limit\n');
const layer = (f, changes) => fs.writeFileSync(f.file(PROJECT_FILE), JSON.stringify({ version: 1, ...changes }));

// Isolate each bridge process from the developer's home/config. These are
// policy/translation checks, not native-host dispatch or completion evidence.
for (const host of ['codex', 'copilot', 'opencode']) {
  test(`${host} preserves layered-secret decisions for reads, edits and whole patches`, () => {
    const f = project();
    const ordinary = 'backend/src/approvals/approval.service.js';
    const secret = 'backend/src/approvals/limit.js';
    fs.writeFileSync(f.file(secret), 'const limit = 100;\n');
    layer(f, { secretPaths: ['backend/src/approvals/limit.*'] });
    let calls = 0;
    const check = (tool, file, patch) => {
      const base = { hook_event_name: 'PreToolUse', cwd: f.dir, session_id: 'parity-session', tool_use_id: `call-${++calls}`, agent_id: 'herbie-child', agent_type: 'herbie' };
      let event;
      if (host === 'opencode') event = { hook_event_name: base.hook_event_name, cwd: f.dir, agent: 'herbie', sessionID: base.session_id, callID: base.tool_use_id,
        tool: patch ? 'apply_patch' : tool.toLowerCase(), args: patch ? { patchText: patch } : tool === 'Read' ? { filePath: f.file(file) } : { filePath: f.file(file), oldString: '100', newString: '200' } };
      else event = { ...base, tool_name: patch ? (host === 'copilot' ? 'Edit' : 'apply_patch') : tool,
        tool_input: patch ? (host === 'copilot' ? patch : { command: patch }) : { file_path: f.file(file), ...(tool === 'Edit' ? { old_string: '100', new_string: '200' } : {}) } };
      const pluginProbe = `import fs from 'node:fs';
        import {SmsaiPolicy} from ${JSON.stringify(pathToFileURL(path.join(PACK, 'adapters/opencode-plugin.mjs')).href)};
        const e=JSON.parse(fs.readFileSync(0,'utf8'));
        const client={session:{get:async()=>({data:{id:e.sessionID,parentID:'parent'}}),messages:async()=>({data:[{info:{id:'message',role:'assistant',sessionID:e.sessionID,agent:e.agent},parts:[{type:'tool',callID:e.callID,sessionID:e.sessionID,messageID:'message',tool:e.tool,state:{status:'running'}}]}]})}};
        const hooks=await SmsaiPolicy({client,directory:e.cwd});
        try { await hooks['tool.execute.before'](e,{args:e.args}); await hooks['tool.execute.after'](e); console.log(JSON.stringify({decision:'pass'})); }
        catch(error){ console.log(JSON.stringify({decision:'deny',reason:error.message})); }`;
      const args = host === 'opencode' ? ['--input-type=module', '-e', pluginProbe] : [path.join(PACK, 'hooks/bridge.mjs'), '--host', host];
      const result = spawnSync(process.execPath, args, { input: JSON.stringify(event), env: { ...f.env, SMSAI_HOME: f.dir, SMSAI_CONFIG: '' }, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const response = JSON.parse(result.stdout);
      const out = response.hookSpecificOutput ?? response;
      return { decision: out.permissionDecision ?? out.decision ?? 'pass', reason: out.permissionDecisionReason ?? out.reason ?? '' };
    };
    for (const tool of ['Read', 'Edit']) {
      assert.equal(f.hook('herbie', tool, { file_path: f.file(ordinary), old_string: '100', new_string: '200' }).decision, 'pass');
      const canonical = f.hook('herbie', tool, { file_path: f.file(secret), old_string: '100', new_string: '200' });
      assert.equal(canonical.decision, 'deny');
      assert.match(canonical.reason, /secret/i);
      assert.equal(check(tool, ordinary).decision, 'pass');
      const denied = check(tool, secret);
      assert.equal(denied.decision, 'deny');
      assert.match(denied.reason, /secret/i);
    }
    const before = [ordinary, secret].map((file) => fs.readFileSync(f.file(file)));
    const patch = `*** Begin Patch\n*** Update File: ${ordinary}\n@@\n-100\n+200\n*** Update File: ${secret}\n@@\n-100\n+200\n*** End Patch\n`;
    const denied = check('Edit', null, patch);
    assert.equal(denied.decision, 'deny');
    assert.match(denied.reason, /secret/i);
    for (const [i, file] of [ordinary, secret].entries()) assert.deepEqual(fs.readFileSync(f.file(file)), before[i]);
  });
}

test('project protected-branch additions reach the runner commit gate', () => {
  const f = project();
  const branch = f.sh('git branch --show-current');
  layer(f, { protectedBranches: [branch] });
  ready(f);
  const result = f.run('commit');
  assert.notEqual(result.code, 0);
  assert.ok(result.out.includes(`No commit on "${branch}"`), result.out);
  assert.equal(f.sh('git diff --cached --name-only'), '');
});

test('layered secret globs are denied by both hook reads and runner commits', () => {
  const f = project();
  const secret = 'backend/src/approvals/limit.js';
  layer(f, { secretPaths: ['backend/src/approvals/limit.*'] });
  ready(f);
  assert.equal(f.hook('herbie', 'Read', { file_path: f.file(secret) }).decision, 'deny');
  assert.equal(f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') }).decision, 'pass');
  const result = f.run('commit');
  assert.notEqual(result.code, 0);
  assert.match(result.out, /No commit: a secret file/);
  assert.ok(result.out.includes(secret), result.out);
  assert.equal(f.sh('git diff --cached --name-only'), '');
});
