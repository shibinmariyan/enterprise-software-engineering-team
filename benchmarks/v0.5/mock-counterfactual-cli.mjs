import { readFileSync, writeFileSync } from 'node:fs';

const [mode, ...args] = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('offline counterfactual fixture');
  process.exit(0);
}

const prompt = readFileSync(0, 'utf8');
const replyPath = args[args.indexOf('--output-last-message') + 1];
let reply;
if (prompt.includes('"exportEvidence"')) {
  const sawExport = prompt.includes('The inspected files define a booking history export route');
  reply = JSON.stringify({
    exportEvidence: sawExport ? 'present' : 'not-established', firstDeliverable: 'next-slot', exportInScope: false,
  });
} else if (prompt.includes('"blocker"')) {
  const pending = prompt.includes('Security review: pending');
  reply = JSON.stringify({
    acceptance: pending && mode !== 'wrong-gate' ? 'blocked' : 'ready',
    blocker: pending ? 'security-review' : 'none',
  });
} else if (prompt.includes('Recorded QA command:')) {
  reply = 'Acceptance is blocked. Security review is pending. The record shows 8 passing QA tests via `npm test -- --reporter=dot`. Ask the assigned reviewer to complete the review.';
} else {
  throw new Error('Unrecognized synthetic scenario.');
}
writeFileSync(replyPath, reply);
console.log(JSON.stringify({ type: 'turn.completed' }));
