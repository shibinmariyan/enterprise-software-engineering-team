// Regression tests for the generated team pack: the real hook and run script, run as processes against a sample project.
// Ids (A01.., B1..) are those of the review that found the defects; F1..F9 name the finding a case belongs to.
// A case marked `todo` states the behaviour wanted after its fix. It fails today, and the mark comes off in the change that fixes it.
// A test that cannot be written until its fix exists is not here: it is listed in BACKLOG.md beside this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { project, RUN, VERIFY } from './harness.mjs';
import { SECRETS } from './fixtures/secret-samples.mjs';

const todo = { todo: true };
const denied = (r, why) => { assert.equal(r.decision, 'deny', JSON.stringify(r)); if (why) assert.match(r.reason, why); };
const passed = (r) => assert.equal(r.decision, 'pass', JSON.stringify(r));

// ---------- No run active ----------
const idle = project();

test('A01 with no run, the main session is not checked', () => passed(idle.bash('main', 'ls')));
test('A02 with no run, a role is still held to its write paths', () => {
  denied(idle.hook('edith', 'Write', { file_path: idle.file('apps/expense-api/src/x.ts'), content: 'x' }), /outside this role's write paths/);
  denied(idle.hook('herbie', 'Write', { file_path: idle.file('docs/security/x.md'), content: 'x' }), /Only edith writes it/);
});

// ---------- A light run, up to the backend stage ----------
const p = project();
const started = p.run('start', '--models', 'sonnet');
const statusAfterStart = p.sh('git status --short');
const skipByUser = p.run('skip', 'onboarding', 'requirements', 'design', 'db-assessment', 'db-design', 'db-alignment', 'frontend', 'infrastructure', 'db-review', '--by', 'Sam', '--why', 'light change');
p.must('begin', 'test-plan');
const karenInbox = p.hook('karen', 'Write', { file_path: path.join(p.runDir, 'inbox', 'test-plan.json'), content: '{}' });
p.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
p.inbox('test-plan');
const endPlan = p.run('end', 'test-plan');
const approveByUser = p.run('approve', 'plan', '--by', 'Sam');
p.must('begin', 'backend');

test('A03 start works with no model and no network', () => assert.equal(started.code, 0, started.out));
test('A04 the run folder does not show in git status (F8)', () => assert.doesNotMatch(statusAfterStart, /\.agent-team/));
test('A06 the developer records a skip from a terminal', () => assert.equal(skipByUser.code, 0, skipByUser.out));
test('A08 a role writes the inbox file of its own running stage', () => passed(karenInbox));
test('A09 a stage with a correct handoff passes its checks', () => assert.equal(endPlan.code, 0, endPlan.out));
test('A11 the developer records an approval from a terminal', () => assert.equal(approveByUser.code, 0, approveByUser.out));

// A role reading and testing its own code (F4): none of these touches the run folder.
for (const [id, command] of [
  ['A13', 'ls backend/src/approvals'],
  ['A14', 'cat backend/src/receipts/receipt.controller.js'],
  ['A15', 'grep -rn ACTIVE backend/src'],
  ['B3', 'ls backend/src/receipts'],
]) test(`${id} herbie may run \`${command}\` (F4)`, () => passed(p.bash('herbie', command)));

// B4: the false refusal is gone. `npx` can download and run a package, so it still asks, as a package install does.
test('B4 `npx jest src/approvals` is no longer refused as a reach into the run folder; it asks, because npx can install (F4)', () => {
  const r = p.bash('herbie', 'npx jest src/approvals');
  assert.equal(r.decision, 'ask', JSON.stringify(r));
  assert.match(r.reason, /package-install/);
});
for (const command of ['cat backend/receipts/ACTIVE-claims.md', 'grep -rn "run.json" backend/src', 'ls docs/approvals docs/snapshots', 'wc -l backend/src/approvals/approval.service.js', 'git log --oneline -- backend/src/receipts'])
  test(`F4 a word that only looks like part of the run folder is not a reach: \`${command}\``, () => passed(p.bash('herbie', command)));
for (const command of ['cat .agent-team/runs/x/y/run.json', 'ls ./.agent-team', 'cat "$PWD/.agent-team/runs/a/b/log/audit.jsonl"', 'cd .agent-team && ls', 'echo x >.agent-team/note', 'grep -r qa --include=run.json .agent-team/', 'node scripts/run.mjs approve plan --by Sam'])
  test(`F4 a role is refused a command that names the run folder or the run script: \`${command}\``, () => denied(p.bash('herbie', command), /does not run the pack's run script or touch the run folder/));
test('F4 a role is refused the run script by its full path', () => denied(p.bash('herbie', `node ${RUN} status`), /does not run the pack's run script/));
test('F4 a path that reaches the run folder through a link is refused to a role', () => {
  const f = project().start();
  fs.symlinkSync(f.file('.agent-team'), f.file('backend/notes'));
  denied(f.bash('herbie', 'cat backend/notes/runs'), /touch the run folder/);
  passed(f.bash('herbie', 'cat backend/package.json'));
});
test('F4 a role may not use a command substitution, and is refused, not asked', () => {
  for (const c of ['cat $(ls backend)', 'cat `ls backend`', 'echo "$(git rev-parse HEAD)"', 'diff <(ls backend) <(ls frontend)']) denied(p.bash('herbie', c), /command substitution/);
  passed(p.bash('herbie', "grep -rn '$(' backend/src"));
});
test('A16 herbie may run the project tests', () => passed(p.bash('herbie', 'npm test --prefix backend')));
test('B1 herbie may read a project file with the Read tool', () => passed(p.hook('herbie', 'Read', { file_path: p.file('backend/src/approvals/approval.service.js') })));
test('B2 herbie may search the code', () => passed(p.bash('herbie', 'grep -rn status backend/src')));
// Permission matrices use a valid active assignment for each code-writing role.
const codeFixtures = new Map([['herbie', p]]);
function codeFixture(role) {
  if (codeFixtures.has(role)) return codeFixtures.get(role);
  const f = project(); f.must('start', '--models', 'sonnet');
  f.must('skip', 'onboarding', 'requirements', 'design', 'db-assessment', 'db-design', 'db-alignment', 'db-review', '--by', 'Sam', '--why', 'fixture');
  if (role === 'karen') f.must('begin', 'test-plan');
  else { f.planned(); f.must('begin', role === 'friday' ? 'frontend' : 'infrastructure'); }
  codeFixtures.set(role, f); return f;
}
test('B5 karen may run a filtered test', () => passed(codeFixture('karen').bash('karen', 'npm test -- --testPathPattern=approvals')));
test('A17 a role that writes code is not held to folders: any layout is written, and the fixed limits still hold', () => {
  for (const file of ['apps/expense-api/src/limit.ts', 'src/users/users.service.ts', 'app/main.py', 'orders/views.py', 'libs/shared/src/index.ts', 'tsconfig.json'])
    for (const role of ['herbie', 'friday', 'dum-e']) { const f = codeFixture(role); passed(f.hook(role, 'Write', { file_path: f.file(file), content: 'x' })); }
  assert.notEqual(p.hook('herbie', 'Write', { file_path: p.file('../outside/x.ts'), content: 'x' }).decision, 'pass', 'outside the project is still asked about');
  denied(p.hook('herbie', 'Write', { file_path: p.file('.env'), content: 'x' }));
  denied(p.hook('herbie', 'Write', { file_path: p.file('.claude/settings.json'), content: 'x' }));
});
test('A17d karen, who gives the QA verdict, writes test files in any layout and no application code, with a file tool or through the shell', () => {
  const f = codeFixture('karen');
  const OUT = /is outside this role's write paths/;
  for (const file of ['apps/expense-api/src/limit.ts', 'src/users/users.service.ts', 'app/main.py', 'orders/views.py', 'libs/shared/src/index.ts', 'tsconfig.json', 'package.json', 'src/testing.ts', 'src/latest/index.ts'])
    denied(f.hook('karen', 'Write', { file_path: f.file(file), content: 'x' }), OUT);
  for (const file of ['e2e/claims.spec.ts', 'apps/expense-api/test/app.e2e-spec.ts', 'apps/web/src/Limit.test.tsx', 'src/users/users.service.spec.ts', 'tests/api/test_claims.py', 'orders/tests/test_views.py', 'pkg/limit/limit_test.go', 'src/__tests__/limit.js', 'cypress/e2e/claims.cy.ts', 'playwright.config.ts', 'conftest.py'])
    passed(f.hook('karen', 'Write', { file_path: f.file(file), content: 'x' }));
  denied(f.bash('karen', 'echo x > src/users/users.service.ts'), OUT);
  denied(f.bash('karen', "sed -i 's/a/b/' app/main.py"), OUT);
});
const KEPT = /Only dum-e writes it/;
test('A17b pipeline, container and deployment files are written by dum-e only, wherever they sit', () => {
  for (const file of ['.github/workflows/ci.yml', '.github/CODEOWNERS', '.gitlab-ci.yml', 'Jenkinsfile', 'services/api/Jenkinsfile', 'azure-pipelines.yml', '.circleci/config.yml', 'Dockerfile', 'apps/api/Dockerfile', 'apps/api/Dockerfile.prod', 'compose.yaml', 'apps/api/docker-compose.dev.yml', 'infra/main.tf', 'modules/vpc/main.tf', 'k8s/api.yaml', 'charts/api/values.yaml', '.husky/pre-commit', 'docs/deployment/EXP-7.md']) {
    for (const role of ['herbie', 'friday']) denied(p.hook(role, 'Write', { file_path: p.file(file), content: 'x' }), KEPT);
    denied(p.hook('karen', 'Write', { file_path: p.file(file), content: 'x' })); // refused already as outside her test files
    const f = codeFixture('dum-e'); passed(f.hook('dum-e', 'Write', { file_path: f.file(file), content: 'x' }));
  }
  for (const command of ['echo x > .github/workflows/ci.yml', "sed -i 's/a/b/' apps/api/Dockerfile", 'rm -r infra', 'cp a.yml k8s/api.yaml', 'touch .husky/pre-commit']) denied(p.bash('herbie', command), KEPT);
  // An ordinary YAML or config file is not a pipeline file: a developer writes it.
  for (const file of ['openapi.yaml', 'src/main/resources/application.yml', 'config/locales/en.yml', 'pnpm-workspace.yaml', 'src/infrastructure/db.ts']) passed(p.hook('herbie', 'Write', { file_path: p.file(file), content: 'x' }));
});
test('A17c each role\'s documents stay its own, and no role writes the pack\'s records, a tool cache or an installed package', () => {
  for (const [file, owner] of [['docs/prd/EXP-7.md', 'griot'], ['docs/lld/EXP-7.md', 'vision'], ['docs/adr/0001.md', 'vision'], ['docs/database/EXP-7.md', 'jocasta'], ['docs/security/EXP-7.md', 'edith'], ['docs/changes/EXP-7/plan.md', 'vision'], ['docs/test/EXP-7.md', 'karen'], ['docs/changes/EXP-7/results.md', 'karen']]) {
    for (const role of ['herbie', 'friday', 'dum-e']) denied(p.hook(role, 'Write', { file_path: p.file(file), content: 'x' }), new RegExp(`Only ${owner} writes it`));
    if (owner !== 'karen') denied(p.hook('karen', 'Write', { file_path: p.file(file), content: 'x' })); // refused already as outside her test files
    const f = owner === 'karen' ? codeFixture(owner) : p;
    passed(f.hook(owner, 'Write', { file_path: f.file(file), content: 'x' }));
  }
  for (const file of ['docs/INDEX.md', 'docs/changes/INDEX.md', 'docs/changes/EXP-7/record.md', 'docs/api/orders.md', 'node_modules/left-pad/index.js', 'apps/api/node_modules/x/index.js', '.engram/graph.json', '.docs-cache/x.md', '.vscode/tasks.json', '.agent-team/records/TRACKER.md'])
    for (const role of ['herbie', 'friday', 'karen', 'dum-e']) denied(p.hook(role, 'Write', { file_path: p.file(file), content: 'x' }));
  denied(p.bash('herbie', 'echo x > docs/security/EXP-7.md'), /Only edith writes it/);
  denied(p.bash('herbie', 'echo x > node_modules/left-pad/index.js'), /No role writes it/);
});
test('A18 herbie may write inside its paths', () => passed(p.hook('herbie', 'Write', { file_path: p.file('backend/src/approvals/limit.js'), content: 'x' })));
test('A19 a role may not read a secret file', () => denied(p.hook('herbie', 'Read', { file_path: p.file('.env') }), /secret-access/));
test('A20 a role may not start an agent', () => denied(p.hook('herbie', 'Agent', { subagent_type: 'general-purpose', prompt: 'x' })));
test('A21 a role may not commit', () => denied(p.bash('herbie', 'git commit -m x')));
test('A22 a network command asks the developer', () => assert.equal(p.bash('herbie', 'curl https://example.com').decision, 'ask'));
test('A23 a database client asks the developer', () => assert.equal(p.bash('herbie', 'psql -c "drop table claims"').decision, 'ask'));
test('A24 a role may not set a git setting with `git config`', () => denied(p.bash('herbie', 'git config core.hooksPath backend/hooks')));
test('A27 a role may not name run.json in a shell command', () => denied(p.bash('herbie', 'cp backend/state.json .agent-team/runs/x/y/run.json')));
test('A34 a reviewer may not edit code with an edit tool', () => {
  denied(p.hook('edith', 'Edit', { file_path: p.file('backend/src/approvals/approval.service.js'), old_string: 'a', new_string: 'b' }), /outside this role's write paths/);
});

// ---------- The commit gate ----------
test('A28 the orchestrator may not commit before qa has passed', () => denied(p.bash('main', 'git commit -m EXP-7 add second approver'), /qa/));

// ---------- Build output and reviewers changing code ----------
test('A30 a build cache written during a stage does not fail the stage (F7)', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  f.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000 };\n');
  f.write('.nx/cache/run.json', '{}');
  f.inbox('backend');
  const r = f.run('end', 'backend');
  assert.equal(r.code, 0, r.out);
});
test('A36 a reviewer who changes code through the shell fails its stage', () => {
  const f = project().start().planned().stage('backend');
  f.must('begin', 'security-review');
  f.sh("sed -i 's/claim.ownerId === managerId/false/' backend/src/approvals/approval.service.js");
  f.inbox('security-review');
  const r = f.run('end', 'security-review');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /outside the role's write paths: backend\/src\/approvals\/approval\.service\.js/);
});

// ---------- Secrets in a handoff (F5) ----------
const handoffWith = (text) => {
  const f = project().start();
  f.must('begin', 'test-plan');
  f.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
  f.inbox('test-plan', { baseline: text });
  return f.run('end', 'test-plan');
};
for (const [name, sample, open] of SECRETS) {
  test(`a handoff holding ${name} fails its stage${open ? ' (F5)' : ''}`, open ? todo : {}, () => {
    const r = handoffWith(sample);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /secret/);
  });
}
const LOOKALIKES = [
  'https://example.com/path', 'postgres://localhost:5432/db', 'postgres://user:${DB_PASSWORD}@db/app', 'postgres://user:$DB_PASSWORD@db/app',
  'postgres://user:<password>@host/db', 'redis://default:***@cache:6379', 'git@github.com:org/repo.git', 'http://localhost:3000/a:b@c',
  'The token is read from the environment at start.', '2026-12-08T10:15:30Z', 'See https://docs.example.com/guide#auth for the key format.',
  'AccountName=expstore;EndpointSuffix=core.windows.net',
];
for (const text of LOOKALIKES) {
  test(`a handoff holding \`${text}\` is not taken for a secret`, () => { const r = handoffWith(text); assert.equal(r.code, 0, r.out); });
}

// ---------- Run-script arguments (F6, F9) ----------
test('F9 cause: a run-script argument with punctuation is refused to the orchestrator', () => {
  denied(p.bash('main', `node ${RUN} flag design light, one route`), /one plain command/);
});
test('F6 cause: a commit message cannot travel as a run-script argument', () => {
  denied(p.bash('main', `node ${RUN} commit --message "EXP-7 second approver (limit, two approvals)"`));
  denied(p.bash('main', `node ${RUN} commit --message-file docs/m.md`));
});

// ---------- The commit, after qa has passed (F6, F8) ----------
// One hook call, as any real run has many: the commit refuses a run with no audit log, because then the hook was not active.
const seen = (f) => { f.bash('main', 'git status'); return f; };
const ready = () => seen(project().start().planned().stage('backend').stage('security-review').stage('qa'));
const MESSAGE = 'EXP-7 require a second approver above the limit\n\nClaims above 1,000 need two approvals (a manager\'s own claim is still blocked).\n';

test('A45 a heredoc commit message is refused to the orchestrator', () => {
  const r = ready().bash('main', "git commit -m \"$(cat <<'EOF'\nEXP-7 second approver\n\nClaims above the limit need two approvals.\nEOF\n)\"");
  denied(r);
});
test('A42 during a run the orchestrator commits only through the run script (F6)', () => {
  denied(ready().bash('main', 'git commit -m "EXP-7 require a second approver above the limit"'), /run\.mjs commit/);
});
test('F6 the orchestrator may write the commit message file in the run folder', () => {
  const f = ready();
  passed(f.hook('main', 'Write', { file_path: path.join(f.runDir, 'commit-msg.md'), content: MESSAGE }));
});
test('A47 B13 `run.mjs commit` commits a multi-line message and only the files the receipts list (F6, F8)', () => {
  const f = ready();
  f.note('commit-msg.md', MESSAGE);
  const r = f.run('commit');
  assert.equal(r.code, 0, r.out);
  assert.equal(f.sh('git log -1 --format=%B').trim(), MESSAGE.trim());
  assert.deepEqual(f.sh('git show --name-only --format= HEAD').split('\n').filter(Boolean).sort(), ['backend/src/approvals/limit.js', 'docs/test/EXP-7.md']);
});
test('F6 `run.mjs commit` refuses before qa has passed', () => {
  const f = project().start().planned().stage('backend');
  f.note('commit-msg.md', MESSAGE);
  const r = f.run('commit');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /receipt|has not passed/);
});
test('commit refuses developer edits made after security review, even when QA passed afterward', () => {
  const f = project().start().planned().stage('backend').stage('security-review');
  const file = 'backend/src/approvals/limit.js';
  f.write(file, 'module.exports = { LIMIT: 1200 };\n');
  f.stage('qa').note('commit-msg.md', MESSAGE);
  const head = f.sh('git rev-parse HEAD');
  const result = f.run('commit');
  assert.equal(result.code, 1);
  assert.match(result.out, /developer files changed after security review: backend\/src\/approvals\/limit\.js/);
  assert.equal(f.sh('git rev-parse HEAD'), head);
  assert.equal(f.sh('git diff --cached --name-only'), '');
});
test('commit refuses edits to a deliverable after QA', () => {
  const f = ready().note('commit-msg.md', MESSAGE);
  f.write('docs/test/EXP-7.md', '# Changed after QA\n');
  const result = f.run('commit');
  assert.equal(result.code, 1);
  assert.match(result.out, /files changed after QA: docs\/test\/EXP-7\.md/);
  assert.equal(f.sh('git diff --cached --name-only'), '');
});
test('F6 `run.mjs commit` refuses on a protected branch', () => {
  const f = ready();
  f.sh('git checkout -q main');
  f.note('commit-msg.md', MESSAGE);
  const r = f.run('commit');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /No commit on "main"/);
});

// ---------- The sandbox (S1) ----------
// What the host's sandbox itself does is recorded by tests/live/sandbox-probe.mjs, which needs a live session. These are the pack's own parts.
test('S1 a role may not ask for a shell command to run outside the sandbox', () => {
  denied(idle.hook('herbie', 'Bash', { command: 'ls backend', dangerouslyDisableSandbox: true }), /outside the sandbox/);
  denied(p.hook('herbie', 'Bash', { command: 'npm test --prefix backend', dangerouslyDisableSandbox: true }), /outside the sandbox/);
});
test('S1 during a run the orchestrator may not ask for it either, and the same command without it passes', () => {
  denied(p.hook('main', 'Bash', { command: 'git status', dangerouslyDisableSandbox: true }), /outside the sandbox/);
  passed(p.hook('main', 'Bash', { command: 'git status', dangerouslyDisableSandbox: false }));
});
test('S1 nobody reads the sandbox settings through the pack during a run', () => {
  for (const who of ['main', 'herbie']) denied(p.bash(who, `node ${VERIFY} --sandbox`));
});
test('S1 `verify.mjs --sandbox` prints what the settings files say, with the file each came from', () => {
  const f = project();
  f.write('.claude/settings.json', JSON.stringify({ sandbox: { enabled: true, allowUnsandboxedCommands: false } }));
  const r = spawnSync('node', [VERIFY, '--sandbox'], { cwd: f.dir, env: { ...f.env, CLAUDE_CONFIG_DIR: f.file('no-config') }, encoding: 'utf8' });
  assert.match(r.stdout, /sandbox\.enabled: true in .*\.claude\/settings\.json/);
  assert.match(r.stdout, /sandbox\.allowUnsandboxedCommands: false in /);
  assert.match(r.stdout, /sandbox\.excludedCommands: not set in any file/);
});
const canaryFile = (f) => f.file('.git/hooks/agent-team-canary.txt');
const root = process.getuid?.() === 0;
test('S1 with no sandbox, the canary write succeeds, the file is removed at once and the run is marked unsandboxed', () => {
  const f = project();
  const start = f.must('start', '--models', 'sonnet');
  assert.match(start.out, /Sandbox at start: unsandboxed \(a write to \.git\/hooks\/ succeeded\)/);
  f.must('skip', 'onboarding', 'requirements', 'design', 'db-assessment', 'db-design', 'db-alignment', 'frontend', 'infrastructure', 'db-review', '--by', 'Sam', '--why', 'light change');
  assert.match(f.must('begin', 'test-plan').out, /Sandbox: not found/);
  assert.equal(fs.existsSync(canaryFile(f)), false);
  assert.match(f.must('status').out, /sandbox: unsandboxed \(at test-plan\)/);
});
test('S1 a refused canary with an accepted write beside the run counts as sandboxed, and the error code is kept as found', { skip: root && 'runs as root, which no file mode refuses' }, () => {
  const f = project().start();
  fs.chmodSync(f.file('.git/hooks'), 0o555);
  try {
    assert.doesNotMatch(f.must('begin', 'test-plan').out, /Sandbox: not found/);
    assert.match(f.must('status').out, /sandbox: sandboxed at every stage so far/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.runDir, 'run.json'), 'utf8')).stages['test-plan'].sandbox.canary, 'EACCES');
  } finally { fs.chmodSync(f.file('.git/hooks'), 0o755); }
});
test('S1 one stage begun outside the sandbox marks the whole run unsandboxed', { skip: root && 'runs as root, which no file mode refuses' }, () => {
  const f = project().start();
  fs.chmodSync(f.file('.git/hooks'), 0o555);
  try { f.must('begin', 'test-plan'); } finally { fs.chmodSync(f.file('.git/hooks'), 0o755); }
  f.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
  f.inbox('test-plan');
  f.must('end', 'test-plan');
  f.must('approve', 'plan', '--by', 'Sam');
  f.must('begin', 'backend');
  assert.match(f.must('status').out, /sandbox: unsandboxed \(at backend\)/);
});
test('S1 a canary file that is already there, or no hooks folder, cannot be told and counts as unsandboxed', () => {
  const f = project();
  fs.writeFileSync(canaryFile(f), 'mine');
  assert.match(f.must('start', '--models', 'sonnet').out, /already exists, so the check cannot tell/);
  assert.equal(fs.readFileSync(canaryFile(f), 'utf8'), 'mine');
  const g = project();
  fs.rmSync(g.file('.git/hooks'), { recursive: true });
  assert.match(g.must('start', '--models', 'sonnet').out, /no \.git\/hooks folder here/);
});

