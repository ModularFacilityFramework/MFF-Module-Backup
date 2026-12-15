// The words the Borg tab uses for what the server reports.
import { formatSize, formatCount } from './format';

// tone: 'error' (red), 'warning', 'info' or undefined (plain).
export const STATES = {
  running: { text: 'Running', tone: 'info' },
  waiting: { text: 'Waiting in the queue', tone: 'info' },
  not_read: { text: 'Not read yet', tone: 'warning' },
  ok: { text: 'OK: the archive can be read and has archives' },
  stale: { text: 'Overdue: no new archive for more than 2 days', tone: 'warning' },
  last_run_failed: { text: 'The last run did not finish well', tone: 'warning' },
  empty: { text: 'Empty: the archive has no archives in it', tone: 'error' },
  missing: { text: 'Missing: the archive folder is not there', tone: 'error' },
  not_mounted: { text: 'Not mounted: the disc or share that holds the archive is not mounted on the server', tone: 'error' },
  not_repo: { text: 'The folder is there but is not a Borg archive', tone: 'error' },
  locked: { text: 'Locked', tone: 'error' },
  unreadable: { text: 'The archive could not be read', tone: 'error' },
  no_borg: { text: 'The Borg program is not installed on the server', tone: 'error' }
};

export const RUN_STATES = {
  queued: 'Waiting',
  running: 'Running',
  done: 'Done',
  done_warnings: 'Done, with warnings',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Stopped before the end (the server was restarted)',
  refused: 'Not started'
};

export const REASONS = {
  repo_missing: 'the archive folder is not there (a run never makes a new archive)',
  not_a_repo: 'the archive folder is not a Borg archive',
  not_mounted: 'the disc or share of the archive or of a source folder is not mounted',
  source_missing: 'a source folder is not there',
  source_empty: 'a source folder is empty, so it was not backed up',
  source_unreadable: 'a source folder could not be read',
  locked: 'the archive is locked (see the log for who holds it)',
  borg_missing: 'the Borg program is not installed on the server',
  busy: 'another Borg run was still going on the server; run it again',
  create_failed: 'Borg stopped with an error while backing up; nothing was pruned',
  prune_failed: 'the backup was made, but the prune failed',
  archive_only: 'this archive is only kept, never run',
  helper_missing: 'the Borg helper on the server could not be started',
  helper_setup: 'the Borg helper on the server is not set up correctly',
  repo_not_allowed: 'the archive location is not in the list the server allows',
  source_not_allowed: 'a source folder is not in the list the server allows'
};

export const READ_ERRORS = {
  helper_missing: 'the Borg helper on the server could not be started',
  helper_setup: 'the Borg helper on the server is not set up correctly',
  busy: 'the Borg helper was busy',
  repo_not_allowed: 'the archive location is not in the list the server allows',
  bad_request: 'the request was refused'
};

const NETWORK = ['cifs', 'smb3', 'smbfs', 'nfs', 'nfs4', 'fuse.sshfs', 'ceph', 'beegfs'];

export function ageText(iso, now = Date.now()) {
  if (!iso) return '';
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  if (minutes < 90) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

export const freeText = status => {
  if (!status) return '';
  if (status.free) return `${formatSize(status.free.free)} free of ${formatSize(status.free.total)}`;
  return NETWORK.includes(status.fstype) ? 'Not shown: the archive is on a network share' : 'Not read';
};

export const sizeText = status => {
  if (!status || !status.stored) return '';
  return status.stored.bytes === null ? 'Not counted: too many files to count quickly' : formatSize(status.stored.bytes);
};

export const progressText = open => {
  const parts = [open.phase === 'prune' ? 'Pruning old archives' : 'Backing up'];
  if (open.files) parts.push(`${formatCount(open.files)} files`);
  if (open.original) parts.push(`${formatSize(open.original)} read`);
  return parts.join(', ');
};
