"""Verify retained correctness runs; emits JSON, never runs a provider."""
import hashlib
import json
import pathlib
import sys
import tarfile

CASES = {
    'bound': 2, 'multi-file': 4, 'unbound': 0, 'wrong-child': 0, 'stale-attempt': 0,
    'policy-noop': 0, 'post-noop': 1, 'missing-wait': 2, 'loss': 0,
    'replay': 2, 'missing-native-post': 1, 'failed-native-post': 1,
    'native-timeout': 0,
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def rows_by_path(rows):
    result = {}
    for row in rows:
        name = row['path']
        p = pathlib.PurePosixPath(name)
        require(not p.is_absolute() and '..' not in p.parts and str(p) == name,
                'unsafe manifest path: ' + name)
        require(name not in result, 'duplicate manifest path: ' + name)
        result[name] = row['sha256']
    return result


def verify_artifacts(root):
    manifest = rows_by_path(json.loads((root / 'manifest.json').read_text())['files'])
    for name, expected in manifest.items():
        file = root / name
        require(file.resolve(strict=True).is_relative_to(root), 'artifact escapes attempt')
        require(not file.is_symlink() and file.is_file(), 'unsafe artifact: ' + name)
        require(digest(file.read_bytes()) == expected, 'artifact hash mismatch: ' + name)
    for name in ['payload-source-manifest.json', 'payload.tar', 'payload.sha256',
                 'sources/run.sh', 'evidence/result.json', 'evidence.tar']:
        require(name in manifest, 'required artifact missing: ' + name)
    payload = rows_by_path(json.loads((root / 'payload-source-manifest.json').read_text())['files'])
    with tarfile.open(root / 'payload.tar') as archive:
        actual = {}
        for member in archive:
            if member.isdir():
                continue
            require(member.isfile(), 'non-regular payload entry')
            name = member.name.removeprefix('./')
            require(name not in actual, 'duplicate payload entry')
            actual[name] = digest(archive.extractfile(member).read())
    require(actual == payload, 'executed payload differs from source manifest')
    payload_sha = digest((root / 'payload.tar').read_bytes())
    require((root / 'payload.sha256').read_text().split()[0] == payload_sha,
            'payload archive checksum mismatch')
    identity = {'payload': payload, 'wrapper': manifest['sources/run.sh']}
    return manifest, payload_sha, identity


def verify(directories):
    require(len(directories) == len(CASES), f'exactly {len(CASES)} attempt directories required')
    source = None
    results = {}
    for directory in directories:
        root = pathlib.Path(directory).resolve(strict=True)
        manifest, payload_sha, identity = verify_artifacts(root)
        if source is None:
            source = identity
        require(source == identity, 'matrix contains different executed sources')
        result = json.loads((root / 'evidence/result.json').read_text())
        mode = result['mode']
        require(mode in CASES and mode not in results, 'unknown or duplicate case')
        require(result['passed'] is True and result['checks'] and
                all(value is True for value in result['checks'].values()), 'failed checks: ' + mode)
        require(len(result['effects']) == CASES[mode], 'unexpected effects: ' + mode)
        require(result['end']['code'] == (0 if mode in ['bound', 'multi-file'] else None),
                'unexpected runner completion: ' + mode)
        results[mode] = {'directory': str(root), 'verifiedArtifacts': len(manifest),
                         'resultSha256': manifest['evidence/result.json'],
                         'payloadSha256': payload_sha, 'effects': len(result['effects']),
                         'checks': result['checks'], 'passed': True}
    require(set(results) == set(CASES), 'incomplete matrix')
    return {'passed': True, 'caseCount': len(results),
            'sourceIdentitySha256': digest(json.dumps(source, sort_keys=True).encode()),
            'scope': 'offline native Codex backend correctness; no production or full-delivery claim',
            'cases': results}


if __name__ == '__main__':
    try:
        print(json.dumps(verify(sys.argv[1:]), indent=2))
    except (OSError, ValueError, KeyError, TypeError, tarfile.TarError) as error:
        print('Matrix verification failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
