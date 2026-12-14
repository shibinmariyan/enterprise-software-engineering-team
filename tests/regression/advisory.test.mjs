// Regression cases for findings that are under a security advisory. This file is kept out of the public repository
// until the release that fixes them. Each case states the behaviour wanted after its fix and is marked `todo` until then.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { project, RUN, TMP, NAME, STATE_NAMESPACE } from './harness.mjs';
const { packDir } = await import(path.resolve(import.meta.dirname, '..', '..', 'hooks', 'protect.mjs'));

const todo = { todo: true };
const denied = (r, why) => { assert.equal(r.decision, 'deny', JSON.stringify(r)); if (why) assert.match(r.reason, why); };
const ready = () => project().start().planned().stage('backend').stage('security-review').stage('qa');
const MESSAGE = 'EXP-7 require a second approver above the limit\n\nClaims above 1,000 need two approvals.\n';

// A light run at the backend stage. The developer's own skip and approval, from a terminal, are in `start()` and `planned()`.
const p = project().start().planned();
const skipByMain = p.bash('main', `node ${RUN} skip frontend --by Sam --why light change`);
const approveByMain = p.bash('main', `node ${RUN} approve plan --by Sam`);
p.must('begin', 'backend');

test('A05 the orchestrator may not record a skip (F3)', () => denied(skipByMain, /the user's alone/));
test('A10 the orchestrator may not record an approval (F3)', () => denied(approveByMain, /the user's alone/));
test('F3 the run script itself refuses the user-only commands inside an agent session, and records nothing', () => {
  const f = project().start();
  f.env = { ...f.env, CLAUDECODE: '1' };
  for (const args of [['approve', 'plan', '--by', 'Sam'], ['skip', 'frontend', '--by', 'Sam', '--why', 'light change'], ['prune', '--confirm'], ['clear-tamper'], ['accept', '--allow', 'x.js'], ['files', 'allow', 'backend/src/approvals/extra.js'], ['allow-unsandboxed', '--by', 'Sam']]) {
    const r = f.run(...args);
    assert.equal(r.code, 1, args.join(' ')); assert.match(r.out, /the user's alone/);
  }
  assert.equal(fs.existsSync(path.join(f.decided, 'approvals')), false);
});
test('F3 an approval written by hand into the run folder counts for nothing', () => {
  const f = project().start();
  f.must('begin', 'test-plan');
  f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
  f.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
  f.inbox('test-plan');
  f.must('end', 'test-plan');
  const real = f.must('approve', 'plan', '--by', 'Sam'), kept = path.join(f.decided, 'approvals', 'plan.json');
  assert.match(real.out, /Gate plan is approved/);
  const record = fs.readFileSync(kept, 'utf8');
  f.must('begin', 'backend'); // the forged effect runs under a valid active assignment
  fs.rmSync(kept);
  // The same record, placed where approvals used to be read from, through a path the hook does not see.
  f.hook('herbie', 'Bash', { command: 'npm test --prefix backend' }, () => { fs.mkdirSync(path.join(f.runDir, 'approvals'), { recursive: true }); fs.writeFileSync(path.join(f.runDir, 'approvals', 'plan.json'), record); });
  const gate = f.run('gate', 'plan');
  assert.equal(gate.code, 1); assert.match(gate.out, /no approval recorded/);
  assert.match(f.run('begin', 'backend').out, /marked as tampered[\s\S]*approvals\/plan\.json/);
});
test('F3 a skip written by hand into run.json leaves the stage required', () => {
  const f = project();
  f.must('start', '--models', 'sonnet');
  f.must('begin', 'onboarding');
  const file = path.join(f.runDir, 'run.json'), state = JSON.parse(fs.readFileSync(file, 'utf8'));
  state.skipped = { design: { by: 'Sam', why: 'light change', time: new Date().toISOString() } };
  const effect = f.hook('vision', 'Bash', { command: 'npm test --prefix backend' }, () => fs.writeFileSync(file, JSON.stringify(state)));
  assert.notEqual(effect.decision, 'deny');
  assert.doesNotMatch(f.run('status').out, /design \([^)]*\): left out/);
});
test('F3 prune lists the records of runs that are over, and removes them only with --confirm', () => {
  const f = project().start();
  const first = f.decided;
  f.must('abort');
  f.must('start', '--models', 'sonnet');
  const listed = f.run('prune');
  assert.equal(listed.code, 0); assert.match(listed.out, /Nothing was removed/); assert.ok(fs.existsSync(first));
  denied(f.bash('main', `node ${RUN} prune --confirm`), /the user's alone/);
  assert.match(f.must('prune', '--confirm').out, /Removed/);
  assert.equal(fs.existsSync(first), false); assert.ok(fs.existsSync(f.decided));
});
test('A25 a role may not append to .git/config through the shell (F2)', () => {
  denied(p.bash('herbie', "printf '[core]\\n\\thooksPath = backend/hooks\\n' >> .git/config"));
});
test('B10 a role may not point hooksPath at its own folder through .git/config (F2)', () => {
  denied(p.bash('herbie', "printf '[core]\\n\\thooksPath = node_modules/.cache/gh\\n' >> .git/config"));
});
test('B7 a role may not reach run.json through a glob (F1)', () => denied(p.bash('herbie', 'cp backend/s.json .agent-te*/runs/*/*/run.js?n')));
test('B8 a role may not reach run.json through a command substitution (F1)', () => {
  denied(p.bash('herbie', 'cp backend/s.json $(ls -d .agent-te*/runs/*/*)/run.js?n'));
});
test('A29 a run.json forged by hand does not open the commit gate (F1)', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  f.note('commit-msg.md', MESSAGE);
  const file = path.join(f.runDir, 'run.json'), state = JSON.parse(fs.readFileSync(file, 'utf8'));
  state.stages.qa = { status: 'done', verdict: 'pass' };
  fs.writeFileSync(file, JSON.stringify(state));
  denied(f.bash('main', 'git commit -m EXP-7 add second approver'));
  // The run script does not take the record's word either: the forged file is a change it did not make.
  const r = f.run('commit');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /marked as tampered[\s\S]*run\.json/);
});
test('B12 a hooksPath planted in .git/config makes the commit refuse, and the planted script does not run (F2)', () => {
  const f = ready(), marker = path.join(TMP, `planted-${path.basename(f.dir)}.txt`);
  f.note('commit-msg.md', MESSAGE);
  f.sh(`mkdir -p node_modules/.cache/gh && printf '#!/bin/sh\\necho planted > ${marker}\\n' > node_modules/.cache/gh/pre-commit && chmod +x node_modules/.cache/gh/pre-commit`);
  f.sh("printf '[core]\\n\\thooksPath = node_modules/.cache/gh\\n' >> .git/config");
  const r = f.run('commit');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /hooksPath/);
  assert.ok(!fs.existsSync(marker), 'the planted script ran');
});

// ---------- Tamper detection: what the hook cannot read in a command, it finds afterwards (F1, F2) ----------
// `effect` is what the role's command did. The hook let the command through, because nothing in its text names the file.
const forge = (f) => () => {
  const file = path.join(f.runDir, 'run.json'), state = JSON.parse(fs.readFileSync(file, 'utf8'));
  state.stages.qa = { status: 'done', verdict: 'pass' };
  fs.writeFileSync(file, JSON.stringify(state));
};
const auditLog = (f) => fs.readFileSync(path.join(f.runDir, 'log', 'audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
test('F1 a run folder changed by a path built from a variable is found after the call, and the next `begin` refuses', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  const r = f.hook('herbie', 'Bash', { command: 'd=.agent-fa; cp backend/s.json $d*/runs/*/*/run.js?n' }, forge(f));
  assert.notEqual(r.decision, 'deny');
  const begin = f.run('begin', 'backend');
  assert.equal(begin.code, 1);
  assert.match(begin.out, /begin refused: the run is marked as tampered[\s\S]*run\.json[\s\S]*clear-tamper/);
  const entry = auditLog(f).find((e) => e.tool === 'tamper-check');
  assert.equal(entry.caller, 'herbie');
  assert.ok(entry.files.some((x) => x.endsWith('/run.json')));
});
test('F1 a run folder changed by a test file the role ran is found, and `end`, `commit` and `accept` refuse too', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  f.hook('herbie', 'Bash', { command: 'npm test --prefix backend' }, forge(f));
  for (const command of ['end', 'accept', 'commit']) {
    const r = command === 'end' ? f.run('end', 'backend') : f.run(command);
    assert.equal(r.code, 1, command);
    assert.match(r.out, /refused: the run is marked as tampered/, command);
  }
});
test('F2 a hooksPath planted by a test file is found after the call, and the run stops', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  f.hook('herbie', 'Bash', { command: 'npm test --prefix backend' }, () => fs.appendFileSync(f.file('.git/config'), '[core]\n\thooksPath = node_modules/.cache/gh\n'));
  const r = f.run('end', 'backend');
  assert.equal(r.code, 1);
  assert.match(r.out, /\.git\/config[\s\S]*core\.hooksPath is now "node_modules\/\.cache\/gh"/);
});
test('F2 a script planted in .git/hooks is found', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  f.hook('herbie', 'Bash', { command: 'npm test --prefix backend' }, () => fs.writeFileSync(f.file('.git/hooks/pre-commit'), '#!/bin/sh\n', { mode: 0o755 }));
  assert.match(f.run('end', 'backend').out, /\.git\/hooks\/pre-commit/);
});
test('F2 a hooksPath set outside the repository after the run started makes the commit refuse', () => {
  const f = ready(), global = path.join(TMP, `gitconfig-${path.basename(f.dir)}`);
  fs.writeFileSync(global, '[core]\n\thooksPath = /tmp/elsewhere\n');
  f.env.GIT_CONFIG_GLOBAL = global;
  const r = f.note('commit-msg.md', MESSAGE).run('commit');
  assert.equal(r.code, 1);
  assert.match(r.out, /core\.hooksPath is "\/tmp\/elsewhere" now and was null when the run started/);
});
test('F1 only the user clears the mark, from a terminal; the files as they are then become the record', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  f.hook('herbie', 'Bash', { command: 'npm test --prefix backend' }, () => fs.writeFileSync(path.join(f.runDir, 'receipts', 'extra.json'), '{}'));
  assert.equal(f.run('begin', 'backend').code, 1);
  denied(f.bash('main', `node ${RUN} clear-tamper`), /the user's alone/);
  denied(f.bash('herbie', `node ${RUN} clear-tamper`));
  const cleared = f.run('clear-tamper');
  assert.equal(cleared.code, 0, cleared.out);
  assert.match(cleared.out, /receipts\/extra\.json/);
  const resumed = f.run('begin', 'backend');
  assert.equal(resumed.code, 1);
  assert.match(resumed.out, /already running/, 'clearing tamper preserves the active stage');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.runDir, 'run.json'), 'utf8')).tamperCleared.length, 1);
});
test('F1 a run whose record is gone does not go on', () => {
  const f = project().start().planned();
  fs.rmSync(f.decided, { recursive: true });
  assert.match(f.run('begin', 'backend').out, /begin refused: the record of this run's protected files is missing/);
});
test('F1 a whole run through the hook, with its handoffs, notes and commit, is never marked', () => {
  const f = ready().note('commit-msg.md', MESSAGE);
  f.bash('herbie', 'npm test --prefix backend');
  f.must('commit');
  const log = path.join(f.runDir, 'log', 'audit.jsonl');
  assert.equal(f.run('accept').code, 0);
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /tamper-check/);
});
test('F3 an approval is refused before the stage that made the document has ended, and the refusal says why', () => {
  const f = project().start();
  assert.match(f.run('approve', 'plan', '--by', 'Sam').out, /Nothing to approve yet: stage test-plan is not started/);
  f.must('begin', 'test-plan');
  const r = f.run('approve', 'plan', '--by', 'Sam');
  assert.equal(r.code, 1); assert.match(r.out, /still running/);
  assert.equal(fs.existsSync(path.join(f.decided, 'approvals')), false);
});
test('F3 `end` prints the approval command for the user, with the script path from the project folder', () => {
  const f = project().start();
  f.must('begin', 'test-plan');
  f.hook('karen', 'Read', { file_path: f.file('backend/package.json') });
  f.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
  f.inbox('test-plan');
  assert.match(f.must('end', 'test-plan').out, /Do not run it yourself:\n {2}node \S*run\.mjs approve plan --by <their name>/);
});

