// Tests of the policy layers: the rules themselves, then the real hook and run script as processes against a throwaway project.
// Run: node --test tests/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyLayers, layerFiles, viewOfPolicy, PROJECT_FILE } from '../skills/enterprise-software-engineering-team/scripts/policy-layers.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(root, 'hooks', 'policy.mjs');
const SCRIPTS = path.join(root, 'skills', 'enterprise-software-engineering-team', 'scripts');
const policy = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'policy.json'), 'utf8'));
const PACK = policy.pack;
// The roles that write code are not held to folders in the pack's own policy: their list is `**`. A layer may hold one to folders
// by removing `**` and adding the folders. The tests of write paths below start from such a role.
const HELD = ['backend/**', 'api/**'];
const view = () => { const v = viewOfPolicy(policy); v.roles.herbie.writePaths = [...HELD]; return v; };
const held = (...more) => ({ herbie: { remove: ['**'], add: [...HELD, ...more] } });
const org = (data) => ({ name: 'org', kind: 'org', data: { version: 1, ...data } });
const project = (data) => ({ name: 'project', kind: 'project', data: { version: 1, ...data } });

// ---- the rules -------------------------------------------------------------------------------------------------------

test('any layer may raise a level', () => {
  const r = applyLayers(view(), [project({ levels: { '*': { 'package-install': 'forbidden' }, herbie: { network: 'forbidden' } } })]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.view.roles.herbie.levels['package-install'], 'forbidden');
  assert.equal(r.view.roles.friday.levels['package-install'], 'forbidden');
  assert.equal(r.view.roles.herbie.levels.network, 'forbidden');
  assert.equal(r.view.roles.friday.levels.network, 'gated');
});

test('the floor: no layer lowers a level that is not adjustable', () => {
  for (const layer of [org, project]) {
    for (const [cat, level] of [['secret-access', 'gated'], ['privilege-change', 'allowed'], ['deploy', 'allowed'], ['publish', 'allowed'], ['vcs-remote', 'allowed'], ['database', 'allowed'], ['network', 'allowed'], ['vcs-local', 'allowed']]) {
      const r = applyLayers(view(), [layer({ levels: { herbie: { [cat]: level } } })]);
      assert.equal(r.problems.length, 1, `${cat} -> ${level}`);
      assert.match(r.problems[0], /cannot be lowered/);
      assert.equal(r.view.roles.herbie.levels[cat], policy.callers.herbie.levels[cat]);
    }
  }
});

test('the organisation file lowers an adjustable level directly; the project file only requests it', () => {
  const change = { levels: { herbie: { 'package-install': 'allowed' } } };
  const byOrg = applyLayers(view(), [org(change)]);
  assert.deepEqual(byOrg.problems, []);
  assert.equal(byOrg.view.roles.herbie.levels['package-install'], 'allowed');

  const asked = applyLayers(view(), [project(change)]);
  assert.deepEqual(asked.problems, []);
  assert.equal(asked.view.roles.herbie.levels['package-install'], 'gated');
  assert.deepEqual(asked.pending.map((p) => p.id), ['level herbie package-install allowed']);

  const approved = applyLayers(view(), [project(change)], ['level herbie package-install allowed']);
  assert.equal(approved.view.roles.herbie.levels['package-install'], 'allowed');
  assert.deepEqual(approved.pending, []);
});

test('an approval covers exactly what was approved', () => {
  const r = applyLayers(view(), [project({ writePaths: { herbie: { add: ['apps/expense-api/**', 'apps/billing/**'] } } })], ['write-path herbie apps/expense-api/**']);
  assert.ok(r.view.roles.herbie.writePaths.includes('apps/expense-api/**'));
  assert.ok(!r.view.roles.herbie.writePaths.includes('apps/billing/**'));
  assert.deepEqual(r.pending.map((p) => p.id), ['write-path herbie apps/billing/**']);
});

