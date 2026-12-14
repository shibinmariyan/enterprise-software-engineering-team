"""Offline launcher regression checks. No Docker daemon, provider or benchmark runs."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('sandbox.sh')


class Provenance(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='smsai-provenance-test-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.source = self.root / 'project'
        self.source.mkdir()
        for args in [('init', '-q'), ('config', 'user.email', 'fixture@example.invalid'),
                     ('config', 'user.name', 'Fixture')]:
            subprocess.run(['git', '-C', str(self.source), *args], check=True)
        (self.source / 'source.txt').write_text('original\n')
        subprocess.run(['git', '-C', str(self.source), 'add', '.'], check=True)
        subprocess.run(['git', '-C', str(self.source), '-c', 'commit.gpgsign=false',
                        'commit', '-qm', 'fixture'], check=True)
        revision = subprocess.check_output(['git', '-C', str(self.source), 'rev-parse', 'HEAD'], text=True).strip()
        fake = self.root / 'bin'
        fake.mkdir()
        docker = fake / 'docker'
        docker.write_text('''#!/bin/bash
set -eu
case "$1 $2" in
  "info ") exit 0 ;;
  "image inspect")
    if [ "${3:-}" != --format ]; then [ "${FAKE_MISSING:-0}" = 0 ]; exit; fi
    case "$4" in
      *source-commit*) printf '%s\\n' "$FAKE_REVISION" ;;
      *package-sha256*) printf '%s\\n' "$FAKE_PACKAGE_HASH" ;;
      *launcher-sha256*) printf '%s\\n' "$FAKE_ASSETS_HASH" ;;
      *source-dirty*) printf '%s\\n' "$FAKE_DIRTY" ;;
      *) printf '%s\\n' "$FAKE_SOURCE" ;;
    esac ;;
  "build "*) exit 0 ;;
  *) printf 'Unexpected docker call\\n' >&2; exit 99 ;;
esac
''')
        # set -u requires a safe second argument for `docker info`.
        docker.write_text(docker.read_text().replace('"$1 $2"', '"$1 ${2:-}"'))
        docker.chmod(0o755)
        npm = fake / 'npm'
        npm.write_text('''#!/bin/bash
set -eu
while [ "$1" != --pack-destination ]; do shift; done
: > "$2/fixture.tgz"
[ "${FAKE_PACK_FAIL:-0}" = 0 ] || exit 7
''')
        npm.chmod(0o755)
        sha = fake / 'sha256sum'
        sha.write_text('''#!/bin/bash
if [ "${FAKE_HASH_FAIL:-0}" = 1 ] && [[ "$1" = */smsai.tgz ]]; then exit 8; fi
exec /usr/bin/sha256sum "$@"
''')
        sha.chmod(0o755)
        repo = SCRIPT.parents[3]
        assets = ['benchmarks/v0.5/sandbox/Dockerfile', 'benchmarks/v0.5/sandbox/entry.sh', 'benchmarks/v0.5/create-fixture.sh']
        rows = ''.join(hashlib.sha256((repo / p).read_bytes()).hexdigest() + '  ' + p + '\n' for p in assets)
        self.env = {**os.environ, 'PATH': str(fake) + os.pathsep + os.environ['PATH'],
                    'FAKE_PACKAGE_HASH': hashlib.sha256(b'').hexdigest(), 'FAKE_ASSETS_HASH': hashlib.sha256(rows.encode()).hexdigest(),
                    'FAKE_SOURCE': str(self.source), 'FAKE_REVISION': revision, 'FAKE_DIRTY': '0'}

    def launch(self, **changes):
        result = subprocess.run(['bash', str(SCRIPT), 'shell', '--source', str(self.source),
                                 '--hosts', 'codex', '--no-build', '--no-auth', '--latest',
                                 '--target', 'stop-before-container'],
                                env={**self.env, **changes}, text=True, capture_output=True)
        self.assertEqual(result.returncode, 1, result.stderr)
        return result.stderr

    def test_clean_matching_cache_reaches_target_validation(self):
        self.assertIn('--target must be', self.launch())

    def test_other_checkout_denied(self):
        self.assertIn('does not match', self.launch(FAKE_SOURCE='/other/project'))

    def test_other_revision_denied(self):
        self.assertIn('does not match', self.launch(FAKE_REVISION='other'))

    def test_old_unlabelled_cache_denied(self):
        self.assertIn('unknown source state', self.launch(FAKE_DIRTY='<no value>'))

    def test_image_built_from_dirty_source_denied(self):
        self.assertIn('uncommitted or unknown source state', self.launch(FAKE_DIRTY='1'))

    def test_dirty_current_source_denied(self):
        (self.source / 'source.txt').write_text('changed\n')
        self.assertIn('Source has uncommitted changes', self.launch())

    def test_stale_smsai_package_denied(self):
        self.assertIn('SMSAI package/launcher does not match', self.launch(FAKE_PACKAGE_HASH='old'))

    def test_stale_launcher_assets_denied(self):
        self.assertIn('SMSAI package/launcher does not match', self.launch(FAKE_ASSETS_HASH='old'))

    def test_failed_pack_with_leftover_archive_denied(self):
        self.assertIn('Cannot verify current SMSAI package', self.launch(FAKE_PACK_FAIL='1'))

    def test_failed_package_hash_denied(self):
        self.assertIn('Cannot verify current SMSAI package', self.launch(FAKE_HASH_FAIL='1'))

    def test_missing_image_build_captures_dirty_source_without_cache_rejection(self):
        (self.source / 'source.txt').write_text('changed\n')
        self.assertIn('--target must be', self.launch(FAKE_MISSING='1'))


if __name__ == '__main__':
    unittest.main()
