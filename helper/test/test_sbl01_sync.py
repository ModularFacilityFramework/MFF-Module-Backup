"""Tests of mff-sbl01-sync on made-up folders, with the real rsync. No root needed.

The "share" is an ordinary folder that a made-up mountinfo file calls a mount.
"""
import contextlib
import fcntl
import importlib.util
import io
import json
import os
import stat
import sys
import tempfile
import threading
import time
import unittest
from importlib.machinery import SourceFileLoader

HELPER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'mff-sbl01-sync')
sys.dont_write_bytecode = True
loader = SourceFileLoader('sbl01_sync', HELPER)
sync = importlib.util.module_from_spec(importlib.util.spec_from_loader('sbl01_sync', loader))
loader.exec_module(sync)


class Setup(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.source = os.path.join(self.tmp, 'homes')
        self.mount = os.path.join(self.tmp, 'share')
        self.copy = os.path.join(self.mount, 'linuxhomes')
        for d in (self.source, self.copy):
            os.makedirs(d)
        self.conf = os.path.join(self.tmp, 'conf')
        self.write_conf()
        self.mountinfo = os.path.join(self.tmp, 'mountinfo')
        self.mounted(True)
        self.lock = os.path.join(self.tmp, 'lock')

    def write_conf(self, extra=''):
        with open(self.conf, 'w') as f:
            f.write(f'# comment\nsource={self.source}\nmount={self.mount}\ncopy={self.copy}\n{extra}')
        os.chmod(self.conf, 0o644)

    def mounted(self, yes):
        with open(self.mountinfo, 'w') as f:
            f.write('22 1 8:1 / / rw - ext4 /dev/sda1 rw\n')
            if yes:
                f.write(f'40 22 0:40 / {self.mount} rw,relatime - cifs //server/share rw\n')

    def put(self, path, text='x', mtime=None):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w') as f:
            f.write(text)
        if mtime:
            os.utime(path, (mtime, mtime))
        return path

    def home(self, name, files):
        for f in files:
            self.put(os.path.join(self.source, name, f))

    def sync(self, name, go=True, rsync='/usr/bin/rsync', close_after=None, lock=None, priority=False):
        """Runs the helper as the backend would. Returns (exit code, messages)."""
        r, w = os.pipe()
        os.write(w, f'{name}\n'.encode())
        if go:
            os.write(w, b'go\n')
        # The backend keeps the pipe open for as long as the helper runs: closing it is "stop".
        if close_after is not None:
            threading.Timer(close_after, os.close, [w]).start()
        elif not go:
            os.close(w)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = sync.run(self.conf, lock or self.lock, os.getuid(), self.mountinfo, r, rsync, priority=priority, wait=5, tmpdir=self.tmp)
        os.close(r)
        if close_after is None and go:
            os.close(w)
        return code, [json.loads(line) for line in out.getvalue().splitlines()]

    def refused(self, name, reason, **kw):
        code, messages = self.sync(name, **kw)
        self.assertEqual(messages, [{'type': 'refused', 'reason': reason}])
        self.assertEqual(code, sync.EXIT_BUSY if reason == 'busy' else sync.EXIT_REFUSED)

    def fake_rsync(self, body):
        path = os.path.join(self.tmp, 'fake-rsync')
        with open(path, 'w') as f:
            f.write(f'#!/bin/sh\n{body}\n')
        os.chmod(path, 0o755)
        return path

    def ls(self, folder):
        found = []
        for root, _, files in os.walk(folder):
            found += [os.path.relpath(os.path.join(root, f), folder) for f in files]
        return sorted(found)


class Copying(Setup):
    def test_new_changed_and_removed_files(self):
        self.home('anna', ['a', 'sub/b', 'sub/deeper/c'])
        os.symlink('a', os.path.join(self.source, 'anna', 'link'))
        os.link(os.path.join(self.source, 'anna', 'a'), os.path.join(self.source, 'anna', 'hard'))
        # What the copy already holds: an old file, a gone file, and its own neighbours.
        self.put(os.path.join(self.copy, 'anna', 'a'), 'old and longer', mtime=1000)
        self.put(os.path.join(self.copy, 'anna', 'gone'))
        self.put(os.path.join(self.copy, 'anna', 'gonedir', 'x'))
        self.put(os.path.join(self.copy, 'bo', 'keep'))
        self.put(os.path.join(self.mount, 'top-level-file'))

        code, messages = self.sync('anna')
        self.assertEqual(code, 0)
        self.assertEqual([m['type'] for m in messages if m['type'] in ('begin', 'end')], ['begin', 'end'])
        self.assertEqual(messages[0], {'type': 'begin', 'source': self.source, 'copy': self.copy, 'folder': 'anna'})
        end = messages[-1]
        self.assertEqual((end['code'], end['cancelled'], end['notCopied'], end['readErrors'], end['deletesSkipped']),
                         (0, False, 0, 0, False))
        self.assertEqual(self.ls(os.path.join(self.copy, 'anna')), ['a', 'hard', 'link', 'sub/b', 'sub/deeper/c'])
        self.assertEqual(open(os.path.join(self.copy, 'anna', 'a')).read(), 'x')
        self.assertTrue(os.path.islink(os.path.join(self.copy, 'anna', 'link')))
        self.assertEqual(os.stat(os.path.join(self.copy, 'anna', 'a')).st_ino, os.stat(os.path.join(self.copy, 'anna', 'hard')).st_ino)
        self.assertFalse(os.path.exists(os.path.join(self.copy, 'anna', 'gonedir')))
        # Nothing beside or above the folder was touched.
        self.assertEqual(open(os.path.join(self.copy, 'bo', 'keep')).read(), 'x')
        self.assertTrue(os.path.exists(os.path.join(self.mount, 'top-level-file')))
        self.assertTrue(os.path.exists(os.path.join(self.source, 'anna', 'a')))

    def test_a_second_run_copies_nothing(self):
        self.home('anna', ['a', 'b'])
        self.sync('anna')
        before = {f: os.stat(os.path.join(self.copy, 'anna', f)).st_mtime_ns for f in ('a', 'b')}
        time.sleep(0.05)
        code, messages = self.sync('anna')
        self.assertEqual(code, 0)
        self.assertEqual(before, {f: os.stat(os.path.join(self.copy, 'anna', f)).st_mtime_ns for f in ('a', 'b')})

    def test_times_within_two_seconds_are_the_same(self):
        self.put(os.path.join(self.source, 'anna', 'f'), 'same', mtime=1_700_000_001)
        self.put(os.path.join(self.copy, 'anna', 'f'), 'diff', mtime=1_700_000_002)  # coarser clock of the share
        self.sync('anna')
        self.assertEqual(open(os.path.join(self.copy, 'anna', 'f')).read(), 'diff')
        self.put(os.path.join(self.source, 'anna', 'f'), 'same', mtime=1_700_000_100)
        self.sync('anna')
        self.assertEqual(open(os.path.join(self.copy, 'anna', 'f')).read(), 'same')

    def test_the_command_is_fixed(self):
        self.home('my home', ['f'])
        record = os.path.join(self.tmp, 'args')
        fake = self.fake_rsync(f'printf "%s\\n" "$@" > {record}')
        self.write_conf('bwlimit=500\n')
        self.sync('my home', rsync=fake)
        args = open(record).read().split('\n')[:-1]
        self.assertEqual(args[-2:], [os.path.join(self.source, 'my home') + '/', os.path.join(self.copy, 'my home') + '/'])
        for wanted in ('--delete', '--no-perms', '--no-owner', '--no-group', '--modify-window=2', '--omit-link-times', '-x', '--bwlimit=500'):
            self.assertIn(wanted, args)
        self.assertEqual(len(args), 13)
        self.assertFalse([a for a in args if a in ('--ignore-errors', '--force', '-p', '-o', '-g', '-a')])

    def test_a_folder_name_with_a_space_or_a_dash(self):
        for name in ('Leica Suite', '-odd'):
            self.home(name, ['f'])
            self.assertEqual(self.sync(name)[0], 0)
            self.assertEqual(self.ls(os.path.join(self.copy, name)), ['f'])

    def test_files_the_share_cannot_store(self):
        self.home('anna', ['a'])
        fake = self.fake_rsync(
            'printf "%s\\n" \'rsync: [receiver] mkstemp "/x/anna/b\\c.XYZ" failed: Invalid argument (22)\' >&2\n'
            'printf "%s\\n" \'rsync: [receiver] mkstemp "/x/anna/d\\e.XYZ" failed: Invalid argument (22)\' >&2\n'
            'echo \'rsync error: some files/attrs were not transferred (see previous errors) (code 23) at main.c(1)\' >&2\n'
            'exit 23')
        code, messages = self.sync('anna', rsync=fake)
        self.assertEqual(code, 0)
        end = messages[-1]
        self.assertEqual((end['code'], end['notCopied'], end['readErrors'], end['deletesSkipped']), (23, 2, 0, False))
        self.assertEqual(len([m for m in messages if m['type'] == 'problem']), 2)

    def test_a_read_error_is_reported_and_deletes_are_skipped(self):
        self.home('anna', ['a'])
        fake = self.fake_rsync(
            'echo \'rsync: [sender] send_files failed to open "/h/anna/z": Permission denied (13)\' >&2\n'
            'echo \'IO error encountered -- skipping file deletion\' >&2\n'
            'exit 23')
        end = self.sync('anna', rsync=fake)[1][-1]
        self.assertEqual((end['code'], end['notCopied'], end['readErrors'], end['deletesSkipped']), (23, 0, 1, True))

    @unittest.skipIf(os.getuid() == 0, 'root reads everything')
    def test_a_real_unreadable_folder_skips_the_deletes(self):
        self.home('anna', ['a', 'closed/b'])
        os.chmod(os.path.join(self.source, 'anna', 'closed'), 0)
        self.addCleanup(os.chmod, os.path.join(self.source, 'anna', 'closed'), 0o755)
        self.put(os.path.join(self.copy, 'anna', 'stale'))
        end = self.sync('anna')[1][-1]
        self.assertEqual(end['code'], 23)
        self.assertGreaterEqual(end['readErrors'], 1)
        self.assertTrue(end['deletesSkipped'])
        self.assertTrue(os.path.exists(os.path.join(self.copy, 'anna', 'stale')))  # rsync kept it
        self.assertTrue(os.path.exists(os.path.join(self.copy, 'anna', 'a')))

    def test_cancelled_by_closing_the_pipe(self):
        self.home('anna', ['a'])
        marker = os.path.join(self.tmp, 'started')
        fake = self.fake_rsync(f'touch {marker}\nexec sleep 60')
        started = time.monotonic()
        code, messages = self.sync('anna', rsync=fake, close_after=0.7)
        self.assertLess(time.monotonic() - started, 15)
        self.assertTrue(os.path.exists(marker))
        self.assertEqual(code, sync.EXIT_STOPPED)
        end = messages[-1]
        self.assertEqual((end['type'], end['cancelled']), ('end', True))

    def test_nothing_is_copied_without_go(self):
        self.home('anna', ['a'])
        marker = os.path.join(self.tmp, 'started')
        fake = self.fake_rsync(f'touch {marker}')
        code, messages = self.sync('anna', go=False, rsync=fake)
        self.assertEqual(code, sync.EXIT_STOPPED)
        self.assertEqual([m['type'] for m in messages], ['begin'])
        self.assertFalse(os.path.exists(marker))
        self.assertFalse(os.path.exists(os.path.join(self.copy, 'anna')))

    def test_two_runs_never_go_together(self):
        self.home('anna', ['a'])
        fd = os.open(self.lock, os.O_RDWR | os.O_CREAT, 0o600)
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            self.refused('anna', 'busy')
            self.assertFalse(os.path.exists(os.path.join(self.copy, 'anna')))
        finally:
            os.close(fd)
        self.assertEqual(self.sync('anna')[0], 0)

    def test_it_runs_at_low_priority(self):
        self.home('anna', ['a'])
        self.assertEqual(self.sync('anna', priority=True)[0], 0)


class CaseClashes(Setup):
    """Names that differ only by case would be ONE file on the share: the second would silently replace the first."""

    def clash_home(self, names):
        for rel, text in names:
            self.put(os.path.join(self.source, 'anna', rel), text)

    def problems(self, messages):
        return [m['line'] for m in messages if m['type'] == 'problem']

    def test_one_wins_the_other_is_counted_and_logged(self):
        self.clash_home([('docs/case', 'two'), ('docs/Case', 'one'), ('docs/other', 'o'), ('top', 't')])
        code, messages = self.sync('anna')
        end = messages[-1]
        self.assertEqual((code, end['code'], end['notCopied'], end['readErrors']), (0, 0, 1, 0))
        self.assertEqual(self.ls(os.path.join(self.copy, 'anna')), ['docs/Case', 'docs/other', 'top'])
        self.assertEqual(open(os.path.join(self.copy, 'anna', 'docs', 'Case')).read(), 'one')  # the first by bytes
        self.assertEqual(self.problems(messages), ['names differ only by case in "docs": copied "Case", not copied "case"'])
        self.assertEqual(os.listdir(os.path.join(self.source, 'anna', 'docs')).count('case'), 1)  # the source is untouched

    def test_the_same_one_wins_on_every_run_whatever_the_listing_order(self):
        for order in (('Case', 'case'), ('case', 'Case'), ('CASE', 'Case', 'case')):
            fresh = os.path.join(self.source, 'anna')
            if os.path.exists(fresh):
                import shutil
                shutil.rmtree(fresh)
                shutil.rmtree(os.path.join(self.copy, 'anna'), ignore_errors=True)
            for name in order:
                self.put(os.path.join(fresh, name), name)
            code, messages = self.sync('anna')
            self.assertEqual(self.ls(os.path.join(self.copy, 'anna')), [min(order)], order)  # first by bytes: capitals sort before small letters
            self.assertEqual(messages[-1]['notCopied'], len(order) - 1)
        self.sync('anna')
        self.assertEqual(self.ls(os.path.join(self.copy, 'anna')), ['CASE'])  # and again, with a copy already there

    def test_folders_that_clash_leave_out_everything_inside_the_other(self):
        self.clash_home([('Dir/a', '1'), ('Dir/b', '2'), ('dir/x', '3'), ('dir/y', '4'), ('dir/sub/z', '5'), ('keep', 'k')])
        code, messages = self.sync('anna')
        self.assertEqual(self.ls(os.path.join(self.copy, 'anna')), ['Dir/a', 'Dir/b', 'keep'])
        self.assertEqual(messages[-1]['notCopied'], 3)
        self.assertEqual(self.problems(messages), ['names differ only by case in ".": copied "Dir", not copied "dir" (3 files)'])

    def test_a_name_with_pattern_characters_is_left_out_exactly(self):
        self.clash_home([('[a]*', '1'), ('[A]*', '2'), ('a?b', '3'), ('A?B', '4'), ('axb', '5'), ('a', '6'), ('b', '7')])
        code, messages = self.sync('anna')
        self.assertEqual(messages[-1]['notCopied'], 2)
        self.assertEqual(self.ls(os.path.join(self.copy, 'anna')), ['A?B', '[A]*', 'a', 'axb', 'b'])  # other names are not caught

    def test_clashes_are_found_deep_but_not_across_folders_or_on_other_discs(self):
        self.clash_home([('a/b/c/Clash', '1'), ('a/b/c/clash', '2'), ('x/same', '3'), ('y/SAME', '4'), ('Same', '5')])
        code, messages = self.sync('anna')
        self.assertEqual(messages[-1]['notCopied'], 1)  # only the one inside a/b/c
        self.assertEqual(self.ls(os.path.join(self.copy, 'anna')), ['Same', 'a/b/c/Clash', 'x/same', 'y/SAME'])

    def test_a_clash_and_a_read_error_together(self):
        self.clash_home([('Case', '1'), ('case', '2')])
        fake = self.fake_rsync(
            'printf "%s\\n" \'rsync: [sender] opendir "/h/anna/z" failed: Permission denied (13)\' >&2\n'
            'printf "%s\\n" \'IO error encountered -- skipping file deletion\' >&2\nexit 23')
        end = self.sync('anna', rsync=fake)[1][-1]
        self.assertEqual((end['notCopied'], end['readErrors'], end['deletesSkipped']), (1, 1, True))

    def test_cancelled_while_looking_for_clashes_copies_nothing(self):
        for i in range(30):
            self.put(os.path.join(self.source, 'anna', f'f{i}'))
        marker = os.path.join(self.tmp, 'started')
        fake = self.fake_rsync(f'touch {marker}')
        r, w = os.pipe()
        os.write(w, b'anna\ngo\n')
        os.close(w)  # the backend is gone at once
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = sync.run(self.conf, self.lock, os.getuid(), self.mountinfo, r, fake, priority=False, wait=5, tmpdir=self.tmp)
        os.close(r)
        self.assertEqual(code, sync.EXIT_STOPPED)
        self.assertFalse(os.path.exists(marker))


class Refusals(Setup):
    def test_source_missing_unreadable_or_empty(self):
        self.refused('nobody', 'source_missing')
        os.mkdir(os.path.join(self.source, 'empty'))
        self.refused('empty', 'source_empty')
        os.mkdir(os.path.join(self.source, 'hollow'))
        os.mkdir(os.path.join(self.source, 'hollow', 'sub'))  # not empty: a folder is something
        self.assertEqual(self.sync('hollow')[0], 0)
        self.assertFalse(os.path.exists(os.path.join(self.copy, 'empty')))

    def test_the_source_folder_is_missing_altogether(self):
        os.rmdir(self.source)
        self.refused('anna', 'source_missing')

    @unittest.skipIf(os.getuid() == 0, 'root reads everything')
    def test_source_unreadable(self):
        self.home('closed', ['f'])
        os.chmod(os.path.join(self.source, 'closed'), 0)
        try:
            self.refused('closed', 'source_unreadable')
        finally:
            os.chmod(os.path.join(self.source, 'closed'), 0o755)

    def test_a_link_or_file_is_not_a_home(self):
        self.home('real', ['f'])
        os.symlink('real', os.path.join(self.source, 'link'))
        self.put(os.path.join(self.source, 'plain'))
        self.refused('link', 'source_not_folder')
        self.refused('plain', 'source_not_folder')

    def test_the_target_is_not_mounted(self):
        self.home('anna', ['a', 'b'])
        self.put(os.path.join(self.copy, 'anna', 'stale'))
        self.mounted(False)
        self.refused('anna', 'not_mounted')
        self.assertEqual(self.ls(os.path.join(self.copy, 'anna')), ['stale'])

    def test_an_empty_mount_point_is_never_written_to(self):
        # Mounted according to the kernel, but the folder for the copies is not there.
        self.home('anna', ['a'])
        os.rmdir(self.copy)
        self.refused('anna', 'target_missing')
        self.assertEqual(os.listdir(self.mount), [])

    def test_the_copy_folder_must_be_inside_the_mount(self):
        self.home('anna', ['a'])
        elsewhere = os.path.join(self.tmp, 'elsewhere')
        os.mkdir(elsewhere)
        os.rmdir(self.copy)
        os.symlink(elsewhere, self.copy)
        self.refused('anna', 'target_outside')
        self.assertEqual(os.listdir(elsewhere), [])

    def test_names_that_differ_only_by_case(self):
        self.home('software', ['f'])
        self.put(os.path.join(self.copy, 'Software', 'other'))
        self.refused('software', 'case_conflict')
        self.assertEqual(self.ls(os.path.join(self.copy, 'Software')), ['other'])
        self.assertFalse(os.path.exists(os.path.join(self.copy, 'software')))
        # The same on the source side.
        self.home('Tools', ['f'])
        self.home('tools', ['f'])
        self.refused('tools', 'case_conflict')

    def test_the_copys_folder_is_a_link_or_file(self):
        self.home('anna', ['a'])
        outside = os.path.join(self.tmp, 'outside')
        os.mkdir(outside)
        os.symlink(outside, os.path.join(self.copy, 'anna'))
        self.refused('anna', 'target_not_folder')
        self.assertEqual(os.listdir(outside), [])

    def test_bad_names(self):
        self.home('anna', ['a'])
        os.mkdir(os.path.join(self.tmp, 'x'))
        self.put(os.path.join(self.tmp, 'x', 'f'))
        for name in ('../x', '..', '.', '', 'anna/..', 'anna/', '/etc', 'a\0b'):
            code, messages = self.sync(name)
            self.assertEqual(code, sync.EXIT_REFUSED, name)
            self.assertEqual(messages, [{'type': 'refused', 'reason': 'bad_name'}], name)
        self.refused('a\\b', 'name_not_storable')
        self.assertEqual(os.listdir(self.copy), [])
        self.assertEqual(os.listdir(os.path.join(self.tmp, 'x')), ['f'])

    def test_a_name_that_closes_the_pipe_or_never_comes(self):
        r, w = os.pipe()
        os.close(w)
        self.assertEqual(sync.run(self.conf, self.lock, os.getuid(), self.mountinfo, r, wait=1), sync.EXIT_STOPPED)
        os.close(r)

    def test_setup_problems(self):
        for body in ('source=relative\nmount=/m\ncopy=/m/c\n', f'source={self.source}\nmount={self.mount}\ncopy=/elsewhere\n',
                     f'source={self.source}/..\nmount={self.mount}\ncopy={self.copy}\n', 'nonsense\n'):
            with open(self.conf, 'w') as f:
                f.write(body)
            self.assertEqual(self.sync('anna')[0], sync.EXIT_CONFIG, body)
        self.write_conf()
        os.chmod(self.conf, 0o666)  # anyone could change it
        self.assertEqual(self.sync('anna')[0], sync.EXIT_CONFIG)
        os.chmod(self.conf, 0o644)
        os.remove(self.conf)
        self.assertEqual(self.sync('anna')[0], sync.EXIT_CONFIG)

    def test_the_helper_takes_no_arguments(self):
        import subprocess
        out = subprocess.run([sys.executable, '-B', HELPER, '--delete'], capture_output=True, text=True)
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('no arguments', out.stderr)


if __name__ == '__main__':
    unittest.main()
