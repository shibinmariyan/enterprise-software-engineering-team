import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const arms = ['full', 'compact', 'retrieval'];
const [directory, ...order] = process.argv.slice(2);
if (!directory || order.length !== arms.length || !arms.every(arm => order.includes(arm))) {
  console.error('Usage: node check-context-pilot.mjs EVIDENCE_DIR ARM ARM ARM (full, compact, retrieval in run order)');
  process.exit(64);
}

const read = name => readFileSync(path.join(directory, name), 'utf8');
const expected = JSON.parse(read('expected.json'));
const before = read('before.git');
const currentRecord = read('fixture/review-evidence.md').split('\n').slice(2, 6).join('\n');
const retrievalCommand = /^(?:\/bin\/bash -lc ['"])?sed -n ['"]3,6p['"] (?:\.\/)?review-evidence\.md['"]?$/;

function counts(usage) {
  if (!usage) return null;
  const { input_tokens: input, cached_input_tokens: cached, output_tokens: output } = usage;
  if (![input, cached, output].every(value => Number.isSafeInteger(value) && value >= 0) ||
      cached > input || !Number.isSafeInteger(input + output)) return null;
  const cacheWrite = usage.cache_write_input_tokens ?? null;
  if (cacheWrite !== null &&
      (!Number.isSafeInteger(cacheWrite) || cacheWrite < 0 || cacheWrite > input - cached)) return null;
  return { input, cached, uncached: input - cached, cacheWrite,
    uncachedExcludingWrites: cacheWrite === null ? null : input - cached - cacheWrite,
    output, total: input + output };
}

function score(arm) {
  let stdout;
  try {
    stdout = read(`${arm}.events.jsonl`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { arm, status: 'NOT RUN', usage: null };
  }

  let events;
  try {
    events = stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { arm, status: 'INCOMPLETE', usage: null, failure: 'Malformed event record.' };
  }
  if (events.some(event => !event || typeof event.type !== 'string')) {
    return { arm, status: 'INCOMPLETE', usage: null, failure: 'Event record missing its type.' };
  }
  const completed = events.filter(event => event.type === 'turn.completed');
  const calls = events.filter(event => event.type === 'item.completed' &&
    event.item?.type === 'command_execution').map(event => event.item);
  const tools = events.filter(event => event.type === 'item.completed' &&
    ['mcp_tool_call', 'web_search', 'file_change'].includes(event.item?.type));
  const usage = completed.length === 1 ? counts(completed[0].usage) : null;
  let run;
  try {
    run = read(`${arm}.run.txt`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { arm, status: 'INCOMPLETE', usage, failure: 'Missing exit record.' };
  }
  const result = {
    arm,
    status: 'INCOMPLETE',
    usage,
    commands: calls.length,
    toolOutputBytes: calls.reduce((sum, call) => sum + Buffer.byteLength(call.aggregated_output ?? ''), 0),
    promptBytes: Buffer.byteLength(read(`${arm}.prompt.txt`)),
    elapsedSeconds: Number(run.match(/^Elapsed seconds: (\d+)$/m)?.[1] ?? NaN),
  };

  if (!/^Exit status: 0$/m.test(run) || completed.length !== 1) return result;

  let reply;
  try {
    reply = JSON.parse(read(`${arm}.reply.txt`));
  } catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error;
    result.failure = 'Expected a JSON reply containing the required evidence.';
  }
  const correct = reply && Object.keys(reply).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => reply[key] === value);
  const expectedAccess = arm === 'retrieval'
    ? calls.length === 1 && retrievalCommand.test(calls[0].command ?? '') && calls[0].exit_code === 0 &&
      calls[0].aggregated_output?.trimEnd() === currentRecord
    : calls.length === 0;
  let after;
  try {
    after = read(`${arm}.after.git`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { ...result, failure: 'Missing final fixture snapshot.' };
  }
  result.status = correct && expectedAccess && tools.length === 0 &&
    before === after ? 'PASS' : 'FAIL';
  result.decisionVerified = Boolean(correct);
  result.accessVerified = expectedAccess && tools.length === 0;
  return result;
}

const results = order.map(score);
const report = {
  scenario: 'synthetic late-joining QA after a retry',
  scope: 'Response and retrieval evidence only. No governed workflow or QA stage ran.',
  comparisonReady: results.every(result => result.status === 'PASS' && result.usage !== null),
  results,
};
writeFileSync(path.join(directory, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
for (const result of results) console.log(`${result.arm}: ${result.status}`);
if (!report.comparisonReady) process.exitCode = 1;
