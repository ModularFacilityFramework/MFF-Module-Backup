"""A real mount inside a made-up home, for both helpers.

A mount needs a private mount namespace (`unshare -rm`, no real root). The
tests run themselves again inside one; where that is not allowed they are
skipped. Nothing is mounted outside the namespace.
"""
import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from importlib.machinery import SourceFileLoader

HERE = os.path.dirname(os.path.abspath(__file__))
INSIDE = os.environ.get('MFF_TEST_NAMESPACE') == '1'


def load(name, file):
    loader = SourceFileLoader(name, os.path.join(os.path.dirname(HERE), file))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(name, loader))
    loader.exec_module(module)
    return module


def namespace_works():
    try:
        out = subprocess.run(['unshare', '-rm', 'sh', '-c', 'mkdir -p /tmp/.mff-probe-$$ && mount -t tmpfs tmpfs /tmp/.mff-probe-$$ && umount /tmp/.mff-probe-$$; rmdir /tmp/.mff-probe-$$'],
                             capture_output=True, timeout=20)
        return out.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


class Outside(unittest.TestCase):
    @unittest.skipIf(INSIDE, 'already inside')
    def test_in_a_private_mount_namespace(self):
        if not namespace_works():
            self.skipTest('no private mount namespace here')
        env = dict(os.environ, MFF_TEST_NAMESPACE='1')
        out = subprocess.run(['unshare', '-rm', sys.executable, '-B', os.path.abspath(__file__), 'RealMounts', '-v'],
                             capture_output=True, text=True, env=env, timeout=120)
        self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
        self.assertIn('OK', out.stderr)


@unittest.skipUnless(INSIDE, 'runs inside the namespace')
class RealMounts(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.source = os.path.join(self.tmp, 'homes')
        self.copy = os.path.join(self.tmp, 'share', 'homes')
        self.h = os.path.join(self.source, 'anna', 'hdrive')  # a University H drive, mounted inside a home
        for d in (self.h, self.copy):
            os.makedirs(d)
        with open(os.path.join(self.source, 'anna', 'own'), 'w') as f:
            f.write('own file')
        subprocess.run(['mount', '-t', 'tmpfs', 'tmpfs', self.h], check=True)
        self.addCleanup(subprocess.run, ['umount', self.h])
        with open(os.path.join(self.h, 'from-the-mount'), 'w') as f:
            f.write('x' * 5000)
        os.makedirs(os.path.join(self.h, 'deep'))
        with open(os.path.join(self.h, 'deep', 'more'), 'w') as f:
            f.write('y')
        self.assertNotEqual(os.stat(self.h).st_dev, os.stat(os.path.join(self.source, 'anna')).st_dev)

    def sync(self, name):
        sync = load('sbl01_sync', 'mff-sbl01-sync')
        conf = os.path.join(self.tmp, 'conf')
        mount = os.path.join(self.tmp, 'share')
        with open(conf, 'w') as f:
            f.write(f'source={self.source}\nmount={mount}\ncopy={self.copy}\n')
        os.chmod(conf, 0o644)
        info = os.path.join(self.tmp, 'mountinfo')
        with open(info, 'w') as f:  # the share is "mounted" for the helper's check
            f.write(f'40 22 0:40 / {mount} rw - cifs //s/x rw\n')
        r, w = os.pipe()
        os.write(w, f'{name}\ngo\n'.encode())
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = sync.run(conf, os.path.join(self.tmp, 'lock'), os.getuid(), info, r, priority=False, wait=5)
        os.close(w)
        os.close(r)
        return code, [json.loads(line) for line in out.getvalue().splitlines()]

    def names(self, folder):
        found = []
        for root, dirs, files in os.walk(folder):
            found += [os.path.relpath(os.path.join(root, n), folder) for n in dirs + files]
        return sorted(found)

    def test_the_sync_stays_on_the_homes_disc(self):
        code, messages = self.sync('anna')
        self.assertEqual(code, 0)
        end = messages[-1]
        self.assertEqual((end['code'], end['readErrors'], end['deletesSkipped']), (0, 0, False))
        # The mount's folder is made, nothing from inside it is copied.
        self.assertEqual(self.names(os.path.join(self.copy, 'anna')), ['hdrive', 'own'])

    def test_the_delete_step_and_a_mount(self):
        # What an earlier sync (before this rule) or a hand copy left on the second server.
        old = os.path.join(self.copy, 'anna')
        os.makedirs(os.path.join(old, 'hdrive', 'sub'))
        for rel in ('hdrive/sub/from-an-old-copy', 'hdrive/from-the-mount', 'removed-at-source'):
            with open(os.path.join(old, rel), 'w') as f:
                f.write('old')
        code, messages = self.sync('anna')
        self.assertEqual(code, 0)
        self.assertEqual(messages[-1]['code'], 0)
        left = self.names(old)
        self.assertNotIn('removed-at-source', left)  # a gone file elsewhere in the home is deleted as usual
        self.assertIn('own', left)
        # rsync does not touch what is inside a mount point: neither copies into it, nor deletes in it.
        self.assertIn('hdrive/sub/from-an-old-copy', left)
        self.assertEqual(open(os.path.join(old, 'hdrive', 'from-the-mount')).read(), 'old')
        self.assertNotIn('hdrive/deep/more', left)

    def test_a_home_that_is_only_a_mount_is_not_empty_but_copies_nothing_from_it(self):
        only = os.path.join(self.source, 'bo', 'hdrive')
        os.makedirs(only)
        subprocess.run(['mount', '-t', 'tmpfs', 'tmpfs', only], check=True)
        self.addCleanup(subprocess.run, ['umount', only])
        with open(os.path.join(only, 'f'), 'w') as f:
            f.write('x')
        code, messages = self.sync('bo')
        self.assertEqual(code, 0)
        self.assertEqual(self.names(os.path.join(self.copy, 'bo')), ['hdrive'])

    def test_the_count_leaves_a_mount_out(self):
        usage = load('home_usage', 'mff-home-usage')
        fd = os.open(self.source, usage.DIR_FLAGS)
        try:
            device = os.fstat(fd).st_dev
            # Found by the kernel's own list, as in production.
            real = usage.measure(fd, self.source, 'anna', device, usage.Mounts(), lambda: None)
            # And by the disc alone, as the second line of defence.
            nameless = usage.Mounts()
            nameless.paths, nameless.names = set(), set()
            by_disc = usage.measure(fd, self.source, 'anna', device, nameless, lambda: None)
        finally:
            os.close(fd)
        self.assertEqual(real[1], 1)  # only the file in the home itself
        self.assertEqual(by_disc[1], 1)
        self.assertEqual(real, by_disc)
        self.assertLess(real[0], 5000 + 4096)  # the mount's 5000-byte file is not in it


if __name__ == '__main__':
    unittest.main()
