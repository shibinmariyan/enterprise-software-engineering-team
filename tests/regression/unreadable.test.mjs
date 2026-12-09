// Unreadable files in the project: the host's sandbox leaves empty placeholders with mode 000 while a command runs.
// The changed-file check records them from lstat (mode and size), never opens them, and still sees a change to them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { project } from './harness.mjs';

// The names the sandbox uses for its placeholders.
const PLACEHOLDERS = ['.bash_profile', '.bashrc', '.gitconfig', '.gitmodules', '.idea', '.mcp.json', '.profile', '.ripgreprc', '.vscode', '.zprofile', '.zshrc'];
const root = process.getuid?.() === 0; // root reads a mode-000 file, so these cases cannot be built
const opts = { skip: root ? 'running as root: a mode-000 file is readable' : false };

function withPlaceholders(p) {
  for (const n of PLACEHOLDERS) { fs.writeFileSync(p.file(n), ''); fs.chmodSync(p.file(n), 0o000); }
  return p;
}
const warnings = (out) => (out.match(/cannot be read, so the changed-file check/g) || []).length;
const everything = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath ?? e.path, e.name), 'utf8')).join('\n');

test('(a) begin onboarding succeeds with the eleven placeholders at mode 000', opts, () => {
  const p = withPlaceholders(project());
  p.must('start', '--models', 'sonnet');
  const r = p.run('begin', 'onboarding');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Stage onboarding started/);
  const snap = JSON.parse(fs.readFileSync(path.join(p.runDir, 'snapshots', 'onboarding.json'), 'utf8'));
  for (const n of PLACEHOLDERS) assert.equal(snap[n], 'unreadable:0:0', n);
});

test('(b) the warning names the files and is printed once in a run', opts, () => {
  const p = withPlaceholders(project()).start();
  const outs = [p.must('begin', 'test-plan').out];
  p.hook('karen', 'Read', { file_path: p.file('backend/package.json') });
  p.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
  p.inbox('test-plan');
  outs.push(p.must('end', 'test-plan').out);
  outs.push(p.must('approve', 'plan', '--by', 'Sam').out);
  outs.push(p.must('begin', 'backend').out);
  assert.equal(warnings(outs.join('\n')), 1, outs.join('\n---\n'));
  assert.match(outs[0], /11 file\(s\) in the project cannot be read/);
  for (const n of PLACEHOLDERS) assert.ok(outs[0].includes(n), n);
});

test('(c) an unreadable file\'s content appears nowhere in the run records', opts, () => {
  const p = withPlaceholders(project());
  const canary = 'CANARY-unreadable-7f3a9c';
  fs.chmodSync(p.file('.mcp.json'), 0o600); fs.writeFileSync(p.file('.mcp.json'), canary); fs.chmodSync(p.file('.mcp.json'), 0o000);
  p.must('start', '--models', 'sonnet');
  p.must('begin', 'onboarding');
  const snap = JSON.parse(fs.readFileSync(path.join(p.runDir, 'snapshots', 'onboarding.json'), 'utf8'));
  assert.equal(snap['.mcp.json'], `unreadable:0:${canary.length}`);
  assert.ok(!everything(p.runDir).includes(canary), 'the run folder holds the content');
  assert.ok(!everything(p.decided).includes(canary), 'the state outside the project holds the content');
});

test('(d) a chmod of a placeholder between begin and end is reported', opts, () => {
  const p = withPlaceholders(project()).start();
  p.must('begin', 'test-plan');
  p.hook('karen', 'Read', { file_path: p.file('backend/package.json') });
  p.write('docs/test/EXP-7.md', '# EXP-7 test plan\n');
  fs.chmodSync(p.file('.mcp.json'), 0o200); // still unreadable to the script: only the mode changed
  p.inbox('test-plan');
  const r = p.run('end', 'test-plan');
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /\.mcp\.json/);
});

test('(e) a readable file changed outside a stage is still reported', opts, () => {
  const p = withPlaceholders(project()).start().planned();
  p.write('nx.json', '{"changed":true}\n');
  const r = p.must('begin', 'backend');
  assert.match(r.out, /changed between stages, outside any role's stage: nx\.json/);
});

test('an error names the operation and the path: a run record that cannot be read', opts, () => {
  const p = project().start();
  const file = path.join(p.runDir, 'run.json');
  fs.chmodSync(file, 0o000);
  const r = p.run('status');
  fs.chmodSync(file, 0o644);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /The run script could not read \.agent-team\/runs\/[^/]+\/[^/]+\/run\.json: EACCES/);
  assert.doesNotMatch(r.out, /could not be read or written/);
});

test('an error names the operation and the path: a run record that cannot be written', opts, () => {
  const p = project().start();
  const file = path.join(p.runDir, 'run.json');
  fs.chmodSync(file, 0o444);
  const r = p.run('begin', 'test-plan');
  fs.chmodSync(file, 0o644);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /The run script could not write \.agent-team\/runs\/[^/]+\/[^/]+\/run\.json: EACCES/);
});
