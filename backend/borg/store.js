// Everything the Borg tab keeps in this module's database.
module.exports = function createBorgStore(pool) {
  async function withConnection(work) {
    const conn = await pool.getConnection();
    try {
      return await work(conn);
    } finally {
      conn.release();
    }
  }
  const query = (sql, values) => withConnection(conn => conn.query(sql, values));

  const toBorg = r => ({
    id: r.id, name: r.name, mode: r.mode, sources: JSON.parse(r.sources), excludes: JSON.parse(r.excludes),
    repo: r.repo_path, compression: r.compression, prefix: r.name_prefix,
    keepDaily: r.keep_daily, keepWeekly: r.keep_weekly, keepMonthly: r.keep_monthly
  });
  const parse = text => (text ? JSON.parse(text) : null);

  return {
    async listBorgs() {
      return (await query('SELECT * FROM backup_borgs ORDER BY id')).map(toBorg);
    },

    async getBorg(id) {
      const rows = await query('SELECT * FROM backup_borgs WHERE id = ?', [id]);
      return rows[0] ? toBorg(rows[0]) : null;
    },

    // false: that name is taken.
    async addBorg(b) {
      try {
        const r = await query(
          `INSERT INTO backup_borgs (name, mode, sources, excludes, repo_path, compression, name_prefix, keep_daily, keep_weekly, keep_monthly)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [b.name, b.mode, JSON.stringify(b.sources), JSON.stringify(b.excludes), b.repo, b.compression, b.prefix,
            b.keepDaily, b.keepWeekly, b.keepMonthly]
        );
        return r.insertId;
      } catch (err) {
        if (err.errno === 1062) return false;
        throw err;
      }
    },

    async updateBorg(id, b) {
      try {
        const r = await query(
          `UPDATE backup_borgs SET name = ?, mode = ?, sources = ?, excludes = ?, repo_path = ?, compression = ?, name_prefix = ?,
                  keep_daily = ?, keep_weekly = ?, keep_monthly = ? WHERE id = ?`,
          [b.name, b.mode, JSON.stringify(b.sources), JSON.stringify(b.excludes), b.repo, b.compression, b.prefix,
            b.keepDaily, b.keepWeekly, b.keepMonthly, id]
        );
        return r.affectedRows > 0 ? true : null;
      } catch (err) {
        if (err.errno === 1062) return false;
        throw err;
      }
    },

    // true: this preset name is claimed now, for the first and only time.
    async claimPreset(name, at) {
      const r = await query('INSERT IGNORE INTO backup_borg_loaded (preset_name, loaded_at) VALUES (?, ?)', [name, at]);
      return r.affectedRows > 0;
    },

    async presetWasLoaded(name) {
      return (await query('SELECT 1 FROM backup_borg_loaded WHERE preset_name = ?', [name])).length > 0;
    },

    // ---- status ----
    async getStatus(borgId) {
      const rows = await query('SELECT * FROM backup_borg_status WHERE borg_id = ?', [borgId]);
      const r = rows[0];
      if (!r) return null;
      return {
        readAt: r.read_at, data: parse(r.data), goodAt: r.good_at, good: parse(r.good),
        readError: r.read_error, readErrorAt: r.read_error_at
      };
    },

    async saveStatus(borgId, data, at) {
      const hasList = Boolean(data.archives);
      // Every newest archive a read has shown is kept: the record of which nights
      // have a backup. Borg's times are local time without a zone.
      const newest = new Date((data.archives && data.archives.newest && data.archives.newest.time) || NaN);
      if (!Number.isNaN(newest.getTime())) {
        await query('INSERT IGNORE INTO backup_borg_seen (borg_id, archive_time) VALUES (?, ?)', [borgId, newest]);
      }
      return query(
        `INSERT INTO backup_borg_status (borg_id, read_at, data, good_at, good, read_error, read_error_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL)
         ON DUPLICATE KEY UPDATE read_at = VALUES(read_at), data = VALUES(data), read_error = NULL, read_error_at = NULL,
           good_at = IF(?, VALUES(good_at), good_at), good = IF(?, VALUES(good), good)`,
        [borgId, at, JSON.stringify(data), hasList ? at : null, hasList ? JSON.stringify(data) : null, hasList ? 1 : 0, hasList ? 1 : 0]
      );
    },

    saveReadError(borgId, reason, at) {
      return query(
        `INSERT INTO backup_borg_status (borg_id, read_error, read_error_at) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE read_error = VALUES(read_error), read_error_at = VALUES(read_error_at)`,
        [borgId, reason, at]
      );
    },

    // ---- for the daily report ----
    // The archive times since `from`, and each Borg's latest one however old.
    seenSince(from) {
      return query(
        `SELECT borg_id, archive_time FROM backup_borg_seen WHERE archive_time >= ?
          UNION SELECT borg_id, MAX(archive_time) FROM backup_borg_seen GROUP BY borg_id`,
        [from]
      );
    },

    finishedRuns(from, to) {
      return query(
        `SELECT borg_id, state, reason, finished_at FROM backup_borg_runs
          WHERE open_key IS NULL AND finished_at >= ? AND finished_at < ?`,
        [from, to]
      );
    },

    // ---- runs ----
    // false: this Borg already has a run waiting or running.
    async enqueue(borgId, user, at) {
      const r = await query(
        "INSERT IGNORE INTO backup_borg_runs (borg_id, open_key, state, requested_by, requested_at) VALUES (?, ?, 'queued', ?, ?)",
        [borgId, borgId, user, at]
      );
      return r.affectedRows > 0;
    },

    async nextQueued() {
      const rows = await query("SELECT id, borg_id FROM backup_borg_runs WHERE state = 'queued' ORDER BY id LIMIT 1");
      return rows[0] || null;
    },

    markRunning(id, at) {
      return query("UPDATE backup_borg_runs SET state = 'running', started_at = ? WHERE id = ?", [at, id]);
    },

    saveProgress(id, { phase, files, original, log }) {
      return query(
        `UPDATE backup_borg_runs SET phase = COALESCE(?, phase), progress_files = COALESCE(?, progress_files),
                progress_original = COALESCE(?, progress_original), log_tail = COALESCE(?, log_tail) WHERE id = ?`,
        [phase || null, files === undefined ? null : files, original === undefined ? null : original, log === undefined ? null : log, id]
      );
    },

    finishRun(id, r, at) {
      return query(
        `UPDATE backup_borg_runs SET state = ?, reason = ?, open_key = NULL, finished_at = ?, create_rc = ?, prune_rc = ?,
                files = ?, original_bytes = ?, compressed_bytes = ?, dedup_bytes = ?, log_tail = COALESCE(?, log_tail) WHERE id = ?`,
        [r.state, r.reason || null, at, r.createRc ?? null, r.pruneRc ?? null, r.files ?? null, r.original ?? null,
          r.compressed ?? null, r.dedup ?? null, r.log ?? null, id]
      );
    },

    // A waiting run is simply taken out. false: it is not waiting.
    async cancelWaiting(borgId) {
      const r = await query("DELETE FROM backup_borg_runs WHERE borg_id = ? AND state = 'queued'", [borgId]);
      return r.affectedRows > 0;
    },

    // Runs that were running when the backend stopped are not running any more.
    async interruptRunning(at) {
      const rows = await query("SELECT id, borg_id FROM backup_borg_runs WHERE state = 'running'");
      if (rows.length) {
        await query("UPDATE backup_borg_runs SET state = 'interrupted', open_key = NULL, finished_at = ? WHERE state = 'running'", [at]);
      }
      return rows;
    },

    // The open run (waiting or running) and the last finished one, per Borg.
    async runsOverview() {
      const open = await query(
        `SELECT id, borg_id, state, requested_at, started_at, phase, progress_files, progress_original, log_tail
           FROM backup_borg_runs WHERE open_key IS NOT NULL ORDER BY id`
      );
      const last = await query(
        `SELECT r.borg_id, r.state, r.reason, r.started_at, r.finished_at, r.create_rc, r.prune_rc, r.files, r.original_bytes,
                r.compressed_bytes, r.dedup_bytes, r.log_tail
           FROM backup_borg_runs r
           JOIN (SELECT borg_id, MAX(id) id FROM backup_borg_runs WHERE open_key IS NULL GROUP BY borg_id) m ON m.id = r.id`
      );
      return { open, last };
    }
  };
};
