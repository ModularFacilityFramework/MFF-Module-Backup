# MFF-Module-Backup

The [MFF-core](../mff-core) module `backup`. It will run Borg backups and the program that makes tape folders. Its first tab shows the Linux home folders, what is on the file share, and the copy of the homes on a second storage server.

It talks to core only through `coreApi` (`docs/MFF-Core_module-core-api.md`) and never imports from an mff-core checkout. Core installs it by cloning this repo to `App_frontend/src/core/backup/`, and gives it its own database (`docs/MFF-Core_module-database-provisioning.md`).

## Home folders

One row per folder directly under the base folder: owner, name, size, number of files, and when it was last measured. The Update button above the table counts now, one folder after another: each size is saved and shown as soon as it arrives, with the page showing how many folders are done, and a folder keeps its earlier size until its new one comes. A second click while a count runs starts nothing. Nothing has to be set on the Setup tab first: the base folder is the one the counting helper is set to, which the backend reads from `/etc/mff-home-usage.conf` (a plain file owned by root, not writable by others; the folder saved in Setup is used only when that file cannot be read). The weekly schedule on the Setup tab is optional. House-keeping folders are ticked by hand on the Home folders tab by whoever has write access to Setup (administrators and developers always do).

- Opening the page reads saved figures only (`backend/homes/store.js`).
- `backend/homes/service.js` checks every minute whether a count is due, and refreshes the list of folders and owners every hour.
- The count itself is `helper/mff-home-usage`, a read-only program that runs as root, so that private folders are counted too. Its first lines say what it does and what it will not do.
- A folder's figures change only when the whole folder was counted. A count that fails or is cut off keeps the earlier ones.
- Size is disc space used (as `du` gives it). Within one folder, a file with several names counts once. Files are everything that is not a folder, links included.

## File share

What is on the file share chosen on the Setup tab: one row per person folder in `alumni` (group, folder, user name and human name taken from the folder name `<user name>_<Human Name>`, `_predebian` allowed; a folder that does not fit shows its name and no names), one row per folder in `os_backup`, one per other top folder, and one per group for the loose files in it. A new folder appears by itself, at the next hourly reading of the list.

- The share is only ever read. The count is `backend/shares/walk.py`, started by the backend as its own user at the lowest priority, one folder at a time with a pause between folders.
- Size is the length of the files (disc space used is not reliable over cifs). The share's own `df` total is never shown.
- A count that fails or is partial, or a share that is not mounted, keeps the last good figures and says so. The kernel's mount list decides whether the share is mounted: an empty folder is never taken for it.

## Copy on the second storage server

The copy of the Linux homes: folder, name, size on Linux homes, size on the second server (file length), last successful sync, state, and a Sync button for administrators and developers (write access to Setup).

- `helper/mff-sbl01-sync` runs rsync for ONE folder, as root. It takes no argument and no option; the backend writes the folder name on its standard input, and the helper accepts it only if that folder is directly inside the source folder named in its own root-owned file. It also checks that the second server is really mounted, that the copy folder exists inside the mount, that the source is a readable folder and not empty, and that no name differs only by case. It deletes only inside `<copy>/<folder>`, and copies nothing until the backend has confirmed the two base folders.
- The backend keeps a queue in the database (`backup_sync_queue`): one rsync at a time on the whole machine; a second click on the same folder is refused; the others wait in order and are still there after a restart. A sync that was running when the backend stopped is shown as stopped, and is not started again by itself.
- Sizes on the second server are measured after the file share count on the same schedule, and for one folder after its sync, only when no sync is waiting.
- Names that differ only by case (for example `software` and `Software`) are shown as a conflict, without a Sync button. Folders that are only on the second server are listed as "not on Linux homes".
- Files the share cannot store are counted on the row; their names go to the server log. When rsync skips its deletes after a read error, the row says so and that run does not count as the last successful sync.

## Borg

The Borg tab has a card for each Borg archive: its state in plain words, the last backup and its age, the archives (number, newest, oldest), the size stored, free space where that means something, and when it was last read. The figures are the last saved read of the archive (every six hours, after a run, after a change of its settings), never a read made by opening the page; a read that cannot be made does not replace the last good figures. Run makes a new archive and then prunes, in the background, one Borg at a time (the queue is in the database and survives a restart of the backend), with progress, a log and Cancel. An archive that is only kept ("archive only") has no Run button and is never changed. Administrators and developers only, unless core's Access page gives the `borg` page to others.

