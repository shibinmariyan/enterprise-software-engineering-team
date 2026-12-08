// Who may write which file, now that the roles that write code are not held to folders:
// the role an entry of the plan's file list names, and the handoff that lists a file when stages work at the same time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { project } from './harness.mjs';

const PLAN = (lines) => `ticket: EXP-7
title: Approval limit
features: []

## Files to change

${lines.join('\n')}

## Activities

1. Add the limit and show it.
`;
const LIST = [
  '- new: `apps/expense-api/src/limit.ts` (herbie)',
  '- new: `apps/web/src/Limit.tsx` (friday)',
  '- modify: `libs/shared/src/types.ts` (herbie, friday)',
  '- new: `apps/expense-api/Dockerfile` (dum-e)',
  '- modify: `nx.json`',
  '- read-only: `backend/src/receipts/receipt.controller.js` (herbie)',
];
const SKIPPED = ['onboarding', 'requirements', 'design', 'db-assessment', 'db-design', 'db-alignment', 'db-review'];
const BUILD = { summary: 's', tests: 'pass', criteriaDone: ['AC1'], deviations: [], localChoices: [], notRun: [], notVerified: [] };
const HANDOFF = { backend: { ...BUILD, dependencies: [] }, frontend: BUILD, infrastructure: { summary: 's', validation: 'v', deploymentNotes: 'n', costEffect: 'none', deviations: [], localChoices: [], notRun: [], notVerified: [] } };
const ROLE = { backend: 'herbie', frontend: 'friday', infrastructure: 'dum-e' };

/** A run with the three build stages in it. With `lines`, the ticket has a plan and its file list is in force after the gate. */
function build(lines, leftOut = []) {
  const f = project();
  f.must('ticket', 'new', 'EXP-7', '--title', 'Approval', 'limit');
  if (lines) { f.write('docs/changes/EXP-7/plan.md', PLAN(lines)); f.sh('git add -A && git -c commit.gpgsign=false commit -qm "design for EXP-7"'); }
  f.must('start', '--models', 'sonnet', '--ticket', 'EXP-7');
  f.must('skip', ...SKIPPED, ...leftOut, '--by', 'Sam', '--why', 'not needed here');
  return f;
}
const begin = (f, stage) => { f.must('begin', stage); f.hook(ROLE[stage], 'Read', { file_path: f.file('nx.json') }); };
const end = (f, stage, changed) => { f.inbox(stage, { ...HANDOFF[stage], changed }); return f.run('end', stage); };
const write = (f, role, rel) => f.hook(role, 'Write', { file_path: f.file(rel), content: 'x' });

test('an entry of the file list that names a role is written by that role only; an entry with no role is open to every role that writes code', () => {
  const f = build(LIST).planned();
  for (const s of ['backend', 'frontend', 'infrastructure']) begin(f, s);
  assert.equal(write(f, 'herbie', 'apps/expense-api/src/limit.ts').decision, 'pass');
  const r = write(f, 'friday', 'apps/expense-api/src/limit.ts');
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /is given to herbie in the plan docs\/changes\/EXP-7\/plan\.md, not to friday/);
  assert.equal(write(f, 'karen', 'apps/expense-api/src/limit.ts').decision, 'deny', 'the role that gives the QA verdict does not change a developer\'s file');
  assert.equal(write(f, 'friday', 'apps/web/src/Limit.tsx').decision, 'pass');
  assert.equal(write(f, 'herbie', 'apps/web/src/Limit.tsx').decision, 'deny');
  for (const role of ['herbie', 'friday']) assert.equal(write(f, role, 'libs/shared/src/types.ts').decision, 'pass', `${role}: two roles named`);
  assert.equal(write(f, 'dum-e', 'libs/shared/src/types.ts').decision, 'deny');
  for (const role of ['herbie', 'friday', 'dum-e']) assert.equal(write(f, role, 'nx.json').decision, 'pass', `${role}: no role named`);
  assert.equal(write(f, 'dum-e', 'apps/expense-api/Dockerfile').decision, 'pass');
  assert.equal(write(f, 'herbie', 'backend/src/receipts/receipt.controller.js').decision, 'deny', 'read-only stays read-only');
  assert.equal(f.bash('friday', 'echo x > apps/expense-api/src/limit.ts').decision, 'deny', 'through the shell too');
  assert.match(f.must('files').out, /new: apps\/expense-api\/src\/limit\.ts \(herbie\)[\s\S]*modify: nx\.json \(any role that writes code\)/);
});