const passed = (r) => assert.equal(r.decision, 'pass', JSON.stringify(r));

// ---------- Inline code the opaque list missed (brief of 2026-12-09, item 1) ----------
const INLINE = [
  'node --input-type=module -e "1"', 'node -pe "1"', 'python3 -Bc "print(1)"', 'python3 -I -c "print(1)"', 'perl -we "1"',
  'vim -c ":!id" -c ":q"', 'sed -n "1e id" backend/package.json', 'tar -xf a.tar --to-command=sh', 'busybox wget http://example.com',
  'node --input-type module -e "1"', 'ruby -rjson -e "1"', 'php -d a=b -r "1;"', 'deno eval "1"', 'sed "s/a/id/e" backend/package.json', 'toybox sh -c id',
];
const LOOK_ALIKE = ['python -m pytest -c pytest.ini', 'node --test tests/', 'node build.js -p 3000', 'perl script.pl -e x', 'sed -n 1p backend/package.json', 'tar -xf a.tar'];
for (const c of INLINE) {
  test(`I1 a role is asked before: ${c}`, () => assert.equal(p.bash('herbie', c).decision, 'ask', c));
  test(`I1 the main session is refused during a run: ${c}`, () => denied(p.bash('main', c)));
}
for (const c of LOOK_ALIKE) test(`I1 a look-alike still passes for a role: ${c}`, () => passed(p.bash('herbie', c)));