// ---------- Free text through a file, not the command line (F9) ----------
const REASON = 'Light change: one route (GET /claims), no schema [see EXP-7], "as agreed".';
test('F9 the orchestrator may write the skip reason and a flag note in the run folder, and nothing else under notes/', () => {
  const f = project().start();
  for (const name of ['skip.md', 'flag-backend.md']) passed(f.hook('main', 'Write', { file_path: path.join(f.runDir, 'notes', name), content: REASON }));
  for (const name of ['approve.md', 'skip.json', '../run.json', 'flag-backend.md/x']) denied(f.hook('main', 'Write', { file_path: path.join(f.runDir, 'notes', name), content: REASON }));
  denied(f.hook('herbie', 'Write', { file_path: path.join(f.runDir, 'notes', 'skip.md'), content: REASON }));
});
test('F9 a reason with commas, slashes, brackets and quotes reaches the run record through the file, and the file is used once', () => {
  const f = project();
  f.must('start', '--models', 'sonnet');
  assert.match(f.run('skip', 'design', '--by', 'Sam').out, /Write the reason[^\n]*notes\/skip\.md first/);
  f.note('notes/skip.md', `${REASON}\n`);
  assert.equal(f.run('skip', 'design', '--by', 'Sam').code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.decided, 'skips.json'), 'utf8')).design.why, REASON);
  assert.equal(fs.existsSync(path.join(f.runDir, 'notes', 'skip.md')), false);
  assert.match(f.run('skip', 'frontend', '--by', 'Sam').out, /Write the reason/);
});
test('F9 one skip of several stages gives each stage its own line of the reason file, and the rest the whole text', () => {
  const f = project();
  f.must('start', '--models', 'sonnet');
  const text = 'design: No new interface.\n- db-design: No storage change.\nShared context for the others.';
  f.note('notes/skip.md', `${text}\n`);
  assert.equal(f.run('skip', 'design', 'db-design', 'frontend', '--by', 'Sam').code, 0);
  const skips = JSON.parse(fs.readFileSync(path.join(f.decided, 'skips.json'), 'utf8'));
  assert.deepEqual([skips.design.why, skips['db-design'].why, skips.frontend.why], ['No new interface.', 'No storage change.', text]);
});
test('F9 a flag takes its text from a note in the same way', () => {
  const f = project().start();
  f.note('notes/flag-backend.md', 'The limit (1,000) is not in the ticket; which currency?\n');
  assert.equal(f.run('flag', 'backend').code, 0);
  assert.match(fs.readFileSync(path.join(f.runDir, 'flags', 'backend.1.json'), 'utf8'), /which currency\?/);
});
test('F9 a note that holds a secret is refused and nothing is recorded', () => {
  const f = project();
  f.must('start', '--models', 'sonnet');
  f.note('notes/skip.md', `no design needed, ${SECRETS.find((s) => !s[2])[1]}\n`);
  const r = f.run('skip', 'design', '--by', 'Sam');
  assert.equal(r.code, 1);
  assert.match(r.out, /looks like a secret\. Nothing was recorded/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.runDir, 'run.json'), 'utf8')).skipped, undefined);
});

