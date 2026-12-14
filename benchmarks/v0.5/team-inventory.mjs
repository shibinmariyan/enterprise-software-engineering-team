import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root));
const json = (path) => JSON.parse(read(path));
const spec = json('pack.spec.json');
const pack = spec.identity.name;
const skill = `skills/${pack}`;
const runner = json(`${skill}/scripts/run-config.json`);
const policy = json('hooks/policy.json');

function checkSame(label, expected, actual) {
  if (JSON.stringify([...expected].sort()) !== JSON.stringify([...actual].sort())) {
    throw new Error(`${label}: expected ${expected.join(', ')}; found ${actual.join(', ')}`);
  }
}

function filesIn(path) {
  return readdirSync(new URL(`${path}/`, root), { withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
}

const roleIds = spec.roles.map((role) => role.id);
const skillIds = spec.skills.map((entry) => entry.id);
checkSame('Agents on disk', roleIds.map((id) => `${id}.md`), filesIn('agents').filter((file) => file.endsWith('.md')));
checkSame('Policy callers', ['orchestrator', ...roleIds], Object.keys(policy.callers));
checkSame('Skills on disk', [pack, ...skillIds], readdirSync(new URL('skills/', root), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name));
checkSame('Stage instructions', runner.stages.map((stage) => `${stage.id}.md`), filesIn(`${skill}/stages`));
for (const stage of runner.stages) {
  if (!roleIds.includes(stage.role)) throw new Error(`Stage ${stage.id} has unknown role ${stage.role}`);
}

function artifact(path) {
  const content = read(path);
  if (content.length === 0) throw new Error(`Empty source file: ${path}`);
  return { path, sha256: createHash('sha256').update(content).digest('hex') };
}

const inventory = {
  pack,
  version: spec.identity.version,
  orchestrator: artifact(`${skill}/SKILL.md`),
  planningSkill: artifact('plugins/smsai/skills/smsai/SKILL.md'),
  roles: roleIds.map((id) => ({ id, ...artifact(`agents/${id}.md`) })),
  skills: skillIds.map((id) => ({ id, ...artifact(`skills/${id}/SKILL.md`) })),
  stages: runner.stages.map(({ id, role }) => ({ id, role, ...artifact(`${skill}/stages/${id}.md`) })),
  governance: ['pack.spec.json', 'GOVERNANCE.md', 'POLICY-LAYERS.md', 'SECURITY.md'].map(artifact),
  hooks: filesIn('hooks').map((name) => artifact(`hooks/${name}`)),
  runner: filesIn(`${skill}/scripts`).map((name) => artifact(`${skill}/scripts/${name}`)),
};

process.stdout.write(`${JSON.stringify(inventory, null, 2)}\n`);
