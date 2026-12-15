// Everything the Home folders tab keeps in this module's database.
const SETTINGS = { baseFolder: 'base_folder', days: 'count_days', time: 'count_time', savedAt: 'saved_at' };

module.exports = function createStore(pool) {
  async function withConnection(work) {
    const conn = await pool.getConnection();
    try {
      return await work(conn);
    } finally {
      conn.release();
    }
  }

  async function inTransaction(work) {
    return withConnection(async conn => {
      await conn.beginTransaction();
      try {
        const result = await work(conn);
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      }
    });
  }

  const query = (sql, values) => withConnection(conn => conn.query(sql, values));

  return {
    // { baseFolder: '' , days: [1..7] (Monday = 1), time: 'HH:MM', savedAt: Date|null }
    async getSettings() {
      const rows = await query('SELECT name, value FROM backup_settings');
      const saved = Object.fromEntries(rows.map(r => [r.name, r.value]));
      return {
        baseFolder: saved[SETTINGS.baseFolder] || '',
        days: (saved[SETTINGS.days] || '').split(',').filter(Boolean).map(Number),
        time: saved[SETTINGS.time] || '02:00',
        savedAt: saved[SETTINGS.savedAt] ? new Date(Number(saved[SETTINGS.savedAt])) : null
      };
    },

    saveSettings({ baseFolder, days, time }, now) {
      const values = [
        [SETTINGS.baseFolder, baseFolder], [SETTINGS.days, days.join(',')],
        [SETTINGS.time, time], [SETTINGS.savedAt, String(now.getTime())]
      ];
      return inTransaction(conn => conn.batch(
        'INSERT INTO backup_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', values
      ));
    },

    listFolders(baseFolder) {
      return query(
        `SELECT id, folder_name, owner_uid, user_name, human_name, housekeeping, size_bytes, file_count,
                measured_at, count_problem
           FROM backup_home_folders WHERE base_folder = ? AND present = 1 ORDER BY folder_name`,
        [baseFolder]
      );
    },

    // folders: every folder there is now. One that is gone keeps only its
    // house-keeping mark, in case it comes back.
    saveFolders(baseFolder, folders) {
      return inTransaction(async conn => {
        await conn.query(
          `UPDATE backup_home_folders
              SET present = 0, size_bytes = NULL, file_count = NULL, measured_at = NULL, count_problem = NULL
            WHERE base_folder = ? AND folder_name NOT IN (?)`,
          [baseFolder, folders.map(f => f.name)]
        );
        await conn.batch(
          `INSERT INTO backup_home_folders (base_folder, folder_name, owner_uid, user_name, human_name)
           VALUES (?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE present = 1, owner_uid = VALUES(owner_uid),
             user_name = VALUES(user_name), human_name = VALUES(human_name)`,
          folders.map(f => [baseFolder, f.name, f.ownerUid, f.userName, f.humanName])
        );
      });
    },

    async setHousekeeping(id, housekeeping) {
      const result = await query(
        'UPDATE backup_home_folders SET housekeeping = ? WHERE id = ? AND present = 1', [housekeeping ? 1 : 0, id]
      );
      return result.affectedRows > 0;
    },

    saveFigures(baseFolder, name, { bytes, files }, measuredAt) {
      return query(
        `UPDATE backup_home_folders SET size_bytes = ?, file_count = ?, measured_at = ?, count_problem = NULL
          WHERE base_folder = ? AND folder_name = ?`,
        [bytes, files, measuredAt, baseFolder, name]
      );
    },

    saveProblem(baseFolder, name, reason) {
      return query(
        'UPDATE backup_home_folders SET count_problem = ? WHERE base_folder = ? AND folder_name = ?',
        [reason, baseFolder, name]
      );
    },

    async startCount(startedAt) {
      const result = await query("INSERT INTO backup_home_counts (started_at, state) VALUES (?, 'running')", [startedAt]);
      return result.insertId;
    },

    saveProgress(id, { total, done, failed }) {
      return query(
        'UPDATE backup_home_counts SET folders_total = ?, folders_done = ?, folders_failed = ? WHERE id = ?',
        [total, done, failed, id]
      );
    },

    // The helper says another count already holds its lock: that one is running.
    finishCount(id, { state, reason }, finishedAt) {
      if (state === 'failed' && reason === 'busy') [state, reason] = ['busy', null];
      return query(
        'UPDATE backup_home_counts SET state = ?, reason = ?, finished_at = ? WHERE id = ?',
        [state, reason || null, finishedAt, id]
      );
    },

    async lastCount() {
      const rows = await query(
        `SELECT started_at, finished_at, state, reason, folders_total, folders_done, folders_failed
           FROM backup_home_counts ORDER BY id DESC LIMIT 1`
      );
      return rows[0] || null;
    },

    // A count that was running when the backend stopped is not running any more.
    closeInterruptedCounts() {
      return query("UPDATE backup_home_counts SET state = 'interrupted' WHERE state = 'running'");
    }
  };
};