test('a write path that reaches too far is refused, even from the organisation file', () => {
  for (const glob of ['**', '*', '**/*.js', '*/src/**', '.git/hooks/**', 'apps/.claude/**', '.agent-team/**', 'x/node_modules/**', '../other/**', '/etc/**', '~/x/**', '.env', 'config/secrets.json', 'CLAUDE.md', PROJECT_FILE, 'a b/**']) {
    const r = applyLayers(view(), [org({ writePaths: { herbie: { add: [glob] } } })]);
    assert.equal(r.problems.length, 1, glob);
    assert.deepEqual(r.view.roles.herbie.writePaths, HELD, glob);
  }
});

test('the orchestrator gets no write paths, and a read-only role stays read-only', () => {
  assert.match(applyLayers(view(), [org({ writePaths: { orchestrator: { add: ['src/**'] } } })]).problems[0], /cannot be changed/);
  const v = view(); v.roles.edith.writePaths = [];
  assert.match(applyLayers(v, [org({ writePaths: { edith: { add: ['src/**'] } } })]).problems[0], /read-only/);
});

test('removing a write path tightens; a path the role does not have is a mistake', () => {
  const r = applyLayers(view(), [project({ writePaths: { herbie: { remove: ['api/**'] } } })]);
  assert.deepEqual(r.problems, []);
  assert.ok(!r.view.roles.herbie.writePaths.includes('api/**'));
  assert.match(applyLayers(view(), [project({ writePaths: { herbie: { remove: ['nope/**'] } } })]).problems[0], /not one of the role's write paths/);
});

test('a file with a wrong shape is a problem, not a silent no-op', () => {
  const bad = [{ version: 2 }, { version: 1, level: {} }, { version: 1, levels: { nobody: {} } }, { version: 1, levels: { herbie: { flying: 'allowed' } } },
    { version: 1, levels: { herbie: { network: 'maybe' } } }, { version: 1, writePaths: { herbie: ['x/**'] } }, { version: 1, forbiddenPaths: 'x' }, { version: 1, protectedBranches: ['bad name'] }, []];
  for (const data of bad) assert.ok(applyLayers(view(), [{ name: 'f', kind: 'project', data }]).problems.length >= 1, JSON.stringify(data));
});

test('the project file applies after the organisation file and can take back what it gave', () => {
  const r = applyLayers(view(), [org({ levels: { '*': { 'package-install': 'allowed' } }, writePaths: { herbie: { add: ['services/**'] } } }),
    project({ levels: { '*': { 'package-install': 'forbidden' } }, writePaths: { herbie: { remove: ['services/**'] } } })]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.view.roles.herbie.levels['package-install'], 'forbidden');
  assert.ok(!r.view.roles.herbie.writePaths.includes('services/**'));
});

// ---- the hook and the run script, as processes ------------------------------------------------------------------------

function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'layers-')));
  const home = path.join(base, 'home'), proj = path.join(base, 'project');
  fs.mkdirSync(home); fs.mkdirSync(path.join(proj, 'backend'), { recursive: true });
  const files = layerFiles(PACK, proj, home);
  const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data)); };
  const env = { ...process.env, HOME: home, CLAUDE_PROJECT_DIR: proj };
  const hook = (tool_name, tool_input, role = 'herbie') => {
    const input = { tool_name, tool_input, cwd: proj, ...(role ? { agent_type: `${PACK}:${role}` } : {}) };
    const r = spawnSync('node', [HOOK], { input: JSON.stringify(input), env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    if (!r.stdout) return { decision: 'pass', reason: '' };
    const o = JSON.parse(r.stdout).hookSpecificOutput;
    return { decision: o.permissionDecision, reason: o.permissionDecisionReason };
  };
  return {
    home, proj, files, hook, env,
    org: (data) => write(files.org, { version: 1, ...data }),
    project: (data) => write(files.project, typeof data === 'string' ? data : { version: 1, ...data }),
    approve: (...ids) => write(files.approvals, { version: 1, approved: ids }),
    edit: (file, role) => hook('Write', { file_path: path.join(proj, file), content: 'x' }, role),
    sh: (command, role) => hook('Bash', { command }, role),
    done: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

test('hook: with no layer files the pack behaves as before', (t) => {
  const f = fixture(); t.after(f.done);
  assert.equal(f.edit('backend/a.js').decision, 'pass');
  assert.equal(f.sh('npm install left-pad').decision, 'ask');
});

test('hook: with no layer files a role that writes code is not held to folders, whatever the layout', (t) => {
  const f = fixture(); t.after(f.done);
  for (const file of ['apps/expense-api/src/a.ts', 'src/users/users.service.ts', 'app/main.py', 'libs/shared/src/index.ts', 'package.json', 'repo-a/backend/app.js']) assert.equal(f.edit(file).decision, 'pass', file);
  assert.equal(f.edit('src/users/users.service.ts', 'edith').decision, 'deny', 'a reviewer still writes documents only');
});

test('hook: a layer may hold a role to folders again, by removing `**` and adding them', (t) => {
  const f = fixture(); t.after(f.done);
  f.project({ writePaths: { herbie: { remove: ['**'] } } });
  assert.match(f.edit('backend/a.js').reason, /outside this role's write paths \(none/);
  f.org({ writePaths: held() });
  f.project({});
  assert.equal(f.edit('backend/a.js').decision, 'pass');
  assert.equal(f.edit('apps/expense-api/src/a.ts').decision, 'deny');
});

test('hook: a write path from the organisation file is in effect', (t) => {
  const f = fixture(); t.after(f.done);
  f.org({ writePaths: { ...held('apps/expense-api/**'), friday: { remove: ['**'] } } });
  assert.equal(f.edit('apps/expense-api/src/a.ts').decision, 'pass');
  assert.equal(f.edit('apps/web/src/a.ts').decision, 'deny');
  assert.equal(f.edit('apps/expense-api/src/a.ts', 'friday').decision, 'deny');
});

test('hook: a role\'s plain shell write follows the layers too, as its file tools do', (t) => {
  const f = fixture(); t.after(f.done);
  f.org({ writePaths: held() });
  assert.match(f.sh('touch apps/expense-api/src/a.ts').reason, /outside this role's write paths/);
  f.org({ writePaths: { ...held('apps/expense-api/**'), friday: { remove: ['**'] } } });
  assert.equal(f.sh('touch apps/expense-api/src/a.ts').decision, 'pass');
  assert.equal(f.sh('touch apps/web/src/a.ts').decision, 'deny');
  assert.equal(f.sh('touch apps/expense-api/src/a.ts', 'friday').decision, 'deny');
  // A write path that was taken away is refused through the shell as well.
  f.project({ writePaths: { herbie: { remove: ['backend/**'] } } });
  assert.equal(f.sh('touch backend/a.js').decision, 'deny');
});

test('hook: a write path the project file asks for waits for the approval', (t) => {
  const f = fixture(); t.after(f.done);
  f.org({ writePaths: held() });
  f.project({ writePaths: { herbie: { add: ['apps/expense-api/**'] } } });
  assert.equal(f.edit('apps/expense-api/src/a.ts').decision, 'deny');
  f.approve('write-path herbie apps/expense-api/**');
  assert.equal(f.edit('apps/expense-api/src/a.ts').decision, 'pass');
});

test('hook: an approvals file written into the project is ignored', (t) => {
  const f = fixture(); t.after(f.done);
  f.org({ writePaths: held() });
  f.project({ writePaths: { herbie: { add: ['apps/expense-api/**'] } } });
  fs.mkdirSync(path.join(f.proj, '.agent-team', 'policy'), { recursive: true });
  fs.writeFileSync(path.join(f.proj, '.agent-team', 'policy', 'approvals.json'), JSON.stringify({ version: 1, approved: ['write-path herbie apps/expense-api/**'] }));
  assert.equal(f.edit('apps/expense-api/src/a.ts').decision, 'deny');
});

test('hook: the project file tightens with no approval', (t) => {
  const f = fixture(); t.after(f.done);
  f.org({ writePaths: held() });
  f.project({ forbiddenPaths: ['backend/legal/**'], secretPaths: ['config/prod/**'], levels: { '*': { 'package-install': 'forbidden' } }, writePaths: { herbie: { remove: ['api/**'] } } });
  assert.match(f.edit('backend/legal/terms.js').reason, /forbids changing/);
  assert.equal(f.edit('backend/a.js').decision, 'pass');
  assert.equal(f.edit('api/a.js').decision, 'deny');
  assert.equal(f.hook('Read', { file_path: path.join(f.proj, 'config/prod/db.yml') }).decision, 'deny');
  assert.equal(f.hook('Read', { file_path: path.join(f.proj, 'config/dev/db.yml') }).decision, 'pass');
  assert.equal(f.sh('cat config/prod/db.yml').decision, 'deny');
  assert.equal(f.sh('npm install left-pad').decision, 'deny');
});

test('hook: the organisation file may allow installs; the project file may forbid them again', (t) => {
  const f = fixture(); t.after(f.done);
  f.org({ levels: { '*': { 'package-install': 'allowed' } } });
  assert.equal(f.sh('npm install left-pad').decision, 'pass');
  f.project({ levels: { herbie: { 'package-install': 'forbidden' } } });
  assert.equal(f.sh('npm install left-pad').decision, 'deny');
  assert.equal(f.sh('npm install left-pad', 'friday').decision, 'pass');
});

test('hook: the floor holds against both files', (t) => {
  const f = fixture(); t.after(f.done);
  f.org({ levels: { herbie: { 'secret-access': 'allowed' } } });
  const r = f.hook('Read', { file_path: path.join(f.proj, '.env') });
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /policy layer file has a problem/);
});

test('hook: a broken layer file blocks the team and leaves the user alone', (t) => {
  const f = fixture(); t.after(f.done);
  f.project('{ not json');
  const r = f.edit('backend/a.js');
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /not valid JSON/);
  assert.equal(f.hook('Write', { file_path: path.join(f.proj, 'backend/a.js'), content: 'x' }, null).decision, 'pass');
});

test('hook: no member of the team changes a policy file or approves a request', (t) => {
  const f = fixture(); t.after(f.done);
  f.project({ writePaths: { herbie: { add: ['apps/expense-api/**'] } } });
  f.org({});
  for (const role of ['herbie', 'dum-e', 'vision']) {
    assert.equal(f.edit(PROJECT_FILE, role).decision, 'deny', role);
    assert.equal(f.hook('Write', { file_path: f.files.org, content: '{}' }, role).decision, 'deny', role);
    assert.equal(f.hook('Write', { file_path: f.files.approvals, content: '{}' }, role).decision, 'deny', role);
    assert.equal(f.sh(`echo '{}' > ${PROJECT_FILE}`, role).decision, 'deny', role);
    assert.equal(f.sh(`sed -i s/a/b/ ${PROJECT_FILE}`, role).decision, 'deny', role);
    assert.equal(f.sh(`rm ${PROJECT_FILE}`, role).decision, 'deny', role);
    assert.equal(f.sh(`node ${SCRIPTS}/policy-layers.mjs approve`, role).decision, 'deny', role);
    assert.equal(f.sh(`cp x.json ~/.agent-team/policy/${PACK}/org.json`, role).decision, 'deny', role);
  }
  assert.equal(f.sh(`cat ${PROJECT_FILE}`).decision, 'pass');
});

test('approve: refuses without a terminal and writes nothing', (t) => {
  const f = fixture(); t.after(f.done);
  f.project({ writePaths: { herbie: { add: ['apps/expense-api/**'] } } });
  const r = spawnSync('node', [path.join(SCRIPTS, 'policy-layers.mjs'), 'approve'], { env: f.env, cwd: f.proj, encoding: 'utf8', input: 'yes\n' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs a terminal/);
  assert.ok(!fs.existsSync(f.files.approvals));
});

test('show: lists what is in effect, what is waiting and what is wrong', (t) => {
  const f = fixture(); t.after(f.done);
  f.org({ levels: { '*': { network: 'forbidden' } } });
  f.project({ writePaths: { herbie: { add: ['apps/expense-api/**'] } } });
  const show = () => spawnSync('node', [path.join(SCRIPTS, 'policy-layers.mjs'), 'show'], { env: f.env, cwd: f.proj, encoding: 'utf8' });
  let r = show();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /tightened by the organisation file: network for herbie is forbidden/);
  assert.match(r.stdout, /NOT in effect until you approve \(1\)/);
  f.project({ levels: { herbie: { deploy: 'allowed' } } });
  r = show();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /PROBLEMS \(1\)/);
});

test('run script: uses the same layers, and stops on a broken file', (t) => {
  const f = fixture(); t.after(f.done);
  const run = (...args) => spawnSync('node', [path.join(SCRIPTS, 'run.mjs'), ...args], { env: f.env, cwd: f.proj, encoding: 'utf8' });
  f.project({ forbiddenPaths: ['backend/legal/**'] });
  let r = run('policy');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /backend\/legal\/\*\* is a forbidden path/);
  f.project({ levels: { herbie: { 'secret-access': 'allowed' } } });
  r = run('status');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /policy layer file has a problem/);
  assert.equal(run('policy').status, 1);
});

