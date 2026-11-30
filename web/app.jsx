/* Main app: router, nav shell, data loading, and node pages. */

if (!window.CorumHost) {
  // boot.js or an import-map module failed to load: say so instead of leaving a blank page.
  const box = document.getElementById('root');
  const message = document.createElement('div');
  message.setAttribute('data-testid', 'boot-error');
  message.className = 'boot-error';
  message.textContent = 'Corum failed to start: the UI modules could not be loaded. Check the browser console and the server, then reload the page.';
  box.appendChild(message);
  throw new Error('window.CorumHost is not available (boot.js failed to load)');
}

const { useState, useEffect, useCallback, useMemo } = React;
const {
  navigate,
  BrandMark,
  Icon,
  ErrorPanel,
  LoadingPanel,
  StateTag,
  StabilityTag,
  TemplateBadge,
  PropertiesTable,
  SchemaCard,
  matchKeysFor,
  resolveNodeTarget,
  hrefForNode,
  hrefForAction,
  hrefForExplorerView,
  owningRoot,
  kindColour,
  edgeTypeStyle,
  templateColourStyle,
  RelationRow,
  RelationList,
} = window.CorumHost.sdk;
const { CtxProvider, NodeLinks } = window.CorumHost.sdkReact;
const hostRegistry = window.CorumHost.registry;

const { parseRoute, buildRoute } = window.CorumRouter;
const { SearchModal } = window.CorumSearch;

// A node page is about the selected node: scoping and edge classification live in host/node-scope.js.
const { scopeClusterToNode, classifyEdges } = window.CorumHost.nodeScope;

function displayName(id) {
  const parts = id.split('.');
  return parts[parts.length - 1];
}

function anchorIdForNode(nodeId) {
  return `node-anchor-${encodeURIComponent(nodeId)}`;
}

function templateDisplayName(template) {
  return template?.ui?.displayName ?? template?.name ?? '';
}

function summarizeBranchFailure(result) {
  const firstDiagnostic = result?.diagnostics?.[0];
  if (firstDiagnostic) {
    return `${firstDiagnostic.file}: ${firstDiagnostic.message}`;
  }
  return result?.error ?? 'Branch failed to load';
}

function TopBar({ onSearchOpen }) {
  const inputRef = React.useRef(null);

  function handleFocus() {
    inputRef.current?.blur();
    onSearchOpen();
  }

  return (
    <div className="topbar">
      <div className="brand">
        <BrandMark size={22} />
        <span>corum</span>
      </div>
      <div className="topbar-search-wrap">
        <i className="fa-solid fa-magnifying-glass topbar-search-icon" aria-hidden="true" />
        <input
          ref={inputRef}
          className="topbar-search"
          placeholder="Search graph..."
          onFocus={handleFocus}
          readOnly
        />
        <span className="topbar-search-hint">⌘K</span>
      </div>
    </div>
  );
}

function pluginSectionId(page) {
  return `plugin:${page.pluginId}/${page.id}`;
}

const SETTINGS_ITEM = '[role="menuitemradio"], [role="menuitemcheckbox"], [role="menuitem"]';

