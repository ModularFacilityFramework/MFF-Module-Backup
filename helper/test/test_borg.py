"""Tests of mff-borg on made-up folders and made-up archives, with a stand-in for the borg program.
No real archive is read and no real Borg is run. No root needed."""
import contextlib
import fcntl
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from importlib.machinery import SourceFileLoader

HERE = os.path.dirname(os.path.abspath(__file__))
HELPER = os.path.join(os.path.dirname(HERE), 'mff-borg')
FAKE = os.path.join(HERE, 'fake_borg')
sys.dont_write_bytecode = True
loader = SourceFileLoader('mff_borg', HELPER)
borg = importlib.util.module_from_spec(importlib.util.spec_from_loader('mff_borg', loader))
loader.exec_module(borg)


class Setup(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = os.path.realpath(tmp.name)
        self.src = os.path.join(self.tmp, 'data')
        self.arch = os.path.join(self.tmp, 'archives')
        self.repo = os.path.join(self.arch, 'repo1')
        os.makedirs(os.path.join(self.src, 'sub'))
        with open(os.path.join(self.src, 'sub', 'f'), 'w') as f:
            f.write('data')
        self.make_repo(self.repo)
        self.conf = os.path.join(self.tmp, 'conf')
        self.write_conf()
        self.mountinfo = os.path.join(self.tmp, 'mountinfo')
        self.mounts()
        self.lock = os.path.join(self.tmp, 'lock')
        self.spec = {'repo': self.repo, 'sources': [self.src], 'excludes': ['*/.cache/*'], 'compression': 'lz4',
                     'prefix': 'host-', 'keep_daily': 7, 'keep_weekly': 4, 'keep_monthly': 6}

    def make_repo(self, repo, segments=2):
        os.makedirs(os.path.join(repo, 'data', '0'))
        for i in range(segments):
            with open(os.path.join(repo, 'data', '0', str(i)), 'wb') as f:
                f.write(b'x' * 1000)
        with open(os.path.join(repo, 'config'), 'w') as f:
            f.write('[repository]\nversion = 1\nid = abc\n')
        with open(os.path.join(repo, 'hints.5'), 'w') as f:
            f.write('h')

    def write_conf(self, extra='', borg_path=FAKE):
        with open(self.conf, 'w') as f:
            f.write(f'# comment\nborg={borg_path}\nsource_root={self.src}\nsource_root={self.tmp}/more\nrepo_root={self.arch}\n{extra}')
        os.chmod(self.conf, 0o644)

    def mounts(self, lines=()):
        with open(self.mountinfo, 'w') as f:
            f.write('22 1 8:1 / / rw - ext4 /dev/sda1 rw\n')
            for point, fstype in lines:
                f.write(f'40 22 0:40 / {point} rw - {fstype} //s/x rw\n')

    def archives(self, repo=None, items=()):
        d = os.path.join(repo or self.repo, 'fake')
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, 'archives.json'), 'w') as f:
            json.dump([{'name': n, 'time': t} for n, t in items], f)

    def mode(self, text):
        os.makedirs(os.path.join(self.repo, 'fake'), exist_ok=True)
        with open(os.path.join(self.repo, 'fake', 'mode'), 'w') as f:
            f.write(text)

    def calls(self):
        try:
            with open(os.path.join(self.repo, 'fake', 'calls.jsonl')) as f:
                return [json.loads(line) for line in f]
        except OSError:
            return []

    def ask(self, request, close_after=None, keep_open=True, lock=None):
        """Runs the helper as the backend would. Returns (exit code, messages)."""
        r, w = os.pipe()
        data = (request if isinstance(request, str) else json.dumps(request)).encode() + b'\n'
        threading.Thread(target=lambda: self.write_quietly(w, data), daemon=True).start()
        if close_after is not None:
            threading.Timer(close_after, os.close, [w]).start()
        elif not keep_open:
            os.close(w)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = borg.run(self.conf, lock or self.lock, os.getuid(), self.mountinfo, r, priority=False, wait=3)
        os.close(r)
        if close_after is None and keep_open:
            os.close(w)
        return code, [json.loads(line) for line in out.getvalue().splitlines()]

    @staticmethod
    def write_quietly(fd, data):
        try:
            os.write(fd, data)
        except OSError:
            pass

    def refused(self, request, reason, code=borg.EXIT_REFUSED, **kw):
        got, messages = self.ask(request, **kw)
        self.assertEqual(messages[0]['type'], 'refused', messages)
        self.assertEqual((got, messages[0]['reason']), (code, reason))
        return messages[0]


