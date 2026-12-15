#!/usr/bin/python3 -I
"""Measure one folder on a network share: the length of its files and how many.

Started by the MFF module "backup" as an ordinary user, at the lowest CPU and
disc priority. It only reads: it lists folders and looks at each entry, it opens
no file, writes nothing and follows no link. One folder, given as the only
argument; "--flat" counts only the files directly in it.

Prints one JSON line when all of the folder was counted:
  {"type": "done", "bytes": 1234, "files": 5}
and exits 0. Any entry it cannot read prints
  {"type": "failed", "reason": "unreadable"}
and exits 1, so that a partial count is never mistaken for a full one.
It stops when its standard input closes (the backend went away).

Size is the length of the files, not the space used: a network share does not
report the space used reliably. Files are everything that is not a folder.
"""
import json
import os
import select
import stat
import sys
import time

PAUSE_EVERY = 200   # entries between two pauses
PAUSE = 0.01        # seconds: keeps the share's load low


def say(**message):
    print(json.dumps(message), flush=True)


class Watch:
    def __init__(self, fd):
        self.fd = fd
        self.last = time.monotonic()
        self.seen = 0

    def tick(self):
        self.seen += 1
        if self.seen % PAUSE_EVERY:
            return
        time.sleep(PAUSE)
        now = time.monotonic()
        if now - self.last < 1.0:
            return
        self.last = now
        if select.select([self.fd], [], [], 0)[0] and os.read(self.fd, 4096) == b'':
            raise SystemExit(2)


def measure(path, flat, watch):
    total = files = 0
    todo = [path]
    while todo:
        folder = todo.pop()
        with os.scandir(folder) as entries:
            for entry in entries:
                watch.tick()
                try:
                    st = entry.stat(follow_symlinks=False)
                except FileNotFoundError:
                    continue  # went away while we counted
                if stat.S_ISDIR(st.st_mode):
                    if not flat:
                        todo.append(entry.path)
                    continue
                total += st.st_size
                files += 1
        if flat:
            break
    return total, files


def main(argv, stdin_fd=0):
    flat = '--flat' in argv[1:2]
    args = argv[2:] if flat else argv[1:]
    if len(args) != 1:
        sys.exit('mff-share-walk takes one folder')
    try:
        os.setpriority(os.PRIO_PROCESS, 0, 19)
    except OSError:
        pass
    try:
        total, files = measure(args[0], flat, Watch(stdin_fd))
    except OSError as e:
        say(type='failed', reason='gone' if isinstance(e, (FileNotFoundError, NotADirectoryError)) else 'unreadable')
        return 1
    say(type='done', bytes=total, files=files)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
