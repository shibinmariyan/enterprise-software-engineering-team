"""Verify retained offline native assigned-test evidence; never executes a model."""
import json
import pathlib
import sys

from importlib.util import module_from_spec, spec_from_file_location

HERE = pathlib.Path(__file__).resolve().parent
spec = spec_from_file_location('matrix', HERE / 'verify-matrix.py')
matrix = module_from_spec(spec)
spec.loader.exec_module(matrix)
require = matrix.require


def verify(directory):
    root = pathlib.Path(directory).resolve(strict=True)
    manifest, payload_sha, identity = matrix.verify_artifacts(root)
    product = HERE.parents[3]
    for name, expected in identity['payload'].items():
        if name in {'probe-runner.mjs', 'attempt-guard.mjs', 'scoped-gateway.mjs',
                    'hook-relay.mjs', 'test-host-relay.mjs', 'host-test-broker.mjs'}:
            source = HERE / name
        elif name == 'model-metadata.json':
            source = HERE.parent / name
        elif name == 'offline-container-preflight.sh':
            source = HERE.parents[1] / name
        else:
            source = product / name
        require(source.is_file() and matrix.digest(source.read_bytes()) == expected,
                'executed/current source mismatch: ' + name)
    require(matrix.digest((HERE / 'run.sh').read_bytes()) == identity['wrapper'],
            'executed/current wrapper mismatch')
    result = json.loads((root / 'evidence/result.json').read_text())
    workflow = result['mode'] == 'workflow-test'
    if workflow:
        require(result['passed'] is True and len(result['stages']) == 3, 'workflow incomplete')
        result = result['stages'][0]
    folder = root / 'evidence' / 'backend' if workflow else root / 'evidence'
    missing_post = result['mode'] == 'test-job-no-post'
    require(result['mode'] in {'test-job', 'test-job-no-post', 'workflow-test'} and result['passed'] is True
            and all(v is True for v in result['checks'].values()), 'native checks failed')
    require(result['end']['code'] == (None if missing_post else 0) and len(result['tests']) == 1,
            'missing native test/stage acceptance')
    test = result['tests'][0]
    host = json.loads((root / 'host-tests/result.json').read_text())
    require(host['passed'] is True and host['responseDelivered'] is True
            and host['error'] is None and host['result'] == test['result'],
            'host/native test result mismatch')
    require(test.get('nativeCompletion') == (None if missing_post else 'acknowledged')
            and test['result']['passed'] is True
            and test['result']['cleanupVerified'] is True
            and test['result']['assignmentCurrent'] is True
            and test['result']['output'] == 'NATIVE_ASSIGNED_TEST_PASS\n',
            'unacknowledged, failed or unclean test')
    serialized = json.dumps(test['result'], separators=(',', ':'), ensure_ascii=False)
    require(matrix.digest(serialized.encode()) == test['resultSha256']
            == host['resultSha256'], 'result digest mismatch')
    require(test['manifest'] == test['result']['manifest'], 'snapshot mismatch')
    claim = matrix.digest(test['call'].encode())
    settled = list((folder / 'attempt').rglob(claim + '.done.json'))
    receipt_path = folder / 'runner/receipts/backend.json'
    if missing_post:
        require(not receipt_path.exists() and not settled, 'missing completion accepted')
        require(len(list((folder / 'attempt').rglob(claim + '.claim.json'))) == 1,
                'unfinished test claim not retained')
        require(len(result['effects']) == 1, 'handoff accepted after missing completion')
    else:
        receipt = json.loads(receipt_path.read_text())
        require(receipt['attemptId'] == 'backend:1' and receipt['role'] == 'herbie',
                'receipt assignment mismatch')
        for row in test['manifest']:
            require(receipt['reviewedFiles'][row['path']].split(':', 1)[1] == row['sha256'],
                    'receipt source/test revision mismatch')
        require(len(settled) == 1, 'test completion journal missing/ambiguous')
        done = json.loads(settled[0].read_text())
        require(done == {'version': 1, 'id': test['call'], 'effect': {
            'operation': 'test', 'agent': test['agent'], 'job': test['job'],
            'manifest': test['manifest'], 'resultSha256': test['resultSha256'],
            'passed': True}}, 'test completion journal mismatch')
    cleanups = list((root / 'host-tests').glob('test-container-*/cleanup.json'))
    require(len(cleanups) == 1, 'container cleanup journal missing/ambiguous')
    cleanup = json.loads(cleanups[0].read_text())
    require(cleanup['cleanupVerified'] is True
            and cleanup['id'] == test['result']['containerId'], 'cleanup identity mismatch')
    return {'scope': 'offline native Codex assigned test and backend receipt only; '
                     'synthetic task/provider, no production launcher or benchmark claim',
            'passed': True, 'mode': result['mode'], 'stageAccepted': not missing_post, 'directory': str(root), 'verifiedArtifacts': len(manifest),
            'currentSourceFilesVerified': len(identity['payload']),
            'payloadSha256': payload_sha, 'resultSha256': test['resultSha256'],
            'nativeChild': test['agent'], 'cleanupVerified': True,
            'sourceIdentitySha256': matrix.digest(json.dumps(identity, sort_keys=True).encode())}


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2, 'one retained attempt directory required')
        print(json.dumps(verify(sys.argv[1]), indent=2))
    except (OSError, ValueError, KeyError, TypeError) as error:
        print('Native test verification failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
