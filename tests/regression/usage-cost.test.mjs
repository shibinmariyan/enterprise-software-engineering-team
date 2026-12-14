import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateUsageCost, processedTokenCount } from '../../skills/smsai/scripts/usage-cost.mjs';

const million = 1_000_000;
const options = { provider: 'anthropic', date: '2026-12-10', complete: true };
const rate = {
  provider: 'anthropic', model: 'synthetic-a', inputAccounting: 'uncached',
  input: 3, output: 12, cacheRead: 1, cacheWrite: 4,
};
const config = {
  version: 1, currency: 'USD', unit: 'per-million-tokens',
  effectiveDate: '2026-12-01', rates: [rate],
};
const row = {
  who: 'herbie', stage: 'backend', attemptId: 'backend-1', invocationId: 'agent-1',
  source: 'measured', models: ['synthetic-a'],
  tokensIn: million, tokensOut: million, cacheRead: million, cacheWrite: million,
};

test('reports the same processed total for inclusive and disjoint cache counters', () => {
  assert.equal(processedTokenCount({ ...row, inputAccounting: 'uncached' }), 4 * million);
  assert.equal(processedTokenCount({ ...row, tokensIn: 3 * million, inputAccounting: 'includes-cache' }), 4 * million);
  assert.equal(processedTokenCount({ ...row, inputAccounting: 'includes-cache' }), null);
  assert.equal(processedTokenCount({ ...row, cacheRead: null, inputAccounting: 'uncached' }), null);
});

test('estimates configured input, output and cache rates without dropping retries', () => {
  const retry = { ...row, attemptId: 'backend-2', invocationId: 'agent-2', status: 'retry' };
  const result = estimateUsageCost([row, retry], config, options);
  assert.equal(result.status, 'estimated');
  assert.equal(result.total, 40);
  assert.equal(result.currency, 'USD');
  assert.deepEqual(result.byRole, { herbie: 40 });
  assert.deepEqual(result.byStage, { backend: 40 });
  assert.deepEqual(result.rows.map(({ attemptId, estimate }) => [attemptId, estimate]), [['backend-1', 20], ['backend-2', 20]]);
});

test('uses a complete per-model breakdown and separates inclusive cache counts', () => {
  const second = { ...rate, model: 'synthetic-b', inputAccounting: 'includes-cache', input: 2 };
  const breakdown = [
    { model: 'synthetic-a', tokensIn: million, tokensOut: million, cacheRead: 0, cacheWrite: 0 },
    { model: 'synthetic-b', tokensIn: 2 * million, tokensOut: 0, cacheRead: million, cacheWrite: 0 },
  ];
  const measured = {
    ...row, models: ['synthetic-a', 'synthetic-b'], tokensIn: 3 * million, cacheWrite: 0,
    usageByModel: breakdown,
  };
  const both = { ...config, rates: [rate, second] };
  assert.equal(estimateUsageCost([measured], both, options).total, 18);
  assert.equal(estimateUsageCost([{ ...measured, tokensIn: million }], both, options).total, null);
  assert.equal(estimateUsageCost([{ ...measured, usageByModel: undefined }], both, options).total, null);
});

test('keeps missing usage, provider and pricing separate from measured subtotal', () => {
  const missing = [
    { ...row, cacheWrite: null },
    { ...row, provider: 'other' },
    { ...row, models: ['synthetic-a-latest'] },
    { ...row, source: 'unavailable' },
  ];
  const result = estimateUsageCost([row, ...missing], config, options);
  assert.equal(result.total, null);
  assert.equal(result.subtotal, 20);
  assert.equal(result.status, 'partial');
  assert.ok(result.rows.slice(1).every(({ estimate, reason }) => estimate === null && reason));
  assert.equal(estimateUsageCost([row], config, { ...options, complete: false }).total, null);
  assert.equal(estimateUsageCost([row], config, { ...options, provider: undefined }).subtotal, null);
});

test('requires applicable cache creation rates for reported durations', () => {
  const mixed = { ...row, cacheWrite1h: 400_000 };
  assert.equal(estimateUsageCost([mixed], config, options).total, null);
  const differentiated = { ...config, rates: [{ ...rate, cacheWrite1h: 9 }] };
  assert.equal(estimateUsageCost([mixed], differentiated, options).total, 22);
  assert.equal(estimateUsageCost([row], differentiated, options).total, null);
});

test('rejects invalid, future, duplicate, and absent schedules', () => {
  for (const invalid of [null, { ...config, effectiveDate: '2026-12-11' }, { ...config, effectiveDate: '2026-02-30' },
    { ...config, rates: [rate, rate] }, { ...config, budgets: null }, { ...config, rates: [{ ...rate, cacheWrite: -1 }] }]) {
    const result = estimateUsageCost([row], invalid, options);
    assert.equal(result.status, 'unavailable');
    assert.equal(result.total, null);
    assert.deepEqual(result.warnings, []);
  }
});

test('warns at the configured threshold without controlling workflow', () => {
  const budgeted = { ...config, budgets: { run: 25, invocation: 20, warningPercent: 80 } };
  const aggregate = { ...row, invocationId: null, attemptId: null };
  const result = estimateUsageCost([row, aggregate, { ...row, source: 'unavailable' }], budgeted, options);
  assert.equal(result.subtotal, 40);
  assert.equal(result.total, null);
  assert.deepEqual(result.warnings.map(({ scope, attemptId, severity, basis }) => [scope, attemptId, severity, basis]), [
    ['run', null, 'limit-reached', 'measured-subtotal'],
    ['invocation', 'backend-1', 'limit-reached', 'estimate'],
  ]);
  assert.deepEqual(estimateUsageCost([row], budgeted, options).warnings.map(({ severity }) => severity), [
    'warning-threshold', 'limit-reached',
  ]);
});