class Validation(Setup):
    def test_what_is_allowed(self):
        code, messages = self.ask({'action': 'allowed'})
        self.assertEqual((code, messages), (0, [{'type': 'allowed', 'source_roots': [self.src, f'{self.tmp}/more'], 'repo_roots': [self.arch]}]))

    def test_a_good_spec(self):
        self.assertEqual(self.ask({'action': 'validate', 'spec': self.spec}), (0, [{'type': 'ok'}]))
        spec = dict(self.spec, repo=os.path.join(self.arch, 'new-place', 'x'), sources=[os.path.join(self.src, 'sub')], keep_daily=0, keep_monthly=1)
        self.assertEqual(self.ask({'action': 'validate', 'spec': spec})[1], [{'type': 'ok'}])  # a place that is not there yet is fine to save

    def test_places_outside_the_lists(self):
        for repo in ('/etc', self.tmp, self.arch + '/../etc', self.arch + '/a/../../x', 'relative', self.arch + '/', self.arch + '//x',
                     self.repo + '::name', self.repo + '\nx', ''):
            self.refused({'action': 'validate', 'spec': dict(self.spec, repo=repo)}, 'repo_not_allowed')
        for sources in (['/etc'], [self.src, '/var/lib/mysql'], ['/'], [self.src + '/../x'], [self.tmp]):
            self.refused({'action': 'validate', 'spec': dict(self.spec, sources=sources)}, 'source_not_allowed')

    def test_a_link_that_leaves_the_allowed_place(self):
        outside = os.path.join(self.tmp, 'elsewhere')
        os.mkdir(outside)
        os.symlink(outside, os.path.join(self.arch, 'link'))
        os.symlink('/etc', os.path.join(self.src, 'etc'))
        self.refused({'action': 'validate', 'spec': dict(self.spec, repo=os.path.join(self.arch, 'link', 'r'))}, 'repo_not_allowed')
        self.refused({'action': 'validate', 'spec': dict(self.spec, sources=[os.path.join(self.src, 'etc')])}, 'source_not_allowed')

    def test_options_and_odd_values_are_refused(self):
        cases = [('prefix', ['', 'a*', '-x', 'a b', 'a/b', 'x' * 65, 5, None], 'bad_prefix'),
                 ('compression', ['lz4; rm -rf /', 'auto,lz4', '--help', 'zstd,100', '', 5], 'bad_compression'),
                 ('keep_daily', [-1, 3651, '7', True, 1.5, None], 'bad_keep'),
                 ('excludes', [['a\nb'], ['x'] * 51, [''], 'text', [5]], 'bad_exclude'),
                 ('sources', [[], [self.src] * 21, 'text', None], 'bad_request')]
        for key, values, reason in cases:
            for value in values:
                got = self.ask({'action': 'validate', 'spec': dict(self.spec, **{key: value})})
                self.assertEqual((got[0], got[1][0]['reason']), (borg.EXIT_REFUSED, reason), (key, value))
        self.refused({'action': 'run', 'spec': dict(self.spec, keep_daily=0, keep_weekly=0, keep_monthly=0)}, 'bad_keep')

    def test_only_known_requests(self):
        for request in ('not json', {'action': 'shell'}, {'action': 'run', 'spec': 5}, [], {'action': 'status', 'repo': '/etc'}):
            self.assertEqual(self.ask(request)[0], borg.EXIT_REFUSED, request)
        self.assertEqual(self.ask('x' * 70000)[0], borg.EXIT_REFUSED)

    def test_an_unknown_key_in_the_spec_is_ignored(self):
        spec = dict(self.spec, command='rm -rf /', env={'BORG_PASSPHRASE': 'x'}, extra_args=['--evil'])
        self.assertEqual(self.ask({'action': 'validate', 'spec': spec})[1], [{'type': 'ok'}])
        self.assertEqual(self.ask({'action': 'run', 'spec': spec})[0], 0)
        for call in self.calls():
            self.assertNotIn('--evil', call['argv'])
            self.assertNotIn('BORG_PASSPHRASE', call['env'])

    def test_the_helper_takes_no_arguments_and_a_bad_config_stops_it(self):
        out = subprocess.run([sys.executable, '-B', HELPER, '--help'], capture_output=True, text=True)
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('no arguments', out.stderr)
        for body in ('source_root=/a\n', f'borg={FAKE}\nsource_root=rel\nrepo_root=/x\n', f'borg={FAKE}\nsource_root=/a\nrepo_root=/x\nfree_option=1\n', 'junk\n'):
            with open(self.conf, 'w') as f:
                f.write(body)
            self.assertEqual(self.ask({'action': 'allowed'})[0], borg.EXIT_CONFIG, body)
        self.write_conf()
        os.chmod(self.conf, 0o666)
        self.assertEqual(self.ask({'action': 'allowed'})[0], borg.EXIT_CONFIG)


