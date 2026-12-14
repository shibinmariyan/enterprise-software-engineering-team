// Scope originates in protected controller assignment, never in native arguments.
import path from 'node:path';

// Bound memory consumption while allowing ordinary source files and handoffs.
export const MAX_CONTENT_BYTES = 1024 * 1024;

// Read authority is separate from mutation authority. Reviewers can inspect an
// exact source revision without receiving permission to change it.
export function assignmentReads(assignment) {
  const files = assignment?.readFiles === undefined ? [] : assignment.readFiles;
  if (!Array.isArray(files)) throw Error('invalid assigned reads');
  const checked = assignmentFiles({files, inboxPath: assignment?.inboxPath});
  if (checked.some(file => file.expectedSha256 === 'absent')) throw Error('invalid assigned reads');
  return checked;
}

export function assignmentFiles(assignment) {
  const files = assignment?.files ?? [{ path: assignment?.path, expectedSha256: assignment?.expectedSha256 }];
  if (!Array.isArray(files) || files.length > 256
    || (assignment?.files !== undefined && (assignment.path !== undefined || assignment.expectedSha256 !== undefined))) throw Error('invalid assigned files');
  const safe = value => typeof value === 'string' && !!value && !value.includes('\\')
    && !path.posix.isAbsolute(value) && path.posix.normalize(value) === value
    && !value.split('/').some(part => ['.', '..', '.git'].includes(part));
  const seen = new Set();
  for (const file of files) {
    if (!file || Object.keys(file).sort().join(',') !== 'expectedSha256,path'
      || !safe(file.path) || file.path.startsWith('.agent-team/')
      || file.path === assignment.inboxPath || seen.has(file.path)
      || (file.expectedSha256 !== 'absent' && !/^[a-f0-9]{64}$/.test(file.expectedSha256))) throw Error('invalid assigned files');
    seen.add(file.path);
  }
  if (!safe(assignment.inboxPath) || seen.has(assignment.inboxPath)) throw Error('invalid assigned inbox');
  return structuredClone(files);
}
