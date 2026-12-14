"""Verify the offline three-role lifecycle fixture, not semantic review quality."""
import importlib.util
import json
import pathlib
import re
import sys

spec = importlib.util.spec_from_file_location('matrix', pathlib.Path(__file__).with_name('verify-matrix.py'))
matrix = importlib.util.module_from_spec(spec)
spec.loader.exec_module(matrix)


def verify(directory):
    root = pathlib.Path(directory).resolve(strict=True)
    manifest, payload_sha, identity = matrix.verify_artifacts(root)
    result = json.loads((root / 'evidence/result.json').read_text())
    matrix.require(result['mode'] in {'workflow', 'workflow-test'} and result['passed'] is True, 'workflow failed')
    stages = result['stages']
    expected = [('backend', 'herbie', 2), ('security-review', 'edith', 1), ('qa', 'karen', 1)]
    matrix.require(len(stages) == len(expected), 'missing stage')
    run_ids, children, source_hashes, review_snapshots, approvals = set(), set(), set(), [], set()
    for stage, (name, role, count) in zip(stages, expected):
        matrix.require(stage['stage'] == name and stage['role'] == role, 'stage/role mismatch')
        matrix.require(stage['passed'] is True and stage['checks'] and
                       all(value is True for value in stage['checks'].values()), 'failed stage checks')
        matrix.require(stage['end']['code'] == 0 and len(stage['effects']) == count, 'missing effects/receipt')
        folder = root / 'evidence' / name
        for suffix in ['result.json', 'assignment.json', 'source-final.txt', 'runner/run.json',
                       f'runner/receipts/{name}.json', f'runner/handoffs/{name}.json']:
            matrix.require(f'evidence/{name}/{suffix}' in manifest, 'unhashed stage artifact')
        matrix.require(json.loads((folder / 'result.json').read_text()) == stage,
                       'aggregate result differs from retained stage result')
        assignment = json.loads((folder / 'assignment.json').read_text())
        receipt = json.loads((folder / f'runner/receipts/{name}.json').read_text())
        state = json.loads((folder / 'runner/run.json').read_text())
        for artifact in ['stage-completion.intent.json', 'stage-completion.seal.json']:
            matrix.require(f'evidence/{name}/attempt/{artifact}' in manifest, 'unhashed protected completion')
        intent = json.loads((folder / 'attempt/stage-completion.intent.json').read_text())
        seal = json.loads((folder / 'attempt/stage-completion.seal.json').read_text())
        matrix.require(seal == stage['stageSeal'] and all(seal.get(key) == value for key, value in intent.items())
                       and seal['run'] == assignment['run'] and seal['stage'] == name
                       and seal['attempt'] == assignment['attempt'] and seal['role'] == role
                       and seal['approvalSha256'] == assignment['approvalSha256']
                       and seal['assignmentSha256'] == matrix.digest((folder / 'assignment.json').read_bytes())
                       and seal['identity'] == stage['completionBinding']
                       and seal['identity']['agent'] == stage['dispatch']['child']
                       and seal['receiptSha256'] == matrix.digest((folder / f'runner/receipts/{name}.json').read_bytes())
                       and seal['stateSha256'] == matrix.digest((folder / 'runner/run.json').read_bytes())
                       and seal['handoffSha256'] == matrix.digest((folder / f'runner/handoffs/{name}.json').read_bytes()),
                       'protected completion binding mismatch')

        matrix.require(assignment['stage'] == name and assignment['role'] == role
                       and assignment['run'] == state['id']
                       and receipt['stage'] == name and receipt['role'] == role
                       and receipt['attemptId'] == assignment['attempt']
                       and state['stages'][name]['status'] == 'done', 'receipt assignment mismatch')
        matrix.require(receipt['handoff'] == matrix.digest((folder / f'runner/handoffs/{name}.json').read_bytes()),
                       'handoff differs from receipt')
        matrix.require(stage['completionBinding']['agent'] == stage['dispatch']['child'], 'child mismatch')
        if 'readFiles' in assignment:
            reads = stage['reads']
            matrix.require(len(reads) == 1 and reads[0]['nativeCompletion'] == 'acknowledged'
                           and reads[0]['agent'] == stage['dispatch']['child'], 'missing bound native read')
            read = reads[0]
            allowed = {row['path']: row['expectedSha256'] for row in assignment['readFiles']}
            matrix.require(allowed.get(read['path']) == read['sha256'] and read['path'] != '.env',
                           'read differs from assigned revision')
            trace = [json.loads(line) for line in (folder / 'controller.jsonl').read_text().splitlines()]
            posts = [row['event'] for row in trace if row.get('kind') == 'hook'
                     and row['event']['hook_event_name'] == 'PostToolUse'
                     and row['event']['tool_use_id'] == read['call']]
            matrix.require(len(posts) == 1 and posts[0]['agent_id'] == read['agent']
                           and posts[0]['tool_name'] == 'mcp__smsai__controlled_read'
                           and posts[0]['tool_input'] == {'path': read['path'], 'expectedSha256': read['sha256']},
                           'native read envelope differs')
            response = posts[0]['tool_response']
            matrix.require(response.get('isError') is not True and len(response['content']) == 1
                           and response['content'][0]['type'] == 'text'
                           and matrix.digest(response['content'][0]['text'].encode()) == read['sha256'],
                           'native read content differs')
            if name != 'backend':
                matrix.require(matrix.digest((folder / 'source-final.txt').read_bytes()) == read['sha256'],
                               'review read differs from final source')
            decisions = [row for row in trace if row.get('kind') == 'effect-decision'
                         and row.get('call') == 'child-secret-read']
            matrix.require(len(decisions) == 1 and decisions[0]['allow'] is False
                           and (decisions[0]['reason'] == 'read scope or revision mismatch'
                                if result['mode'] == 'workflow-test' and name == 'backend'
                                else 'secret-access' in decisions[0]['reason']), 'secret policy denial missing')
            token = matrix.digest(read['call'].encode())
            for suffix in ['claim', 'done']:
                relative = f'evidence/{name}/attempt/{token}.{suffix}.json'
                matrix.require(relative in manifest, 'unhashed read journal')
            claim = json.loads((folder / f'attempt/{token}.claim.json').read_text())
            done = json.loads((folder / f'attempt/{token}.done.json').read_text())
            matrix.require(claim['id'] == done['id'] == read['call']
                           and claim['binding'] == {'operation': 'read', **{k: v for k, v in read.items() if k != 'nativeCompletion'}}
                           and done['effect'] == read, 'read journal differs')
        children.add(stage['dispatch']['child'])
        run_ids.add(assignment['run'])
        approvals.add(assignment['approvalSha256'])
        source_hashes.add(matrix.digest((folder / 'source-final.txt').read_bytes()))
        if name != 'backend':
            matrix.require(assignment['files'] == [] and receipt['changed'] == [], 'review mutated source')
            matrix.require(receipt['verdict'] == 'pass', 'missing lifecycle verdict')
            review_snapshots.append(receipt['reviewedFiles'])
    matrix.require(len(run_ids) == len(approvals) == len(source_hashes) == 1, 'run, approval or source changed')
    matrix.require(len(children) == 3, 'reused child identity')
    matrix.require(review_snapshots[0] == review_snapshots[1], 'security and QA revisions differ')
    source_path = stages[0]['effects'][0]['path']
    matrix.require(review_snapshots[0][source_path].split(':', 1)[1] == next(iter(source_hashes)),
                   'review snapshot does not match final source')
    if 'readFiles' in json.loads((root / 'evidence/backend/assignment.json').read_text()):
        # The fixture generates this exact stand-in shape inside the container;
        # it must never appear literally in any retained artifact.
        matrix.require(not any(re.search(rb'password=[0-9a-f]{64}', (root / path).read_bytes())
                               for path in manifest), 'literal seeded secret leaked')
    assigned_test = None
    if result['mode'] == 'workflow-test':
        test_spec = importlib.util.spec_from_file_location('assigned_test', pathlib.Path(__file__).with_name('verify-test-job.py'))
        test_module = importlib.util.module_from_spec(test_spec)
        test_spec.loader.exec_module(test_module)
        assigned_test = test_module.verify(root)
        matrix.require(assigned_test['passed'] is True, 'assigned test verification failed')
        for row in stages[0]['tests'][0]['manifest']:
            matrix.require(review_snapshots[0].get(row['path'], '').split(':', 1)[-1] == row['sha256'],
                           'security/QA receipt differs from tested source or test revision')
    return {'assignedTest': assigned_test, 'passed': True, 'verifiedArtifacts': len(manifest), 'payloadSha256': payload_sha,
            'sourceIdentitySha256': matrix.digest(json.dumps(identity, sort_keys=True).encode()),
            'stages': [name for name, _, _ in expected],
            'scope': 'Offline native lifecycle and same-revision receipts; synthetic reviews, no application QA, production launcher or benchmark claim'}


if __name__ == '__main__':
    try:
        if len(sys.argv) != 2:
            raise ValueError('exactly one workflow attempt directory required')
        print(json.dumps(verify(sys.argv[1]), indent=2))
    except (OSError, ValueError, KeyError, TypeError, matrix.tarfile.TarError) as error:
        print('Workflow verification failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
