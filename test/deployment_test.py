"""Repository-only deployment checks: temporary Git/processes and loopback HTTP."""
import fcntl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('ops', SOURCE / 'scripts/show-manager-ops.py')
ops = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ops)
SHA = 'a' * 40


class DeploymentTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='show-deploy-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.repo = patch.object(ops, 'REPO', self.root)
        self.repo.start()
        self.addCleanup(self.repo.stop)
        ops.CANCELLED = False
        ops.LOCK_FD = None
        ops.PHASE = 'preflight'
        (self.root / 'mise.toml').write_text('[tools]\nnode = "24.22.2"\n')
        (self.root / 'deploy/systemd').mkdir(parents=True)
        (self.root / 'deploy/systemd/show-manager.service').write_text('unit\n')

    def fake_run(self, fail=None, dirty=False):
        calls = []
        def run(*args, capture=False):
            calls.append(args)
            if fail and fail(args):
                raise subprocess.CalledProcessError(1, args)
            if args[:3] == ('git', 'rev-parse', '--show-toplevel'):
                return str(self.root)
            if args[:3] == ('git', 'branch', '--show-current'):
                return 'main'
            if args[:2] == ('git', 'status'):
                return '?? unexpected' if dirty else ''
            if args[:3] == ('git', 'rev-parse', '--verify') or args == ('git', 'rev-parse', 'HEAD'):
                return SHA
            if args[:2] == ('git', 'show'):
                return (self.root / args[2].split(':', 1)[1]).read_text().strip()
            if 'MainPID' in args:
                return '0'
            return '' if capture else None
        return calls, run

    def test_deployment_stops_before_checkout_dependencies_and_build_and_starts_once(self):
        calls, run = self.fake_run()
        with patch.object(ops, 'run', side_effect=run), patch.object(ops, 'verify_ready') as health:
            ops.deploy(SHA)
        stop = calls.index(('sudo', '-n', 'systemctl', 'stop', ops.UNIT))
        update = calls.index(('git', 'merge', '--ff-only', SHA))
        ci = calls.index((str(ops.TOOLS / 'with-node.sh'), 'npm', 'ci', '--include=dev'))
        build = calls.index((str(ops.TOOLS / 'with-node.sh'), 'npm', 'run', 'build'))
        start = calls.index(('sudo', '-n', 'systemctl', 'start', ops.UNIT))
        self.assertLess(stop, update)
        self.assertLess(update, ci)
        self.assertLess(ci, build)
        self.assertLess(build, start)
        self.assertEqual(sum('start' in command for command in calls), 1)
        self.assertFalse(any('restart' in command or 'enable' in command for command in calls))
        health.assert_called_once()

    def test_dirty_or_divergent_checkout_never_stops_service(self):
        for dirty in (True, False):
            calls, run = self.fake_run(dirty=dirty, fail=None if dirty else lambda a: a[:2] == ('git', 'merge-base'))
            with patch.object(ops, 'run', side_effect=run), self.assertRaises((RuntimeError, subprocess.CalledProcessError)):
                ops.deploy(SHA)
            self.assertFalse(any('sudo' in command for command in calls))

    def test_failure_never_builds_live_or_automatically_restarts_or_rolls_back(self):
        for operation in ('stop', 'merge', 'ci', 'build', 'start'):
            calls, run = self.fake_run(fail=lambda a: operation in a)
            with patch.object(ops, 'run', side_effect=run), patch.object(ops, 'verify_ready') as health:
                with self.assertRaises(subprocess.CalledProcessError):
                    ops.deploy(SHA)
            self.assertEqual(calls[-1].count(operation), 1)
            health.assert_not_called()
            self.assertFalse(any('reset' in c or 'restart' in c for c in calls))

    def test_real_git_fast_forwards_exact_local_commit_without_fetch_or_reset(self):
        def git(*args):
            return subprocess.check_output(['git', *args], cwd=self.root, text=True).strip()
        git('init', '-b', 'main')
        git('add', 'mise.toml', 'deploy/systemd/show-manager.service')
        git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'baseline')
        git('switch', '-c', 'approved')
        (self.root / 'package-lock.json').write_text('{}')
        git('add', 'package-lock.json')
        git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'approved')
        revision = git('rev-parse', 'HEAD')
        git('switch', 'main')
        real_run = ops.run
        calls = []
        def run(*args, capture=False):
            if args[0] == 'git':
                return real_run(*args, capture=capture)
            calls.append(args)
            return '0' if 'MainPID' in args else ''
        with patch.object(ops, 'run', side_effect=run), patch.object(ops, 'verify_ready'):
            ops.deploy(revision)
        self.assertEqual(git('rev-parse', 'HEAD'), revision)
        self.assertEqual(git('status', '--porcelain'), '')
        self.assertEqual(calls[0], ('sudo', '-n', 'systemctl', 'stop', ops.UNIT))

    def test_installer_does_not_install_dependencies_build_or_start(self):
        installer = (SOURCE / 'scripts/install-systemd-dev.sh').read_text()
        for forbidden in ('npm ci', 'npm run build', 'enable --now', 'systemctl restart', 'systemctl start'):
            self.assertNotIn(forbidden, installer)
        self.assertIn('flock -n 9', installer)
        self.assertIn('/usr/local/lib/show-manager', installer)

    def test_installer_cancellation_finishes_current_command_but_prevents_privileged_writes(self):
        installer = (SOURCE / 'scripts/install-systemd-dev.sh').read_text()
        # Only fixed host paths are relocated; run the actual cancellation/lock logic.
        installer = installer.replace('/home/devops/workspace/projects/show-manager', str(self.root))
        installer = installer.replace('/home/devops/.local/state/show-manager', str(self.root / 'lock'))
        installer = installer.replace('/home/devops/config/dev/show-manager.env', str(self.root / 'config'))
        installer = installer.replace('/usr/local/lib/show-manager', str(self.root / 'tools'))
        script = self.root / 'installer.sh'
        script.write_text(installer)
        (self.root / 'config').touch()
        (self.root / 'scripts').mkdir()
        (self.root / 'scripts/with-node.sh').write_text('#!/bin/bash\nexit 0\n')
        (self.root / 'scripts/with-node.sh').chmod(0o755)
        bin_dir = self.root / 'bin'
        bin_dir.mkdir()
        commands = {
            'id': 'echo devops',
            'git': 'exit 0',
            'python3': 'touch validation-started; while [ ! -f validation-release ]; do sleep 0.01; done; touch validation-finished',
            'sudo': 'echo unexpected-privileged-write >> privileged-writes',
            'systemd-analyze': 'exit 0',
        }
        for name, body in commands.items():
            file = bin_dir / name
            file.write_text('#!/bin/bash\nset -eu\n' + body + '\n')
            file.chmod(0o755)
        process = subprocess.Popen(['/bin/bash', str(script)], cwd=self.root,
                                   env={**os.environ, 'PATH': f'{bin_dir}:/usr/bin:/bin'},
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        try:
            deadline = time.monotonic() + 3
            while not (self.root / 'validation-started').exists():
                self.assertLess(time.monotonic(), deadline)
                self.assertIsNone(process.poll())
                time.sleep(0.01)
            process.send_signal(signal.SIGTERM)
            with (self.root / 'lock/maintenance.lock').open('a') as lock:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self.assertFalse((self.root / 'validation-finished').exists())
                (self.root / 'validation-release').touch()
                output, errors = process.communicate(timeout=3)
                self.assertEqual(process.returncode, 130, (output, errors))
                self.assertIn(b'Cancellation requested during validation', errors)
                self.assertTrue((self.root / 'validation-finished').exists())
                self.assertFalse((self.root / 'privileged-writes').exists())
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        finally:
            (self.root / 'validation-release').touch()
            if process.poll() is None:
                process.terminate()
            try:
                process.communicate(timeout=3)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.communicate(timeout=3)
                raise

    def test_real_ss_identifies_only_the_intended_process(self):
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen()
            port = listener.getsockname()[1]
            ops.check_listener(str(os.getpid()), port)
            with self.assertRaisesRegex(RuntimeError, 'not owned'):
                ops.check_listener('99999999', port)

    def test_real_ss_allows_separate_proxy_on_same_port_and_checks_backend_stop(self):
        with socket.socket() as backend, socket.socket() as proxy:
            backend.bind(('127.0.0.1', 0))
            backend.listen()
            port = backend.getsockname()[1]
            proxy.bind(('127.0.0.2', port))
            proxy.listen()
            ops.check_listener(str(os.getpid()), port)
            self.assertEqual(len(ops.backend_listeners(port)), 1)
            backend.close()
            self.assertEqual(ops.backend_listeners(port), [])
            with self.assertRaisesRegex(RuntimeError, 'not owned'):
                ops.check_listener(str(os.getpid()), port)

    def test_wildcard_backend_listener_never_passes_health_or_stopped_check(self):
        with socket.socket() as listener:
            listener.bind(('0.0.0.0', 0))
            listener.listen()
            port = listener.getsockname()[1]
            self.assertEqual(len(ops.backend_listeners(port)), 1)
            with self.assertRaisesRegex(RuntimeError, 'not owned'):
                ops.check_listener(str(os.getpid()), port)

    def test_real_curl_rejects_truncated_http_200_even_with_expected_output(self):
        class Truncated(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_GET(self):
                self.send_response(302 if self.path == '/redirect' else 200)
                self.send_header('Content-Length', '100' if self.path == '/truncated' else '2')
                if self.path == '/redirect':
                    self.send_header('Location', '/valid')
                self.end_headers()
                self.wfile.write(b'ok')
        server = ThreadingHTTPServer(('127.0.0.1', 0), Truncated)
        thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.01})
        thread.start()
        try:
            with self.assertRaises(subprocess.CalledProcessError) as failure:
                ops.run('curl', '--disable', '--noproxy', '*', '--connect-timeout', '1', '--max-time', '2',
                        '--silent', '--show-error', '--fail', f'http://127.0.0.1:{server.server_port}/truncated', capture=True)
            self.assertEqual(failure.exception.stdout, 'ok')
            self.assertEqual(failure.exception.returncode, 18)
            real_run = ops.run
            def local_run(*args, capture=False):
                local = tuple(a.replace('127.0.0.1:4791', f'127.0.0.1:{server.server_port}') for a in args)
                return real_run(*local, capture=capture)
            # Curl defaults must not enable redirects/retries behind readiness's back.
            (self.root / '.curlrc').write_text('location\nretry = 2\nretry-delay = 1\n')
            with patch.object(ops, 'run', side_effect=local_run), patch.dict(os.environ, {'CURL_HOME': str(self.root)}):
                self.assertEqual(ops.fetch('/valid'), 'ok')
                with self.assertRaisesRegex(RuntimeError, 'HTTP status'):
                    ops.fetch('/redirect')
                with self.assertRaises(subprocess.CalledProcessError):
                    ops.fetch('/truncated')
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_signal_does_not_unlock_while_foreground_mutation_or_systemd_job_remains(self):
        fixture = self.root / 'supervisor.py'
        fixture.write_text(f'''
import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location('ops', {str(SOURCE / 'scripts/show-manager-ops.py')!r})
ops = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ops)
ops.REPO = pathlib.Path({str(self.root)!r})
ops.LOCK = ops.REPO / 'maintenance.lock'
ops.preflight = lambda: None
def deploy(revision):
    ops.PHASE = 'build'
    ops.run('/bin/bash', '-c', 'touch started; while [ ! -f release-command ]; do sleep 0.01; done; touch completed')
ops.deploy = deploy
sys.argv = ['ops', 'deploy', {'a' * 40!r}]
try:
    ops.main()
except RuntimeError:
    sys.exit(1)
''')
        # Synthetic systemctl job outlives the command, as after a transport failure.
        (self.root / 'systemctl').write_text('#!/bin/sh\nif [ ! -f "$TEST_ROOT/drained" ]; then touch "$TEST_ROOT/job-waiting"; echo "1 show-manager.service start running"; fi\n')
        (self.root / 'systemctl').chmod(0o755)
        process = subprocess.Popen([sys.executable, '-B', str(fixture)], cwd=self.root,
                                   env={**os.environ, 'PATH': f'{self.root}:/usr/bin:/bin', 'TEST_ROOT': str(self.root)},
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        try:
            deadline = time.monotonic() + 3
            while not (self.root / 'started').exists():
                self.assertLess(time.monotonic(), deadline)
                self.assertIsNone(process.poll())
                time.sleep(0.01)
            process.send_signal(signal.SIGTERM)
            with (self.root / 'maintenance.lock').open('a') as lock:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self.assertFalse((self.root / 'completed').exists())
                (self.root / 'release-command').touch()
                deadline = time.monotonic() + 3
                while not ((self.root / 'completed').exists() and (self.root / 'job-waiting').exists()):
                    self.assertLess(time.monotonic(), deadline)
                    self.assertIsNone(process.poll())
                    time.sleep(0.01)
                self.assertIsNone(process.poll())
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                (self.root / 'drained').touch()
                output, errors = process.communicate(timeout=3)
                self.assertEqual(process.returncode, 1, (output, errors))
                self.assertIn(b'Cancellation requested', errors)
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        finally:
            (self.root / 'release-command').touch()
            (self.root / 'drained').touch()
            if process.poll() is None:
                process.terminate()
            try:
                process.communicate(timeout=3)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.communicate(timeout=3)
                raise


if __name__ == '__main__':
    unittest.main()
