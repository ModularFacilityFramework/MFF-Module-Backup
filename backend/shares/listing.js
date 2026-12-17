// What is on the file share, found by reading folder names only. Quick, and it never
// looks inside a person folder.
const fs = require('fs/promises');
const path = require('path');
const { parsePersonFolder } = require('./names');

const ALUMNI = 'alumni';
const OS_BACKUP = 'os_backup';

const dirs = entries => entries.filter(e => e.isDirectory()).map(e => e.name).sort();
const hasLoose = entries => entries.some(e => !e.isDirectory());

// Every item to show, or an error: a part that cannot be read must not look like
// a part that is empty.
async function listShare(base) {
  const items = [];
  const top = await fs.readdir(base, { withFileTypes: true });
  for (const name of dirs(top)) {
    if (name === ALUMNI) {
      const root = await fs.readdir(path.join(base, name), { withFileTypes: true });
      if (hasLoose(root)) items.push({ kind: 'loose', relPath: ALUMNI, group: null, folder: '', userName: null, humanName: null });
      for (const group of dirs(root)) {
        const inside = await fs.readdir(path.join(base, name, group), { withFileTypes: true });
        if (hasLoose(inside)) {
          items.push({ kind: 'loose', relPath: `${name}/${group}`, group, folder: '', userName: null, humanName: null });
        }
        for (const person of dirs(inside)) {
          items.push({ kind: 'person', relPath: `${name}/${group}/${person}`, group, folder: person, ...parsePersonFolder(person) });
        }
      }
    } else if (name === OS_BACKUP) {
      const inside = await fs.readdir(path.join(base, name), { withFileTypes: true });
      if (hasLoose(inside)) items.push({ kind: 'loose', relPath: OS_BACKUP, group: null, folder: '', userName: null, humanName: null });
      for (const child of dirs(inside)) {
        items.push({ kind: 'os_backup', relPath: `${name}/${child}`, group: null, folder: child, userName: null, humanName: null });
      }
    } else {
      items.push({ kind: 'top', relPath: name, group: null, folder: name, userName: null, humanName: null });
    }
  }
  // An empty share is a share that is not really there, not one that was emptied.
  if (items.length === 0) throw new Error('nothing found on the share');
  return items;
}

module.exports = { listShare };