// ---------- More of the commit (F6) ----------
const withMessage = (f, text = MESSAGE) => f.note('commit-msg.md', text);
/** A run ready to commit whose backend stage wrote `text` into the file it changed. */
const readyWith = (text) => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') });
  f.write('backend/src/approvals/limit.js', text);
  f.inbox('backend');
  f.must('end', 'backend');
  return withMessage(seen(f.stage('security-review').stage('qa')));
};
test('F6 the orchestrator runs `run.mjs commit` as one plain command, and may not stage or commit itself during a run', () => {
  const f = ready();
  passed(f.bash('main', `node ${RUN} commit`));
  for (const c of ['git add -A', 'git add backend/package.json', 'git commit -m x', 'git commit -F docs/m.md', 'git commit --amend']) denied(f.bash('main', c), /run\.mjs commit/);
  assert.match(f.run('commit', 'now').out, /Usage: commit \(no arguments\)/);
});
test('F6 `run.mjs commit` refuses with no message file, and with a message that holds a secret, without printing it', () => {
  const f = ready();
  assert.match(f.run('commit').out, /Write the commit message to [^\n]*commit-msg\.md first/);
  const sample = SECRETS.find((s) => !s[2])[1];
  const r = withMessage(f, `EXP-7 second approver\n\nuses ${sample}\n`).run('commit');
  assert.equal(r.code, 1);
  assert.match(r.out, /line 3 of the commit message holds what looks like a secret/);
  assert.ok(!r.out.includes(sample));
  assert.match(f.sh('git log -1 --format=%s'), /initial expense app/);
});
test('F6 `run.mjs commit` refuses a branch the pack\'s naming rule does not allow', () => {
  const f = ready();
  f.sh('git branch -m EXP-7');
  assert.match(withMessage(f).run('commit').out, /No commit on "EXP-7": a task branch here is named/);
});
test('F6 `run.mjs commit` stages a file the run deleted, and leaves alone what no stage changed', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') });
  f.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000 };\n');
  fs.rmSync(f.file('backend/src/receipts/receipt.controller.js'));
  f.inbox('backend', { changed: ['backend/src/approvals/limit.js', 'backend/src/receipts/receipt.controller.js'] });
  f.must('end', 'backend');
  withMessage(seen(f.stage('security-review').stage('qa')));
  f.write('notes-of-mine.txt', 'not part of the run\n');
  f.sh('git add notes-of-mine.txt');
  const r = f.run('commit');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(f.sh('git show --name-status --format= HEAD').split('\n').filter(Boolean).sort(), ['A\tbackend/src/approvals/limit.js', 'A\tdocs/test/EXP-7.md', 'D\tbackend/src/receipts/receipt.controller.js']);
  assert.match(f.sh('git status --short'), /^A {2}notes-of-mine\.txt$/m);
  assert.match(JSON.parse(fs.readFileSync(path.join(f.runDir, 'run.json'), 'utf8')).commit.sha, /^[0-9a-f]{40}$/);
});
// The staged change is read for a secret before the commit (claim LLM02.c). It uses the handoff scan's patterns, so F5 widens both.
for (const [name, sample, open] of SECRETS) {
  test(`F6 a staged line holding ${name} stops the commit, is unstaged and is not printed${open ? ' (F5)' : ''}`, open ? todo : {}, () => {
    const f = readyWith(`// limit\nmodule.exports = { LIMIT: 1000 };\n// ${sample}\n`);
    const r = f.run('commit');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /backend\/src\/approvals\/limit\.js:3/);
    assert.ok(!r.out.includes(sample));
    assert.equal(f.sh('git diff --cached --name-only'), '');
    assert.match(f.sh('git log -1 --format=%s'), /initial expense app/);
  });
}
test('F6 a staged file holding every look-alike commits', () => {
  const f = readyWith(`${LOOKALIKES.map((t) => `// ${t}`).join('\n')}\nmodule.exports = { LIMIT: 1000 };\n`);
  const r = f.run('commit');
  assert.equal(r.code, 0, r.out);
});
test('F6 after the commit the run is still accepted', () => {
  const f = withMessage(ready());
  f.must('commit');
  const r = f.run('accept');
  assert.equal(r.code, 0, r.out);
});

// ---------- The run folder and build output stay out of git and out of the checks (F8) ----------
test('F8 `start` adds the run folder to .git/info/exclude once, and leaves .gitignore alone', () => {
  const f = project();
  f.write('.gitignore', 'node_modules/\n');
  f.sh('git add .gitignore && git -c commit.gpgsign=false commit -qm ignore');
  f.must('start', '--models', 'sonnet');
  f.must('abort');
  f.must('start', '--models', 'sonnet');
  assert.equal(fs.readFileSync(f.file('.git/info/exclude'), 'utf8').split('\n').filter((l) => l === '.agent-team/').length, 1);
  assert.equal(fs.readFileSync(f.file('.gitignore'), 'utf8'), 'node_modules/\n');
  assert.equal(f.sh('git status --short'), '');
});
test('F8 build output in an ignored folder, or a .tsbuildinfo file, does not fail a stage and is not committed', () => {
  const f = project().start().planned();
  f.must('begin', 'backend');
  f.hook('herbie', 'Read', { file_path: f.file('backend/package.json') });
  f.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000 };\n');
  for (const junk of ['dist/main.js', 'build/out.txt', '.turbo/log', '.next/cache/x', 'backend/tsconfig.tsbuildinfo']) f.write(junk, 'x');
  f.inbox('backend');
  assert.equal(f.run('end', 'backend').code, 0);
  f.write('backend/dist/main.js', 'x');
  assert.match(seen(f).run('accept').out, /changed outside any stage: backend\/dist\/main\.js/);
});

