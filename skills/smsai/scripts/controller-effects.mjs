// Trusted-controller file effects. Native identity must be established by the host
// adapter; this module never accepts authority from tool arguments.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { checkControlledApproval } from './controller-bootstrap.mjs';
import { openAttempt } from './controller-attempt.mjs';
import { approvedFileProblem } from './approved-files.mjs';
import { writeFileAtomic } from './storage.mjs';
import { assignmentFiles, assignmentReads, MAX_CONTENT_BYTES } from './controller-scope.mjs';
import {assignedTestJobs,createTestJobs} from './controller-test-jobs.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
export function createEffects({ project, authority, assignment, stateFile, approvalFile, canonical, testRuntime }) {
  project = fs.realpathSync(project);
  assignment = structuredClone(assignment);
  const files = new Map(assignmentFiles(assignment).map(file => [file.path, file.expectedSha256]));
  const readFiles = new Map(assignmentReads(assignment).map(file => [file.path, file.expectedSha256]));
  const testDefinitions = assignedTestJobs(assignment);
  const reads = [], readArguments = new Map();
  const effects = [], used = new Set(), appliedArguments = new Map();
  let binding, blocked = false;
  const guard = openAttempt(authority, assignment);
  const block = reason => { if (!blocked) { blocked = true; guard.block(reason); } };
  const checkState = () => {
    if (blocked) throw Error('controller attempt requires recovery');
    const state = JSON.parse(fs.readFileSync(stateFile));
    const stage = state.stages?.[assignment.stage];
    if (state.id !== assignment.run || state.status !== 'active' || stage?.status !== 'running' || stage.spans?.at(-1)?.id !== assignment.attempt) throw Error('stale attempt');
    checkControlledApproval(state, assignment, approvalFile);
    return state;
  };
  const target = (relative, reading = false) => {
    if (typeof relative !== 'string' || !relative || relative.includes('\\') || path.posix.normalize(relative) !== relative || path.isAbsolute(relative) || relative.split('/').some(part => ['.', '..', '.git'].includes(part))) throw Error('unsafe effect path');
    if (reading ? !readFiles.has(relative) : !files.has(relative) && relative !== assignment.inboxPath) throw Error('outside assigned path');
    if (relative.startsWith('.agent-team/') && relative !== assignment.inboxPath) throw Error('authority path denied');
    const file = path.join(project, relative), parent = path.dirname(file);
    if (fs.realpathSync(parent) !== parent) throw Error('unsafe effect parent');
    return file;
  };
  const currentHash = relative => {
    const file = target(relative), stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw Error('unsafe effect file');
    return hash(fs.readFileSync(file));
  };
  const actor = event => {
    if (!binding || event.session_id !== binding.session || event.agent_id !== binding.agent) throw Error('native identity mismatch');
  };
  // Test only assigned reads and files actually produced by acknowledged native
  // effects. The parent derives these revisions; tool arguments cannot add them.
  const testAssignment=()=>{
    const manifest=new Map(readFiles);
    for(const effect of effects)if(effect.path!==assignment.inboxPath&&effect.nativeCompletion==='acknowledged')manifest.set(effect.path,effect.afterSha256);
    return {...assignment,readFiles:[...manifest].map(([path,expectedSha256])=>({path,expectedSha256}))};
  };
  const tests = createTestJobs({project,assignment,jobs:testDefinitions,guard,checkState,actor,canonical,block,runtime:testRuntime,testAssignment});
  return {
    guard,
    get tests() { return tests.records; },
    test(args,event) { return tests.run(args,event); },
    acknowledgeTest(event) { return tests.acknowledge(event); },
    get effects() { return structuredClone(effects); },
    get reads() { return structuredClone(reads); },
    bind(value) {
      if (!value || typeof value.session !== 'string' || !value.session || typeof value.agent !== 'string' || !value.agent) throw Error('invalid native binding');
      if (binding && (binding.session !== value.session || binding.agent !== value.agent)) throw Error('native binding changed');
      binding = { session: value.session, agent: value.agent };
    },
    read(args, event) {
      actor(event);
      if (used.has(event.tool_use_id)) throw Error('replayed native call');
      if (!guard.ready()) { block('prior native completion missing'); throw Error('prior native completion missing'); }
      if (!args || typeof args !== 'object' || Object.keys(args).sort().join(',') !== 'expectedSha256,path'
        || !readFiles.has(args.path) || args.expectedSha256 !== readFiles.get(args.path)) throw Error('read scope or revision mismatch');
      checkState();
      const file = target(args.path, true);
      // No bytes are read or released before the canonical secret/read policy
      // acknowledges this exact native request. Missing acknowledgement denies.
      if (canonical(event, args, 'PreToolUse', 'Read') !== true) throw Error('canonical policy explicit acknowledgement missing');
      checkState();
      target(args.path, true);
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      let bytes;
      try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_CONTENT_BYTES) throw Error('unsafe or oversized read file');
        bytes = fs.readFileSync(fd);
      } finally { fs.closeSync(fd); }
      if (bytes.length > MAX_CONTENT_BYTES || hash(bytes) !== args.expectedSha256) throw Error('stale or oversized read revision');
      const content = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(bytes);
      used.add(event.tool_use_id);
      const read = {call:event.tool_use_id,agent:event.agent_id,path:args.path,sha256:hash(bytes),bytes:bytes.length};
      guard.claim(event.tool_use_id, {operation:'read', ...read});
      readArguments.set(event.tool_use_id, structuredClone(args));
      reads.push(read);
      return content;
    },
    acknowledgeRead(event) {
      const read = reads.find(row => row.call === event.tool_use_id);
      try {
        actor(event);
        checkState();
        const response = event.tool_response;
        const file = read && target(read.path, true);
        const stat = file && fs.lstatSync(file);
        if (!read || read.nativeCompletion || !isDeepStrictEqual(event.tool_input, readArguments.get(read.call))
          || !stat.isFile() || stat.nlink !== 1 || hash(fs.readFileSync(file)) !== read.sha256
          || response?.isError === true || response?.content?.length !== 1 || response.content[0].type !== 'text'
          || typeof response.content[0].text !== 'string' || hash(response.content[0].text) !== read.sha256) throw Error('native read completion missing, failed or mismatched');
        read.nativeCompletion = 'acknowledged';
        guard.settle(read.call, read);
      } catch (error) { if (read) read.nativeCompletion = 'failed'; block(error.message); throw error; }
    },
    apply(args, event) {
      actor(event);
      if (used.has(event.tool_use_id)) throw Error('replayed native call');
      if (!guard.ready()) { block('prior native completion missing'); throw Error('prior native completion missing'); }
      if (!args || typeof args !== 'object' || Object.keys(args).sort().join(',') !== 'content,expectedSha256,path' || typeof args.content !== 'string' || Buffer.byteLength(args.content) > MAX_CONTENT_BYTES) throw Error('invalid arguments');
      const state = checkState(), file = target(args.path), inbox = args.path === assignment.inboxPath;
      const problem = approvedFileProblem(state, args.path, assignment.role);
      if (problem) throw Error(problem);
      const previous = effects.findLast(effect => effect.path === args.path);
      const expected = previous?.afterSha256 ?? (inbox ? 'absent' : files.get(args.path));
      if (args.expectedSha256 !== expected) throw Error('scope or revision mismatch');
      if (inbox && previous) throw Error('handoff already written');
      const absent = () => { try { fs.lstatSync(file); return false; } catch (error) { if (error.code === 'ENOENT') return true; throw error; } };
      if (expected === 'absent') { if (!absent()) throw Error('assigned file already exists'); }
      else {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.nlink !== 1 || hash(fs.readFileSync(file)) !== expected) throw Error('unsafe or stale source');
      }
      if (canonical(event, args, 'PreToolUse') !== true) throw Error('canonical policy explicit acknowledgement missing');
      // Revalidate after policy execution and before the durable claim/effect.
      checkState();
      target(args.path);
      if (expected === 'absent' ? !absent() : !fs.lstatSync(file).isFile() || fs.lstatSync(file).nlink !== 1 || hash(fs.readFileSync(file)) !== expected) throw Error('revision changed during policy evaluation');
      used.add(event.tool_use_id);
      guard.claim(event.tool_use_id, { agent: event.agent_id, path: args.path, expectedSha256: expected, contentSha256: hash(args.content) });
      appliedArguments.set(event.tool_use_id, structuredClone(args));
      let effect;
      try {
        if (expected === 'absent') {
          const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, inbox ? 0o600 : 0o644);
          try { fs.writeFileSync(fd, args.content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
          const directory = fs.openSync(path.dirname(file), 'r');
          try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
        } else writeFileAtomic(file, args.content);
        effect = { call: event.tool_use_id, agent: event.agent_id, path: args.path, afterSha256: hash(fs.readFileSync(file)), completion: 'pending' };
        effects.push(effect);
        if (canonical(event, args, 'PostToolUse') !== true) throw Error('canonical policy explicit acknowledgement missing');
        effect.completion = 'acknowledged';
      } catch (error) { if (effect) effect.completion = 'failed'; block(error.message); throw error; }
    },
    acknowledge(event) {
      const effect = effects.find(row => row.call === event.tool_use_id);
      try {
        actor(event);
        checkState();
        const response = event.tool_response;
        if (!effect || effect.nativeCompletion || effect.completion !== 'acknowledged' || !isDeepStrictEqual(event.tool_input, appliedArguments.get(effect.call)) || currentHash(effect.path) !== effect.afterSha256 || response?.isError === true || response?.content?.length !== 1 || response.content[0].type !== 'text' || response.content[0].text !== 'replacement-applied') throw Error('native completion missing, failed or mismatched');
        effect.nativeCompletion = 'acknowledged';
        guard.settle(effect.call, effect);
      } catch (error) { if (effect) effect.nativeCompletion = 'failed'; block(error.message); throw error; }
    },
    ready() {
      try {
        checkState();
        const latest = new Map(effects.map(effect => [effect.path, effect]));
        return guard.ready() && tests.ready() && effects.length > 0 && effects.every(effect => effect.nativeCompletion === 'acknowledged')
          && [...latest.values()].every(effect => currentHash(effect.path) === effect.afterSha256);
      } catch (error) { block(error.message); throw error; }
    },
    block,
  };
}
