// Parses an apply_patch envelope into one canonical file event per touched path.
// The patch text is data: it is never executed. Anything outside the documented grammar throws.
const valid = (value) => typeof value === 'string' && value.length > 0 && !/[\x00-\x1f\x7f]/.test(value);

/** Returns [{ tool_name, tool_input }] with Write for added files and Edit for updated, moved or deleted ones. */
export function patchEvents(command, host = 'adapter') {
  const reject = (message) => { throw new Error(`${host}: ${message}`); };
  if (typeof command !== 'string' || command.includes('\0') || command.includes('\r')) reject('invalid patch');
  const lines = command.replace(/\n$/, '').split('\n');
  if (lines.shift() !== '*** Begin Patch' || lines.pop() !== '*** End Patch') reject('unsupported patch envelope');
  const files = [];
  let current = null;
  for (const line of lines) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      if (!valid(header[2])) reject('invalid patch path');
      current = { operation: header[1], file: header[2], body: [] };
      files.push(current);
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move) {
      if (!current || current.operation !== 'Update' || current.moveTo || current.body.length || !valid(move[1])) reject('invalid move');
      current.moveTo = move[1];
      continue;
    }
    if (!current) reject('patch content before a file header');
    if (line.startsWith('*** ') && line !== '*** End of File') reject('unsupported patch directive');
    current.body.push(line);
  }
  if (!files.length) reject('empty patch');
  const out = [];
  for (const f of files) {
    if (f.operation === 'Add') {
      if (f.body.some((line) => !line.startsWith('+'))) reject('invalid Add patch');
      out.push({ tool_name: 'Write', tool_input: { file_path: f.file, content: f.body.length ? `${f.body.map((line) => line.slice(1)).join('\n')}\n` : '' } });
    } else if (f.operation === 'Delete') {
      if (f.body.length) reject('invalid Delete patch');
      out.push({ tool_name: 'Edit', tool_input: { file_path: f.file, old_string: '', new_string: '', delete: true } });
    } else {
      if ((!f.body.length && !f.moveTo) || f.body.some((line) => !(line.startsWith('@@') || /^[ +\-]/.test(line) || line === '*** End of File' || line === ''))) reject('invalid Update patch');
      out.push({ tool_name: 'Edit', tool_input: { file_path: f.file, patch: command } });
      if (f.moveTo) out.push({ tool_name: 'Write', tool_input: { file_path: f.moveTo, content: '' } });
    }
  }
  return out;
}
