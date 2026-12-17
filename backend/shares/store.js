// Everything the file share and second server tables keep in this module's database.
const NAMES = {
  fileShareBase: 'sbldata_base', mirrorMount: 'sbl01_mount', mirrorCopy: 'sbl01_copy',
  days: 'share_days', time: 'share_time', savedAt: 'share_saved_at'
};

module.exports = function createShareStore(pool) {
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
    // { fileShareBase, mirrorMount, mirrorCopy, days: [1..7], time: 'HH:MM', savedAt }
    async getSettings() {
      const rows = await query('SELECT name, value FROM backup_settings');
      const saved = Object.fromEntries(rows.map(r => [r.name, r.value]));
      return {
        fileShareBase: saved[NAMES.fileShareBase] || '',
        mirrorMount: saved[NAMES.mirrorMount] || '',
        mirrorCopy: saved[NAMES.mirrorCopy] || '',
        days: (saved[NAMES.days] || '').split(',').filter(Boolean).map(Number),
        time: saved[NAMES.time] || '03:00',
        savedAt: saved[NAMES.savedAt] ? new Date(Number(saved[NAMES.savedAt])) : null
      };
    },

    saveSettings({ fileShareBase, mirrorMount, mirrorCopy, days, time }, now) {
      const values = [
        [NAMES.fileShareBase, fileShareBase], [NAMES.mirrorMount, mirrorMount], [NAMES.mirrorCopy, mirrorCopy],
        [NAMES.days, days.join(',')], [NAMES.time, time], [NAMES.savedAt, String(now.getTime())]
      ];
      return inTransaction(conn => conn.batch(
        'INSERT INTO backup_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', values
      ));
    },

    // ---- the file share ----
    listItems(base) {
      return query(
        `SELECT id, kind, rel_path, group_name, folder_name, user_name, human_name, size_bytes, file_count,
                measured_at, count_problem
           FROM backup_share_items WHERE base_folder = ? AND present = 1`, [base]
      );
    },

    // items: everything there is now. One that is gone loses its figures.
    saveItems(base, items) {
      return inTransaction(async conn => {
        await conn.query('UPDATE backup_share_items SET present = 0 WHERE base_folder = ? AND present = 1', [base]);
        await conn.batch(
          `INSERT INTO backup_share_items (base_folder, kind, rel_path, group_name, folder_name, user_name, human_name)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE present = 1, group_name = VALUES(group_name), folder_name = VALUES(folder_name),
             user_name = VALUES(user_name), human_name = VALUES(human_name)`,
          items.map(i => [base, i.kind, i.relPath, i.group, i.folder, i.userName, i.humanName])
        );
        await conn.query(
          `UPDATE backup_share_items SET size_bytes = NULL, file_count = NULL, measured_at = NULL, count_problem = NULL
            WHERE base_folder = ? AND present = 0`, [base]
        );
      });
    },

    // Never measured first, then the longest ago, so that a count that was cut
    // off is carried on by the next one.
    itemsToCount(base) {
      return query(
        `SELECT id, kind, rel_path FROM backup_share_items WHERE base_folder = ? AND present = 1
          ORDER BY measured_at IS NOT NULL, measured_at, id`, [base]
      );
    },

    saveItemFigures(id, { bytes, files }, at) {
      return query(
        'UPDATE backup_share_items SET size_bytes = ?, file_count = ?, measured_at = ?, count_problem = NULL WHERE id = ?',
        [bytes, files, at, id]
      );
    },

    saveItemProblem(id, reason) {
      return query('UPDATE backup_share_items SET count_problem = ? WHERE id = ?', [reason, id]);
    },

    // ---- counts ----
    async startCount(area, at) {
      const r = await query("INSERT INTO backup_share_counts (area, started_at, state) VALUES (?, ?, 'running')", [area, at]);
      return r.insertId;
    },

    saveCountProgress(id, { total, done, failed }) {
      return query(
        'UPDATE backup_share_counts SET folders_total = ?, folders_done = ?, folders_failed = ? WHERE id = ?',
        [total, done, failed, id]
      );
    },

    finishCount(id, { state, reason }, at) {
      return query('UPDATE backup_share_counts SET state = ?, reason = ?, finished_at = ? WHERE id = ?', [state, reason || null, at, id]);
    },

    async lastCount(area) {
      const rows = await query(
        `SELECT started_at, finished_at, state, reason, folders_total, folders_done, folders_failed
           FROM backup_share_counts WHERE area = ? ORDER BY id DESC LIMIT 1`, [area]
      );
      return rows[0] || null;
    },

    closeInterruptedCounts() {
      return query("UPDATE backup_share_counts SET state = 'interrupted' WHERE state = 'running'");
    },

    // ---- the second storage server ----
    listMirror() {
      return query(
        `SELECT id, folder_name, on_target, size_bytes, file_count, measured_at, count_problem, last_sync_at, run_at,
                run_state, run_reason, not_copied, read_errors, deletes_skipped
           FROM backup_sbl01_folders`
      );
    },

    // names: every folder in the copy now. One that is gone keeps what was done
    // to it, and loses its size.
    saveTargetFolders(names) {
      return inTransaction(async conn => {
        await conn.query('UPDATE backup_sbl01_folders SET on_target = 0 WHERE on_target = 1');
        await conn.batch(
          'INSERT INTO backup_sbl01_folders (folder_name) VALUES (?) ON DUPLICATE KEY UPDATE on_target = 1',
          names.map(n => [n])
        );
        await conn.query(
          `UPDATE backup_sbl01_folders SET size_bytes = NULL, file_count = NULL, measured_at = NULL, count_problem = NULL
            WHERE on_target = 0`
        );
      });
    },

    saveMirrorFigures(name, { bytes, files }, at) {
      return query(
        `INSERT INTO backup_sbl01_folders (folder_name, size_bytes, file_count, measured_at)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE on_target = 1, size_bytes = VALUES(size_bytes), file_count = VALUES(file_count),
           measured_at = VALUES(measured_at), count_problem = NULL`,
        [name, bytes, files, at]
      );
    },

    saveMirrorProblem(name, reason) {
      return query('UPDATE backup_sbl01_folders SET count_problem = ? WHERE folder_name = ?', [reason, name]);
    },

    // What a sync did. last_sync_at is set, and the folder counts as being on the second server, only when it is now a full copy.
    saveRun(name, { state, reason = null, notCopied = 0, readErrors = 0, deletesSkipped = false, complete }, at) {
      return query(
        `INSERT INTO backup_sbl01_folders (folder_name, run_at, run_state, run_reason, not_copied, read_errors,
                                           deletes_skipped, on_target, last_sync_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, IF(?, ?, NULL))
         ON DUPLICATE KEY UPDATE on_target = IF(?, 1, on_target), run_at = VALUES(run_at), run_state = VALUES(run_state), run_reason = VALUES(run_reason),
           not_copied = VALUES(not_copied), read_errors = VALUES(read_errors),
           deletes_skipped = VALUES(deletes_skipped), last_sync_at = IF(?, VALUES(last_sync_at), last_sync_at)`,
        [name, at, state, reason, notCopied, readErrors, deletesSkipped ? 1 : 0, complete ? 1 : 0, complete ? 1 : 0, at,
          complete ? 1 : 0, complete ? 1 : 0]
      );
    },

    // ---- the queue ----
    // false when this folder is already waiting or running.
    async enqueue(name, user, at) {
      const r = await query(
        'INSERT IGNORE INTO backup_sync_queue (folder_name, requested_by, requested_at) VALUES (?, ?, ?)', [name, user, at]
      );
      return r.affectedRows > 0;
    },

    listQueue() {
      return query(
        `SELECT id, folder_name, state, requested_by, requested_at, started_at, progress_bytes, progress_files,
                progress_percent FROM backup_sync_queue ORDER BY id`
      );
    },

    async nextQueued() {
      const rows = await query("SELECT id, folder_name FROM backup_sync_queue WHERE state = 'queued' ORDER BY id LIMIT 1");
      return rows[0] || null;
    },

    markRunning(id, at) {
      return query(
        `UPDATE backup_sync_queue SET state = 'running', started_at = ?, progress_bytes = NULL, progress_files = NULL,
                progress_percent = NULL WHERE id = ?`, [at, id]
      );
    },

    saveSyncProgress(id, { bytes, files, percent }) {
      return query(
        'UPDATE backup_sync_queue SET progress_bytes = ?, progress_files = ?, progress_percent = ? WHERE id = ?',
        [bytes, files, percent, id]
      );
    },

    leaveQueue(id) {
      return query('DELETE FROM backup_sync_queue WHERE id = ?', [id]);
    },

    // A waiting sync is simply taken out. false: it is not waiting (running, or not there).
    async cancelWaiting(name) {
      const r = await query("DELETE FROM backup_sync_queue WHERE folder_name = ? AND state = 'queued'", [name]);
      return r.affectedRows > 0;
    },

    // The one that was running when the backend stopped is not running any
    // more: its folder is named so it can be marked, and it leaves the queue.
    async takeInterruptedSyncs() {
      const rows = await query("SELECT id, folder_name FROM backup_sync_queue WHERE state = 'running'");
      if (rows.length) await query("DELETE FROM backup_sync_queue WHERE state = 'running'");
      return rows;
    }
  };
};