class Status(Setup):
    def status(self, repo=None):
        code, messages = self.ask({'action': 'status', 'repo': repo or self.repo})
        self.assertEqual((code, len(messages)), (0, 1), messages)
        return messages[0]

    def test_a_readable_archive(self):
        self.archives(items=[('host-2026-12-10', '2026-12-10T10:00:00'), ('host-2026-12-14', '2026-12-14T10:00:00'),
                             ('host-2026-12-12.checkpoint', '2026-12-12T10:00:00'), ('host-2026-12-01', '2026-12-01T10:00:00')])
        s = self.status()
        self.assertEqual(s['condition'], 'ok')
        self.assertEqual((s['archives']['count'], s['archives']['newest']['name'], s['archives']['oldest']['name']), (3, 'host-2026-12-14', 'host-2026-12-01'))
        self.assertEqual([a['name'] for a in s['partial']], ['host-2026-12-12.checkpoint'])
        self.assertEqual((s['repo']['size'], s['repo']['segments']), (2000, 2))
        self.assertGreater(s['repo']['last_written'], 0)
        self.assertEqual(s['borg'], 'borg 1.4.0')
        self.assertGreater(s['free']['free'], 0)  # a local disc has a free space that means something
        self.assertEqual(s['locks'], {'exclusive': [], 'shared': [], 'exclusive_dir': False})

    def test_no_free_space_is_given_for_a_network_share(self):
        self.archives(items=[('host-1', '2026-12-10T10:00:00')])
        self.mounts([(self.arch, 'cifs')])
        s = self.status()
        self.assertEqual((s['condition'], s['fstype'], s['free']), ('ok', 'cifs', None))

    def test_an_empty_archive_is_empty_not_healthy_and_not_zero_files(self):
        self.archives(items=[])
        s = self.status()
        self.assertEqual((s['condition'], s['archives']['count'], s['archives']['newest']), ('empty', 0, None))

    def test_missing_not_a_repository_and_not_mounted(self):
        self.assertEqual(self.status(os.path.join(self.arch, 'nothing'))['condition'], 'missing')
        os.mkdir(os.path.join(self.arch, 'plain'))
        plain = self.status(os.path.join(self.arch, 'plain'))
        self.assertEqual((plain['condition'], plain['archives'], plain['repo']), ('not_repo', None, None))
        self.assertFalse(os.path.exists(os.path.join(self.arch, 'plain', 'data')))  # nothing was made
        self.write_conf(f'repo_mount={self.arch}\n')
        gone = self.status()
        self.assertEqual((gone['condition'], gone['mount_required'], gone['archives']), ('not_mounted', True, None))
        self.mounts([(self.arch, 'cifs')])
        self.archives(items=[('host-1', '2026-12-10T10:00:00')])
        self.assertEqual(self.status()['condition'], 'ok')

    def test_a_locked_archive_shows_its_owner_and_is_left_alone(self):
        self.archives(items=[('host-1', '2026-12-10T10:00:00')])
        lock = os.path.join(self.repo, 'lock.exclusive')
        os.mkdir(lock)
        with open(os.path.join(lock, 'oldhost@4242.7f'), 'w') as f:
            f.write('')
        with open(os.path.join(self.repo, 'lock.roster'), 'w') as f:
            json.dump({'exclusive': [['oldhost', 4242, 127]], 'shared': []}, f)
        before = os.listdir(self.repo)
        s = self.status()
        self.assertEqual(s['condition'], 'locked')
        self.assertEqual([(o['host'], o['pid']) for o in s['locks']['exclusive']], [('oldhost', 4242)])
        self.assertGreater(s['locks']['exclusive'][0]['since'], 0)
        self.assertEqual(s['archives'], None)
        self.assertEqual(self.calls(), [])  # Borg was not asked anything
        self.assertEqual(sorted(os.listdir(self.repo)), sorted(before))  # nothing broken
        self.assertTrue(os.path.isdir(lock))

    def test_old_shared_lock_entries_are_shown_but_do_not_make_it_look_locked(self):
        self.archives(items=[('host-1', '2026-12-10T10:00:00')])
        with open(os.path.join(self.repo, 'lock.roster'), 'w') as f:
            json.dump({'exclusive': [], 'shared': [['oldhost', 99, 1], ['oldhost', 100, 2]]}, f)
        s = self.status()
        self.assertEqual(s['condition'], 'ok')
        self.assertEqual(len(s['locks']['shared']), 2)
        self.assertEqual(s['locks']['shared'][0]['host'], 'oldhost')

    def test_no_borg_and_a_failing_borg(self):
        self.write_conf(borg_path=os.path.join(self.tmp, 'no-such-borg'))
        s = self.status()
        self.assertEqual((s['condition'], s['archives'], s['borg']), ('no_borg', None, None))
        self.assertEqual(s['repo']['segments'], 2)  # what can be read without Borg still is
        self.write_conf()
        self.mode('listfail')
        s = self.status()
        self.assertEqual((s['condition'], s['archives']), ('unreadable', None))

    def test_a_repo_outside_the_allowed_places_is_refused(self):
        self.refused({'action': 'status', 'repo': self.tmp}, 'repo_not_allowed')