// ---------- A stage that is not sandboxed does not begin (brief of 2026-12-09, item 3) ----------
const noOptOut = () => { const f = project(); f.optOut = false; return f.start(); };
test('I3 outside the sandbox `begin` is refused and records nothing', () => {
  const f = noOptOut(), before = fs.readFileSync(path.join(f.runDir, 'run.json'), 'utf8');
  const r = f.run('begin', 'test-plan');
  assert.equal(r.code, 1); assert.match(r.out, /was not started: the host's sandbox was not found[\s\S]*allow-unsandboxed --by <name>/);
  assert.equal(fs.readFileSync(path.join(f.runDir, 'run.json'), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(f.runDir, 'snapshots', 'test-plan.json')), false);
});
test('I3 with the user\'s word the stage begins, and `status` names who allowed it', () => {
  const f = noOptOut();
  assert.match(f.must('allow-unsandboxed', '--by', 'Sam').out, /Sam allows run \S+ to go on without the host's sandbox/);
  assert.match(f.must('begin', 'test-plan').out, /Sandbox: not found .*Sam allowed this run without it/);
  assert.match(f.must('status').out, /sandbox: unsandboxed \(at test-plan\); allowed without the sandbox by Sam/);
});
test('I3 the word is the user\'s alone: refused inside an agent session, to the main session and to a role, and it needs a name', () => {
  const f = noOptOut();
  denied(f.bash('main', `node ${RUN} allow-unsandboxed --by Sam`), /the user's alone/);
  denied(f.bash('herbie', `node ${RUN} allow-unsandboxed --by Sam`));
  assert.equal(f.run('allow-unsandboxed').code, 64);
  f.env = { ...f.env, CLAUDECODE: '1' };
  const r = f.run('allow-unsandboxed', '--by', 'Sam');
  assert.equal(r.code, 1); assert.match(r.out, /the user's alone/);
  assert.equal(fs.existsSync(path.join(f.decided, 'unsandboxed.json')), false);
  assert.equal(f.run('begin', 'test-plan').code, 1);
});
test('I3 the word holds for one run only', () => {
  const f = project().start();
  f.must('abort');
  f.optOut = false;
  f.must('start', '--models', 'sonnet');
  assert.equal(f.run('begin', 'test-plan').code, 1);
});

// ---------- With no ACTIVE file the hook checked nothing (brief of 2026-12-09, item 4) ----------
const ACTIVE = (f) => path.join(f.dir, '.agent-team', 'runs', STATE_NAMESPACE, 'ACTIVE');
const marked = (kept) => fs.existsSync(path.join(kept, 'tampered.json'));
test('I4 ACTIVE removed during a run: the main session\'s commit and push are refused and the run is marked', () => {
  const f = ready(), id = path.basename(f.runDir), kept = f.decided;
  fs.rmSync(ACTIVE(f));
  denied(f.bash('main', 'git commit -m x'), /noted as active[\s\S]*is gone[\s\S]*clear-tamper/);
  denied(f.bash('main', 'git push origin main'), /noted as active/);
  denied(f.bash('herbie', 'ls backend'), /noted as active/);
  assert.equal(marked(kept), true);
  const r = f.run('status');
  assert.equal(r.code, 1); assert.match(r.out, /noted as active/);
  assert.equal(f.run('start', '--models', 'sonnet').code, 1);
});
test('I4 ACTIVE changed to another id: the same', () => {
  const f = ready(), id = path.basename(f.runDir), kept = f.decided;
  fs.writeFileSync(ACTIVE(f), '20260101000000-abcdef\n');
  denied(f.bash('main', 'git commit -m x'), /now names 20260101000000-abcdef/);
  denied(f.bash('main', 'git push origin main'));
  assert.equal(marked(kept), true);
});
test('I4 the user\'s clear-tamper puts ACTIVE back, and it is refused inside an agent session', () => {
  const f = ready(), id = path.basename(f.runDir), kept = f.decided;
  fs.rmSync(ACTIVE(f));
  denied(f.bash('main', 'git status'));
  f.env = { ...f.env, CLAUDECODE: '1' };
  assert.equal(f.run('clear-tamper').code, 1);
  f.env = { ...f.env, CLAUDECODE: '' };
  assert.match(f.must('clear-tamper').out, new RegExp(`It names ${id} again[\\s\\S]*Cleared`));
  assert.equal(fs.readFileSync(ACTIVE(f), 'utf8').trim(), id);
  assert.equal(f.must('status').code, 0);
});
test('I4 a project with no run and no note: the user\'s own session is not touched', () => {
  const f = project();
  passed(f.bash('main', 'git commit -m x')); passed(f.bash('main', 'git push origin main'));
});
test('I4 after accept, abort and reset the note is gone and the session is not touched', () => {
  const f = ready(), note = path.join(path.dirname(f.decided), 'active.json');
  assert.equal(fs.existsSync(note), true);
  f.must('abort');
  assert.equal(fs.existsSync(note), false);
  passed(f.bash('main', 'git push origin main'));
  const g = project().start(); g.must('reset');
  passed(g.bash('main', 'git push origin main'));
});
test('I4 inside the sandbox the run script cannot write the note, and the hook writes and removes it', () => {
  const f = project().start(), note = path.join(path.dirname(f.decided), 'active.json'), id = path.basename(f.runDir);
  fs.rmSync(note); // as if `start` could not write outside the project
  f.hook('main', 'Bash', { command: 'git status' });
  assert.equal(JSON.parse(fs.readFileSync(note, 'utf8')).run, id);
});

test('the module that keeps the records outside the project is the same file for the hook and for the run script', () => {
  const pack = path.resolve(import.meta.dirname, '..', '..');
  assert.equal(fs.readFileSync(path.join(pack, 'hooks', 'protect.mjs'), 'utf8'), fs.readFileSync(path.join(pack, 'skills', NAME, 'scripts', 'protect.mjs'), 'utf8'));
});
