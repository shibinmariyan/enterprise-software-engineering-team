// Shared runner/controller interpretation of the user-approved plan file list.
import { outsideList } from './tickets.mjs';

function glob(pattern) {
  let expression = '';
  for (let i = 0; i < pattern.length; i++) {
    const character = pattern[i];
    if (character === '*' && pattern[i + 1] === '*') {
      i++;
      if (pattern[i + 1] === '/') { expression += '(?:.*/)?'; i++; }
      else expression += '.*';
    } else if (character === '*') expression += '[^/]*';
    else if (character === '?') expression += '[^/]';
    else expression += character.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${expression}$`);
}

export function approvedFileProblem(state, file, role) {
  const list = state.approvedFiles;
  if (!list || outsideList(file)) return null;
  if ((list.allowed || []).includes(file)) return null;
  const matches = list.files.filter(entry => glob(entry.glob).test(file));
  if (!matches.length) return `is not in the plan ${list.from}, the file list the user approved`;
  const writable = matches.filter(entry => entry.mark !== 'read-only');
  if (!writable.length) return `is marked read-only in the plan ${list.from}`;
  if (role && !writable.some(entry => !(entry.roles || []).length || entry.roles.includes(role))) {
    return `is given to ${[...new Set(writable.flatMap(entry => entry.roles))].join(', ')} in the plan ${list.from}, not to ${role}`;
  }
  return null;
}