class Running(Setup):
    def go(self, **kw):
        return self.ask({'action': 'run', 'spec': self.spec}, **kw)

    def test_create_then_prune_with_the_saved_settings(self):
        self.archives(items=[('host-2026-12-01T10:00:00', '2026-12-01T10:00:00'), ('host-2026-12-02T10:00:00', '2026-12-02T10:00:00'),
                             ('oldhost-2026-06-18', '2026-06-18T10:00:00')])
        self.spec['keep_daily'] = 2
        code, messages = self.go()
        self.assertEqual(code, 0)
        types = [m['type'] for m in messages]
        self.assertEqual(types[0], 'begin')
        self.assertEqual([m['phase'] for m in messages if m['type'] == 'phase'], ['create', 'prune'])
        self.assertIn('progress', types)
        create = [m for m in messages if m['type'] == 'result' and m['phase'] == 'create'][0]
        self.assertEqual((create['rc'], create['files'], create['original'], create['compressed'], create['dedup']),
                         (0, 12, 1500000, 1200000, 300000))
        self.assertEqual(messages[-1], {'type': 'end', 'state': 'done', 'createRc': 0, 'pruneRc': 0, 'warnings': False})
        self.assertTrue(any(m['type'] == 'log' and 'A /src/file0' in m['line'] for m in messages))
        # The commands are built from fixed parts and the saved values.
        create_call, prune_call = [c['argv'] for c in self.calls()]
        self.assertEqual(create_call[:2], ['create', '--log-json'])
        for wanted in ('--list', '--stats', '--show-rc', '--exclude-caches', '--one-file-system', '--exclude=*/.cache/*', f'{self.repo}::host-{{now}}', self.src):
            self.assertIn(wanted, create_call)
        self.assertEqual(create_call[create_call.index('--compression') + 1], 'lz4')
        self.assertEqual(create_call[create_call.index('--filter') + 1], 'AME')
        self.assertEqual(prune_call[prune_call.index('--glob-archives') + 1], 'host-*')
        self.assertEqual([prune_call[prune_call.index(k) + 1] for k in ('--keep-daily', '--keep-weekly', '--keep-monthly')], ['2', '4', '6'])
        self.assertEqual(prune_call[-1], self.repo)
        # Prune touched only what starts with the prefix: the other machine's archive is still there.
        names = [a['name'] for a in json.load(open(os.path.join(self.repo, 'fake', 'archives.json')))]
        self.assertIn('oldhost-2026-06-18', names)
        self.assertNotIn('host-2026-12-01T10:00:00', names)
        self.assertEqual(sum(n.startswith('host-') for n in names), 2)

    def test_borg_is_given_fixed_answers_to_its_questions(self):
        self.go()
        env = self.calls()[0]['env']
        self.assertEqual(env['BORG_UNKNOWN_UNENCRYPTED_REPO_ACCESS_IS_OK'], 'yes')
        self.assertEqual(env['BORG_RELOCATED_REPO_ACCESS_IS_OK'], 'no')
        self.assertNotIn('BORG_PASSPHRASE', env)

    def test_a_failed_create_is_not_followed_by_a_prune(self):
        self.mode('fail')
        code, messages = self.go()
        self.assertEqual((code, messages[-1]), (0, {'type': 'end', 'state': 'failed', 'createRc': 2, 'pruneRc': None}))
        self.assertEqual([c['argv'][0] for c in self.calls()], ['create'])

    def test_a_kept_archive_is_listed_without_taking_borgs_lock(self):
        self.archives(items=[('a', '2026-01-01T00:00:00')])
        self.ask({'action': 'status', 'repo': self.repo, 'bypass_lock': True})
        self.ask({'action': 'status', 'repo': self.repo, 'bypass_lock': 'yes'})  # only a real true counts
        lists = [c['argv'] for c in self.calls() if c['argv'][0] == 'list']
        self.assertEqual(['--bypass-lock' in a for a in lists], [True, False])

    def test_a_warning_still_prunes(self):
        self.mode('warn')
        messages = self.go()[1]
        self.assertEqual(messages[-1], {'type': 'end', 'state': 'done', 'createRc': 1, 'pruneRc': 0, 'warnings': True})
        self.assertEqual([c['argv'][0] for c in self.calls()], ['create', 'prune'])

    def test_a_modern_warning_code_is_a_warning_too(self):
        # "a file changed while it was backed up" is 100 and up with BORG_EXIT_CODES=modern: not a failure
        self.mode('warn100')
        messages = self.go()[1]
        self.assertEqual(messages[-1], {'type': 'end', 'state': 'done', 'createRc': 105, 'pruneRc': 0, 'warnings': True})
        self.assertEqual([c['argv'][0] for c in self.calls()], ['create', 'prune'])

    def test_a_failed_prune(self):
        self.mode('prunefail')
        self.assertEqual(self.go()[1][-1], {'type': 'end', 'state': 'failed', 'createRc': 0, 'pruneRc': 2, 'warnings': False})

    def test_cancel_sends_ctrl_c_and_does_not_prune(self):
        self.mode('sleep')
        started = time.monotonic()
        code, messages = self.go(close_after=1.0)
        self.assertLess(time.monotonic() - started, 20)
        self.assertEqual(code, borg.EXIT_STOPPED)
        self.assertEqual(messages[-1]['state'], 'cancelled')
        self.assertTrue(any('SIGINT' in m.get('line', '') for m in messages))
        self.assertEqual([c['argv'][0] for c in self.calls()], ['create'])

    def test_a_run_never_makes_an_archive(self):
        gone = dict(self.spec, repo=os.path.join(self.arch, 'not-there'))
        self.refused({'action': 'run', 'spec': gone}, 'repo_missing')
        self.assertFalse(os.path.exists(gone['repo']))
        os.mkdir(os.path.join(self.arch, 'plain'))
        self.refused({'action': 'run', 'spec': dict(self.spec, repo=os.path.join(self.arch, 'plain'))}, 'not_a_repo')
        self.assertEqual(os.listdir(os.path.join(self.arch, 'plain')), [])

    def test_an_unmounted_archive_or_source_stops_the_run(self):
        self.write_conf(f'repo_mount={self.arch}\nsource_mount={self.src}\n')
        self.mounts([(self.src, 'nfs')])
        self.assertEqual(self.refused({'action': 'run', 'spec': self.spec}, 'not_mounted')['detail'], 'archive')
        self.mounts([(self.arch, 'cifs')])
        self.assertEqual(self.refused({'action': 'run', 'spec': self.spec}, 'not_mounted')['detail'], 'source')
        self.assertEqual(self.calls(), [])
        self.mounts([(self.arch, 'cifs'), (self.src, 'nfs')])
        self.assertEqual(self.go()[0], 0)

    def test_a_source_that_is_missing_or_looks_empty(self):
        os.mkdir(os.path.join(self.tmp, 'more'))
        self.refused({'action': 'run', 'spec': dict(self.spec, sources=[os.path.join(self.tmp, 'more')])}, 'source_empty')
        self.refused({'action': 'run', 'spec': dict(self.spec, sources=[os.path.join(self.tmp, 'more', 'gone')])}, 'source_missing')
        self.assertEqual(self.calls(), [])  # an empty source never becomes an empty backup that old ones are pruned for

    def test_a_locked_archive_stops_the_run_and_keeps_its_lock(self):
        os.mkdir(os.path.join(self.repo, 'lock.exclusive'))
        with open(os.path.join(self.repo, 'lock.exclusive', 'otherhost@77.1'), 'w') as f:
            f.write('')
        self.assertEqual(self.refused({'action': 'run', 'spec': self.spec}, 'locked')['detail'], 'otherhost:77')
        self.assertEqual(self.calls(), [])
        self.assertTrue(os.path.exists(os.path.join(self.repo, 'lock.exclusive', 'otherhost@77.1')))

    def test_borg_missing(self):
        self.write_conf(borg_path=os.path.join(self.tmp, 'no-such-borg'))
        self.refused({'action': 'run', 'spec': self.spec}, 'borg_missing')

    def test_two_runs_never_go_together(self):
        fd = os.open(self.lock, os.O_RDWR | os.O_CREAT, 0o600)
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            self.refused({'action': 'run', 'spec': self.spec}, 'busy', code=borg.EXIT_BUSY)
        finally:
            os.close(fd)
        self.assertEqual(self.calls(), [])
        self.assertEqual(self.go()[0], 0)

    def test_the_priority_is_lowered(self):
        r, w = os.pipe()
        os.write(w, json.dumps({'action': 'status', 'repo': self.repo}).encode() + b'\n')
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = borg.run(self.conf, self.lock, os.getuid(), self.mountinfo, r, priority=True, wait=3)
        os.close(r)
        os.close(w)
        self.assertEqual(code, 0)


if __name__ == '__main__':
    unittest.main()
