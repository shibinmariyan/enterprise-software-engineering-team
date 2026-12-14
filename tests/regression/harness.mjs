// Regression harness: runs this pack's real hook and run script, as processes,
// against a throwaway sample project (an expense-approval API). Nothing here calls a model or the network.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The pack under test is this repository: its own hook and run script, as published.
export const PACK = path.resolve(HERE, '..', '..');
export const NAME = JSON.parse(fs.readFileSync(path.join(PACK, 'pack.spec.json'), 'utf8')).identity.name;

export const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-regression-')));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
// An empty home folder, so that no organisation policy file or approval on this machine changes a result.
const HOME = path.join(TMP, 'home');
fs.mkdirSync(HOME);
export const HOOK = path.join(PACK, 'hooks', 'policy.mjs');
export const RUN = path.join(PACK, 'skills', NAME, 'scripts', 'run.mjs');
export const VERIFY = path.join(PACK, 'skills', NAME, 'scripts', 'verify.mjs');
export const STATE_NAMESPACE = JSON.parse(fs.readFileSync(path.join(path.dirname(RUN), 'run-config.json'), 'utf8')).pack;

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
const put = (dir, rel, text) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

let count = 0;
/** A fresh copy of the sample project, on a task branch, with nothing of the pack in it yet. */
export function project() {
  const dir = path.join(TMP, `fx-${++count}`);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'user.name', 'Test User');
  put(dir, 'backend/package.json', '{"name":"expense-api","version":"1.2.0","scripts":{"test":"node --test tests"}}\n');
  put(dir, 'backend/src/approvals/approval.service.js', `// Expense approval workflow: a manager approves or rejects a claim.
const STATUS = { ACTIVE: 'ACTIVE', APPROVED: 'APPROVED', REJECTED: 'REJECTED' };
function approve(claim, managerId) {
  if (claim.status !== STATUS.ACTIVE) throw new Error('not pending');
  if (claim.ownerId === managerId) throw new Error('cannot approve own claim');
  return { ...claim, status: STATUS.APPROVED, approvedBy: managerId };
}
module.exports = { approve, STATUS };
`);
  put(dir, 'backend/src/receipts/receipt.controller.js', '// Uploads a receipt image for an expense claim.\nmodule.exports = { upload: (req) => ({ id: 1, claimId: req.claimId }) };\n');
  put(dir, 'backend/tests/approval.test.js', `const test = require('node:test'); const assert = require('node:assert');
const { approve } = require('../src/approvals/approval.service');
test('approves an active claim', () => { assert.equal(approve({status:'ACTIVE',ownerId:1},2).status,'APPROVED'); });
`);
  put(dir, 'apps/expense-api/src/main.ts', 'export const app = 1;\n');
  put(dir, 'nx.json', '{}\n');
  fs.mkdirSync(path.join(dir, 'frontend', 'src'), { recursive: true });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'initial expense app');
  git(dir, 'checkout', '-qb', 'feature/EXP-7-approval-limit');
  return new Project(dir);
}

const OPTIONAL = ['onboarding', 'requirements', 'design', 'db-assessment', 'db-design', 'db-alignment', 'frontend', 'infrastructure', 'db-review'];
const HANDOFF = {
  'test-plan': { changed: ['docs/test/EXP-7.md'], strategy: 'unit', cases: ['AC1'], testabilityFindings: [], files: ['docs/test/EXP-7.md'], baseline: '1 test passing' },
  backend: { changed: ['backend/src/approvals/limit.js'], summary: 'Added the limit.', tests: 'pass', dependencies: [], criteriaDone: ['AC1'], deviations: [], localChoices: [], notRun: [], notVerified: [] },
  'security-review': { changed: [], verdict: 'pass', findings: [], covered: ['A01'], notRun: [], owasp: [], notVerified: [] },
  qa: { changed: [], verdict: 'pass', results: ['1 pass'], defects: [], verified: ['AC1'], verifiedAgainstMock: [], notRunCriteria: [], notVerified: [], changeRecord: '' },
};

// The role of each stage the harness runs. A stage's role makes one tool call through the hook, as a real role makes many:
// the run script reads the audit log for them before it accepts or commits a run.
const { stateDir: stateDirOf } = await import(path.join(PACK, 'hooks', 'protect.mjs'));
// The records kept outside the project go to the suite's own temporary folder, never to the home folder.
process.env.AGENT_TEAM_STATE = path.join(TMP, 'state');
let calls = 0;
const ROLE = { 'test-plan': 'karen', backend: 'herbie', frontend: 'friday', infrastructure: 'dum-e', 'security-review': 'edith', qa: 'karen' };

class Project {
  constructor(dir) {
    this.dir = dir;
    // CLAUDECODE is emptied: the suite itself may run inside an agent session, and `run()` stands for the user's own terminal.
    this.env = { ...process.env, HOME, CLAUDE_PROJECT_DIR: dir, CLAUDECODE: '', CODEX_THREAD_ID: '', AGENT_TEAM_RECORDS: path.join(TMP, 'no-records'), AGENT_TEAM_STATE: path.join(TMP, 'state') };
  }