function SettingsMenu({ debugMode, onDebugMode, pages = [], onOpenPage }) {
  const theme = window.CorumHost.theme;
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(() => theme.getChoice());
  const [themes, setThemes] = useState(() => theme.getThemes());
  // The registry fills once the plugin list loads; follow it so the menu never lists a stale (empty) set.
  useEffect(() => {
    const sync = () => {
      setThemes(theme.getThemes());
      setChoice(theme.getChoice());
    };
    sync(); // the registry may have filled between the first render and this effect
    return theme.subscribeThemes(sync);
  }, []);
  const layoutHost = window.CorumHost.layout;
  const [layoutChoice, setLayoutChoice] = useState(() => layoutHost.getChoice());
  const [layouts, setLayouts] = useState(() => layoutHost.getLayouts());
  useEffect(() => {
    const sync = () => {
      setLayouts(layoutHost.getLayouts());
      setLayoutChoice(layoutHost.getChoice());
    };
    sync();
    return layoutHost.subscribeLayouts(sync);
  }, []);
  const wrapRef = React.useRef(null);
  const triggerRef = React.useRef(null);
  const menuId = React.useId();
  const menuRef = React.useRef(null);
  const items = () => [...(menuRef.current?.querySelectorAll(SETTINGS_ITEM) ?? [])];
  const restoreFocus = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  React.useLayoutEffect(() => {
    if (!open) return;
    const entries = items();
    (entries.find(el => el.getAttribute('aria-checked') === 'true') ?? entries[0])?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        restoreFocus();
      }
    };
    // Taps on the backdrop close via its own click handler (which restores focus); this catches
    // pointer events that land elsewhere in the document, e.g. outside the viewport.
    const onDown = event => {
      if (!event.target.closest?.('.settings-backdrop') && !wrapRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function onMenuKey(event) {
    const entries = items();
    const index = entries.indexOf(document.activeElement);
    let next;
    if (event.key === 'ArrowDown') next = (index + 1) % entries.length;
    else if (event.key === 'ArrowUp') next = (index - 1 + entries.length) % entries.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = entries.length - 1;
    else if (event.key === 'Tab') {
      restoreFocus();
      return;
    } else return;
    event.preventDefault();
    entries[next]?.focus();
  }

  function pickTheme(id) {
    setChoice(theme.setChoice(id));
    restoreFocus();
  }

  function pickLayout(id) {
    setLayoutChoice(layoutHost.setChoice(id));
    restoreFocus();
  }

  const visiblePages = pages.filter(page => debugMode || !page.settings?.debugOnly);
  const themeOptions = [{ id: 'system', label: 'System' }, ...themes];

  return (
    <div className="settings" ref={wrapRef}>
      <button
        type="button"
        className={`nav-rail-item settings-trigger${open ? ' active' : ''}`}
        ref={triggerRef}
        id={`${menuId}-trigger`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title="Settings"
        onClick={() => {
          if (open) restoreFocus();
          else { setChoice(theme.getChoice()); setLayoutChoice(layoutHost.getChoice()); setOpen(true); }
        }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icon name="gear" size={16} />
        <span>Settings</span>
      </button>
      {open && ReactDOM.createPortal(
        // Portaled to <body> inside a fixed backdrop so the nav rail's scroll container cannot clip it.
        <div className="settings-backdrop" data-testid="settings-backdrop" onClick={restoreFocus}>
        <div className="settings-menu" role="menu" id={menuId} ref={menuRef} aria-labelledby={`${menuId}-trigger`} onKeyDown={onMenuKey} onClick={event => event.stopPropagation()}>
          <div className="settings-menu-label label-xs" role="presentation" id={`${menuId}-theme`}>Theme</div>
          <div role="group" aria-labelledby={`${menuId}-theme`}>
            {themeOptions.map(option => (
              <button
                key={option.id}
                type="button"
                className="settings-menu-item"
                role="menuitemradio"
                aria-checked={choice === option.id}
                tabIndex={-1}
                onClick={() => pickTheme(option.id)}
              >
                <span className="settings-menu-mark" aria-hidden="true" />
                {option.label}
              </button>
            ))}
            {themes.length === 0 && (
              <div className="settings-menu-label label-xs" role="presentation">
                {window.CorumHost.pluginsFailed ? 'Themes unavailable (plugins failed to load)' : 'Loading themes…'}
              </div>
            )}
          </div>
          <div className="settings-menu-sep" role="separator" />
          <div className="settings-menu-label label-xs" role="presentation" id={`${menuId}-layout`}>Layout</div>
          <div role="group" aria-labelledby={`${menuId}-layout`}>
            {layouts.map(option => (
              <button
                key={option.id}
                type="button"
                className="settings-menu-item"
                role="menuitemradio"
                aria-checked={layoutChoice === option.id}
                tabIndex={-1}
                onClick={() => pickLayout(option.id)}
              >
                <span className="settings-menu-mark" aria-hidden="true" />
                {option.label}
              </button>
            ))}
          </div>
          <div className="settings-menu-sep" role="separator" />
          <button
            type="button"
            className="settings-menu-item"
            role="menuitemcheckbox"
            aria-checked={debugMode}
            tabIndex={-1}
            title="Show fully qualified names"
            onClick={onDebugMode}
          >
            <span className="settings-menu-switch" aria-hidden="true" />
            Debug mode
          </button>
          {visiblePages.length > 0 && <div className="settings-menu-sep" role="separator" />}
          {visiblePages.map(page => (
            <button
              key={pluginSectionId(page)}
              type="button"
              className="settings-menu-item"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                restoreFocus();
                onOpenPage(page);
              }}
            >
              {page.settings.label}
            </button>
          ))}
        </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function NavRail({ activeSection, onSection, pluginPages = [], debugMode, onDebugMode }) {
  const items = [
    { id: 'dashboard', icon: 'grip', label: 'Dashboard' },
    ...pluginPages.filter(page => page.nav).map(page => ({
      id: pluginSectionId(page),
      icon: page.icon ?? 'puzzle-piece',
      label: page.title,
      pluginPage: page,
    })),
  ];

  return (
    <div className="nav-rail">
      {items.map(item => (
        <button
          key={item.id}
          className={`nav-rail-item${activeSection === item.id ? ' active' : ''}`}
          onClick={() => onSection(item.id, item.pluginPage)}
          title={item.label}
          type="button"
        >
          <Icon name={item.icon} size={16} />
          <span>{item.label}</span>
        </button>
      ))}
      <SettingsMenu
        debugMode={debugMode}
        onDebugMode={onDebugMode}
        pages={pluginPages.filter(page => page.settings)}
        onOpenPage={page => onSection(pluginSectionId(page), page)}
      />
    </div>
  );
}

function BranchBar({ branches, branchResults, viewingRef, overlayRefs, overlayMode, onViewingRef, onOverlayRefs, onOverlayMode, onReload }) {
  const { useState: useLocalState, useEffect: useLocalEffect, useRef: useLocalRef } = React;
  const [pickerOpen, setPickerOpen] = useLocalState(false);
  const [comparePickerOpen, setComparePickerOpen] = useLocalState(false);
  const viewingPickerRef = useLocalRef(null);
  const comparePickerRef = useLocalRef(null);

  useLocalEffect(() => {
    if (!pickerOpen && !comparePickerOpen) return;
    function handleClickOutside(e) {
      if (viewingPickerRef.current && !viewingPickerRef.current.contains(e.target)) {
        setPickerOpen(false);
      }
      if (comparePickerRef.current && !comparePickerRef.current.contains(e.target)) {
        setComparePickerOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [pickerOpen, comparePickerOpen]);
  const failedBranches = branchResults.filter(result => result.status === 'failed');
  const compareableBranches = branches.filter(branch => branch.ref !== viewingRef);

  const effectiveOverlayRefs = overlayMode === 'consolidated'
    ? branches.filter(branch => branch.ref !== viewingRef).map(branch => branch.ref)
    : overlayMode === 'selected'
      ? overlayRefs
      : [];

  const visibleOverlayRefs = effectiveOverlayRefs.slice(0, 3);
  const hiddenCount = effectiveOverlayRefs.length - visibleOverlayRefs.length;

  return (
    <div className="branch-bar">
      <span className="branch-label">⎇</span>
      <span className="branch-label">Viewing</span>
      <div ref={viewingPickerRef} className="branch-picker-anchor">
        <span
          className="branch-chip viewing"
          onClick={() => { setPickerOpen(open => !open); setComparePickerOpen(false); }}
          title="Switch viewing branch"
        >
          {viewingRef}
        </span>
        {failedBranches.length > 0 && (
          <span className="branch-failed-badge" title={failedBranches.map(summarizeBranchFailure).join('\n')}>
            {failedBranches.length} failed
          </span>
        )}
        {pickerOpen && (
          <div className="branch-picker">
            {branches.map(branch => (
              <div
                key={branch.ref}
                className={`branch-picker-item${branch.ref === viewingRef ? ' active' : ''}`}
                onClick={() => { onViewingRef(branch.ref); setPickerOpen(false); }}
              >
                {branch.ref === viewingRef && <Icon name="check" size={11} />}
                {branch.ref}
              </div>
            ))}
            {failedBranches.map(result => (
              <div
                key={result.ref}
                className="branch-picker-item branch-picker-item-disabled"
                title={summarizeBranchFailure(result)}
              >
                <div className="branch-picker-main">{result.ref}</div>
                <div className="branch-picker-error">{summarizeBranchFailure(result)}</div>
              </div>
            ))}
          </div>
        )}
      </div>
      {overlayMode === 'selected' && (
        <>
          <span className="branch-label">Compare</span>
          <div ref={comparePickerRef} className="branch-picker-anchor">
            <span
              className="branch-chip overlay branch-chip-select"
              onClick={() => { setComparePickerOpen(open => !open); setPickerOpen(false); }}
              title="Select compare branches"
            >
              {overlayRefs.length > 0 ? `${overlayRefs.length} selected` : 'Select branches'}
            </span>
            {comparePickerOpen && (
              <div className="branch-picker">
                {compareableBranches.map(branch => (
                  <label key={branch.ref} className="branch-picker-item branch-picker-item-selectable">
                    <span className="branch-picker-main">{branch.ref}</span>
                    <input
                      className="branch-picker-check"
                      type="checkbox"
                      checked={overlayRefs.includes(branch.ref)}
                      onChange={() => onOverlayRefs(overlayRefs.includes(branch.ref)
                        ? overlayRefs.filter(ref => ref !== branch.ref)
                        : [...overlayRefs, branch.ref])}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      {overlayMode !== 'single' && effectiveOverlayRefs.length > 0 && (
        <span className="branch-label">overlaid with</span>
      )}
      {overlayMode === 'selected' && visibleOverlayRefs.map(ref => (
        <span key={ref} className="branch-chip overlay">
          {ref}
          <span
            className="branch-chip-remove"
            onClick={() => onOverlayRefs(overlayRefs.filter(item => item !== ref))}
          >x</span>
        </span>
      ))}
      {overlayMode === 'consolidated' && visibleOverlayRefs.map(ref => (
        <span key={ref} className="branch-chip overlay">{ref}</span>
      ))}
      {hiddenCount > 0 && (
        <span className="branch-chip more">+{hiddenCount} more</span>
      )}
      <div className="branch-bar-spacer" />
      <span className="branch-chip reload" onClick={onReload} title="Reload branches and graph data">
        Reload
      </span>
      <div className="branch-seg">
        {['single', 'selected', 'consolidated'].map(mode => (
          <span
            key={mode}
            className={`branch-seg-item${overlayMode === mode ? ' active' : ''}`}
            onClick={() => onOverlayMode(mode)}
          >
            {mode.charAt(0).toUpperCase() + mode.slice(1)}
          </span>
        ))}
      </div>
    </div>
  );
}

function HeroCard({ value, label }) {
  return (
    <div className="hero-card">
      <div className="hero-number">{value}</div>
      <div className="hero-label">{label}</div>
    </div>
  );
}

function DashboardPage({ nodes, templates, kinds, gitMode, viewingRef, branches, branchResults }) {
  const [stats, setStats] = useState(null);
  const [branchDiff, setBranchDiff] = useState(null);

  const defaultBranchRef = branches.find(b => b.isDefault)?.ref ?? null;
  const isOnNonDefaultBranch = gitMode && viewingRef && defaultBranchRef && viewingRef !== defaultBranchRef;

  useEffect(() => {
    const refParam = viewingRef ? `?ref=${encodeURIComponent(viewingRef)}` : '';
    fetch(`/api/stats${refParam}`)
      .then(res => res.ok ? res.json() : Promise.reject(res.status))
      .then(setStats)
      .catch(() => setStats(null));
  }, [viewingRef]);

  useEffect(() => {
    if (!isOnNonDefaultBranch) { setBranchDiff(null); return; }
    fetch(`/api/overlay/${encodeURIComponent(viewingRef)}`)
      .then(res => res.ok ? res.json() : Promise.reject(res.status))
      .then(data => {
        const added = (data.nodes || []).filter(n => n.ghostState === 'local').length;
        const removed = (data.nodes || []).filter(n => n.ghostState === 'default-only').length;
        setBranchDiff({ added, removed, defaultBranch: defaultBranchRef });
      })
      .catch(() => setBranchDiff(null));
  }, [isOnNonDefaultBranch, viewingRef, defaultBranchRef]);

  const totalEdges = stats ? Object.values(stats.edgesByType).reduce((a, b) => a + b, 0) : '…';

  const templateMap = new Map(templates.map(t => [t.name, t]));

  const nodesByTemplate = stats
    ? Object.entries(stats.nodesByTemplate).sort((a, b) => b[1] - a[1])
    : [];

  const kindLabels = new Map((kinds ?? []).map(kind => [kind.id, kind.label]));
  const namespacesByKind = stats
    ? Object.entries(stats.namespacesByKind ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    : [];

  const nodesByComponent = stats
    ? Object.entries(stats.nodesByNamespace).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    : [];

  const nodesByState = stats
    ? Object.entries(stats.nodesByState).sort((a, b) => b[1] - a[1])
    : [];

  const nodesByStability = stats
    ? Object.entries(stats.nodesByStability).sort((a, b) => b[1] - a[1])
    : [];

  const edgeRows = stats
    ? Object.entries(stats.edgesByType).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1])
    : [];

  const orphanRows = stats
    ? Object.entries(stats.orphansByTemplate).sort((a, b) => b[1] - a[1])
    : [];

  return (
    <div className="content">
      <div className="dashboard-hero">
        <HeroCard value={stats ? stats.namespaceCount : '…'} label="Namespaces" />
        <HeroCard value={stats ? stats.nodeCount : '…'} label="Nodes" />
        <HeroCard value={totalEdges} label="Edges" />
        <HeroCard value={stats ? stats.orphanNodeCount : '…'} label="Orphan Nodes" />
      </div>

      {branchDiff && (
        <div className="branch-diff-callout">
          <span className="branch-diff-branch">⎇ {viewingRef}</span>
          <span className="branch-diff-label">vs {branchDiff.defaultBranch}</span>
          {branchDiff.added > 0 && <span className="branch-diff-added">+{branchDiff.added} added</span>}
          {branchDiff.removed > 0 && <span className="branch-diff-removed">−{branchDiff.removed} removed</span>}
          {branchDiff.added === 0 && branchDiff.removed === 0 && (
            <span className="branch-diff-label">No changes</span>
          )}
        </div>
      )}

      <div className="dashboard-grid">
        <div className="dashboard-panel">
          <div className="card-head">Nodes by Type</div>
          <div className="card-body" style={{ padding: '12px 16px' }}>
            {stats === null && <div className="label-sm">Loading…</div>}
            {nodesByTemplate.map(([name, count]) => {
              const tmpl = templateMap.get(name);
              return (
                <div key={name} className="stat-row">
                  <span className="stat-row-label">
                    <span className="stat-colour-dot" style={templateColourStyle(name)} />
                    {tmpl?.ui?.displayName ?? name}
                  </span>
                  <span className="stat-row-value">{count}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="dashboard-panel">
          <div className="card-head">Namespaces by Kind</div>
          <div className="card-body" style={{ padding: '12px 16px' }}>
            {stats === null && <div className="label-sm">Loading…</div>}
            {namespacesByKind.map(([kind, count]) => (
              <div key={kind} className="stat-row">
                <span className="stat-row-label">
                  <span className="stat-colour-dot" style={{ '--node-colour': kindColour(kind) }} />
                  {kindLabels.get(kind) ?? kind}
                </span>
                <span className="stat-row-value">{count}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="dashboard-panel">
          <div className="card-head">Nodes by Namespace</div>
          <div className="card-body" style={{ padding: '12px 16px' }}>
            {stats === null && <div className="label-sm">Loading…</div>}
            {nodesByComponent.map(([name, count]) => (
              <div key={name} className="stat-row">
                <span className="stat-row-label">{name}</span>
                <span className="stat-row-value">{count}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="dashboard-panel">
          <div className="card-head">Orphan Nodes by Type</div>
          <div className="card-body" style={{ padding: '12px 16px' }}>
            {stats === null && <div className="label-sm">Loading…</div>}
            {stats !== null && orphanRows.length === 0 && <div className="label-sm">No orphan nodes.</div>}
            {orphanRows.map(([name, count]) => {
              const tmpl = templateMap.get(name);
              return (
                <div key={name} className="stat-row">
                  <span className="stat-row-label">
                    <span className="stat-colour-dot" style={templateColourStyle(name)} />
                    {tmpl?.ui?.displayName ?? name}
                  </span>
                  <span className="stat-row-value">{count}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="dashboard-panel">
          <div className="card-head">Edge Types</div>
          <div className="card-body" style={{ padding: '12px 16px' }}>
            {stats === null && <div className="label-sm">Loading…</div>}
            {stats !== null && edgeRows.length === 0 && <div className="label-sm">No semantic edges.</div>}
            {edgeRows.map(([type, count]) => (
              <div key={type} className="stat-row">
                <span className="stat-row-label">
                  <span className="tag edge-type-tag edge-coloured" style={edgeTypeStyle(type)}>{type}</span>
                </span>
                <span className="stat-row-value">{count}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="dashboard-panel">
          <div className="card-head">State & Stability</div>
          <div className="card-body" style={{ padding: '12px 16px' }}>
            {stats === null && <div className="label-sm">Loading…</div>}
            {nodesByState.map(([state, count]) => (
              <div key={state} className="stat-row">
                <span className="stat-row-label"><StateTag state={state} /></span>
                <span className="stat-row-value">{count}</span>
              </div>
            ))}
            <div className="rule-strong" style={{ margin: '8px 0' }} />
            {nodesByStability.map(([stability, count]) => (
              <div key={stability} className="stat-row">
                <span className="stat-row-label"><StabilityTag stability={stability} /></span>
                <span className="stat-row-value">{count}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="dashboard-panel">
          <div className="card-head">Diagnostics</div>
          <div className="card-body" style={{ padding: '12px 16px' }}>
            {stats === null && <div className="label-sm">Loading…</div>}
            {stats !== null && stats.diagnosticCount > 0 && (
              <span className="text-warning">
                {stats.diagnosticCount} load warning{stats.diagnosticCount !== 1 ? 's' : ''}
              </span>
            )}
            {stats !== null && stats.diagnosticCount === 0 && (
              <span className="text-success">No issues</span>
            )}
          </div>
        </div>

        {gitMode && (
          <div className="dashboard-panel">
            <div className="card-head">Branch Health</div>
            <div className="card-body" style={{ padding: '12px 16px' }}>
              {branchResults.map(result => (
                <div key={result.ref} className="stat-row">
                  <span className="stat-row-label">
                    <Icon
                      name={result.status === 'loaded' ? 'circle-check' : 'circle-xmark'}
                      size={12}
                    />
                    <span>{result.ref}</span>
                  </span>
                  {result.status === 'failed' && (
                    <span className="label-sm warning-note" style={{ maxWidth: 200 }}>
                      {result.diagnostics?.[0]?.message ?? result.error ?? 'failed'}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* Roll-ups across owned children yield several edges to the same remote node; group them so each
   (type, remote) pair is one row, annotated with the child endpoints when more than one is involved. */
function groupEdges(edges, remoteKey, localKey) {
  const groups = new Map();
  for (const edge of edges) {
    const key = `${edge.type}\u0000${edge[remoteKey]}`;
    if (!groups.has(key)) groups.set(key, { edge, remoteId: edge[remoteKey], locals: [] });
    const local = edge[localKey];
    const group = groups.get(key);
    if (!group.locals.includes(local)) group.locals.push(local);
  }
  return [...groups.values()];
}

function ConnectionRow({ group, rootId, nodeMap, templateMap, onNavigate }) {
  const { edge, remoteId, locals } = group;
  const node = nodeMap.get(remoteId);
  const tmpl = node ? templateMap.get(node.template) : null;
  const children = locals.filter(id => id !== rootId).map(id => id.split('.').pop());
  const via = locals.length > 1 && children.length > 0 ? `via ${children.join(', ')}` : null;
  return (
    <RelationRow
      testId="edge-row"
      tag={edge.type}
      edgeType={edge.type}
      template={node?.template}
      templateName={tmpl?.ui?.displayName ?? node?.template ?? '?'}
      name={remoteId.split('.').pop()}
      title={remoteId}
      nodeId={remoteId}
      onActivate={() => onNavigate(remoteId)}
      meta={(via || node) && (
        <>
          {via && <span className="label-sm relation-via">{via}</span>}
          {node && <StateTag state={node.state} />}
          {node && <StabilityTag stability={node.stability} />}
        </>
      )}
      actions={<NodeLinks nodeId={remoteId} surface="relations" />}
    />
  );
}

function EdgePanel({ inbound, outbound, allNodes, templates, onNavigate, rootId }) {
  const { useState: useLocalState } = React;
  const [open, setOpen] = useLocalState(() => {
    try { return localStorage.getItem('corum:edgePanelOpen') === 'true'; } catch { return false; }
  });

  if (inbound.length === 0 && outbound.length === 0) return null;

  function toggle() {
    setOpen(prev => {
      const next = !prev;
      try { localStorage.setItem('corum:edgePanelOpen', String(next)); } catch {}
      return next;
    });
  }

  const nodeMap = new Map(allNodes.map(n => [n.id, n]));
  const templateMap = new Map(templates.map(t => [t.name, t]));

  const rowProps = { rootId, nodeMap, templateMap, onNavigate };
  const inboundGroups = groupEdges(inbound, 'from', 'to');
  const outboundGroups = groupEdges(outbound, 'to', 'from');

  return (
    <div className="card connections-card" style={{ marginBottom: 16 }}>
      <div
        className="card-head"
        onClick={toggle}
        style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12, userSelect: 'none' }}
      >
        <span>Connections</span>
        {inbound.length > 0 && <span className="label-sm">← {inbound.length} inbound</span>}
        {outbound.length > 0 && <span className="label-sm">→ {outbound.length} outbound</span>}
        <span style={{ marginLeft: 'auto' }}><Icon name={open ? 'chevron-up' : 'chevron-down'} size={12} /></span>
      </div>
      {open && (
        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '12px 16px' }}>
          {inbound.length > 0 && (
            <div>
              <RelationList label="Inbound">
                {inboundGroups.map(group => <ConnectionRow key={group.edge.id} group={group} {...rowProps} />)}
              </RelationList>
            </div>
          )}
          {outbound.length > 0 && (
            <div>
              <RelationList label="Outbound">
                {outboundGroups.map(group => <ConnectionRow key={group.edge.id} group={group} {...rowProps} />)}
              </RelationList>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

class PluginErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    console.error(`Plugin "${this.props.pluginId}" failed`, error);
  }
  render() {
    if (this.state.error) {
      return (
        <ErrorPanel
          title="Plugin error"
          testId="plugin-error"
          message={`Plugin "${this.props.pluginId}" failed: ${this.state.error.message ?? String(this.state.error)}`}
        />
      );
    }
    return this.props.children;
  }
}

function PluginMount({ page, hostState, sidebar = false }) {
  const ref = React.useRef(null);
  const handleRef = React.useRef(null);
  const [error, setError] = useState(null);
  if (error) throw error;
  if (!handleRef.current) {
    handleRef.current = window.CorumHost.createContext(
      { pluginId: page.pluginId, pageId: page.id },
      hostState,
      setError,
    );
  }
  // Route, param, branch and template changes reach the mounted page through ctx.subscribe; no remount.
  useEffect(() => { handleRef.current.update(hostState); });
  useEffect(() => {
    const dispose = sidebar
      ? page.mountSidebar(ref.current, handleRef.current.ctx)
      : page.mount(ref.current, handleRef.current.ctx);
    return () => { if (typeof dispose === 'function') dispose(); };
  }, []);
  return sidebar
    ? <div ref={ref} className="plugin-sidebar" data-plugin={page.pluginId} data-sidebar={page.id} />
    : <div ref={ref} className="plugin-host" data-plugin={page.pluginId} data-page={page.id} />;
}

// A plugin's navigation panel, shown in the list pane. It stays mounted while the user moves between the
// plugin's pages and the host node page, so its own state (open branches, scroll) survives navigation.
function PluginSidebar({ page, hostState }) {
  return (
    <PluginErrorBoundary key={`${page.pluginId}/sidebar@${hostState.viewingRef ?? ''}`} pluginId={page.pluginId}>
      <PluginMount page={page} hostState={hostState} sidebar />
    </PluginErrorBoundary>
  );
}

function PluginUnavailablePage({ pluginId, reason, nodeId, viewingRef }) {
  return (
    <div className="content">
      <h1>Plugin unavailable</h1>
      <p>{reason ?? `Plugin "${pluginId}" is not available.`}</p>
      {nodeId && (
        <p>
          <a href={buildRoute({ pathname: '/node', params: { id: nodeId }, branch: viewingRef })}>
            Open the generic node page
          </a>
        </p>
      )}
    </div>
  );
}

function pluginUnavailableReason(pluginId, pageId) {
  const entry = hostRegistry.plugins().find(plugin => plugin.id === pluginId);
  if (!entry) return `Plugin "${pluginId}" is not installed.`;
  if (entry.status !== 'enabled') return `Plugin "${pluginId}" is ${entry.status}${entry.reason ? `: ${entry.reason}` : '.'}`;
  return `Plugin "${pluginId}" has no page "${pageId}".`;
}

// Master-detail routes. A plugin page can declare a sidebar; the host only reads that declaration.
function sidebarPageFor(route) {
  if (route.pathname === '/node') return hostRegistry.nodeSidebarPage();
  if (!route.plugin) return null;
  const page = hostRegistry.findPage(route.plugin.id, route.plugin.page);
  return page?.sidebar ? page : null;
}

function isDetailRoute(route) {
  const page = sidebarPageFor(route);
  return Boolean(page) && (route.pathname === '/node' || page.detail);
}

// Where "back" lands on mobile: the page that owns the node sidebar.
function listRouteHash(branch) {
  const page = hostRegistry.nodeSidebarPage();
  return page ? buildRoute({ pathname: `/p/${page.pluginId}/${page.id}`, branch }) : null;
}

function PluginPage({ route, templates, templatesByName, nodes, viewingRef, revision, overlayRefs }) {
  const { id: pluginId, page: pageId } = route.plugin;
  const page = hostRegistry.findPage(pluginId, pageId);
  if (!page) {
    return (
      <PluginUnavailablePage pluginId={pluginId} reason={pluginUnavailableReason(pluginId, pageId)} nodeId={route.params.get('id')} viewingRef={viewingRef} />
    );
  }
  // Remount only when the plugin, page or viewed branch changes, never for query-param changes.
  const mountKey = `${pluginId}/${pageId}@${viewingRef ?? ''}`;
  const hostState = { route, viewingRef, templates, revision, overlayRefs, nodes, templatesByName };
  return (
    <PluginErrorBoundary key={mountKey} pluginId={pluginId}>
      <PluginMount page={page} hostState={hostState} />
    </PluginErrorBoundary>
  );
}

function NodePage({ edgeTypes, nodeId, explorerView = false, templates, templatesByName, onNavigate, refreshToken, viewingRef, overlayRefs, compact = true }) {
  const [cluster, setCluster] = useState(null);
  const [error, setError] = useState(null);
  // Depend on the requested refs, not array identity: host updates can create
  // equivalent arrays and must not replace the focused heading with Loading.
  const overlayParam = overlayRefs && overlayRefs.length > 0
    ? '&' + overlayRefs.map(ref => `overlayRefs=${encodeURIComponent(ref)}`).join('&')
    : '';

  useEffect(() => {
    if (!nodeId) return;
    const controller = new AbortController();
    setCluster(null);
    setError(null);
    const refParam = viewingRef ? `&ref=${encodeURIComponent(viewingRef)}` : '';
    fetch(`/api/cluster?nodeId=${encodeURIComponent(nodeId)}&includeCategories=semantic,lineage&expand=types${refParam}${overlayParam}`, { signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject(response.status))
      .then(async data => {
        if (!data.owner) return data;
        const response = await fetch(`/api/cluster?nodeId=${encodeURIComponent(data.owner.id)}&includeCategories=semantic,lineage&expand=types${refParam}${overlayParam}`, { signal: controller.signal });
        if (!response.ok) throw response.status;
        return response.json();
      })
      .then(setCluster)
      .catch(err => { if (err.name !== 'AbortError') setError(String(err)); });
    return () => controller.abort();
  }, [nodeId, refreshToken, viewingRef, overlayParam]);

  const rootNode = cluster?.root ?? null;
  const matchKeys = useMemo(
    // Child nodes resolve through their owning cluster root (cluster.owner), like roots do.
    () => (rootNode ? matchKeysFor(cluster.owner?.template ?? rootNode.template, templatesByName) : []),
    [rootNode, cluster, templatesByName],
  );
  const target = useMemo(
    // view=explorer always shows this page: no redirect, even with a single claimant (ADR-010 5a).
    () => (matchKeys.length > 0 && !explorerView ? resolveNodeTarget(hostRegistry, matchKeys) : { kind: 'generic' }),
    [matchKeys, explorerView],
  );

  useEffect(() => {
    if (target.kind !== 'page') return;
    location.replace(buildRoute({
      pathname: `/p/${target.pluginId}/${target.pageId}`,
      params: { id: nodeId },
      branch: viewingRef,
    }));
  }, [target, rootNode, nodeId, viewingRef]);

  if (!nodeId) return <div className="content"><p className="label-sm">No node selected.</p></div>;
  if (error) return <ErrorPanel message={`Error loading node: ${error}`} />;
  if (!cluster || target.kind === 'page') return <LoadingPanel message="Loading..." />;

  const { view, ancestors, lookupNodes, container, siblingTypeIds } = scopeClusterToNode(cluster, nodeId);
  const { root, descendants, includedNodes, edges } = view;
  const clusterIds = new Set([root.id, ...descendants.map(d => d.id)]);
  const role = name => matchKeysFor(name, templatesByName).find(key => ['field', 'value', 'type-container', 'enum-container', 'mapping'].includes(key));
  const dataNode = node => node && ['type-container', 'enum-container'].includes(role(node.template));
  const nodeById = new Map(lookupNodes.map(node => [node.id, node]));
  const panelTypes = new Set(edgeTypes.filter(def => def.category === 'semantic' && !def.hidden).map(def => def.name));
  const panelEdges = edges.filter(edge => !dataNode(nodeById.get(clusterIds.has(edge.from) ? edge.to : edge.from)));
  const { inbound: panelInbound, outbound: panelOutbound } = classifyEdges(panelEdges, clusterIds, panelTypes);
  // Nodes used to resolve the far end of an edge or a type reference: the whole cluster, not just what is displayed.
  const allNodes = lookupNodes;
  const provenance = window.CorumHost.provenanceRows(root, cluster.root);
  const template = templates.find(item => item.name === root.template);

  const displayChildren = new Map();
  for (const child of descendants) {
    if (!displayChildren.has(child.template)) displayChildren.set(child.template, []);
    displayChildren.get(child.template).push(child);
  }
  const displayedNodeIds = new Set([
    root.id,
    ...Array.from(displayChildren.values()).reduce((all, group) => all.concat(group), []).map(child => child.id),
    ...includedNodes.map(n => n.id),
  ]);
  const rootSpecializedNodes = dataNode(root) ? [[root.template, [root]]] : [];
  const childDisplayEntries = [...displayChildren.entries()]
    .filter(([templateName]) => !['field', 'value', 'mapping'].includes(role(templateName)));
  // A field or enum value page shows its own row (type, links) inside its container's card, without the siblings.
  const containerSection = role(container?.template) === 'type-container' ? '.fields.' : '.values.';
  const containerEntries = container
    ? [[container.template, [container]]]
    : [];
  const containerNodes = container
    ? allNodes.filter(n => !n.id.startsWith(container.id + containerSection)
      || n.id === root.id || n.id.startsWith(root.id + '.'))
    : allNodes;
  const displayEntries = [...containerEntries, ...rootSpecializedNodes, ...childDisplayEntries];
  // includedNodes now contains only directly-connected external nodes:
  // - Schema / EnumDefinition: with structural children (fields/values) and referenced types
  // - All other templates (DomainEvent, Command, etc.): root metadata only for connectivity panel
  // This is computed server-side via expandExternalNodes, so no client-side filtering is needed.
  // On a scoped page, types owned by the same owner that the subtree links to are carried in too (siblingTypeIds).
  const includedSchemaNodes = includedNodes.filter(n => role(n.template) === 'type-container' && (!n.parentId || siblingTypeIds.has(n.id)));
  const includedEnumNodes = includedNodes.filter(n => role(n.template) === 'enum-container' && (!n.parentId || siblingTypeIds.has(n.id)));

  // Owned items link to their own page; the breadcrumb leads back to the owner.
  const nodeHref = id => buildRoute({ pathname: '/node', params: { id }, branch: viewingRef });

  function handlePropertyNavigate(targetNodeId) {
    if (displayedNodeIds.has(targetNodeId)) {
      document.getElementById(anchorIdForNode(targetNodeId))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    onNavigate(targetNodeId);
  }

  return (
    <div className="content">
      <div id={anchorIdForNode(root.id)} style={{ marginBottom: 18 }}>
        <div data-testid="node-title-row" style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0 }}>{displayName(root.id)}</h1>
          <TemplateBadge name={templateDisplayName(template)} template={root.template} />
          <StateTag state={root.state} />
          <StabilityTag stability={root.stability} />
          <NodeLinks nodeId={root.id} surface="header" />
        </div>
        {ancestors.length > 0 && (
          <nav className="label-sm" aria-label="Breadcrumb" data-testid="node-breadcrumb" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
            {[...ancestors, root].map((node, index, chain) => (
              <React.Fragment key={node.id}>
                {index > 0 && <span aria-hidden="true">›</span>}
                {node.ownedSection && <><span>{node.ownedSection}</span><span aria-hidden="true">›</span></>}
                {index < chain.length - 1
                  ? <a className="node-ref-link" href={buildRoute({ pathname: '/node', params: { id: node.id }, branch: viewingRef })} onClick={event => { event.preventDefault(); onNavigate(node.id); }}>{displayName(node.id)}</a>
                  : <span aria-current="page">{displayName(node.id)}</span>}
              </React.Fragment>
            ))}
          </nav>
        )}
        <div className="label-sm mono">{root.id}</div>
      </div>

      <EdgePanel
        inbound={panelInbound}
        outbound={panelOutbound}
        allNodes={allNodes}
        templates={templates}
        onNavigate={onNavigate}
        rootId={root.id}
      />

      <div className="meta-strip">
        {[
          ['Namespace', root.namespace],
          ['State', root.state],
          ['Stability', root.stability],
          ['Schema version', root.schemaVersion],
          ['Last modified', root.lastModifiedAt],
        ].map(([label, value]) => (
          <div key={label} className="meta-cell">
            <div className="label-xs">{label}</div>
            <div className="row-detail">{value}</div>
          </div>
        ))}
      </div>

      {Object.keys(root.properties ?? {}).length > 0 && (
        <div className="card">
          <div className="card-head">Properties</div>
          <div className="card-body">
            <PropertiesTable
              properties={root.properties}
              onNavigate={handlePropertyNavigate}
              propertyHints={template?.ui?.propertyDisplay ?? {}}
            />
          </div>
        </div>
      )}

      {displayEntries.map(([templateName, groupNodes]) => (
          <SchemaCard
            key={templateName}
            title={templateName}
            nodes={groupNodes}
            allNodes={container && templateName === container.template ? containerNodes : allNodes}
            nodeHref={nodeHref}
            edges={edges}
            anchorIdForNode={anchorIdForNode}
            overlayFields={cluster.overlay ? cluster.overlay.fields : null}
            overlayRefs={cluster.overlay ? cluster.overlay.overlayRefs : null}
            compact={compact}
          />
        ))}
      {includedSchemaNodes.length > 0 && (
        <SchemaCard
          key="__shared-schemas__"
          title="Schema"
          nodes={includedSchemaNodes}
          allNodes={allNodes}
          edges={edges}
          anchorIdForNode={anchorIdForNode}
          isShared={true}
          compact={compact}
        />
      )}
      {includedEnumNodes.length > 0 && (
        <SchemaCard
          key="__shared-enums__"
          title="EnumDefinition"
          nodes={includedEnumNodes}
          allNodes={allNodes}
          edges={edges}
          anchorIdForNode={anchorIdForNode}
          isShared={true}
          compact={compact}
        />
      )}
      {provenance.length > 0 && (
        <footer className="provenance-footer" aria-label="Provenance">
          {provenance.map(({ label, values }) => (
            <div key={label}>
              <div className="label-xs">{label}</div>
              {values.map((value, index) => <div className="provenance-value mono" key={index}>{value}</div>)}
            </div>
          ))}
        </footer>
      )}
    </div>
  );
}

function resolveTemplates(templates) {
  const map = new Map(templates.map(t => [t.name, t]));
  for (const t of templates) {
    const groupName = t.ui?.nav?.navGroup;
    if (!groupName || t.ui?.colour) continue;
    const groupColour = map.get(groupName)?.ui?.colour;
    if (groupColour) {
      t.ui = { ...t.ui, colour: groupColour };
    }
  }
  return templates;
}

function App() {
  const [templates, setTemplates] = useState([]);
  const [edgeTypes, setEdgeTypes] = useState([]);
  const [nodes, setNodes] = useState([]);
  const [kinds, setKinds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 780px)').matches);
  const listPane = React.useRef(null);
  const detailPane = React.useRef(null);
  // Data revision: bumped after every graph reload; plugin pages see it as ctx.revision, host pages as refreshToken.
  const [revision, setRevision] = useState(0);
  const refreshToken = revision;
  const [gitMode, setGitMode] = useState(false);
  const [branchReady, setBranchReady] = useState(false);
  const [branches, setBranches] = useState([]);
  const [branchResults, setBranchResults] = useState([]);
  const [viewingRef, setViewingRef] = useState(null);
  const [overlayRefs, setOverlayRefs] = useState([]);
  const [overlayMode, setOverlayMode] = useState('single');
  const [debugMode, setDebugMode] = useState(() => {
    try { return localStorage.getItem('corum:debugMode') === 'true'; } catch { return false; }
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const [allTemplates, setAllTemplates] = useState([]);
  const [hostReady, setHostReady] = useState(false);

  useEffect(() => {
    window.CorumHost.ready.then(() => setHostReady(true));
  }, []);

  const nodesById = useMemo(() => new Map(nodes.map(node => [node.id, node])), [nodes]);
  const templatesByName = useMemo(() => new Map(allTemplates.map(template => [template.name, template])), [allTemplates]);

  // One live host-level ctx (pluginId "host") so SDK components in host pages (node title row, connection rows) read the same state as plugin pages.
  const hostCtxHandle = React.useRef(null);
  // The branches whose changes are overlaid on the view; plugins read them as ctx.overlayRefs.
  const activeOverlayRefs = useMemo(() =>
    overlayMode === 'single' ? [] :
    overlayMode === 'consolidated' ? branches.filter(branch => branch.ref !== viewingRef).map(branch => branch.ref) :
    overlayRefs,
  [overlayMode, branches, viewingRef, overlayRefs]);

  const hostState = { route, viewingRef, templates, revision, overlayRefs: activeOverlayRefs, nodes, templatesByName };
  if (!hostCtxHandle.current) {
    hostCtxHandle.current = window.CorumHost.createContext({ pluginId: 'host', pageId: 'home' }, hostState, error => console.error('Host context error', error));
  } else {
    hostCtxHandle.current.update(hostState);
  }
  const hostCtx = useMemo(
    () => ({ ...hostCtxHandle.current.ctx }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [route, viewingRef, templates, revision, activeOverlayRefs, nodes, templatesByName, hostReady],
  );

  function handleDebugMode() {
    setDebugMode(prev => {
      const next = !prev;
      try { localStorage.setItem('corum:debugMode', String(next)); } catch {}
      return next;
    });
  }

  const refreshGraphData = useCallback((targetViewingRef = viewingRef) => {
    setError(null);
    const refParam = targetViewingRef ? `?ref=${encodeURIComponent(targetViewingRef)}` : '';
    return Promise.all([
      fetch(`/api/templates${refParam}`).then(response => response.ok ? response.json() : Promise.reject(response.status)),
      fetch(`/api/templates?includeCore=true${targetViewingRef ? `&ref=${encodeURIComponent(targetViewingRef)}` : ''}`).then(response => response.ok ? response.json() : Promise.reject(response.status)),
      fetch(`/api/nodes${refParam}`).then(response => response.ok ? response.json() : Promise.reject(response.status)),
      fetch(`/api/kinds${refParam}`).then(response => response.ok ? response.json() : Promise.reject(response.status)),
      // Edge metadata supplies lineage flow, labels, connection categories and colours.
      fetch(`/api/edge-types${refParam}`).then(response => response.ok ? response.json() : []).catch(() => []),
    ])
      .then(([templateData, allTemplateData, nodeData, kindData, edgeTypeData]) => {
        setEdgeTypes(edgeTypeData);
        setTemplates(resolveTemplates(templateData));
        setAllTemplates(allTemplateData);
        window.CorumHost.applyPackColours(resolveTemplates(allTemplateData), edgeTypeData);
        setNodes(nodeData);
        setKinds(kindData.kinds ?? []);
        setLoading(false);
      })
      .catch(err => {
        setError(String(err));
        setLoading(false);
      });
  }, [viewingRef]);

  const refreshBranchState = useCallback(() => {
    return fetch('/api/branches')
      .then(res => {
        if (!res.ok) return null;
        return res.json();
      })
      .then(data => {
        if (!data) return null;
        setGitMode(true);
        setBranches(data.branches || []);
        setBranchResults(data.results || []);
        const urlRef = parseRoute(window.location.hash).branch;
        const validUrlRef = (data.branches || []).find(branch => branch.ref === urlRef);
        const validViewingRef = (data.branches || []).find(branch => branch.ref === viewingRef);
        const nextViewingRef = validUrlRef ? urlRef : (validViewingRef ? viewingRef : data.default);
        setViewingRef(nextViewingRef);
        return { nextViewingRef };
      })
      .catch(() => null);
  }, [viewingRef]);

  const refreshAllData = useCallback(() => {
    return refreshBranchState()
      .then(result => refreshGraphData(result?.nextViewingRef ?? viewingRef))
      .then(() => setRevision(current => current + 1));
  }, [refreshBranchState, refreshGraphData, viewingRef]);

  useEffect(() => {
    if (!window.EventSource) return;
    const eventSource = new EventSource('/api/events');
    // The plugin registry is built once at boot, so a changed plugin list needs a full page reload.
    const onGraphReloaded = () => {
      window.CorumHost.pluginsChangedOnServer().then(changed => {
        if (changed) location.reload();
      });
      refreshAllData();
    };
    eventSource.addEventListener('graph-reloaded', onGraphReloaded);
    return () => {
      eventSource.removeEventListener('graph-reloaded', onGraphReloaded);
      eventSource.close();
    };
  }, [refreshAllData]);

  useEffect(() => {
    refreshBranchState().finally(() => setBranchReady(true));
  }, [refreshBranchState]);

  useEffect(() => {
    // Resolve the initial branch before rendering graph/detail data. Otherwise
    // a late branch response can discard a heading that already received focus.
    if (branchReady && (viewingRef !== null || !gitMode)) {
      refreshGraphData();
    }
  }, [branchReady, viewingRef, gitMode, refreshGraphData]);

  useEffect(() => {
    const handler = () => {
      const next = parseRoute(location.hash);
      setRoute(next);
    };
    const query = matchMedia('(max-width: 780px)');
    const resize = () => setMobile(query.matches);
    query.addEventListener('change', resize);
    window.addEventListener('hashchange', handler);
    return () => {
      window.removeEventListener('hashchange', handler);
      query.removeEventListener('change', resize);
    };
  }, []);

  // Mobile master-detail history. Which routes are lists and details comes from the plugin registry, so it
  // starts once the plugins are known.
  useEffect(() => {
    if (!hostReady) return undefined;
    let previous = parseRoute(window.location.hash);
    function syncHistory(next) {
      const listHash = listRouteHash(next.branch);
      if (listHash && matchMedia('(max-width: 780px)').matches && isDetailRoute(next) && !history.state?.corumDetail) {
        // Seed a list entry behind direct links and nodes opened from other sections.
        const hash = location.hash;
        history.replaceState(null, '', listHash);
        history.pushState({ corumDetail: true }, '', hash);
      }
    }
    syncHistory(previous);
    const handler = () => {
      const next = parseRoute(location.hash);
      if (isDetailRoute(next) && sidebarPageFor(previous) && !isDetailRoute(previous)) {
        history.replaceState({ corumDetail: true }, '');
      } else {
        syncHistory(next);
      }
      previous = next;
    };
    const query = matchMedia('(max-width: 780px)');
    const resize = () => syncHistory(parseRoute(location.hash));
    query.addEventListener('change', resize);
    window.addEventListener('hashchange', handler);
    return () => {
      window.removeEventListener('hashchange', handler);
      query.removeEventListener('change', resize);
    };
  }, [hostReady]);

  // Host routes that predate their plugin (#/namespaces, #/namespace?name=…) redirect to the plugin page
  // that declares them; with that plugin unavailable they show the plugin-unavailable page instead.
  // Host routes always win: a legacy path can never shadow the dashboard or the canonical node page.
  const hostOwnsRoute = route.pathname === '/node' || route.pathname === '/dashboard' || route.pathname === '/';
  const legacy = hostReady && !hostOwnsRoute ? hostRegistry.findLegacyPage(route.pathname) : null;
  const legacyHash = legacy && legacy.entry.status === 'enabled'
    ? buildRoute({ pathname: `/p/${legacy.page.pluginId}/${legacy.page.id}`, params: route.params, branch: route.branch })
    : null;
  useEffect(() => {
    if (legacyHash) location.replace(legacyHash);
  }, [legacyHash]);

  useEffect(() => {
    function handleKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  const activeNodeId = route.pathname === '/node' ? route.params.get('id') : null;
  // Master-detail layout: a plugin page may declare a sidebar (a navigation tree) that sits in the list pane,
  // and may also accompany the host node page. Without such a plugin the node page has no sidebar.
  const sidebarPage = hostReady ? sidebarPageFor(route) : null;
  const showTree = Boolean(sidebarPage);
  const detailOpen = route.pathname === '/node' || Boolean(sidebarPage?.detail);
  const pluginPages = hostReady ? hostRegistry.pages() : [];
  // A sidebar's detail pages (not in the rail) highlight the rail entry of their plugin's list page.
  const sectionPage = !sidebarPage ? null
    : pluginPages.find(page => page.pluginId === sidebarPage.pluginId && page.nav && page.sidebar && !page.detail) ?? sidebarPage;
  const activeSection = sectionPage && (activeNodeId || sidebarPage.detail)
    ? pluginSectionId(sectionPage)
    : route.plugin
      ? `plugin:${route.plugin.id}/${route.plugin.page}`
      : (route.pathname.slice(1) || 'dashboard');
  useEffect(() => {
    if (!mobile || !showTree) return;
    const pane = detailOpen ? detailPane.current : listPane.current;
    let frame;
    const observer = new MutationObserver(focusTarget);
    function focusTarget() {
      const target = pane?.querySelector(detailOpen ? 'h1' : '.explorer-nav-node-item.active');
      if (!target) return;
      target.tabIndex = detailOpen ? -1 : 0;
      target.focus({ preventScroll: true });
      if (document.activeElement === target) {
        observer.disconnect();
      } else {
        // Visibility may still be changing as the pane starts its transition.
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(focusTarget);
      }
    }
    // Node headings arrive asynchronously after the cluster request.
    if (pane) observer.observe(pane, { childList: true, subtree: true });
    focusTarget();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [mobile, detailOpen, activeNodeId, showTree]);

  useEffect(() => {
    setOverlayRefs(prev => prev.filter(ref => ref !== viewingRef && branches.some(branch => branch.ref === ref)));
  }, [viewingRef, branches]);

  function handleSection(section, pluginPage) {
    const pathname = pluginPage ? `/p/${pluginPage.pluginId}/${pluginPage.id}` : `/${section}`;
    navigate(buildRoute({ pathname, params: {}, branch: viewingRef }));
  }

  // Navigation that starts inside the Explorer view of a node (connections, schema references) stays in that view.
  function handleNode(nodeId) {
    navigate(hrefForExplorerView(nodeId, { branch: viewingRef }));
  }

  function handleSearchNode(nodeId, templateName, owner) {
    const root = owner ?? owningRoot(nodeId, nodesById);
    navigate(hrefForNode(hostRegistry, nodeId, matchKeysFor(root?.template ?? templateName, templatesByName), { branch: viewingRef }));
  }

  // Every host /node page is the Explorer: its links build Explorer URLs and stay in the Explorer.
  const explorerCtx = useMemo(() => ({
    ...hostCtx,
    hrefForNode: id => hrefForExplorerView(id, { branch: viewingRef }),
    openNode: id => navigate(hrefForExplorerView(id, { branch: viewingRef })),
  }), [hostCtx, viewingRef]);

  let page;
  if (loading || !hostReady) {
    page = <LoadingPanel message="Loading graph..." />;
  } else if (error) {
    page = <ErrorPanel message={`Error loading graph: ${error}`} />;
  } else if (route.pathname === '/dashboard' || route.pathname === '/') {
    page = (
      <DashboardPage
        nodes={nodes}
        templates={templates}
        kinds={kinds}
        gitMode={gitMode}
        viewingRef={viewingRef}
        branches={branches}
        branchResults={branchResults}
      />
    );
  } else if (legacy) {
    page = legacyHash
      ? <div className="content"><p className="label-sm">Redirecting…</p></div>
      : <PluginUnavailablePage pluginId={legacy.entry.id} reason={pluginUnavailableReason(legacy.entry.id, legacy.page.id)} viewingRef={viewingRef} />;
  } else if (route.pathname === '/node') {
    page = (
      <CtxProvider ctx={explorerCtx}>
        <NodePage
          edgeTypes={edgeTypes}
          key={activeNodeId}
          nodeId={activeNodeId}
          explorerView={route.params.get('view') === 'explorer'}
          templates={templates}
          templatesByName={templatesByName}
          onNavigate={handleNode}
          refreshToken={refreshToken}
          viewingRef={viewingRef}
          overlayRefs={activeOverlayRefs}
          compact={!debugMode}
        />
      </CtxProvider>
    );
  } else if (route.plugin) {
    page = <PluginPage route={route} templates={templates} templatesByName={templatesByName} nodes={nodes} viewingRef={viewingRef} revision={revision} overlayRefs={activeOverlayRefs} />;
  } else {
    page = <div className="content"><p className="label-sm">Page not found.</p></div>;
  }

  return (
    <CtxProvider ctx={hostCtx}>
      {searchOpen && (
        <SearchModal
          nodes={nodes}
          templates={templates}
          onNavigate={handleSearchNode}
          onClose={() => setSearchOpen(false)}
        />
      )}
      <TopBar onSearchOpen={() => setSearchOpen(true)} />
      {hostReady && window.CorumHost.pluginsFailed && (
        <div
          data-testid="plugins-failed"
          role="status"
          className="debug-toast"
          style={{ position: 'fixed', right: 12, bottom: 12, zIndex: 50, padding: '8px 12px' }}
        >
          Plugins failed to load. Reload the page to retry.
        </div>
      )}
      {gitMode && (
        <BranchBar
          branches={branches}
          branchResults={branchResults}
          viewingRef={viewingRef}
          overlayRefs={overlayRefs}
          overlayMode={overlayMode}
                  onViewingRef={ref => {
                        setViewingRef(ref);
                        navigate(buildRoute({ pathname: route.pathname, params: route.params, branch: ref }));
                      }}
                      onOverlayRefs={setOverlayRefs}
                      onOverlayMode={setOverlayMode}
                      onReload={() => {
                        fetch('/api/reload', { method: 'POST' })
                          .then(() => refreshAllData())
                          .catch(() => refreshAllData());
                      }}
                    />
                  )}
      <div className={`main${showTree ? ' master-detail' : ''}${detailOpen ? ' detail-open' : ''}`}>
        <div
          className="list-pane" ref={listPane}
          inert={mobile && showTree && detailOpen ? '' : undefined}
          aria-hidden={mobile && showTree && detailOpen ? true : undefined}
        >
          <NavRail activeSection={activeSection} onSection={handleSection} pluginPages={pluginPages} debugMode={debugMode} onDebugMode={handleDebugMode} />
          {mobile && showTree && !detailOpen && (loading || error) && page}
          {showTree && !loading && !error && (
            <PluginSidebar page={sidebarPage} hostState={hostState} />
          )}
        </div>
        <div
          className="detail-pane" ref={detailPane}
          inert={mobile && showTree && !detailOpen ? '' : undefined}
          aria-hidden={mobile && showTree && !detailOpen ? true : undefined}
        >
          {showTree && (
            <button type="button" className="mobile-back" onClick={() => history.back()}>
              <span aria-hidden="true">←</span> Back to models
            </button>
          )}
          {page}
        </div>
      </div>
    </CtxProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
