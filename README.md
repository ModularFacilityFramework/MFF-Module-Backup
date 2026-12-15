# MFF-Module-template

Reusable starting point for an [MFF-core](../mff-core) feature module (chemicals inventory, SLURM monitoring, imaging, booking systems, etc.). Clone or copy this repo per new module, then rename it — see `docs/MFF-Module-template_module-manifest.md`.

## Why this exists

MFF-core's own architecture reserves `src/core/<moduleName>/` for modules, but gives no reusable starting point. This template provides one:

- A documented, versioned contract (`coreApi`, see `docs/MFF-Core_module-core-api.md`) — the *only* way a module talks to core, so this repo never imports from an mff-core checkout.
- Installing means `git clone`-ing this repo directly to `App_frontend/src/core/<id>/` inside a real mff-core checkout (see `docs/MFF-Core_module-database-provisioning.md`) — a real checkout, `git pull`ed in place to update, never a copy or symlink of one. That's mff-core's own decision (its Modules admin page, or a plain `git clone`), not something this repo needs any tooling for.

## Quick start

```bash
nvm use
npm install
npm run lint
```

There is no local dev harness and no `npm run dev`: to run and test the module, `git clone` it into a real mff-core checkout's `App_frontend/src/core/<id>/` (see `docs/MFF-Core_module-database-provisioning.md`).

## Structure

```
module.manifest.json    # id, label, version, tablePrefix, mountPath, accessLevels, pages
backend/                 # this module's real Express router + own DB tables
frontend/                 # this module's real React components
docs/                       # symlink to ../MFF-Module-Help-Documentation/docs, the shared docs
                            # core and every module link to (read-only from here; changes go
                            # through mff-help-documentation). This repo's own docs are the
                            # MFF-Module-template_*.md files there: module-manifest.md, install.md,
                            # dev-setup.md. coreApi/manifest-schema/UI-guide are core's own
                            # MFF-Core_*.md files in that same folder, not duplicated here.
```

## Database and configuration