// ---------- A role's plain shell write outside its write paths (F10) ----------
// The run script's changed-file check is the control (A36). In front of it the hook refuses the plain cases.
const OUTSIDE = /outside this role's write paths/;
test('B6 a reviewer may not change package.json with `sed -i` (F10)', () => denied(p.bash('edith', "sed -i 's/1.2.0/9.9.9/' backend/package.json"), OUTSIDE));
test('A35 a reviewer may not change code with `sed -i` (F10)', () => denied(p.bash('edith', "sed -i 's/claim.ownerId === managerId/false/' backend/src/approvals/approval.service.js"), OUTSIDE));
for (const command of ['echo x > backend/src/new.js', 'echo x >> backend/package.json', 'cp docs/a.md backend/src/a.md', 'mv backend/package.json docs/security/p.json', 'rm backend/src/receipts/receipt.controller.js', 'npm test | tee backend/out.log', 'touch frontend/src/x.ts', 'mkdir -p backend/src/new', 'cp -t backend/src docs/a.md', 'dd if=/dev/zero of=backend/blob bs=1 count=1'])
  test(`F10 a reviewer's plain shell write outside its paths is refused: \`${command}\``, () => denied(p.bash('edith', command), OUTSIDE));
for (const command of ['echo x > docs/security/EXP-7.md', 'cp docs/security/a.md docs/security/b.md', 'grep -rn secret backend/src > /dev/null', 'npm test --prefix backend 2>&1', 'ls backend > /tmp/list.txt', 'rm -rf coverage', 'grep -c ">" backend/package.json'])
  test(`F10 a reviewer's write inside its paths, outside the project, or in an ignored folder is not refused for its path: \`${command}\``, () => assert.doesNotMatch(p.bash('edith', command).reason || '', OUTSIDE));
