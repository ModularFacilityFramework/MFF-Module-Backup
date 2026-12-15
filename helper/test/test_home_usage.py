"""Tests of mff-home-usage on made-up folder trees. No root needed."""
import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from importlib.machinery import SourceFileLoader

HELPER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'mff-home-usage')
sys.dont_write_bytecode = True
loader = SourceFileLoader('home_usage', HELPER)
usage = importlib.util.module_from_spec(importlib.util.spec_from_loader('home_usage', loader))
loader.exec_module(usage)


class Tree(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.base = os.path.join(self.tmp, 'homes')
        os.mkdir(self.base)

    def file(self, path, size=5000):
        path = os.path.join(self.base, path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as f:
            f.write(b'x' * size)
        return path

    def measure(self, name, check=lambda: None, mounts=None):
        fd = os.open(self.base, usage.DIR_FLAGS)
        try:
            return usage.measure(fd, self.base, name, os.fstat(fd).st_dev, mounts or usage.Mounts(), check)
        finally:
            os.close(fd)

    def du(self, name):
        out = subprocess.run(['du', '-s', '--block-size=1', name], cwd=self.base, capture_output=True, text=True, check=True)
        return int(out.stdout.split()[0])

    def script(self):
        """The helper with test paths, as a program of its own."""
        conf = os.path.join(self.tmp, 'conf')
        with open(conf, 'w') as f:
            f.write(f'# comment\n{self.base}\n')
        os.chmod(conf, 0o644)
        code = textwrap.dedent(f'''
            import importlib.util, sys
            from importlib.machinery import SourceFileLoader
            sys.dont_write_bytecode = True
            l = SourceFileLoader('home_usage', {HELPER!r})
            m = importlib.util.module_from_spec(importlib.util.spec_from_loader('home_usage', l)); l.exec_module(m)
            sys.exit(m.run({conf!r}, {os.path.join(self.tmp, 'lock')!r}, {os.getuid()}, 0))
        ''')
        return [sys.executable, '-c', code]


class Measure(Tree):
    def test_size_and_files_match_du(self):
        for i in range(30):
            self.file(f'a/d{i % 3}/s{i % 5}/f{i}', 1000 * i)
        self.assertEqual(self.measure('a'), (self.du('a'), 30))

    def test_disc_space_not_file_length(self):
        with open(self.file('a/sparse', 0), 'r+b') as f:
            f.truncate(10 ** 9)
        size, files = self.measure('a')
        self.assertEqual(files, 1)
        self.assertLess(size, 10 ** 6)

    def test_hard_links_count_once(self):
        one = self.file('a/one', 100000)
        os.link(one, os.path.join(self.base, 'a/two'))
        os.mkdir(os.path.join(self.base, 'a/sub'))
        os.link(one, os.path.join(self.base, 'a/sub/three'))
        self.assertEqual(self.measure('a'), (self.du('a'), 1))

    def test_links_are_not_followed(self):
        self.file('big/f', 500000)
        self.file('a/f', 10)
        os.symlink(os.path.join(self.base, 'big'), os.path.join(self.base, 'a/to_folder'))
        os.symlink('..', os.path.join(self.base, 'a/loop'))
        os.symlink('/nowhere', os.path.join(self.base, 'a/broken'))
        self.assertEqual(self.measure('a'), (self.du('a'), 4))  # the links themselves are files

    @unittest.skipIf(os.getuid() == 0, 'root can read everything')
    def test_unreadable_subfolder_fails_the_folder(self):
        self.file('a/private/f')
        private = os.path.join(self.base, 'a/private')
        os.chmod(private, 0)
        self.addCleanup(os.chmod, private, 0o700)
        with self.assertRaises(usage.Failed) as e:
            self.measure('a')
        self.assertEqual(str(e.exception), 'unreadable')

    def test_mount_point_is_skipped_untouched(self):
        self.file('a/f', 10)
        self.file('a/mnt/hidden', 500000)
        mounts = usage.Mounts()
        mounts.paths = {os.path.join(self.base, 'a/mnt')}
        mounts.names = {'mnt'}
        self.assertEqual(self.measure('a', mounts=mounts)[1], 1)

    def test_other_disc_is_not_entered(self):
        self.file('a/f')
        fd = os.open(self.base, usage.DIR_FLAGS)
        self.addCleanup(os.close, fd)
        with self.assertRaises(usage.Failed) as e:
            usage.measure(fd, self.base, 'a', -1, usage.Mounts(), lambda: None)
        self.assertEqual(str(e.exception), 'other_disc')

    def test_deep_tree(self):
        path = os.path.join(self.base, 'a')
        os.mkdir(path)
        fd = os.open(path, usage.DIR_FLAGS)
        for _ in range(600):  # far longer than the system's longest path
            os.mkdir('deep_folder_name', dir_fd=fd)
            child = os.open('deep_folder_name', usage.DIR_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
        os.close(os.open('f', os.O_CREAT | os.O_WRONLY, dir_fd=fd))
        os.close(fd)
        self.assertEqual(self.measure('a')[1], 1)

    def test_no_open_folder_is_left_behind(self):
        self.file('a/b/c/f')
        before = len(os.listdir('/proc/self/fd'))
        self.measure('a')

        def stop():
            raise usage.Stopped()
        with self.assertRaises(usage.Stopped):
            self.measure('a', check=stop)
        self.assertEqual(len(os.listdir('/proc/self/fd')), before)


class Config(Tree):
    def write(self, text, mode=0o644):
        path = os.path.join(self.tmp, 'c')
        with open(path, 'w') as f:
            f.write(text)
        os.chmod(path, mode)
        return path

    def test_reads_one_path(self):
        self.assertEqual(usage.read_base(self.write('# x\n/srv/homes\n'), os.getuid()), '/srv/homes')

    def test_refuses_unsafe_files_and_paths(self):
        me = os.getuid()
        for text, mode, owner in [('/srv\n', 0o666, me), ('/srv\n', 0o644, me + 1), ('srv\n', 0o644, me),
                                  ('/srv/../etc\n', 0o644, me), ('/a\n/b\n', 0o644, me), ('', 0o644, me)]:
            with self.subTest(text=text, mode=mode), self.assertRaises(ValueError):
                usage.read_base(self.write(text, mode), owner)

    def test_takes_no_arguments(self):
        done = subprocess.run([sys.executable, HELPER, '/etc'], capture_output=True, text=True)
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(done.stdout, '')


class Program(Tree):
    def start(self):
        return subprocess.Popen(self.script(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

    def test_whole_run(self):
        self.file('a/f')
        self.file('b/x/f')
        self.file('not_a_folder')
        os.symlink('a', os.path.join(self.base, 'link'))
        p = self.start()
        lines = [json.loads(line) for line in p.stdout]
        p.communicate()
        self.assertEqual(p.returncode, 0)
        self.assertEqual(lines, [
            {'type': 'begin', 'base': self.base, 'folders': 2},
            {'type': 'folder', 'name': 'a', 'bytes': self.du('a'), 'files': 1},
            {'type': 'folder', 'name': 'b', 'bytes': self.du('b'), 'files': 1},
            {'type': 'end'}])

    def test_root_counts_private_folders(self):
        """As root of a user namespace, which passes by file permissions like real root."""
        root = ['unshare', '-r']
        if subprocess.run([*root, 'true'], capture_output=True).returncode:
            self.skipTest('no user namespaces here')
        self.file('a/private/f', 100000)
        private = os.path.join(self.base, 'a/private')
        size = self.du('a')
        os.chmod(private, 0)
        self.addCleanup(os.chmod, private, 0o700)
        code = self.script()
        code[-1] = code[-1].replace(f', {os.getuid()}, 0)', ', 0, 0)')
        p = subprocess.Popen([*root, *code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        lines = [json.loads(line) for line in p.stdout]
        p.communicate()
        self.assertIn({'type': 'folder', 'name': 'a', 'bytes': size, 'files': 1}, lines)

    def test_stops_when_the_caller_goes_away(self):
        for i in range(50):
            self.file(f'a/d{i}/f')
        p = self.start()
        p.stdin.close()
        out = p.stdout.read()
        p.wait(timeout=20)
        self.assertEqual(p.returncode, usage.EXIT_STOPPED)
        self.assertNotIn('"folder"', out)
        self.assertNotIn('"end"', out)
        p.stdout.close(), p.stderr.close()

    def test_one_at_a_time(self):
        import fcntl
        with open(os.path.join(self.tmp, 'lock'), 'w') as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            p = self.start()
            p.communicate()
            self.assertEqual(p.returncode, usage.EXIT_BUSY)

    def test_missing_config(self):
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(usage.run(os.path.join(self.tmp, 'none')), usage.EXIT_CONFIG)


if __name__ == '__main__':
    unittest.main()