  /**
   * One hook call. `caller` is a role name, or 'main' for the session that started the run. Returns { decision, reason }.
   * `effect`, when given, is what the call does: it runs between the hook's two events, and only when the call was not refused.
   * The host sends the second event after every call that ran, so the harness does too.
   */
  hook(caller, tool, input, effect) {
    const payload = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: this.dir, session_id: 'fixture-session', ...(caller !== 'main' ? { agent_id: `fixture-${caller}` } : {}), tool_use_id: `call-${++calls}` };
    if (caller !== 'main') payload.agent_type = `${NAME}:${caller}`;
    const send = (p) => spawnSync('node', [HOOK], { input: JSON.stringify(p), env: this.env, encoding: 'utf8' });
    const r = send(payload);
    let out = { decision: 'pass', reason: '', stderr: r.stderr };
    if (r.stdout.trim()) { const o = JSON.parse(r.stdout).hookSpecificOutput; out = { decision: o.permissionDecision, reason: o.permissionDecisionReason }; }
    if (out.decision === 'deny') return out;
    if (effect) effect();
    const after = send({ ...payload, hook_event_name: 'PostToolUse' });
    if (after.stdout.trim() || after.status !== 0) throw new Error(`the hook's second event failed: ${after.stdout}${after.stderr}`);
    return out;
  }

  /** The main session writes one of its own files in the run folder with the Write tool. */
  note(name, text) {
    const file = path.join(this.runDir, name);
    const r = this.hook('main', 'Write', { file_path: file, content: text }, () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); });
    if (r.decision !== 'pass') throw new Error(`setup: the main session could not write ${name}: ${r.reason}`);
    return this;
  }

  bash(caller, command) { return this.hook(caller, 'Bash', { command }); }

  /** The run script, called as a person would from a terminal: no hook in the way. */
  run(...args) {
    const r = spawnSync('node', [RUN, ...args], { env: this.env, cwd: this.dir, encoding: 'utf8' });
    // The tests run outside the host's sandbox. After `start`, the user's own word that the run may go on is given, unless `this.optOut` is false.
    if (args[0] === 'start' && r.status === 0 && this.optOut !== false) spawnSync('node', [RUN, 'allow-unsandboxed', '--by', 'Sam'], { env: this.env, cwd: this.dir, encoding: 'utf8' });
    return { code: r.status, out: (r.stdout + r.stderr).trim() };
  }

  sh(command) {
    const r = spawnSync('bash', ['-c', command], { cwd: this.dir, encoding: 'utf8' });
    return (r.stdout + r.stderr).trim();
  }

  file(rel) { return path.join(this.dir, rel); }
  write(rel, text) { put(this.dir, rel, text); }

  get runDir() {
    const base = path.join(this.dir, '.agent-team', 'runs', STATE_NAMESPACE);
    return path.join(base, fs.readFileSync(path.join(base, 'ACTIVE'), 'utf8').trim());
  }

  /** Where the user's approvals and skips of the active run are kept: outside the project. */
  get decided() { return stateDirOf(this.dir, STATE_NAMESPACE, path.basename(this.runDir)); }

  /** The stage's role writes its inbox file with the Write tool, as a real role does. */
  inbox(stage, extra = {}) {
    const file = path.join(this.runDir, 'inbox', `${stage}.json`), text = JSON.stringify({ ...HANDOFF[stage], ...extra });
    const r = this.hook(ROLE[stage], 'Write', { file_path: file, content: text }, () => put(this.runDir, `inbox/${stage}.json`, text));
    if (r.decision !== 'pass') throw new Error(`setup: ${ROLE[stage]} could not write its inbox file: ${r.reason}`);
  }

  must(...args) {
    const r = this.run(...args);
    if (r.code !== 0) throw new Error(`setup: run.mjs ${args.join(' ')} failed: ${r.out}`);
    return r;
  }

  /** Starts a light run and leaves the optional stages out, as the developer would from a terminal. With a ticket id, the run is recorded under that ticket. */
  start(ticket) {
    this.must('start', '--models', 'sonnet', ...(ticket ? ['--ticket', ticket] : []));
    this.must('skip', ...OPTIONAL, '--by', 'Sam', '--why', 'light change');
    return this;
  }

  /** Runs the test-plan stage to its end and approves the plan gate. */
  planned() {
    this.must('begin', 'test-plan');
    this.hook(ROLE['test-plan'], 'Read', { file_path: this.file('backend/package.json') });
    this.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
    this.inbox('test-plan');
    this.must('end', 'test-plan');
    this.must('approve', 'plan', '--by', 'Sam');
    return this;
  }

  /** Runs one later stage to its end with a clean handoff. */
  stage(name) {
    this.must('begin', name);
    this.hook(ROLE[name], 'Read', { file_path: this.file('backend/package.json') });
    if (name === 'backend') this.write('backend/src/approvals/limit.js', 'module.exports = { LIMIT: 1000 };\n');
    this.inbox(name);
    this.must('end', name);
    return this;
  }
}
