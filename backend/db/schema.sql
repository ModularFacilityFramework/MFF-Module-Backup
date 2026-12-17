-- This module's own tables. No migrations, ever - this file is the single
-- source of truth for this module's schema, edited directly. Every table is
-- prefixed with module.manifest.json's tablePrefix ("backup_").
--
-- Imported by mff-core into this module's own database at Install/Update time,
-- see docs/MFF-Core_module-database-provisioning.md.

-- Settings made on the Setup page: base_folder, count_days, count_time, saved_at.
CREATE TABLE IF NOT EXISTS backup_settings (
  name VARCHAR(64) PRIMARY KEY,
  value TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per folder directly under a base folder. The figures are those of the
-- folder's last complete count; a failed count only sets count_problem.
CREATE TABLE IF NOT EXISTS backup_home_folders (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  base_folder VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  folder_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  present TINYINT(1) NOT NULL DEFAULT 1,
  owner_uid BIGINT NOT NULL,
  -- From the server's accounts, not MFF's. NULL: no account has this id.
  user_name VARCHAR(255) NULL,
  human_name VARCHAR(255) NULL,
  -- Set by hand in the app, never worked out from the owner.
  housekeeping TINYINT(1) NOT NULL DEFAULT 0,
  size_bytes BIGINT NULL,
  file_count BIGINT NULL,
  measured_at TIMESTAMP NULL DEFAULT NULL,
  count_problem VARCHAR(32) NULL,
  UNIQUE KEY uq_base_folder (base_folder, folder_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per count of all folders. state: running, done, interrupted, failed, busy (another count was already
-- running on the server).
CREATE TABLE IF NOT EXISTS backup_home_counts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  started_at TIMESTAMP NULL DEFAULT NULL,
  finished_at TIMESTAMP NULL DEFAULT NULL,
  state VARCHAR(16) NOT NULL,
  reason VARCHAR(32) NULL,
  folders_total INT NULL,
  folders_done INT NOT NULL DEFAULT 0,
  folders_failed INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Settings of the two shares are in backup_settings too: sbldata_base,
-- sbl01_mount, sbl01_copy, share_days, share_time, share_saved_at.

-- What is on sbl-data: one row per person folder, one per folder in os_backup,
-- one per other top folder, and one per group for the loose files in it. The
-- figures are those of the last complete count; a failed count only sets
-- count_problem. Size is the length of the files.
-- kind: person, loose, os_backup, top.
CREATE TABLE IF NOT EXISTS backup_share_items (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  base_folder VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  kind VARCHAR(16) NOT NULL,
  rel_path VARCHAR(400) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  group_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  folder_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  user_name VARCHAR(255) NULL,
  human_name VARCHAR(255) NULL,
  present TINYINT(1) NOT NULL DEFAULT 1,
  size_bytes BIGINT NULL,
  file_count BIGINT NULL,
  measured_at TIMESTAMP NULL DEFAULT NULL,
  count_problem VARCHAR(32) NULL,
  UNIQUE KEY uq_share_item (base_folder, kind, rel_path)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per count of a share. area: sbldata or sbl01.
-- state: running, done, interrupted, failed.
CREATE TABLE IF NOT EXISTS backup_share_counts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  area VARCHAR(16) NOT NULL,
  started_at TIMESTAMP NULL DEFAULT NULL,
  finished_at TIMESTAMP NULL DEFAULT NULL,
  state VARCHAR(16) NOT NULL,
  reason VARCHAR(32) NULL,
  folders_total INT NULL,
  folders_done INT NOT NULL DEFAULT 0,
  folders_failed INT NOT NULL DEFAULT 0,
  KEY idx_area (area, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The folders in the copy on sbl01 (on_target = 1), and what was last done to
-- each one by a sync. A folder name is kept exactly as it is spelt there.
-- run_state: done, done_notcopied, read_error, failed, cancelled, interrupted.
CREATE TABLE IF NOT EXISTS backup_sbl01_folders (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  folder_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  on_target TINYINT(1) NOT NULL DEFAULT 1,
  size_bytes BIGINT NULL,
  file_count BIGINT NULL,
  measured_at TIMESTAMP NULL DEFAULT NULL,
  count_problem VARCHAR(32) NULL,
  last_sync_at TIMESTAMP NULL DEFAULT NULL,
  run_at TIMESTAMP NULL DEFAULT NULL,
  run_state VARCHAR(16) NULL,
  run_reason VARCHAR(32) NULL,
  not_copied INT NOT NULL DEFAULT 0,
  read_errors INT NOT NULL DEFAULT 0,
  deletes_skipped TINYINT(1) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_sbl01_folder (folder_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The syncs waiting and the one running, oldest first. One row per folder, so
-- that a second click on the same folder waits behind the first and is not
-- queued twice. Kept in the database so the queue survives a backend restart.
-- progress_* are for the running one only.
CREATE TABLE IF NOT EXISTS backup_sync_queue (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  folder_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'queued',
  requested_by VARCHAR(255) NULL,
  requested_at TIMESTAMP NULL DEFAULT NULL,
  started_at TIMESTAMP NULL DEFAULT NULL,
  progress_bytes BIGINT NULL,
  progress_files BIGINT NULL,
  progress_percent INT NULL,
  UNIQUE KEY uq_sync_folder (folder_name),
  KEY idx_state (state, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The Borg archives this module looks after. Everything here is set in the app
-- (the Borg tab, Setup button); nothing is stored in the repo. sources and
-- excludes are JSON lists. mode: active, archive_only (never run, never pruned).
-- name_prefix starts every archive name made by a run and decides what is pruned.
CREATE TABLE IF NOT EXISTS backup_borgs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  mode VARCHAR(16) NOT NULL DEFAULT 'active',
  sources TEXT NOT NULL,
  excludes TEXT NOT NULL,
  repo_path VARCHAR(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  compression VARCHAR(16) NOT NULL DEFAULT 'lz4',
  name_prefix VARCHAR(64) NOT NULL,
  keep_daily INT NOT NULL DEFAULT 7,
  keep_weekly INT NOT NULL DEFAULT 4,
  keep_monthly INT NOT NULL DEFAULT 6,
  UNIQUE KEY uq_borg_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The last read of each archive's health. data is the last read that gave an
-- answer (its condition may be missing, locked, empty...), good the last one
-- that could list the archives. A read that could not be made at all
-- (read_error) changes neither.
CREATE TABLE IF NOT EXISTS backup_borg_status (
  borg_id BIGINT PRIMARY KEY,
  read_at TIMESTAMP NULL DEFAULT NULL,
  data MEDIUMTEXT NULL,
  good_at TIMESTAMP NULL DEFAULT NULL,
  good MEDIUMTEXT NULL,
  read_error VARCHAR(32) NULL,
  read_error_at TIMESTAMP NULL DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The time of each newest archive that a read of a Borg has shown, for the
-- daily report: it says which nights have a backup.
CREATE TABLE IF NOT EXISTS backup_borg_seen (
  borg_id BIGINT NOT NULL,
  archive_time DATETIME NOT NULL,
  PRIMARY KEY (borg_id, archive_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Runs of a Borg: waiting, running, finished. open_key is borg_id while the run
-- is waiting or running and NULL after, so that one Borg has at most one open run.
-- state: queued, running, done, done_warnings, failed, cancelled, interrupted.
CREATE TABLE IF NOT EXISTS backup_borg_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  borg_id BIGINT NOT NULL,
  open_key BIGINT NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'queued',
  reason VARCHAR(32) NULL,
  requested_by VARCHAR(255) NULL,
  requested_at TIMESTAMP NULL DEFAULT NULL,
  started_at TIMESTAMP NULL DEFAULT NULL,
  finished_at TIMESTAMP NULL DEFAULT NULL,
  phase VARCHAR(16) NULL,
  create_rc INT NULL,
  prune_rc INT NULL,
  files BIGINT NULL,
  original_bytes BIGINT NULL,
  compressed_bytes BIGINT NULL,
  dedup_bytes BIGINT NULL,
  progress_files BIGINT NULL,
  progress_original BIGINT NULL,
  log_tail MEDIUMTEXT NULL,
  UNIQUE KEY uq_borg_open (open_key),
  KEY idx_borg_runs (borg_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Borgs that were loaded from the presets file (see backend/borg/presets.js). A
-- name is loaded once, ever: a Borg that was edited or removed afterwards does not
-- come back, and is never overwritten.
CREATE TABLE IF NOT EXISTS backup_borg_loaded (
  preset_name VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin PRIMARY KEY,
  loaded_at TIMESTAMP NULL DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
