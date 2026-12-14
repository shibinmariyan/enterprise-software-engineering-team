import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { manifest } from '../../hooks/protect.mjs';

const runner = fileURLToPath(new URL('../../skills/smsai/scripts/run.mjs', import.meta.url));
const time = (seconds) => `2026-12-10T00:00:${String(seconds).padStart(2, '0')}.000Z`;
const counters = { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 8, cache_creation_input_tokens: 2 };
const message = (id, seconds, usage = counters) => ({
  type: 'assistant', timestamp: time(seconds), message: { id, model: 'synthetic-model', usage, content: [] },
});

function fixture(t, { missingCache = false, legacy = false, duplicateAgentReply = false, sameSpan = false, active = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'smsai-usage-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const project = path.join(base, 'project');
  const records = path.join(base, 'records');
  const run = path.join(project, '.agent-team/runs/enterprise-software-engineering-team/synthetic');
  const put = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const json = (file, data) => put(file, JSON.stringify(data));
  const lines = (file, data) => put(file, data.map((row) => JSON.stringify(row)).join('\n'));
  const runRecord = {
    id: 'synthetic', ticket: 'T-1', status: 'done', started: time(0), finished: time(55),
    stages: {
      backend: { status: 'done', spans: [
        { began: time(5), ended: time(15), kind: 'first work', outcome: 'failed' },
        { began: time(20), ended: time(32), kind: 'retry 1', outcome: 'completed' },
      ] },
    },
  };
  if (active) {
    runRecord.status = 'active';
    delete runRecord.finished;
    put(path.join(path.dirname(run), 'ACTIVE'), 'synthetic\n');
  }
  if (sameSpan) runRecord.stages.backend.spans = [{ began: time(5), ended: time(32), kind: 'first work', outcome: 'completed' }];
  json(path.join(run, 'run.json'), runRecord);
  const events = [
    { caller: 'orchestrator', time: time(3), sessionId: 'session-one' },
    { caller: 'orchestrator', time: time(6), sessionId: 'session-one', requestedRole: 'herbie', toolUseId: 'spawn-one' },
    { caller: 'herbie', time: time(9), sessionId: 'session-one', agentId: 'first' },
    { caller: 'orchestrator', time: time(21), sessionId: 'session-one', requestedRole: 'herbie', toolUseId: 'spawn-two' },
    { caller: 'herbie', time: time(24), sessionId: 'session-one', agentId: 'retry' },
  ];
  let previous = '';
  lines(path.join(run, 'log/audit.jsonl'), events.map((event, index) => {
    const { sessionId, agentId, requestedRole, toolUseId, ...withoutIds } = event;
    const body = { n: index + 1, ...(legacy ? withoutIds : event), prev: previous };
    previous = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
    return { ...body, hash: previous };
  }));
  const retryCounters = missingCache ? { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 8 } : counters;
  lines(path.join(records, 'session-one.jsonl'), [message('main', 3)]);
  lines(path.join(records, 'unrelated-session.jsonl'), [message('outside', 25)]);
  lines(path.join(records, 'session-one/subagents/agent-first.jsonl'), [message('first', 8), message('first', 8)]);
  lines(path.join(records, 'session-one/subagents/agent-retry.jsonl'), [message(duplicateAgentReply ? 'first' : 'retry', 22, retryCounters)]);
  const pricing = path.join(base, 'prices.json');
  json(pricing, {
    version: 1, currency: 'USD', unit: 'per-million-tokens', effectiveDate: '2026-12-01',
    rates: [{ provider: 'synthetic', model: 'synthetic-model', inputAccounting: 'uncached', input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }],
    budgets: { run: 0.0001 },
  });
  const stateRoot = path.join(base, 'state');
  if (active) {
    const id = crypto.createHash('sha256').update(fs.realpathSync(project)).digest('hex').slice(0, 16);
    json(path.join(stateRoot, id, 'enterprise-software-engineering-team/synthetic/manifest.json'),
      manifest(project, 'enterprise-software-engineering-team', 'synthetic'));
  }
  const usage = (...args) => spawnSync(process.execPath, [runner, 'usage', 'synthetic', '--records', records, ...args],
    { cwd: project, env: { PATH: process.env.PATH, HOME: base, AGENT_TEAM_STATE: stateRoot }, encoding: 'utf8' });
  const report = () => JSON.parse(fs.readFileSync(path.join(run, 'usage.json'), 'utf8'));
  return { usage, report, pricing, run, runRecord, records };
}

test('scopes transcript usage, counts retries separately, and retains the historical schedule', (t) => {
  const f = fixture(t);
  const first = f.usage('--pricing', f.pricing, '--provider', 'synthetic');
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const actual = f.report();
  assert.deepEqual(actual.coverage, { recordedInvocations: 2, measuredInvocations: 2, expected: 2, percent: 100 });
  assert.deepEqual(actual.rows.map((r) => r.outcome), ['failed', 'completed', undefined]);
  assert.equal(actual.workflow.stagesStarted, 1);
  assert.equal(actual.workflow.stageAttempts, 2);
  assert.equal(actual.workflow.retries, 1);
  assert.equal(actual.total.processedTokens, 72);
  assert.equal(actual.total.cacheRead, 24);
  assert.equal(actual.total.cacheWrite, 6);
  assert.equal(actual.total.replies, 3);
  assert.equal(actual.cost.status, 'estimated');
  assert.equal(actual.cost.warnings[0].scope, 'run');
  assert.equal(actual.pricing.basis, 'retrospective');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.run, 'run.json'), 'utf8')), f.runRecord);
  // The same rates remain in use even when the user no longer supplies the source file.
  fs.unlinkSync(f.pricing);
  assert.equal(f.usage().status, 0);
  assert.deepEqual(f.report().pricing, actual.pricing);
  assert.deepEqual(f.report().cost, actual.cost);
  const changedSchedule = structuredClone(actual.pricing.schedule);
  changedSchedule.rates[0].input = 500;
  fs.writeFileSync(f.pricing, JSON.stringify(changedSchedule));
  const change = f.usage('--pricing', f.pricing, '--provider', 'synthetic');
  assert.equal(change.status, 64, change.stdout + change.stderr);
  assert.match(change.stdout + change.stderr, /historical pricing was retained/);
  assert.deepEqual(f.report().cost, actual.cost);
  assert.deepEqual(f.report().pricing, actual.pricing);
});

