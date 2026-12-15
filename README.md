# MFF-Module-Backup

The [MFF-core](../mff-core) module `backup`. It will run Borg backups and the program that makes tape folders. Its first tab shows the Linux home folders.

It talks to core only through `coreApi` (`docs/MFF-Core_module-core-api.md`) and never imports from an mff-core checkout. Core installs it by cloning this repo to `App_frontend/src/core/backup/`, and gives it its own database (`docs/MFF-Core_module-database-provisioning.md`).

## Checks

```bash
nvm use
npm ci
git config core.hooksPath .githooks
npm run lint
```

The hook sets the version in `module.manifest.json` at each commit; never edit it by hand.

`docs/` is a link to the shared documentation repo: read it here, change it through `mff-help-documentation`.
