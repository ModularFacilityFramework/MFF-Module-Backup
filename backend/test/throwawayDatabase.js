// A MariaDB of our own in a temporary folder, gone after the tests. It listens
// on a socket in that folder only. Returns null where MariaDB is not installed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const mariadb = require('mariadb');

module.exports = async function startDatabase() {
  const server = ['/usr/sbin/mariadbd', '/usr/libexec/mariadbd'].find(p => fs.existsSync(p));
  if (!server) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-backup-db-'));
  const data = path.join(dir, 'data');
  const socketPath = path.join(dir, 's');
  execFileSync('mariadb-install-db', ['--no-defaults', `--datadir=${data}`, '--auth-root-authentication-method=normal', '--skip-test-db'], { stdio: 'ignore' });
  const child = spawn(server, ['--no-defaults', `--datadir=${data}`, `--socket=${socketPath}`, '--skip-networking', `--pid-file=${dir}/pid`], { stdio: 'ignore' });
  const exited = new Promise(resolve => { child.on('close', resolve); });

  const user = { socketPath, user: 'root', bigIntAsNumber: true, insertIdAsNumber: true };
  for (let i = 0; ; i += 1) {
    try {
      const conn = await mariadb.createConnection({ ...user, multipleStatements: true });
      await conn.query('CREATE DATABASE t');
      await conn.query(`USE t; ${fs.readFileSync(path.join(__dirname, '../db/schema.sql'), 'utf8')}`);
      await conn.end();
      break;
    } catch (err) {
      if (i > 100) throw err;
      await new Promise(resolve => { setTimeout(resolve, 100); });
    }
  }
  const pool = mariadb.createPool({ ...user, database: 't', connectionLimit: 5 });
  return {
    pool,
    async stop() {
      await pool.end();
      child.kill();
      await exited;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
};