test('missing cache or duplicate reply ids cannot create a complete total', (t) => {
  for (const data of [{ missingCache: true }, { duplicateAgentReply: true }]) {
    const f = fixture(t, data);
    assert.equal(f.usage().status, 0);
    const actual = f.report();
    assert.equal(actual.total, null);
    assert.equal(actual.coverage.percent, data.missingCache ? 50 : 0);
    if (data.missingCache) assert.equal(actual.rows[1].cacheWrite, null);
    else assert.match(actual.rows[1].why, /different transcript/);
  }
});

test('two invocations within one stage attempt are counted independently', (t) => {
  const f = fixture(t, { sameSpan: true });
  assert.equal(f.usage().status, 0);
  const actual = f.report();
  assert.equal(actual.workflow.stagesStarted, 1);
  assert.equal(actual.workflow.stageAttempts, 1);
  assert.equal(actual.coverage.recordedInvocations, 2);
  assert.equal(actual.coverage.measuredInvocations, 2);
});

test('an approved schedule can be retained during an active run without marking it tampered', (t) => {
  const f = fixture(t, { active: true });
  const attached = f.usage('--pricing', f.pricing, '--provider', 'synthetic');
  assert.equal(attached.status, 0, attached.stderr);
  const original = f.report().pricing;
  assert.equal(original.basis, 'recorded-during-run');
  const next = f.usage();
  assert.equal(next.status, 0, next.stderr);
  assert.deepEqual(f.report().pricing, original);
});

test('older runs still report attempt counts without guessing the transcript identity', (t) => {
  const f = fixture(t, { legacy: true });
  assert.equal(f.usage().status, 0);
  const actual = f.report();
  assert.equal(actual.total, null);
  assert.equal(actual.workflow.stageAttempts, 2);
  assert.equal(actual.coverage.measuredInvocations, 0);
  assert.equal(actual.coverage.expected, 2);
});


test('transcript model claims and pricing selection never attest execution identity or tiers', (t) => {
  for (const model of ['alias-containing-sonnet', 'sonnet', 'inherit', null]) {
    const f = fixture(t);
    for (const relative of ['session-one.jsonl', 'session-one/subagents/agent-first.jsonl', 'session-one/subagents/agent-retry.jsonl']) {
      const file = path.join(f.records, relative);
      const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
      for (const row of rows) {
        if (model === null) delete row.message.model;
        else row.message.model = model;
      }
      fs.writeFileSync(file, rows.map(JSON.stringify).join('\n') + '\n');
    }
    fs.writeFileSync(path.join(f.run, 'models.json'), JSON.stringify({ roles: { herbie: 'sonnet' } }));
    const result = f.usage('--pricing', f.pricing, '--provider', 'synthetic');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const out = f.report();
    assert.equal(out.executionIdentity.status, 'unknown');
    assert.equal(out.executionIdentity.provider, null);
    assert.equal(out.providerSource, 'user-selected-pricing-schedule');
    assert.equal(out.provider, 'synthetic');
    assert.equal(out.models.complete, false);
    assert.equal(out.models.status, 'unknown');
    assert.deepEqual(Object.keys(out.byTier), ['unknown']);
    assert.doesNotMatch(result.stdout, /match their assigned tiers|no mismatch/);
    for (const row of out.rows) {
      assert.deepEqual(row.executionIdentity, model === null
        ? { status: 'unknown', provider: null, models: [], source: null, verified: false }
        : { status: 'reported', provider: null, models: [model], source: 'claude-code-transcript', verified: false });
    }
  }
});

test('unavailable legacy transcripts report unknown identity for every unresolved invocation', (t) => {
  const f = fixture(t, { legacy: true });
  assert.equal(f.usage().status, 0);
  for (const row of f.report().rows) assert.deepEqual(row.executionIdentity,
    { status: 'unknown', provider: null, models: [], source: null, verified: false });
});

test('mixed model metadata stays partial and cannot price an invocation as complete', (t) => {
  const f = fixture(t);
  const file = path.join(f.records, 'session-one/subagents/agent-first.jsonl');
  const missing = message('additional-reply', 10);
  delete missing.message.model;
  fs.appendFileSync(file, '\n' + JSON.stringify(missing) + '\n');
  const result = f.usage('--pricing', f.pricing, '--provider', 'synthetic');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const out = f.report();
  const index = out.rows.findIndex(row => row.outcome === 'failed');
  assert.deepEqual(out.rows[index].executionIdentity, {
    status: 'partial', provider: null, models: ['synthetic-model'],
    source: 'claude-code-transcript', verified: false,
  });
  assert.equal(out.rows[index].modelsComplete, false);
  assert.deepEqual(Object.keys(out.byTier), ['unknown']);
  assert.equal(out.cost.rows[index].estimate, null);
  assert.match(out.cost.rows[index].reason, /exact model was not reported for every reply/);
  assert.equal(out.cost.total, null);
  assert.equal(out.executionIdentity.status, 'unknown');
});
