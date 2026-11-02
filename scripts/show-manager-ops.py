#!/usr/bin/env python3
"""Single-host maintenance; install outside the checkout before deploying."""
import fcntl
import os
from pathlib import Path
import pwd
import re
import signal
import shutil
import subprocess
import sys
import time

REPO = Path('/home/devops/workspace/projects/show-manager')
TOOLS = Path('/usr/local/lib/show-manager')
CONFIG = Path('/home/devops/config/dev/show-manager.env')
LOCK = Path('/home/devops/.local/state/show-manager/maintenance.lock')
UNIT = 'show-manager.service'
VOLUME = '/mnt/HC_Volume_105934557'
UUID = 'a0064c9a-56c2-48f2-8485-173347749e77'
PHASE = 'preflight'
CANCELLED = False
LOCK_FD = None


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def cancel(_signum, _frame):
    global CANCELLED
    CANCELLED = True
    print('Cancellation requested; waiting for the current command before releasing the lock.', file=sys.stderr)


def ignore_cancellation():
    # In particular, systemctl must finish waiting for its independent systemd job.
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, signal.SIG_IGN)


def run(*args, capture=False):
    require(not CANCELLED, 'cancelled; no subsequent command was run')
    result = subprocess.run(args, cwd=REPO, check=True, text=True,
                            stdout=subprocess.PIPE if capture else None,
                            preexec_fn=ignore_cancellation,
                            pass_fds=() if LOCK_FD is None else (LOCK_FD,))
    require(not CANCELLED, 'cancelled; no subsequent phase was run')
    return result.stdout.strip() if capture else None


def git(*args):
    return run('git', *args, capture=True)


def setting(name):
    # Do not source shell or print configuration/secrets. Keep the host env format simple.
    matches = re.findall(r'^' + name + r'=([^\n]*)$', CONFIG.read_text(), re.M)
    require(len(matches) == 1, f'Expected one {name}= line in {CONFIG}')
    return matches[0].strip().strip('"\'')


def preflight():
    require(pwd.getpwuid(os.getuid()).pw_name == 'devops', 'Run as devops, not root')
    require(Path(__file__).resolve() == TOOLS / 'show-manager-ops.py',
            'Install reviewed host tooling first; do not deploy using a script inside the checkout')
    require(run('findmnt', '--mountpoint', VOLUME, '-rn', '-o', 'UUID', capture=True) == UUID,
            'Required data volume is not mounted')
    for command in ('git', 'sudo', 'systemctl', 'ss', 'curl'):
        require(shutil.which(command), f'Missing required host command: {command}')
    require(CONFIG.is_file(), f'Missing {CONFIG}')
    host, port = setting('SHOW_MANAGER_HOST'), setting('SHOW_MANAGER_PORT')
    require(host == '127.0.0.1' and port == '4791', 'Expected host listener 127.0.0.1:4791')
    data = Path(setting('SHOW_MANAGER_DATA_ROOT'))
    require(data.is_absolute() and data.is_dir(), 'Data root must be an existing absolute directory')
    for directory in (REPO, Path(VOLUME) / 'workspace/cache/npm', data,
                      data / 'state', data / 'uploads', data / 'runtime'):
        require(directory.is_dir() and os.access(directory, os.W_OK | os.X_OK),
                f'Required writable directory missing: {directory}')
    require(run('systemctl', 'show', UNIT, '-p', 'FragmentPath', '--value', capture=True)
            == '/etc/systemd/system/show-manager.service', 'Expected installed host unit')
    require(run('systemctl', 'show', UNIT, '-p', 'User', '--value', capture=True) == 'devops',
            'Unexpected service owner')
    require(run('systemctl', 'show', UNIT, '-p', 'WorkingDirectory', '--value', capture=True)
            == str(REPO), 'Unexpected service working directory')
    command = run('systemctl', 'show', UNIT, '-p', 'ExecStart', '--value', capture=True)
    require(str(TOOLS / 'with-node.sh') in command and str(REPO / 'dist/server/src/main.js') in command,
            'Install the reviewed unit/tooling separately before deployment')
    jobs = run('systemctl', 'list-jobs', '--no-legend', '--no-pager', capture=True)
    require(not any(UNIT in line.split() for line in jobs.splitlines()), 'An application systemd job is still pending')
    run(str(TOOLS / 'with-node.sh'), 'node', '--version')


def backend_listeners(port):
    # Caddy legitimately owns a different, specific address on the same port.
    # Wildcards still conflict with the backend and must not count as stopped.
    addresses = {f'127.0.0.1:{port}', f'0.0.0.0:{port}', f'*:{port}', f'[::]:{port}'}
    lines = run('ss', '-H', '-ltnp', f'sport = :{port}', capture=True).splitlines()
    return [line for line in lines if line.split()[3] in addresses]


def check_listener(pid, port):
    listeners = backend_listeners(port)
    require(len(listeners) == 1 and listeners[0].split()[3] == f'127.0.0.1:{port}'
            and f'pid={pid},' in listeners[0], 'Expected listener is not owned by the service main process')


def fetch(path):
    response = run('curl', '--disable', '--noproxy', '*', '--connect-timeout', '2', '--max-time', '5',
                   '--fail', '--silent', '--show-error', '--write-out', '\n%{http_code}',
                   'http://127.0.0.1:4791' + path, capture=True)
    body, status = response.rsplit('\n', 1)
    require(status == '200', f'Unexpected HTTP status at {path}')
    return body


