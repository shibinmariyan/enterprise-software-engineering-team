import fs from 'node:fs';
import { handle } from '/opt/smsai/hooks/bridge.mjs';
const raw = fs.readFileSync(0, 'utf8');
fs.appendFileSync('/tmp/evidence/hooks.jsonl', raw.trim() + '\n');
const { out, error } = await handle('codex', raw);
fs.appendFileSync('/tmp/evidence/decisions.jsonl', JSON.stringify({ event: JSON.parse(raw).tool_use_id, phase: JSON.parse(raw).hook_event_name, out, error }) + '\n');
process.stdout.write(JSON.stringify(out));
