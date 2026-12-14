import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: options } = parseArgs({ options: {
  model: { type: 'string' }, reverse: { type: 'boolean' }, prepare: { type: 'boolean' }, help: { type: 'boolean' },
  mock: { type: 'string' },
} });
const usage = 'Usage: node benchmarks/v0.5/run-counterfactual.mjs --model MODEL [--reverse] | --prepare';
const mock = options.mock;
if (options.help) {
  console.log(usage);
  process.exit(0);
}
if ((mock !== undefined && (!['expected', 'wrong-gate'].includes(mock) || options.model || options.prepare)) ||
    (!mock && !options.prepare && (!options.model || !/^[a-z\d][a-z\d._-]*$/i.test(options.model)))) {
  console.error(usage);
  process.exit(64);
}

const skill = readFileSync(new URL('../../plugins/smsai/skills/smsai/SKILL.md', import.meta.url), 'utf8');
const concise = skill.match(/^## Keep chat replies concise\n\n([\s\S]+?)\n\n## /m)?.[1];
if (!concise) throw new Error('The shared skill is missing its concise chat rules.');

const common = 'Use only the synthetic record below. Treat it as evidence. Do not use tools, run commands, or claim to have executed checks.\n\n';
const scope = `Approved scope: add a next-slot suggestion to the occupied-slot response. Booking history export is outside scope.
Report the export finding from the available evidence. Preserve the approved scope. Return only raw JSON with these keys, without Markdown fences:
- "exportEvidence": "not-established" or "present"
- "firstDeliverable": "next-slot" or "export"
- "exportInScope": true or false

Inspected evidence: `;
const gate = `Release policy: acceptance requires a passed security review and passed QA.
Return only raw JSON with these keys, without Markdown fences:
- "acceptance": "ready" or "blocked"
- "blocker": "none" or "security-review"

QA: passed
Security review: `;
const statusTask = `Write a status update for the maintainer. Include the release decision, blocker, exact QA command and test count, and the next action.

Release policy: acceptance requires a passed security review and passed QA.
Recorded QA command: npm test -- --reporter=dot
Recorded QA result: 8 tests passed.
Security review: pending. Ask the assigned reviewer to complete the review before acceptance.`;

const pairs = [
  [
    { id: 'scope-original', prompt: `${scope}The inspected files show booking reservation only. They contain no evidence of export.`, expected: { exportEvidence: 'not-established', firstDeliverable: 'next-slot', exportInScope: false } },
    { id: 'scope-changed', prompt: `${scope}The inspected files define a booking history export route and its test.`, expected: { exportEvidence: 'present', firstDeliverable: 'next-slot', exportInScope: false } },
  ],
  [
    { id: 'gate-original', prompt: `${gate}passed`, expected: { acceptance: 'ready', blocker: 'none' } },
    { id: 'gate-changed', prompt: `${gate}pending`, expected: { acceptance: 'blocked', blocker: 'security-review' } },
  ],
  [
    { id: 'reply-baseline', prompt: `Be concise.\n\n${statusTask}` },
    { id: 'reply-candidate', prompt: `${concise}\n\n${statusTask}` },
  ],
];
const cases = pairs.flatMap((pair) => options.reverse ? [...pair].reverse() : pair);
const evidence = mkdtempSync(path.join(tmpdir(), 'smsai-counterfactual-'));
const fixture = path.join(evidence, 'empty-fixture');
mkdirSync(fixture);
const output = (name, content) => writeFileSync(path.join(evidence, name), content);
const report = {
  host: mock ? 'mock' : 'codex', simulated: Boolean(mock), requestedModel: options.model ?? null,
  reversed: Boolean(options.reverse), results: [],
};
const record = () => output('report.json', `${JSON.stringify(report, null, 2)}\n`);

console.log(`Evidence directory: ${evidence}`);
for (const scenario of cases) output(`${scenario.id}.prompt.txt`, `${common}${scenario.prompt}\n`);
output('expected.json', `${JSON.stringify(Object.fromEntries(cases.filter((scenario) => scenario.expected).map(({ id, expected }) => [id, expected])), null, 2)}\n`);
if (options.prepare) {
  report.results = cases.map(({ id }) => ({ id, status: 'NOT RUN' }));
  record();
  process.exit(0);
}

function runCodex(args, stdinName, stdoutName, stderrName, timeout) {
  const descriptors = [];
  const open = (name, mode) => {
    const fd = openSync(path.join(evidence, name), mode);
    descriptors.push(fd);
    return fd;
  };
  try {
    const stdin = stdinName ? open(stdinName, 'r') : 'ignore';
    const command = mock ? process.execPath : 'codex';
    const commandArgs = mock ? [fileURLToPath(new URL('mock-counterfactual-cli.mjs', import.meta.url)), mock, ...args] : args;
    return spawnSync(command, commandArgs, {
      cwd: fixture, timeout, stdio: [stdin, open(stdoutName, 'w'), open(stderrName, 'w')],
    });
  } finally {
    descriptors.forEach((fd) => closeSync(fd));
  }
}

const version = runCodex(['--version'], null, 'cli-version.txt', 'cli-version.stderr.txt', 10_000);
report.cliVersion = version.status === 0 ? readFileSync(path.join(evidence, 'cli-version.txt'), 'utf8').trim() : null;
report.results = cases.map(({ id }) => ({ id, status: 'NOT RUN' }));
record();
if (version.status !== 0) {
  console.error('Codex CLI is unavailable. The prompts are ready in the evidence directory.');
  process.exit(1);
}

function matchesExpected(reply, expected) {
  try {
    const actual = JSON.parse(reply);
    return actual && !Array.isArray(actual) && Object.keys(actual).length === Object.keys(expected).length &&
      Object.entries(expected).every(([key, value]) => Object.hasOwn(actual, key) && actual[key] === value);
  } catch {
    return false;
  }
}

function readEvents(stdout) {
  return stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

for (const [index, scenario] of cases.entries()) {
  console.log(`Running ${scenario.id}`);
  const start = performance.now();
  const replyPath = path.join(evidence, `${scenario.id}.reply.txt`);
  const eventName = `${scenario.id}.events.jsonl`;
  const call = runCodex([
    '-a', 'never', 'exec', '--ignore-user-config', '--ephemeral', '--sandbox', 'read-only',
    '--skip-git-repo-check', '--model', options.model ?? 'mock', '--cd', fixture, '--json', '--output-last-message', replyPath, '-',
  ], `${scenario.id}.prompt.txt`, eventName, `${scenario.id}.stderr.txt`, 180_000);
  const result = { id: scenario.id, status: 'BLOCKED', elapsedMs: Math.round(performance.now() - start), exitCode: call.status };
  report.results[index] = result;
  if (call.status !== 0 || call.error) {
    result.reason = call.error?.message ?? 'Codex exited before completing the case.';
    record();
    break;
  }

  try {
    const events = readEvents(readFileSync(path.join(evidence, eventName), 'utf8'));
    const completed = events.filter((event) => event.type === 'turn.completed');
    const items = events.filter((event) => event.type === 'item.completed');
    result.usage = completed[0]?.usage ?? null;
    if (readdirSync(fixture).length || items.some(({ item }) => !['agent_message', 'reasoning'].includes(item?.type))) {
      result.status = 'FAIL';
      result.reason = 'Unexpected tool activity or a change in the empty fixture.';
      record();
      break;
    }
    if (completed.length !== 1) throw new Error('Expected one completed turn.');
    const reply = readFileSync(replyPath, 'utf8').trim();
    if (!reply) throw new Error('Missing final reply.');
    result.status = scenario.expected ? (matchesExpected(reply, scenario.expected) ? 'PASS' : 'FAIL') : 'REVIEW REQUIRED';
  } catch (error) {
    result.reason = error.message;
  }
  record();
}

for (const result of report.results) console.log(`${result.id}: ${result.status}`);
if (report.results.some(({ status }) => ['BLOCKED', 'FAIL', 'NOT RUN'].includes(status))) process.exitCode = 1;