def health():
    # Check both sides of each request: a stale listener or a restarting service is not ready.
    pid = run('systemctl', 'show', UNIT, '-p', 'MainPID', '--value', capture=True)
    require(pid.isdigit() and int(pid) > 0, 'No service main process')
    run('systemctl', 'is-active', '--quiet', UNIT)
    require((Path('/proc') / pid / 'cwd').resolve() == REPO.resolve(), 'Unexpected process working directory')
    argv = (Path('/proc') / pid / 'cmdline').read_bytes().split(b'\0')
    require(str(REPO / 'dist/server/src/main.js').encode() in argv, 'Unexpected application process')
    group = run('systemctl', 'show', UNIT, '-p', 'ControlGroup', '--value', capture=True)
    require(group == '/system.slice/show-manager.service', 'Unexpected service control group')
    require(f'0::{group}\n' in (Path('/proc') / pid / 'cgroup').read_text(), 'Main process is outside service control group')
    check_listener(pid, 4791)
    require(fetch('/status') == 'ok', 'Unexpected /status body')
    page = fetch('/photoframe/')
    require('<html' in page.lower() and 'src="/assets/' in page, 'Missing built photoframe page')
    require(run('systemctl', 'show', UNIT, '-p', 'MainPID', '--value', capture=True) == pid,
            'Service process changed during health checks')
    run('systemctl', 'is-active', '--quiet', UNIT)


def verify_ready():
    for attempt in range(10):
        try:
            health()
            return
        except (OSError, RuntimeError, subprocess.CalledProcessError):
            if CANCELLED or attempt == 9:
                raise
            time.sleep(1)


def deploy(revision):
    global PHASE
    require(re.fullmatch(r'[0-9a-f]{40}', revision), 'Use the full approved local commit SHA')
    require(git('rev-parse', '--show-toplevel') == str(REPO.resolve()), 'Unexpected checkout')
    require(git('branch', '--show-current') == 'main', 'Expected main branch')
    require(not git('status', '--porcelain', '--untracked-files=all'), 'Checkout must be clean, including untracked files')
    require(git('rev-parse', '--verify', revision + '^{commit}') == revision, 'Approved commit is not available locally')
    run('git', 'merge-base', '--is-ancestor', 'HEAD', revision)
    run('git', 'cat-file', '-e', revision + ':package-lock.json')
    require(git('show', revision + ':mise.toml') == (REPO / 'mise.toml').read_text().strip(),
            'Runtime pin changes need separate host-tooling approval/setup')
    require(git('show', revision + ':deploy/systemd/show-manager.service')
            == (REPO / 'deploy/systemd/show-manager.service').read_text().strip(),
            'Service definition changes need separate installation')
    # Approval covers this exact source and its package-lock.json; never fetch an unreviewed tip.
    PHASE = 'stop'
    run('sudo', '-n', 'systemctl', 'stop', UNIT)
    require(run('systemctl', 'show', UNIT, '-p', 'MainPID', '--value', capture=True) == '0', 'Service did not stop')
    require(not backend_listeners(4791), 'Application listener remains after stop')
    PHASE = 'source update'
    run('git', 'merge', '--ff-only', revision)
    require(git('rev-parse', 'HEAD') == revision, 'Checkout did not reach approved revision')
    PHASE = 'locked dependencies'
    run(str(TOOLS / 'with-node.sh'), 'npm', 'ci', '--include=dev')
    PHASE = 'build'
    run(str(TOOLS / 'with-node.sh'), 'npm', 'run', 'build')
    # Current forward-only SQLite schema additions run at startup, before listen().
    # No reset, seed, external migration runner or automatic rollback belongs here.
    PHASE = 'start / forward schema upgrade'
    run('sudo', '-n', 'systemctl', 'start', UNIT)
    PHASE = 'health'
    verify_ready()
    print(f'Deployed {revision}; service, listener, /status and /photoframe/ verified.')


def wait_for_service_jobs():
    # A lost systemctl connection is not proof its independent job stopped.
    # Keep the lock even after cancellation until the manager confirms it drained.
    while True:
        try:
            result = subprocess.run(['systemctl', 'list-jobs', '--no-legend', '--no-pager'],
                                    check=True, text=True, stdout=subprocess.PIPE,
                                    timeout=5, preexec_fn=ignore_cancellation)
            if not any(UNIT in line.split() for line in result.stdout.splitlines()):
                return
        except (OSError, subprocess.SubprocessError):
            print('Cannot confirm application jobs drained; retaining maintenance lock.', file=sys.stderr)
        time.sleep(1)


def main():
    global PHASE, LOCK_FD
    require(len(sys.argv) in (2, 3), 'Usage: show-manager-ops.py deploy FULL_SHA | restart | status')
    action = sys.argv[1]
    require((action == 'deploy' and len(sys.argv) == 3)
            or (action in ('restart', 'status') and len(sys.argv) == 2), 'Invalid operation/arguments')
    require(LOCK.parent.is_dir(), 'Install the host lock directory first')
    with LOCK.open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('Another deployment/maintenance operation holds the lock') from None
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, cancel)
        LOCK_FD = lock.fileno()
        try:
            preflight()
            if action == 'deploy':
                deploy(sys.argv[2])
            else:
                if action == 'restart':
                    PHASE = 'restart'
                    run('sudo', '-n', 'systemctl', 'restart', UNIT)
                PHASE = 'health'
                if action == 'restart':
                    verify_ready()
                else:
                    health()
                print('Service, listener, /status and /photoframe/ verified.')
        finally:
            if PHASE != 'preflight':
                wait_for_service_jobs()


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        # Do not print captured configuration, response bodies or environment values.
        print(f'Failed phase: {PHASE}: {error}. No automatic rollback/restart; inspect before retrying.', file=sys.stderr)
        sys.exit(1)
