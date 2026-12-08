// The orchestrator's instructions for a stage are kept in `stages/<id>.md` and arrive when the stage begins.
// These tests hold the two halves together: no stage without its text, and no text that the run script does not print.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { project, PACK, NAME, TMP } from './harness.mjs';

const SKILL = path.join(PACK, 'skills', NAME);
const cfg = JSON.parse(fs.readFileSync(path.join(SKILL, 'scripts', 'run-config.json'), 'utf8'));
const skill = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
const textOf = (id) => fs.readFileSync(path.join(SKILL, 'stages', `${id}.md`), 'utf8').trim();

test('stage text: every stage has its instructions, and there is no file for a stage that does not exist', () => {
  const ids = cfg.stages.map((s) => s.id).sort();
  assert.deepEqual(fs.readdirSync(path.join(SKILL, 'stages')).map((f) => f.replace(/\.md$/, '')).sort(), ids);
  for (const id of ids) assert.ok(textOf(id).length > 200, id);
});
test('stage text: each file starts the stage\'s own role, with its model, and ends the stage with the run script', () => {
  for (const s of cfg.stages) {
    const t = textOf(s.id);
    assert.ok(t.includes(`Start the subagent \`${NAME}:${s.role}\` with the Agent tool.`), s.id);
    assert.ok(t.includes('never start a role without a `model`, and never with another one'), s.id);
    assert.ok(t.includes(`Then run \`node scripts/run.mjs end ${s.id}\`.`), s.id);
    assert.equal(/\*\*Verdict:\*\*/.test(t), Boolean(s.verdict), `${s.id}: the verdict rule is in the file exactly when the stage has a verdict`);
  }
});
test('stage text: SKILL.md still names every stage, its begin command, and the rule that the printed text is part of the skill', () => {
  for (const s of cfg.stages) {
    assert.ok(skill.includes(`**Stage \`${s.id}\`, role \`${s.role}\`.**`), s.id);
    assert.ok(skill.includes(`Run \`node scripts/run.mjs begin ${s.id}\`; it prints this stage's instructions and its file paths.`), s.id);
    if (s.optional) assert.ok(skill.includes(`the exact command \`node <the script's full path> skip ${s.id} --by <their name>\``), `${s.id}: how to leave it out stays in SKILL.md, since its file is never shown then`);
  }
  assert.match(skill, /prints under `Instructions for stage <id>` is part of this skill/);
});
test('stage text: `begin` prints the stage\'s instructions in full, and `end --begin` prints the next stage\'s', () => {
  const p = project().start();
  const first = p.must('begin', 'test-plan').out;
  assert.ok(first.includes(`Instructions for stage test-plan (part of the team's skill; follow them):\n${textOf('test-plan')}`));
  const q = project().start().planned();
  q.must('begin', 'backend');
  q.hook('herbie', 'Read', { file_path: q.file('backend/package.json') });
  q.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000 };\n', 'herbie');
  q.inbox('backend');
  const next = q.must('end', 'backend', '--begin', 'security-review').out;
  assert.ok(next.includes(textOf('security-review')));
  assert.ok(!next.includes(textOf('qa')));
});
test('stage text: with a stage\'s file missing or empty, `begin` refuses and records nothing', () => {
  for (const damage of ['missing', 'empty']) {
    const copy = path.join(TMP, `skill-${damage}`);
    fs.cpSync(SKILL, copy, { recursive: true });
    const f = path.join(copy, 'stages', 'test-plan.md');
    damage === 'missing' ? fs.rmSync(f) : fs.writeFileSync(f, '\n');
    const p = project().start(), run = (...a) => spawnSync('node', [path.join(copy, 'scripts', 'run.mjs'), ...a], { env: p.env, cwd: p.dir, encoding: 'utf8' });
    const before = fs.readFileSync(path.join(p.runDir, 'run.json'), 'utf8');
    const r = run('begin', 'test-plan');
    assert.equal(r.status, 1, damage); assert.match(r.stdout + r.stderr, /was not started: its instructions .* are missing or empty/);
    assert.equal(fs.readFileSync(path.join(p.runDir, 'run.json'), 'utf8'), before);
  }
});