// ---- reserved paths --------------------------------------------------------------------------------------------------

test('reserved paths: a layer keeps a path for a role with no approval, and that never opens a path the pack keeps', () => {
  const r = applyLayers(viewOfPolicy(policy), [project({ reservedPaths: { friday: { add: ['apps/web/**'] }, herbie: { add: ['apps/api/**', '.github/**', '**/*.yml'] } } })]);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.pending, []);
  const added = r.view.reservedPaths.filter((x) => x.added);
  assert.deepEqual(added.map((x) => [x.globs[0], x.roles]), [['apps/web/**', ['friday']], ['apps/api/**', ['herbie']], ['.github/**', ['herbie']], ['**/*.yml', ['herbie']]]);
  assert.deepEqual(r.view.reservedPaths.filter((x) => !x.added), policy.reservedPaths, 'the pack\'s own rules are as they were');
});

test('reserved paths: only a container or deployment path can be taken off, by the organisation directly and by the project on approval', () => {
  const off = { reservedPaths: { 'dum-e': { remove: ['deploy/**'] } } };
  const has = (r) => r.view.reservedPaths.some((x) => !x.added && x.globs.includes('deploy/**'));
  const byOrg = applyLayers(viewOfPolicy(policy), [org(off)]);
  assert.deepEqual(byOrg.problems, []);
  assert.equal(has(byOrg), false);
  const asked = applyLayers(viewOfPolicy(policy), [project(off)]);
  assert.equal(has(asked), true);
  assert.deepEqual(asked.pending.map((p) => p.id), ['unreserve dum-e deploy/**']);
  assert.equal(has(applyLayers(viewOfPolicy(policy), [project(off)], ['unreserve dum-e deploy/**'])), false);
  for (const layer of [org, project]) {
    for (const [role, glob, why] of [['dum-e', '.github/**', /stays reserved/], ['dum-e', '**/Jenkinsfile', /stays reserved/], ['edith', 'docs/security/**', /stays reserved/], ['dum-e', 'src/**', /is not a path the pack reserves for dum-e/], ['herbie', 'deploy/**', /is not a path the pack reserves for herbie/]]) {
      const r = applyLayers(viewOfPolicy(policy), [layer({ reservedPaths: { [role]: { remove: [glob] } } })]);
      assert.equal(r.problems.length, 1, `${role} ${glob}`);
      assert.match(r.problems[0], why);
      assert.deepEqual(r.view.reservedPaths, policy.reservedPaths);
    }
  }
});