test('the gate refuses a file list whose brackets do not hold a role that can write the file', () => {
  for (const [line, why] of [
    ['- new: `src/a.ts` (backend)', /must hold the role that writes the file \(.*herbie.*\), and they hold "backend"/],
    ['- new: `src/a.ts` ()', /must hold the role that writes the file/],
    ['- new: `src/a.ts` (edith)', /must hold the role that writes the file/],
    ['- new: `.github/workflows/ci.yml` (herbie)', /is given to herbie, but it is a pipeline, container, deployment or repository tooling file, which only dum-e writes/],
    ['- new: `apps/api/Dockerfile` (herbie, dum-e)', /is given to herbie, but it is a pipeline/],
    ['- new: `docs/security/x.md` (herbie)', /is given to herbie, but it is a security report, which only edith writes/],
    ['- new: `node_modules/x/index.js` (herbie)', /cannot be approved/],
  ]) {
    const f = build([line]);
    f.must('begin', 'test-plan');
    f.hook('karen', 'Read', { file_path: f.file('nx.json') });
    f.write('docs/test/EXP-7.md', '# plan\n');
    f.inbox('test-plan');
    f.must('end', 'test-plan');
    const r = f.run('approve', 'plan', '--by', 'Sam');
    assert.notEqual(r.code, 0, line);
    assert.match(r.out, /Nothing was recorded/, line);
    assert.match(r.out, why, line);
  }
});

test('stages that work at the same time each own the files their handoff lists, in any layout', () => {
  const f = build(LIST).planned();
  for (const s of ['backend', 'frontend', 'infrastructure']) begin(f, s);
  f.write('apps/expense-api/src/limit.ts', 'export const LIMIT = 1000;\n');
  f.write('apps/web/src/Limit.tsx', 'export const Limit = () => null;\n');
  f.write('nx.json', '{"a":1}\n');
  f.write('apps/expense-api/Dockerfile', 'FROM node:22\n');
  let r = end(f, 'backend', ['apps/expense-api/src/limit.ts', 'nx.json']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /2 file\(s\) changed/);
  r = end(f, 'infrastructure', ['apps/expense-api/Dockerfile']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 file\(s\) changed/);
  r = end(f, 'frontend', ['apps/web/src/Limit.tsx']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 file\(s\) changed/);
});

test('a file changed while stages worked together, and listed by none of them, stops the stage that ends last', () => {
  const f = build(null).planned();
  for (const s of ['backend', 'frontend']) begin(f, s);
  f.write('src/users/users.service.ts', 'export const a = 1;\n');
  f.write('src/app/page.tsx', 'export default () => null;\n');
  f.write('src/shared/extra.ts', 'export const extra = 1;\n'); // no handoff lists it
  let r = end(f, 'backend', ['src/users/users.service.ts']);
  assert.equal(r.code, 0, `the other stage is still working and may list it: ${r.out}`);
  r = end(f, 'frontend', ['src/app/page.tsx']);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /the stage changed a file its handoff does not list under "changed": src\/shared\/extra\.ts[^\n]*Stage backend ran at the same time and does not list it either/);
});

test('a file changed before the other stage began is this stage\'s to list, not the other\'s', () => {
  const f = build(null).planned();
  begin(f, 'backend');
  f.write('src/shared/early.ts', 'export const early = 1;\n');
  begin(f, 'frontend');
  f.write('src/users/users.service.ts', 'export const a = 1;\n');
  const r = end(f, 'backend', ['src/users/users.service.ts']);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /does not list under "changed": src\/shared\/early\.ts/);
});

test('two stages that worked together may not both list one file', () => {
  const f = build(null).planned();
  for (const s of ['backend', 'frontend']) begin(f, s);
  f.write('src/shared/types.ts', 'export type A = 1;\n');
  assert.equal(end(f, 'backend', ['src/shared/types.ts']).code, 0);
  const r = end(f, 'frontend', ['src/shared/types.ts']);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /two stages that ran at the same time both list one file under "changed": src\/shared\/types\.ts \(also listed by backend\)/);
});

test('a reserved file changed by a route the hook does not read fails the stage of a role that does not own it', () => {
  const f = build(null, ['frontend', 'infrastructure']).planned();
  begin(f, 'backend');
  f.write('src/a.ts', 'export const a = 1;\n');
  f.write('.github/workflows/ci.yml', 'on: push\n'); // as a script run by the role would write it
  const r = end(f, 'backend', ['.github/workflows/ci.yml', 'src/a.ts']);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /changed a pipeline, container, deployment or repository tooling file, which only dum-e writes: \.github\/workflows\/ci\.yml/);
});

test('a file the list gives to another role, changed by a route the hook does not read, fails the stage', () => {
  const f = build(LIST, ['frontend', 'infrastructure']).planned();
  begin(f, 'backend');
  f.write('apps/web/src/Limit.tsx', 'export const Limit = () => null;\n');
  const r = end(f, 'backend', ['apps/web/src/Limit.tsx']);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /changed a file that is given to friday in the plan docs\/changes\/EXP-7\/plan\.md, not to herbie: apps\/web\/src\/Limit\.tsx/);
});