A module has no `.env` of its own and never reads one. Core holds its settings and database credentials; the module gets them from `coreApi.getModuleConfig()` (`DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, prefix already stripped). `backend/index.js` builds the pool inside `register(coreApi)` with `createPool()` from `backend/config/database.js`. If a key is missing, one log line names it and database routes answer `500` with a short message; the reason is in the server log. A changed value needs a backend restart.

## Store user ids, never usernames

Administrators can rename users (core v0.1.327), so store the user's id, as `example_things.owner_id` does, and look the name up when you show it. `coreApi.onUsernameChange(({ userId, from, to, dryRun }) => ...)` is only for the exception, a module that cannot avoid keeping a name (for example in a folder name):

- with `dryRun`, change nothing, and return `{ refuse: 'why' }` to block the rename;
- otherwise follow the new name; throwing undoes the rename.

Older cores do not have it, so test `typeof coreApi.onUsernameChange === 'function'` first.

## Errors

Never send error details to the caller: no `err.message`, stack, query or path. Database and system errors can name hosts, users and tables. In a route's `catch`, call `fail(res, 'Failed to do X', err)` from `backend/utils/fail.js`: the caller gets `500` with `{ "error": "Failed to do X" }`, and the details are logged on the server under the module's id. Read the body as `req.body || {}`, so a request without one cannot end in Express's own error page.

## Access: core's Access page only

The user's rule: there is **one** access mechanism, core's Access page. A module keeps no page-access setting, gate, role list, table or Setup option of its own, and the template has none. Developers and administrators always have access.

- **The whole module needs no code.** Core hides it from everyone not granted and refuses its API before your router runs. A newly installed module is closed until an administrator grants it. Do not build a "no access" page for this.
- **Pages and levels (core v0.1.328).** `module.manifest.json` has `"accessLevels": true` and one entry per page in `"pages"`, so an administrator can give each page read or write. What a page gives the module's users before anyone changes it: read; write if its entry says `"openByDefault": true` (use that only for a page where everyone may change things); nothing if it says `"admin": true` (setup and administration pages). Developers and administrators always have write. **A restricted action belongs on a page that is not `openByDefault`**, or every user of the module can do it: when you replace an old `checkRole` with page access, check this. The template's `overview` page is not `openByDefault`, because adding is meant to be granted. A tab's key is its page key (lowercase, digits and `_`).
- **Web:** `const { loading, pages, canWrite } = coreApi.useModuleAccess('<id>')`. Show only the tabs in `pages`, and hide or disable every edit control when `canWrite(pageKey)` is false. An older core has no `canWrite`: treat that as true. For a whole separate tab or page, pass `pageKey` to its registration.
- **Backend:** guard every route with `coreApi.requirePage(pageKey)`, after `coreApi.authenticateToken`, as `backend/routes/exampleRoutes.js` does. Core then wants read for a `GET` and write for anything else, and someone who may only look (write nowhere) gets `403` on every change. A `POST`/`PUT` that only looks goes in the manifest's `"readRoutes": [{ "method": "POST", "path": "/search" }]` (paths relative to your mount); a `GET` that changes something uses `requirePage(key, { level: 'write' })`, its only option. To ask inside a handler, use `coreApi.hasPage(req.user, 'overview')`, with `{ level: 'write' }` to ask for write. `coreApi.pageLevels === true` when core has levels. See `docs/MFF-Core_module-access.md`.
- **Do not call `coreApi.registerAccessRestriction`** (deprecated, core v0.1.323).
- **Finer rules than read and write** (for example, who may approve) are not page access: check them on the server route. A `checkRole` that guards a page's data must include both `'developer'` and `'administrator'`. Never offer a button or form the server will refuse; hiding a control is not security.

A write-access check is written like this. The template's screen has no edit control, so this is not in its code:

```js
// Web, in a component: show an edit control only with write access.
const { canWrite } = coreApi.useModuleAccess('example');
const mayWrite = canWrite ? canWrite('overview') : true; // older core: no canWrite
// ...
{mayWrite && <button onClick={save}>Save</button>}

// Backend: the guard is what protects the data. For a POST it asks for write.
router.post('/things', coreApi.authenticateToken, coreApi.requirePage('overview'), handler);
```

## Page state persistence

Every page, tab and sub-tab must keep its state when the user leaves and comes back, or reloads: selected tab, selected year/project/item, filters, search, sort, open/collapsed sections, and unsaved drafts. Use `coreApi.usePageState(key, defaultValue, validate?)` (returns `[value, setValue, reset]`; per user, survives reload and logout) with keys named `<moduleId>.<page>.<what>`; see "`usePageState`" in `docs/MFF-Core_module-core-api.md`. `frontend/components/Dashboard.js` remembers the selected tab. For an unsaved draft, keep it in `usePageState(key, null, validate)` and call `reset()` after saving. Test leave, return and reload before calling a page finished.

## Sortable tables

Every table, in every module, gets two sort buttons per data column (ascending and descending), natural order, and a sort choice saved per user. Use core's shared helpers, never your own: `coreApi.useSortedRows(rows, columns, { rememberAs: '<moduleId>.<page>.<table>', defaultSort })` and `<coreApi.ui.SortHeader table={table} column="name">`, then render `table.rows`. Give columns raw values (not formatted cell text), and call the hook before any early return. **A date column** is `{ value: row => row.created_at, type: 'date' }`: the raw `Date`, ISO text or milliseconds, never the `dd/MM/yyyy` text, `localeCompare` or a sort of your own. "Newest first" is `defaultSort: { column: 'added', direction: 'desc' }`, and a server `ORDER BY` behind a list is on the real date column, never a text copy. See "Sortable tables" in `docs/MFF-Core_module-core-api.md`; `frontend/components/OverviewTab.js` is the template's example. Needs core v0.1.223 or later.

## No "are you sure" popups

The user's rule: Save, Rename, Run, Apply and every other ordinary action happens at once, with no confirmation popup. Show an error only when the server really refuses. A confirmation is allowed only for a **permanent delete** (data that cannot be recovered). The template has no popups.

## Build only what was asked

The user's rules:

- Build only what the user asked for. No extra features, buttons or behaviours of your own: propose them to `master` instead.
- Nothing opens in a new browser tab or window (no `target="_blank"`, no `window.open`, no "Open in new tab"). Only Desk may. An external link may stay as a plain link the user clicks.

## Theme and layout

The user's order (03/12/2026, core v0.1.275): every module uses core's Compact rows + Focus layout. Details are in `docs/MFF-Core_module-ui-guide.md` ("Theme and layout", "Colours") and `docs/MFF-Core_module-core-api.md` ("Theme and layout").

- **Colours:** core's CSS variables only (`var(--brand)`, `--brand-light`, `--brand-dark`, `--chrome`, `--accent`, `--info`, `--ink`, `--ink-muted`, `--surface`, `--surface-alt`, `--surface-hover`, `--line`, `--status-ok`, `--status-warn`, `--status-danger`), or `coreApi.theme.color.*` in JavaScript. No hex or `rgb()` colours and no grey literals. `var(--danger)` is for errors and delete only, never for warnings. Dark mode then comes for free. Quick check: `git grep -nE '#[0-9a-fA-F]{3,8}\b|rgba?\(' -- frontend`.
- **Headings and padding:** no big `h1`/`h2` page headings (the tab already names the page) and no outer padding or margins of your own. Core pads a page by 8 px, and by 0 around a viewer.
- **One page:** the dashboard tab and the left-menu entry show the same page, and the dashboard tab row always stays (the user's rule). Register one `registerDashboardTab` with `sidebarEntry: true`, as `frontend/index.js` does. Add `registerMenuPage` only if the module needs its own address, with the same `label` and the same component. Never use `fullscreen`.
- **Icon:** give the registration an `icon` of one or two characters (shown in the left menu; the default is the first letter of the label).
- **Viewers and Focus mode:** a full-screen viewer (Moorhen, CCP4i2, cryoSPARC, image viewers, PanDDA2 inspect, Crystaleye) registers with `viewer: true` (no padding, Focus mode on); another page that benefits from the whole screen registers with `focus: true`. This template is a plain page and sets neither. An older core ignores `icon`, `viewer` and `focus`; to use the theme in JavaScript, test `coreApi.theme`, and `coreApi.focusMode === true` for Focus mode.
- **Tests:** `coreApi.ui.ProjectTabs` is now a picker in the tab row, not a row of tabs. Its props, selection and page state are unchanged, but a test must find a project through the button named "Project" (its `aria-label`), not `role="tab"`. The template has no project picker.

## Dates

Every date shown anywhere is **day month year**: `dd/MM/yyyy`, with time `dd/MM/yyyy HH:mm`, or `dd MMM yyyy`. This covers tables, forms, date pickers, tooltips, exports, e-mails and messages. Never year-first, never month-first, and never the browser or locale default. ISO is for storage and APIs only: never put a raw database or API date on screen.

Use core's shared date formatter and date boxes (core v0.1.247 or later), never your own. On an older core, check that `coreApi.dates` and `coreApi.ui.DateInput` exist. `frontend/components/OverviewTab.js` is the template's example.

- **Showing a date** (web app and backend have the same `coreApi.dates`): `formatDate(value, empty = '')` gives `30/11/2026`; `formatDateTime` gives `30/11/2026 14:05` (a date-only value stays a date); `formatDateShort` gives `30 Nov 2026`; there is also `formatDateTimeShort`, and `MONTHS_SHORT`. This includes exports, e-mails, tooltips and messages.
- **What they read:** a `Date`, milliseconds, ISO text or day-first text; anything else comes out empty. ISO text with `Z` or an offset is shown in local time (on the server, the server's time zone). ISO text without a zone is shown as written, so add the `Z` to a UTC time stored without one.
- **Storage and APIs:** use `toIsoDate` / `toIsoDateTime` (local time) instead of `toISOString()`. `parseDisplayDate` / `parseDisplayDateTime(text)` turn typed text into ISO, or `null`.
- **Picking a date:** `coreApi.ui.DateInput` and `coreApi.ui.DateTimeInput` replace the native `date` and `datetime-local` inputs. `value` has the same form as theirs (`2026-11-30`, `2026-11-30T14:05`) but is shown and typed day first. `onChange(value, { text, problem })` gets the value, not an event. `value` is `''` while the box is empty, half typed, wrong or outside `min`/`max`. `onChange` runs when the value changes, and on every text change while the value is `''`. If a date may be empty, don't save `''` while `text.trim()` is not `''`; this needs core v0.1.248 or later (in v0.1.247, `onChange` did not run again while the value stayed `''`, so a page could not tell an emptied box from a wrong date). From core v0.1.250, `coreApi.ui.dateInputReportsText === true` marks boxes that report every text change while empty. There is no `label` prop: use `<label htmlFor={id}>` or `aria-label`.
- **Tables:** keep giving `useSortedRows` raw values, not formatted text.

`npm run lint` rejects `toLocaleDateString()`, `toLocaleTimeString()`, `toDateString()`, `toTimeString()`, `toUTCString()`, `new Date(...).toLocaleString()`, `Intl.DateTimeFormat` and the native `date`, `datetime-local`, `month` and `week` inputs (they follow the browser's locale). Lint cannot see everything: a raw value such as `{row.created_at}`, an ISO string on screen, `toLocaleString()` on a date held in a variable, and backend text such as e-mails and exports still need checking by hand.

## Automatic reload after an update

From core v0.1.266, open MFF pages reload themselves after a core or module update. A reload keeps only page state, so your module must hold it off while it would lose anything else:

- chosen files not yet sent;
- uploads or saves sent with the module's own `fetch` or `XMLHttpRequest`;
- a live session, terminal or remote desktop;
- an embedded application with unsaved work;
- forms that are not in page state.

Core already waits for changes and blob downloads sent through its API client, and for 30 seconds after typing. The template needs no hold: it has no forms and talks to the server through `coreApi.api`.

Older cores lack the helpers, so test first (`typeof coreApi.holdReload === 'function'`). `coreApi.useHoldReload(active, reason)` is the hook and `coreApi.holdReload(reason)` returns `release()`. From core v0.1.342 the reload is silent (no banner, no "Reload now" button): `reason` is not shown and nobody can override a hold, so hold only while a reload would really lose work and release as soon as it would not. Never show a "reload the page" message after an update. `coreApi.onBeforeReload(async () => {})` runs before a reload and returns `unsubscribe`. See "Automatic reload after an update" in `docs/MFF-Core_module-core-api.md`.

## Renaming this into a real module

See `docs/MFF-Module-template_module-manifest.md`.

## User help (every module, every feature)

The user's rule: every module writes user help, and updates it with every new or changed feature. A feature is not finished until its help is written or updated.

**Step: write `docs/help/<module id>/` through `mff-help-documentation`.** Read `docs/help/README.md` first (the format and rules) and start from `docs/help/template.md`. Never create or edit files under `docs/` yourself: send the text to `mff-help-documentation`, which adds, commits and pushes it.

- Write for facility users in plain language; this is not developer documentation.
- Start with `overview.md`, then one page per tab or inner tab, plus `tips.md`, `faq.md` and `whats-new.md` (newest first, `## dd/MM/yyyy (version x.y.z)`).
- **The docs repo is public.** Put no addresses, host names, account names, server paths, passwords or security details in help, not even in staff-only blocks.
- Dates are day month year here too.

**Every page, tab, field and warning has help** in `docs/help/<module id>/`. Name each page's file after its tab key (the registered key, or an inner tab key such as `overview.md`); tips for fields and columns go in `tips.md` under `## <tab key>`.

**In code** (core v0.1.303 or later):

- Help needs no code: it appears once the module `help` is installed and holds `docs/help/<your id>/`. Without `help` there is no Help tab, "?" or tip (`HelpTip` still shows its children).
- `coreApi.ui.HelpIcon` (`module`, `page`, `anchor`, `label`) is a "?" for an inner tab or section; it draws nothing until its page exists. `frontend/components/Dashboard.js` shows it for the inner tab in view.
- `coreApi.ui.HelpTip` (`module`, `tab`, `tipKey`, `anchor`) wraps a field or column label; without a tip it draws the children unchanged. In a sortable column give `SortHeader` a `label` too. `frontend/components/OverviewTab.js` shows both; its tip keys are `name` and `added` under `## overview`.
- Guard both for an older core, as those two files do.
- `HelpTip` is safe inside a wrapping `<label>`. `HelpIcon` is a `<button>`, so keep it outside one.
- `coreApi.openHelp(module, page, anchor)` opens the help panel from code.
- Never use `userHelp` as a module id or folder name: a module installs into core's `src/core/<id>/`, and `userHelp` is core's own folder.

## Installing into another module (`parent`, optional)

From core v0.1.283 a module can install **into** another module. Add the id of that module to `module.manifest.json`:

```json
"parent": "mx"
```

The template does not set it: leave it out unless your module belongs inside another one. `parent` is not the same as `requires`.

- The child is still a module of its own: own repo, version, database, Update/Remove and Access grants.
- Install is refused while the parent is not installed ("'x' installs into the module 'mx', which is not installed. Install 'mx' first, then retry."), and the parent cannot be removed while a child is installed.
- One level only: a child cannot itself be a parent.
- The child's `registerDashboardTab` / `registerMenuPage` entries appear as sub-tabs inside the parent's page. `viewer` and `focus` still apply. The child gets no Dashboard tab of its own, and its menu entries are indented under the parent.
- A user who has the child but not the parent sees it as a normal module.
- The parent needs no code. It may choose which of its pages hosts the children with `hostsParts: true` on one entry (default: its first Dashboard tab, else its first menu page).

## Calling another module (`optionalCalls`, optional)

From core v0.1.316 the manifest key `optionalCalls` lets a module make delegated calls to another module **without** requiring it (`requires` stays for modules this one cannot work without). `coreApi.callModule` to a module that is not installed also returns `notInstalled: true`, so handle that answer. The template does not set the key. Its format is core's contract: see `docs/MFF-Core_module-manifest.md`.

## Installing into a real mff-core checkout

How installing/updating actually works is core's own mechanism — see `docs/MFF-Core_module-database-provisioning.md`. `docs/MFF-Module-template_install.md` only covers why this repo has no install script of its own.