test('reserved paths: a wrong shape, an unknown role and a read-only role are problems', () => {
  for (const [data, why] of [
    [{ reservedPaths: ['apps/web/**'] }, /must be an object of role to/],
    [{ reservedPaths: { nobody: { add: ['a/**'] } } }, /is not a role of this pack/],
    [{ reservedPaths: { friday: { keep: ['a/**'] } } }, /must be \{ "add"/],
    [{ reservedPaths: { friday: { add: ['../a/**'] } } }, /must be a plain path inside the project/],
  ]) {
    const r = applyLayers(viewOfPolicy(policy), [project(data)]);
    assert.equal(r.problems.length, 1, JSON.stringify(data));
    assert.match(r.problems[0], why);
  }
  const readOnly = Object.entries(policy.callers).find(([, v]) => Array.isArray(v.writePaths) && !v.writePaths.length)?.[0];
  if (readOnly) assert.match(applyLayers(viewOfPolicy(policy), [project({ reservedPaths: { [readOnly]: { add: ['a/**'] } } })]).problems[0], /is read-only in this pack/);
});

test('hook: a path the project file keeps for a role is refused to the others, through the file tools and the shell', (t) => {
  const f = fixture(); t.after(f.done);
  f.project({ reservedPaths: { friday: { add: ['apps/web/**'] }, herbie: { add: ['apps/expense-api/**', '.github/**', 'docs/security/**'] } } });
  assert.equal(f.edit('apps/web/src/a.tsx', 'friday').decision, 'pass');
  const r = f.edit('apps/web/src/a.tsx');
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /is a path this project's policy keeps for named roles\. Only friday writes it/);
  assert.equal(f.sh('touch apps/web/src/a.tsx').decision, 'deny');
  assert.equal(f.edit('apps/expense-api/src/a.ts').decision, 'pass');
  assert.equal(f.edit('apps/expense-api/src/a.ts', 'friday').decision, 'deny');
  assert.equal(f.edit('libs/shared/a.ts', 'friday').decision, 'pass', 'a path no rule names stays open');
  // Keeping a path for a role does not give it a path the pack keeps for another.
  assert.match(f.edit('.github/workflows/ci.yml').reason, /Only dum-e writes it/);
  assert.match(f.edit('docs/security/report.md').reason, /Only edith writes it/);
  assert.equal(f.edit('.github/workflows/ci.yml', 'dum-e').decision, 'deny', 'and the role the pack names is now held by the project\'s rule too');
});

test('hook: a deployment folder taken off the reserved list is open to the roles that write code, once approved', (t) => {
  const f = fixture(); t.after(f.done);
  assert.match(f.edit('deploy/notes.ts').reason, /is a container or deployment file\. Only dum-e writes it/);
  f.project({ reservedPaths: { 'dum-e': { remove: ['deploy/**'] } } });
  assert.equal(f.edit('deploy/notes.ts').decision, 'deny', 'a request only, until the user approves it');
  f.approve('unreserve dum-e deploy/**');
  assert.equal(f.edit('deploy/notes.ts').decision, 'pass');
  assert.equal(f.edit('deploy/Dockerfile').decision, 'deny', 'a container file is still kept by its own pattern');
  assert.equal(f.edit('infra/main.ts').decision, 'deny');
  f.project({ reservedPaths: { 'dum-e': { remove: ['.github/**'] } } });
  assert.match(f.edit('src/a.ts').reason, /policy layer file has a problem/);
});
