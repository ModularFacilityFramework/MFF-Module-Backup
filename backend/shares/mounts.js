// Is a folder the mount point of a mounted share? Read from the kernel's own
// list, so an empty folder where a share should be is never taken for it.
const fs = require('fs');

function unescape(path) {
  return path.replace(/\\([0-7]{3})/g, (m, octal) => String.fromCharCode(parseInt(octal, 8)));
}

function parseMountInfo(text) {
  const mounts = new Map();
  for (const line of text.split('\n')) {
    const parts = line.split(' ');
    const dash = parts.indexOf('-');
    if (parts.length < 7 || dash < 6) continue;
    mounts.set(unescape(parts[4]), parts[dash + 1]);
  }
  return mounts; // mount point -> file system type
}

// The mount point's file system type, or null when nothing is mounted there.
function mountedType(mountPoint, file = '/proc/self/mountinfo') {
  try {
    return parseMountInfo(fs.readFileSync(file, 'utf8')).get(mountPoint) || null;
  } catch (err) {
    return null;
  }
}

module.exports = { mountedType, parseMountInfo };
