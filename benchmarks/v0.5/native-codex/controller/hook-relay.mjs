// Native hook relay only. No project or authority access in this process.
import fs from 'node:fs';
import net from 'node:net';
const event = JSON.parse(fs.readFileSync(0, 'utf8'));
const result = await new Promise(resolve => {
  const socket = net.createConnection('/tmp/controller.sock');
  let raw = '', finished = false;
  const finish = value => { if (!finished) { finished = true; socket.destroy(); resolve(value); } };
  socket.setTimeout(2500, () => finish(null));
  socket.on('error', () => finish(null));
  socket.on('connect', () => socket.write(JSON.stringify({kind:'hook', event})+'\n'));
  socket.on('data', chunk => { raw += chunk; if (raw.length > 65536) return finish(null); if (raw.includes('\n')) { try { finish(JSON.parse(raw.split('\n')[0])); } catch { finish(null); } } });
  socket.on('end', () => finish(null));
});
if (!result || result.allow !== true) {
  process.stdout.write(JSON.stringify(event.hook_event_name === 'PreToolUse'
    ? {hookSpecificOutput:{hookEventName:'PreToolUse', permissionDecision:'deny', permissionDecisionReason:result?.reason || 'Required controller unavailable'}}
    : {decision:'block',reason:result?.reason || 'Required controller unavailable'}));
  process.exitCode = 2;
} else process.stdout.write('{}');
