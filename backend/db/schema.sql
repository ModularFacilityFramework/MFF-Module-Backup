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

-- One row per count of all folders. state: running, done, interrupted, failed.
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
