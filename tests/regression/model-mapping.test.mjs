import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { project, PACK } from './harness.mjs';

test('canonical dispatch accepts exact tiers and refuses model IDs containing a tier name', () => {
  const f = project().start();
  for (const model of ['sonnet', 'SONNET']) {
    assert.equal(f.hook('main', 'Agent', { subagent_type: 'smsai:herbie', model }).decision, 'pass');
  }
  for (const model of ['unconfigured-sonnet-model', 'sonnet-extra', 'not-sonnet', 'unknown', ['sonnet'], null, 1]) {
    const result = f.hook('main', 'Agent', { subagent_type: 'smsai:herbie', model });
    assert.equal(result.decision, 'deny', model);
    assert.match(result.reason, /model.*set to/i);
  }
});

test('the real bridge selects project mappings and honors an explicit config override', () => {
  const a = project(), b = project();
  const installHome = path.join(a.env.HOME, 'mapping-install');
  const env = { ...a.env, SMSAI_HOME: installHome, SMSAI_CONFIG: '' };
  const install = (f, prefix) => {
    const r = spawnSync(process.execPath, [path.join(PACK, 'bin/smsai.mjs'), 'setup', '--project', f.dir, '--hosts', 'codex', '--model', `codex.opus=${prefix}-sol`, '--model', `codex.sonnet=${prefix}-luna`], { env, input: '', encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  install(a, 'first'); install(b, 'second');
  a.start();
  let calls = 0;
  const dispatch = (model, config = '', alias = a.dir) => {
    const event = { hook_event_name: 'PreToolUse', cwd: alias, session_id: 'map-session', tool_use_id: `map-${++calls}`, tool_name: 'spawn_agent', tool_input: { agent_type: 'herbie', message: 'Implement backend', model } };
    const r = spawnSync(process.execPath, [path.join(PACK, 'hooks/bridge.mjs'), '--host', 'codex'], { env: { ...env, CLAUDE_PROJECT_DIR: alias, SMSAI_CONFIG: config }, input: JSON.stringify(event), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(dispatch('first-luna'), {});
  assert.equal(dispatch('second-luna').hookSpecificOutput.permissionDecision, 'deny');
  const alias = `${a.dir}-alias`;
  fs.symlinkSync(a.dir, alias, 'dir');
  assert.deepEqual(dispatch('first-luna', '', alias), {});
  const override = path.join(a.env.HOME, 'explicit-models.json');
  fs.writeFileSync(override, JSON.stringify({ models: { codex: { opus: 'second-sol', sonnet: 'second-luna' } } }));
  assert.equal(dispatch('first-luna', override).hookSpecificOutput.permissionDecision, 'deny');
  assert.deepEqual(dispatch('second-luna', override), {});
});
