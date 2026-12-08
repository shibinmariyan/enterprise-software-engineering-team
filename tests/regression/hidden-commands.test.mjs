// A command that hides what it runs: a role is asked first, and the main session is refused during a run.
// The regression suite had no case for this decision; without these, the rule could be removed and every test still passed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { project } from './harness.mjs';

const p = project().start().planned();
p.must('begin', 'backend');
for (const c of ['node -e "1"', 'python3 -c "print(1)"', 'bash -c "ls"', 'eval "$X"', 'find . -exec rm {} ;']) {
  test(`hidden: a role is asked before: ${c}`, () => assert.equal(p.bash('herbie', c).decision, 'ask', c));
  test(`hidden: the main session is refused during a run: ${c}`, () => assert.equal(p.bash('main', c).decision, 'deny', c));
}
for (const c of ['node --test tests/', 'git log --oneline', 'ls backend/src']) test(`hidden: a plain command passes for a role: ${c}`, () => assert.equal(p.bash('herbie', c).decision, 'pass', c));
