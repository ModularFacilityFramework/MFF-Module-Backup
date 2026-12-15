// The base folder the counting helper is set to: the one line of its settings
// file, which only root can write. Everyone may read it, so no one has to type
// the folder in again. Same rules as the helper: a plain file, owned by root,
// not writable by group or others, one full path. Anything else gives null.
const fs = require('fs');
const path = require('path');

const CONFIG = '/etc/mff-home-usage.conf';

function readConfiguredBase(file = CONFIG, owner = 0) {
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.uid !== owner || (st.mode & 0o022) !== 0 || st.size > 4096) return null;
      const lines = fs.readFileSync(fd, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
      if (lines.length !== 1 || !path.isAbsolute(lines[0]) || path.resolve(lines[0]) !== lines[0]) return null;
      return lines[0];
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

module.exports = { readConfiguredBase, CONFIG };
