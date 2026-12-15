// Module entry point. mff-core's auto-loader (App_frontend/src/core/moduleLoader.js)
// finds this file and calls register(coreApi) once at app startup - see
// docs/MFF-Core_module-core-api.md for the full coreApi contract. This file is the ONLY place
// this module's frontend talks to core.
//
// The user's rule: a module's dashboard tab and its left-menu entry show the
// SAME page, and the dashboard tab row always stays. So register ONE page:
// registerDashboardTab with `sidebarEntry: true`, which adds the left-menu
// button that opens that tab. Its content is the module's own tab bar
// (frontend/components/Dashboard.js).
// Add registerMenuPage only if the module needs its own address, and then with
// the SAME label and the SAME component (core v0.1.312 treats the two as one
// page). Never use `fullscreen`.
import Dashboard from './components/Dashboard';
import manifest from '../module.manifest.json';

// Layout options (core v0.1.275; an older core ignores them, so no feature test
// is needed just to register):
//   icon: one or two characters shown in the left menu (default: the first
//     letter of the label).
//   viewer: true  - for a full-screen viewer (Moorhen, CCP4i2, cryoSPARC, image
//     viewers): no page padding, and Focus mode is on for the page.
//   focus: true   - a normal page that benefits from the whole screen (Focus
//     mode: the F key, Esc to leave).
// This example module is a plain page, so it sets neither viewer nor focus.
// To use core's theme from JavaScript (canvas, charts) read coreApi.theme.color,
// guarded with `coreApi.theme`; in styles use var(--brand) etc. See README, Theme and layout.
const ICON = 'Ex';

export function register(coreApi) {
  coreApi.registerDashboardTab(manifest.id, {
    key: manifest.id,
    label: manifest.label,
    icon: ICON,
    component: () => <Dashboard coreApi={coreApi} />,
    sidebarEntry: true
  });
}
