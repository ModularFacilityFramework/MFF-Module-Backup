// This module's top-level content - the component actually passed to
// registerDashboardTab/registerMenuPage in frontend/index.js. Renders inside
// core's own Dashboard content wrapper (registerDashboardTab case) or inside
// the persistent shell (registerMenuPage case) - either way core already
// applies the outer page padding/background, so this component starts
// directly with its own sub-tab bar, no full-page wrapper of its own and no
// page heading (the tab already names the page). Colours are core's CSS
// variables only, never hex, so dark mode comes for free - see
// docs/MFF-Core_module-ui-guide.md, "Theme and layout" and "Colours".
//
// Add a new tab here for every real page/section this module grows -
// HomesTab is the first one. A tab's key is also its page
// key in module.manifest.json "pages" (lowercase, digits and _ only).
//
// Access is decided on core's Access page and nowhere else: this file only asks
// core which pages this user has. Never add a role list, setting or table of
// your own for it - see README, "Access" (also how to check write access).
import React from 'react';
import manifest from '../../module.manifest.json';
import HomesTab from './HomesTab';
import BorgTab from './BorgTab';
import SetupTab from './SetupTab';

const TABS = [
  { key: 'homes', label: 'Home folders', component: HomesTab },
  { key: 'borg', label: 'Borg', component: BorgTab },
  { key: 'setup', label: 'Setup', component: SetupTab }
];

// Every tab key a user could have saved as their selected tab. Passed to
// usePageState as its `validate` list, so a saved value that is no longer a
// real tab (a tab removed from this module later) silently becomes the
// default instead of an error.
const TAB_KEYS = TABS.map(t => t.key);

// Sub-tab bar, same rules as core's own tab row (ui-guide, "Recurring layout
// patterns"). Core already pads the page by 8 px, so there is no padding or
// card of our own around the content, only a small gap under the bar.
const tabBarStyle = {
  display: 'flex',
  borderBottom: '1px solid var(--line)',
  marginBottom: 'var(--page-padding)',
  backgroundColor: 'var(--surface-alt)'
};

// The "?" sits at the right end of the sub-tab bar: the page has no title.
const helpSlotStyle = { marginLeft: 'auto', alignSelf: 'center', paddingRight: 'var(--page-padding)' };

// Stand-in for a core without user help (before v0.1.303).
const NoHelpIcon = () => null;

function tabStyle(isActive) {
  return {
    padding: '6px 14px',
    cursor: 'pointer',
    backgroundColor: isActive ? 'var(--surface)' : 'transparent',
    borderBottom: isActive ? '2px solid var(--brand)' : '2px solid transparent',
    color: isActive ? 'var(--brand)' : 'var(--ink)',
    fontWeight: isActive ? 600 : 'normal',
    fontSize: '13px'
  };
}

const noteStyle = { color: 'var(--ink-muted)', fontStyle: 'italic' };

function Dashboard({ coreApi }) {
  const { usePageState, useModuleAccess } = coreApi;
  // pages: the declared pages this user has (null = none declared).
  const { loading, pages } = useModuleAccess(manifest.id);
  const HelpIcon = (coreApi.ui && coreApi.ui.HelpIcon) || NoHelpIcon;

  // The selected tab is remembered per user (survives leaving the page, a
  // reload and a logout) - see "usePageState" in docs/MFF-Core_module-core-api.md.
  // Key shape: <moduleId>.<page>.<what>.
  const [activeTab, setActiveTab] = usePageState(`${manifest.id}.dashboard.tab`, 'homes', TAB_KEYS);

  if (loading) return <div style={noteStyle}>Loading...</div>;
  const tabs = TABS.filter(t => !pages || pages.includes(t.key));
  // A saved tab this user no longer has falls back to their first one.
  const currentTab = tabs.find(t => t.key === activeTab) || tabs[0];
  if (!currentTab) return <div style={noteStyle}>No page of this module is open to you.</div>;
  const ActiveComponent = currentTab.component;

  return (
    <div>
      <div style={tabBarStyle}>
        {tabs.map(tab => (
          <div
            key={tab.key}
            style={tabStyle(tab.key === currentTab.key)}
            onClick={() => setActiveTab(tab.key)}
          >
            {tab.label}
          </div>
        ))}
        {/* Help for the inner tab shown: docs/help/<module id>/<tab key>.md.
            Draws nothing until that page exists. */}
        <span style={helpSlotStyle}>
          <HelpIcon module={manifest.id} page={currentTab.key} label={currentTab.label} />
        </span>
      </div>
      <ActiveComponent coreApi={coreApi} />
    </div>
  );
}

export default Dashboard;
