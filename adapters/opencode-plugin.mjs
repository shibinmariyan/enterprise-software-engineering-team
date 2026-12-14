// The OpenCode plugin that `smsai setup` points a project at. It evaluates every tool call through the shared
// bridge, so OpenCode runs the same policy.mjs as the other hosts. A call the policy does not pass is refused:
// OpenCode has no way to turn a hook's question into an approval, so a gated call is refused with its reason.
import { createPlugin } from './opencode.mjs';
import { ROLES } from './copilot.mjs';
import { evaluate, loadProjectConfig, screen, withTier } from '../hooks/bridge.mjs';

export const SmsaiPolicy = createPlugin({
  roles: ROLES,
  completionMode: 'tool-events',
  evaluate: async (event) => {
    const config = loadProjectConfig(event.cwd);
    const events = (event.batch ?? [event]).map((e) => withTier({ ...e, hook_event_name: event.hook_event_name }, 'opencode', config));
    if (event.hook_event_name !== 'PreToolUse') return evaluate(events);
    const d = screen(events, 'opencode') || evaluate(events);
    return d.decision === 'pass' ? d : { decision: 'deny', reason: d.decision === 'ask' ? `Approval required, which OpenCode cannot give inside a tool call: ${d.reason}` : d.reason };
  },
});