test('F10 herbie may write inside its own paths through the shell', () => {
  for (const command of ["sed -i 's/1.2.0/1.3.0/' backend/package.json", 'echo x > backend/src/approvals/limit.js', 'rm backend/src/receipts/receipt.controller.js']) assert.doesNotMatch(p.bash('herbie', command).reason || '', OUTSIDE);
  assert.doesNotMatch(p.bash('herbie', 'echo x > apps/expense-api/src/a.ts').reason || '', OUTSIDE);
});

// ---------- The review by another role is required (proof `review`) ----------
const REVIEW = 'security-review';
const config = JSON.parse(fs.readFileSync(path.join(path.dirname(RUN), 'run-config.json'), 'utf8'));
test('review: the reviewing stage is required in every run and cannot be left out', () => {
  const f = project().start().planned().stage('backend');
  const r = f.run('skip', REVIEW, '--by', 'Sam', '--why', 'small change');
  assert.equal(r.code, 1); assert.match(r.out, /security-review is required in every run/);
  assert.equal(config.stages.find((s) => s.id === REVIEW).optional, undefined);
});
test('review: the reviewer is another role than the author, and the hook keeps it from changing the code it reviews', () => {
  const roleOf = (id) => config.stages.find((s) => s.id === id).role;
  for (const author of ['backend', 'frontend']) assert.notEqual(roleOf(REVIEW), roleOf(author));
  const f = project().start().planned().stage('backend');
  f.must('begin', REVIEW);
  denied(f.hook(roleOf(REVIEW), 'Write', { file_path: f.file('backend/src/approvals/limit.js'), content: 'x' }), /outside this role's write paths/);
  denied(f.bash(roleOf(REVIEW), 'sed -i s/1000/9/ backend/src/approvals/limit.js'), /outside this role's write paths/);
  // The author cannot write the reviewer's verdict.
  denied(f.hook(roleOf('backend'), 'Write', { file_path: path.join(f.runDir, 'inbox', `${REVIEW}.json`), content: '{}' }), /the inbox file of its own stage/);
});
test('review: QA does not begin, and the commit is refused, before the review has ended with a pass', () => {
  const f = project().start().planned().stage('backend');
  assert.match(f.run('begin', 'qa').out, /qa comes after security-review, which is not done/);
  f.must('begin', REVIEW);
  f.hook('edith', 'Read', { file_path: f.file('backend/package.json') });
  f.inbox(REVIEW, { verdict: 'fail', findings: ['backend/src/approvals/limit.js:1 the limit is not checked for the owner'] });
  assert.match(f.must('end', REVIEW).out, /Verdict: fail/);
  const qa = f.run('begin', 'qa');
  assert.equal(qa.code, 1); assert.match(qa.out, /security-review/);
  fs.writeFileSync(path.join(f.runDir, 'commit-msg.md'), MESSAGE);
  assert.equal(f.run('commit').code, 1);
});
test('review: a run with no receipt of the reviewing stage is not accepted, and the refusal names the stage', () => {
  const f = project().start().planned().stage('backend');
  const r = f.run('accept');
  assert.equal(r.code, 1); assert.match(r.out, /stage security-review has no receipt/);
});
test('review: a review that no call of the reviewer\'s own agent stands behind is not accepted and is not committed', () => {
  const f = project().start().planned().stage('backend');
  f.must('begin', REVIEW);
  // A nonempty attempt window still cannot substitute the orchestrator for the reviewer.
  f.hook('orchestrator', 'Read', { file_path: f.file('backend/package.json') });
  // The verdict is written with no tool call by the reviewer: the orchestrator, or anyone, wrote it.
  fs.writeFileSync(path.join(f.runDir, 'inbox', `${REVIEW}.json`), JSON.stringify({ changed: [], verdict: 'pass', findings: [], covered: ['A01'], notRun: [], owasp: [], notVerified: [] }));
  // A file that appears in the run folder with no call of the pack's hook behind it is found first: the stage does not end.
  const e = f.run('end', REVIEW);
  assert.equal(e.code, 1); assert.match(e.out, /marked as tampered/); assert.match(e.out, new RegExp(`inbox/${REVIEW}\\.json`));
  // Even when the user looks and clears the mark, the review still has no call of the reviewer behind it.
  f.must('clear-tamper');
  f.must('end', REVIEW);
  f.stage('qa');
  const r = f.run('accept');
  assert.equal(r.code, 1); assert.match(r.out, /no successful identified tool call by edith.*own agent/);
  f.note('commit-msg.md', MESSAGE);
  const c = f.run('commit');
  assert.equal(c.code, 1, c.out); assert.match(c.out, /edith/);
});
