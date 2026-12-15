// The folders directly under the base folder, with their owners. Quick and
// needs no special rights: it looks at the folders themselves, never inside.
const fs = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');

// Owner id -> { userName, humanName } for every id that has an account.
function readAccounts(uids) {
  return new Promise((resolve, reject) => {
    execFile('getent', ['passwd', ...uids.map(String)], { timeout: 20000 }, (err, stdout) => {
      // 2: some of the ids have no account. The others are still printed.
      if (err && err.code !== 2) return reject(err);
      resolve(parsePasswd(stdout));
    });
  });
}

function parsePasswd(text) {
  const accounts = new Map();
  for (const line of text.split('\n')) {
    const [userName, , uid, , gecos = ''] = line.split(':');
    if (uid && !accounts.has(Number(uid))) {
      accounts.set(Number(uid), { userName, humanName: gecos.split(',')[0].trim() || null });
    }
  }
  return accounts;
}

async function listFolders(baseFolder, accountsOf = readAccounts) {
  const entries = await fs.readdir(baseFolder, { withFileTypes: true });
  const folders = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue; // a link to a folder is not one
    const { uid } = await fs.lstat(path.join(baseFolder, entry.name));
    folders.push({ name: entry.name, ownerUid: uid });
  }
  // An empty base folder means its disc is not there, not that everyone left.
  if (folders.length === 0) throw new Error('no folder found in the base folder');
  const accounts = await accountsOf([...new Set(folders.map(f => f.ownerUid))]);
  return folders.map(f => ({ ...f, userName: null, humanName: null, ...accounts.get(f.ownerUid) }));
}

module.exports = { listFolders, parsePasswd };