## Daily report

With core 0.1.379 or later the module gives its part of core's daily report (`coreApi.registerDailyReport`, area "data"), built in `backend/report/dailyReport.js`. It covers only what was done in MFF and is recorded in this module's database: Borg runs and copies to the second storage server. No archive or disc is opened or checked, and no read is started for it. Backups made outside MFF (cron) are not covered, so the sentence says "in MFF". MFF has no Borg schedule: a run "did not start" when it was refused or was still waiting in the queue at the end of the day; a Borg that nobody ran is named but is not a problem; archive-only Borgs are left out. Links open the module's page; core has no link to a tab inside it yet.

## Installing the helpers

Done once per server by its administrator, not by MFF. Python 3 and `ionice` (util-linux) are needed for all of them, `rsync` for the sync, Borg for the Borg helper.

### Linux home count: `mff-home-usage`


Done once per server by its administrator, not by MFF. Python 3 and `ionice` (util-linux) are needed.

1. `install -o root -g root -m 0755 helper/mff-home-usage /usr/local/sbin/mff-home-usage`
2. Copy `helper/mff-home-usage.conf.example` to `/etc/mff-home-usage.conf` (root:root, 0644) and write the base folder in it. This is the folder MFF counts: the backend reads the file to know it, the helper takes no path from MFF.
3. Copy `helper/sudoers.example` to `/etc/sudoers.d/mff-home-usage` (root:root, 0440) with the account the MFF backend runs as, after checking it with `visudo -cf`.

### Copy to the second server: `mff-sbl01-sync`

1. `install -o root -g root -m 0755 helper/mff-sbl01-sync /usr/local/sbin/mff-sbl01-sync`
2. Copy `helper/mff-sbl01-sync.conf.example` to `/etc/mff-sbl01-sync.conf` (root:root, 0644) and write the three folders in it. `source` and `copy` must be the folders chosen on the Setup tab (the Linux homes folder, and the copy folder on the second server): a sync is refused if they differ.
3. Copy `helper/sudoers-sbl01.example` to `/etc/sudoers.d/mff-sbl01-sync` (root:root, 0440) with the account the MFF backend runs as, after checking it with `visudo -cf`.

### Borg: `mff-borg`

Needs Python 3, `ionice` and the Borg program (Debian: the `borg` or `borgbackup` package).

1. `install -o root -g root -m 0755 helper/mff-borg /usr/local/sbin/mff-borg`
2. Copy `helper/mff-borg.conf.example` to `/etc/mff-borg.conf` (root:root, 0644) and write in it the Borg program, the folders a Borg may back up (`source_root`), the folders that may hold archives (`repo_root`), and the discs or shares that must be mounted (`repo_mount`, `source_mount`). The Borg tab can only choose inside this list.
3. Copy `helper/sudoers-borg.example` to `/etc/sudoers.d/mff-borg` (root:root, 0440) with the account the MFF backend runs as, after checking it with `visudo -cf`.
4. Either add each Borg in MFF, Backup, Borg, with the Setup window, or let the backend load them from `/etc/mff-borg-presets.json` (root:root, 0644, a JSON list of `{name, mode, sources, excludes, repo, compression, prefix, keepDaily, keepWeekly, keepMonthly}`). The file is read every minute; each Borg in it is checked by the helper and added once. One that was edited or removed afterwards is never overwritten and does not come back.

A run never makes a new archive, never breaks a lock and prunes only archives whose name starts with the Borg's prefix. The page can read what the archives look like and start a run; it cannot choose a command, an option or a folder outside the list.

An update of this module does not update the installed helpers: repeat step 1 when a file in `helper/` changes.

## Checks

```bash
nvm use
npm ci
git config core.hooksPath .githooks
npm run lint
npm test
```

The tests work on made-up folders and on a MariaDB of their own, started in a temporary folder and removed afterwards. Where MariaDB is not installed, the tests that need it are skipped.

The hook sets the version in `module.manifest.json` at each commit; never edit it by hand.

`docs/` is a link to the shared documentation repo: read it here, change it through `mff-help-documentation`.
