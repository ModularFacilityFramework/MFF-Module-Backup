# MFF-Module-Backup

The [MFF-core](../mff-core) module `backup`. It will run Borg backups and the program that makes tape folders. Its first tab shows the Linux home folders.

It talks to core only through `coreApi` (`docs/MFF-Core_module-core-api.md`) and never imports from an mff-core checkout. Core installs it by cloning this repo to `App_frontend/src/core/backup/`, and gives it its own database (`docs/MFF-Core_module-database-provisioning.md`).

## Home folders

One row per folder directly under the base folder: owner, name, size, number of files, and when it was last measured. The base folder and the schedule are set on the Setup tab; nothing is counted until both are. House-keeping folders are ticked by hand on the Home folders tab by whoever has write access to Setup (administrators and developers always do).

- Opening the page reads saved figures only (`backend/homes/store.js`).
- `backend/homes/service.js` checks every minute whether a count is due, and refreshes the list of folders and owners every hour.
- The count itself is `helper/mff-home-usage`, a read-only program that runs as root, so that private folders are counted too. Its first lines say what it does and what it will not do.
- A folder's figures change only when the whole folder was counted. A count that fails or is cut off keeps the earlier ones.
- Size is disc space used (as `du` gives it). Within one folder, a file with several names counts once. Files are everything that is not a folder, links included.

## Installing the helper

Done once per server by its administrator, not by MFF. Python 3 and `ionice` (util-linux) are needed.

1. `install -o root -g root -m 0755 helper/mff-home-usage /usr/local/sbin/mff-home-usage`
2. Copy `helper/mff-home-usage.conf.example` to `/etc/mff-home-usage.conf` (root:root, 0644) and write the base folder in it. It must be the folder chosen on the Setup tab: the helper takes no path from MFF, and a count is refused if the two differ.
3. Copy `helper/sudoers.example` to `/etc/sudoers.d/mff-home-usage` (root:root, 0440) with the account the MFF backend runs as, after checking it with `visudo -cf`.

An update of this module does not update the installed helper: repeat step 1 when `helper/mff-home-usage` changes.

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
