import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [order] = process.argv.slice(2);
assert.ok(order === 'normal' || order === 'reverse', 'Specify normal or reverse order.');
const reversed = order === 'reverse';
const ids = ['scope-original', 'scope-changed', 'gate-original', 'gate-changed', 'reply-baseline', 'reply-candidate'];
const expectedOrder = reversed ? [ids[1], ids[0], ids[3], ids[2], ids[5], ids[4]] : ids;
const runner = fileURLToPath(new URL('run-counterfactual.mjs', import.meta.url));

function runOffline(args, expectedExit, readResult) {
  const work = mkdtempSync(path.join(tmpdir(), 'smsai-offline-check-'));
  try {
    const invocation = spawnSync(process.execPath, [runner, ...args, ...(reversed ? ['--reverse'] : [])], {
      env: { ...process.env, TMPDIR: work }, stdio: ['ignore', 'ignore', 'inherit'], timeout: 8000,
    });
    if (invocation.error) throw invocation.error;
    assert.equal(invocation.status, expectedExit);
    const dirs = readdirSync(work);
    assert.equal(dirs.length, 1, 'The benchmark should create one evidence directory.');
    const read = (name) => readFileSync(path.join(work, dirs[0], name), 'utf8');
    const report = JSON.parse(read('report.json'));
    assert.deepEqual(report.results.map(({ id }) => id), expectedOrder);
    assert.equal(report.requestedModel, null);
    return readResult(report, read);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const prepared = runOffline(['--prepare'], 0, (report, read) => {
  assert.ok(report.results.every(({ status }) => status === 'NOT RUN'));
  return {
    report,
    expected: JSON.parse(read('expected.json')),
    prompts: Object.fromEntries(expectedOrder.map((id) => [id, read(`${id}.prompt.txt`)])),
  };
});

function verifyMock(mode, expectedExit) {
  return runOffline(['--mock', mode], expectedExit, (report) => {
    assert.equal(report.host, 'mock');
    assert.equal(report.simulated, true);
    for (const result of report.results) {
      const expected = result.id.startsWith('reply-') ? 'REVIEW REQUIRED' :
        mode === 'wrong-gate' && result.id === 'gate-changed' ? 'FAIL' : 'PASS';
      assert.equal(result.status, expected, result.id);
      assert.equal(result.usage, null, 'Mock outcomes must not imply live token usage.');
    }
    return report;
  });
}

const mockExpected = verifyMock('expected', 0);
const mockWrongGate = verifyMock('wrong-gate', 1);
process.stdout.write(`${JSON.stringify({
  offlineChecks: 'PASS', liveModelCalls: 'NOT RUN', nodeVersion: process.version,
  prepared, simulatedScorerChecks: { expected: mockExpected, wrongGate: mockWrongGate },
}, null, 2)}\n`);
