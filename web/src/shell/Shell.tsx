// The workstation shell (UI_DESIGN_SPEC.md §5): top bar, workspace rail, workspace area with an
// optional resizable inspector, status bar, command palette, help, and the global keyboard model
// (§8.1). Browser- and OS-reserved bindings are never taken; Ctrl+K is the only modified chord
// taken over, and single-key shortcuts can be turned off and never fire while typing.

import { Component, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Group, Panel, Separator } from 'react-resizable-panels';
import {
  ChevronRight,
  CircleHelp,
  Ellipsis,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Search,
} from 'lucide-react';

import { BasisLegend, ErrorBox } from '../components/ui';
import { fmtClock } from '../components/fmt';
import { AccessProvider, useAccess } from './access';
import { AnnounceContext } from './announce';
import { Dialog } from './Dialog';
import { CommandPalette, type PaletteCommand } from './CommandPalette';
import { HelpDialog, glossaryEntries } from './HelpDialog';
import { HealthProvider } from './health';
import { InspectorProvider, useInspectorContent } from './inspector';
import { paths } from './paths';
import { SettingsProvider, useDetail, useSettings } from './settings';
import { StatusBar } from './StatusBar';
import { MORE_WORKSPACES, PRIMARY_WORKSPACES, WORKSPACES, workspaceFor, type WorkspaceDef } from './workspaces';
import { WorkspaceLoading } from './Workspace';

const ICON = { size: 16, strokeWidth: 1.5, 'aria-hidden': true } as const;

/** Below this width the rail becomes a menu and the inspector a full-screen sheet (shell.css). */
const NARROW_QUERY = '(max-width: 959px)';

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

// ----- error boundary ---------------------------------------------------------------------

/** Keeps a rendering failure in one workspace from blanking the console. */
class WorkspaceErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Workspace failed to render', error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="col pad-3">
          <ErrorBox error={this.state.error} />
          <p className="note">
            This page failed to show. Nothing was simulated or changed by this failure. Reload, or go back{' '}
            <a href="/">home</a>.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

// ----- top bar ----------------------------------------------------------------------------

interface Crumb {
  label: string;
  title: string;
  to: string;
}

/** `dataset > run > order > t` for whatever the URL names (§5.2). */
function useBreadcrumb(): Crumb[] {
  const { pathname, search } = useLocation();
  const q = new URLSearchParams(search);
  const seg = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const crumbs: Crumb[] = [];
  const dataset = (id: string) => crumbs.push({ label: id, title: `Dataset ${id}`, to: paths.dataset(id) });
  const run = (id: string) => crumbs.push({ label: `run ${id.slice(0, 12)}`, title: `Run ${id}`, to: paths.run(id) });
  if (seg[0] === 'data' && seg[1]) dataset(seg[1]);
  if (seg[0] === 'book' && seg[1] === 'data' && seg[2]) dataset(seg[2]);
  if (seg[0] === 'book' && seg[1] === 'runs' && seg[2]) run(seg[2]);
  if (seg[0] === 'forensics' && seg[1]) run(seg[1]);
  if (seg[0] === 'forensics' && seg[2] === 'orders' && seg[3]) {
    crumbs.push({ label: `order ${seg[3]}`, title: `Order ${seg[3]}`, to: paths.order(seg[1], seg[3]) });
  }
  if ((seg[0] === 'risk' || seg[0] === 'reports') && seg[1] && seg[1] !== 'saved') run(seg[1]);
  if (seg[0] === 'compare' && seg[1] === 'pair') {
    for (const side of ['a', 'b']) {
      const id = q.get(side);
      if (id) run(id);
    }
  }
  if (seg[0] === 'sim' && seg[1] === 'jobs' && seg[2]) {
    crumbs.push({ label: `job ${seg[2].slice(0, 13)}`, title: `Job ${seg[2]}`, to: paths.job(seg[2]) });
  }
  if (seg[0] === 'sim' && seg[1] === 'sweep' && q.get('base')) run(q.get('base')!);
  if (seg[0] === 'strategy' && q.get('dataset')) dataset(q.get('dataset')!);
  if (seg[0] === 'strategy' && q.get('from')) run(q.get('from')!);
  if (seg[0] === 'market' && seg[1]) {
    crumbs.push({ label: seg[1], title: `Workbench dataset ${seg[1]}`, to: paths.marketDataset(seg[1]) });
    const event = q.get('event');
    if (event !== null && /^\d{1,12}$/.test(event)) {
      crumbs.push({ label: `event #${event}`, title: `Source event index ${event} of ${seg[1]}`, to: `${pathname}${search}` });
    }
  }
  if (seg[0] === 'studies' && seg[1]) {
    crumbs.push({ label: `study ${seg[1]}`, title: `Study ${seg[1]}`, to: paths.study(seg[1]) });
    const cell = q.get('cell');
    if (cell) {
      const label = cell.length > 30 ? `${cell.slice(0, 29)}\u2026` : cell;
      crumbs.push({ label: `cell ${label}`, title: `Study cell ${cell}`, to: `${pathname}${search}` });
    }
  }
  const t = q.get('t');
  if (seg[0] === 'book' && t !== null && /^-?\d{1,19}$/.test(t)) {
    crumbs.push({ label: `t ${fmtClock(t)}`, title: `Cursor ${t} ns after dataset origin`, to: `${pathname}${search}` });
  }
  return crumbs;
}

/** "Simple | Detailed": how much research apparatus the pages show (persisted in settings). */
function DetailToggle({ className }: { className?: string }) {
  const { settings, update } = useSettings();
  return (
    <div role="group" aria-label="Detail level" className={['seg', className ?? ''].filter(Boolean).join(' ')}>
      {(['simple', 'detailed'] as const).map((d) => (
        <button
          key={d}
          type="button"
          className="seg-item"
          aria-pressed={settings.detail === d}
          title={d === 'simple' ? 'Plain-language answers; method notes and identifiers tucked away' : 'Every evidence label, method note, hash and timestamp'}
          onClick={() => update({ detail: d })}
        >
          {d === 'simple' ? 'Simple' : 'Detailed'}
        </button>
      ))}
    </div>
  );
}

function AccessChip() {
  const access = useAccess();
  const w = access.whoami;
  if (access.mode === 'research' && w) {
    return (
      <span className="access-chip-group">
        <button
          type="button"
          className="chip chip-research"
          data-testid="access-badge"
          data-access="research"
          title={`Signed in with an API key: workspace ${w.workspace.name} (${w.workspace.slug}), key ${w.key?.display_prefix ?? ''}, scopes ${w.key?.scopes.join(', ') ?? ''}. Activate to change the key.`}
          onClick={access.openKeyDialog}
        >
          <span className="chip-dot" aria-hidden="true" />
          <span className="chip-text">Signed in {'\u00b7'} {w.workspace.name}</span>
        </button>
        <button type="button" className="btn-ghost btn-sm topbar-signin" onClick={access.signOut}>
          Sign out
        </button>
      </span>
    );
  }
  const demo = access.mode === 'demo';
  return (
    <span className="access-chip-group">
      <button
        type="button"
        className="chip chip-demo"
        data-testid="access-badge"
        data-access={access.mode}
        title={
          demo
            ? 'Public demo: you can open and explore every stored result. Running new simulations needs an API key. Activate to enter one.'
            : 'Checking access. Activate to enter an API key.'
        }
        onClick={access.openKeyDialog}
      >
        <span className="chip-dot" aria-hidden="true" />
        <span className="chip-text">{demo ? 'Demo mode' : 'Checking access\u2026'}</span>
      </button>
      <button type="button" className="btn-ghost btn-sm topbar-signin" onClick={access.openKeyDialog}>
        Sign in with API key
      </button>
    </span>
  );
}

function TopBar({
  onPalette,
  onHelp,
  inspectorOpen,
  onInspector,
}: {
  onPalette: () => void;
  onHelp: () => void;
  inspectorOpen: boolean;
  onInspector: () => void;
}) {
  const crumbs = useBreadcrumb();
  const detail = useDetail();
  const hasContent = useInspectorContent() !== null;
  // Simple mode shows the inspector toggle only when the page has something to inspect (or it is open).
  const showInspector = detail === 'detailed' || hasContent || inspectorOpen;
  return (
    <header className="topbar">
      <Link to={paths.home()} className="brand-mobile" aria-label="BlackBox HFT simulator, home">
        <span className="brand-mark" aria-hidden="true" />
      </Link>
      <NavMenu />
      <Link to={paths.home()} className="brand" aria-label="BlackBox HFT simulator, home">
        <span className="brand-mark" aria-hidden="true" />
        <span className="brand-name">BlackBox</span>
        <span className="brand-tag">HFT simulator</span>
      </Link>
      {crumbs.length > 0 ? (
        <nav aria-label="Context" className="crumbs detail-only">
          <ol>
            {crumbs.map((c, i) => (
              <li key={`${c.to}-${i}`}>
                <Link to={c.to} title={c.title} className="mono">
                  {c.label}
                </Link>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      <span className="spacer" />
      <button type="button" className="palette-trigger" onClick={onPalette} aria-keyshortcuts="Control+K" aria-label="Search or run a command">
        <Search {...ICON} />
        <span className="palette-trigger-text">Search or jump to{'\u2026'}</span>
        <kbd>Ctrl K</kbd>
      </button>
      <DetailToggle className="topbar-detail" />
      <AccessChip />
      <span className="topbar-quiet">
        {showInspector ? (
          <button
            type="button"
            className="btn-icon btn-ghost topbar-inspector"
            aria-pressed={inspectorOpen}
            aria-label="Inspector"
            title="Show or hide the inspector: details of the selected item and the glossary (i)"
            onClick={onInspector}
          >
            {inspectorOpen ? <PanelRightClose {...ICON} /> : <PanelRightOpen {...ICON} />}
          </button>
        ) : null}
        <button type="button" className="btn-icon btn-ghost" aria-label="Help, shortcuts and settings" title="Help, shortcuts and settings (?)" onClick={onHelp}>
          <CircleHelp {...ICON} />
        </button>
      </span>
    </header>
  );
}

// ----- navigation -------------------------------------------------------------------------

/** Whether the "More tools" group is open: closed by default, opened when the page is inside it. */
function useMoreOpen(): [boolean, (open: boolean) => void] {
  const { pathname } = useLocation();
  const inMore = workspaceFor(pathname)?.group === 'more';
  const [open, setOpen] = useState(inMore);
  useEffect(() => {
    if (inMore) setOpen(true);
  }, [inMore, pathname]);
  return [open, setOpen];
}

function NavItem({ w, labelled, onNavigate, className }: { w: WorkspaceDef; labelled: boolean; onNavigate?: () => void; className: string }) {
  const Icon = w.icon;
  return (
    <li>
      <NavLink
        to={w.path}
        end={w.path === '/'}
        className={({ isActive }) => (isActive ? `${className} active` : className)}
        title={`${w.name}: ${w.blurb} (g ${w.chord})`}
        aria-label={labelled ? undefined : w.name}
        onClick={onNavigate}
      >
        <Icon {...ICON} />
        {labelled ? <span className="rail-name">{w.name}</span> : null}
      </NavLink>
    </li>
  );
}

function MoreToggle({ open, onToggle, controls, labelled }: { open: boolean; onToggle: () => void; controls: string; labelled: boolean }) {
  return (
    <button
      type="button"
      className="rail-more-toggle"
      aria-expanded={open}
      aria-controls={controls}
      aria-label={labelled ? undefined : 'More tools'}
      title={open ? 'Hide the other tools' : 'Show the other tools: research findings, comparisons, risk, reports, jobs, datasets and more'}
      onClick={onToggle}
    >
      {labelled ? (
        <>
          <ChevronRight {...ICON} className="rail-more-chevron" />
          <span>More tools</span>
        </>
      ) : (
        <Ellipsis {...ICON} />
      )}
    </button>
  );
}

/** Narrow viewports: the navigation as a labelled list in a modal sheet (focus trapped, Esc closes). */
function NavMenu() {
  const { pathname } = useLocation();
  const current = workspaceFor(pathname);
  const [open, setOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useMoreOpen();
  const close = () => setOpen(false);
  return (
    <>
      <button type="button" className="nav-menu-button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <Menu {...ICON} />
        <span>{current?.short ?? 'Menu'}</span>
      </button>
      <Dialog open={open} onClose={close} title="Menu" className="sheet nav-sheet">
        <nav aria-label="Workspaces">
          <ul className="nav-sheet-list">
            {PRIMARY_WORKSPACES.map((w) => (
              <NavItem key={w.id} w={w} labelled className="nav-sheet-item" onNavigate={close} />
            ))}
          </ul>
          <div className="rail-more">
            <MoreToggle open={moreOpen} onToggle={() => setMoreOpen(!moreOpen)} controls="nav-sheet-more" labelled />
            <ul id="nav-sheet-more" className="nav-sheet-list" hidden={!moreOpen}>
              {MORE_WORKSPACES.map((w) => (
                <NavItem key={w.id} w={w} labelled className="nav-sheet-item" onNavigate={close} />
              ))}
            </ul>
          </div>
        </nav>
        <section className="nav-sheet-settings" aria-labelledby="nav-sheet-detail">
          <h3 id="nav-sheet-detail" className="nav-sheet-heading">
            How much detail
          </h3>
          <DetailToggle />
        </section>
      </Dialog>
    </>
  );
}

function Rail() {
  const { settings, update } = useSettings();
  const [moreOpen, setMoreOpen] = useMoreOpen();
  const labelled = settings.railOpen;
  return (
    <nav aria-label="Workspaces" className={labelled ? 'rail rail-open' : 'rail'}>
      <ul className="rail-list">
        {PRIMARY_WORKSPACES.map((w) => (
          <NavItem key={w.id} w={w} labelled={labelled} className="rail-item" />
        ))}
      </ul>
      <div className="rail-more">
        <MoreToggle open={moreOpen} onToggle={() => setMoreOpen(!moreOpen)} controls="rail-more-list" labelled={labelled} />
        <ul id="rail-more-list" className="rail-list" hidden={!moreOpen}>
          {MORE_WORKSPACES.map((w) => (
            <NavItem key={w.id} w={w} labelled={labelled} className="rail-item" />
          ))}
        </ul>
      </div>
      <span className="spacer" />
      <button
        type="button"
        className="btn-ghost rail-collapse"
        aria-label={labelled ? 'Collapse navigation' : 'Expand navigation'}
        title={labelled ? 'Collapse navigation to icons (\\)' : 'Expand navigation (\\)'}
        onClick={() => update({ railOpen: !labelled })}
      >
        {labelled ? <PanelLeftClose {...ICON} /> : <PanelLeftOpen {...ICON} />}
        {labelled ? <span>Collapse</span> : null}
      </button>
    </nav>
  );
}

// ----- inspector --------------------------------------------------------------------------

function InspectorBody() {
  const content = useInspectorContent();
  const detail = useDetail();
  return content ? (
    content.body
  ) : (
    <div className="col">
      <p className="note">Select a row or a chart marker to see its details here.</p>
      {detail === 'detailed' ? (
        <>
          <h3 className="inspector-heading">Evidence bases</h3>
          <BasisLegend />
        </>
      ) : null}
      <h3 className="inspector-heading">Glossary</h3>
      <dl className="glossary">
        {glossaryEntries(detail).map((g) => (
          <div key={g.term} className="glossary-entry">
            <dt>{g.term}</dt>
            <dd>{g.definition}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Inspector({ onClose }: { onClose: () => void }) {
  const content = useInspectorContent();
  return (
    <aside className="inspector" aria-label="Inspector" tabIndex={-1}>
      <header className="panel-head">
        <h2 className="panel-title">Inspector</h2>
        <span className="inspector-title">{content?.title ?? 'Reference'}</span>
        <div className="panel-actions">
          <button type="button" className="btn-icon" aria-label="Close inspector" title="Close inspector (i)" onClick={onClose}>
            <PanelRightClose {...ICON} />
          </button>
        </div>
      </header>
      <div className="inspector-body">
        <InspectorBody />
      </div>
    </aside>
  );
}

/** Narrow viewports: the inspector as a full-screen modal sheet. */
function InspectorSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const content = useInspectorContent();
  return (
    <Dialog open={open} onClose={onClose} title={`Inspector \u00b7 ${content?.title ?? 'Reference'}`} className="sheet inspector-sheet">
      <InspectorBody />
    </Dialog>
  );
}

const INSPECTOR_LAYOUT_KEY = 'bb.layout.shell.v1';

function savedShellLayout(): Record<string, number> | undefined {
  try {
    const raw = localStorage.getItem(INSPECTOR_LAYOUT_KEY);
    const v = raw ? (JSON.parse(raw) as Record<string, number>) : undefined;
    return v && typeof v.workspace === 'number' && typeof v.inspector === 'number' ? v : undefined;
  } catch {
    return undefined;
  }
}

// ----- keyboard ---------------------------------------------------------------------------

const REGIONS = ['.topbar', '.rail', '.ws-toolbar', '#main', '.inspector', '.statusbar'];

function isTyping(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range'].includes(el.type);
}

function focusRegion(step: 1 | -1) {
  const regions = REGIONS.map((s) => document.querySelector<HTMLElement>(s)).filter(
    (el): el is HTMLElement => el !== null && el.getClientRects().length > 0,
  );
  if (regions.length === 0) return;
  const current = regions.findIndex((r) => r.contains(document.activeElement));
  const next = regions[(current + step + regions.length) % regions.length];
  const target =
    next.querySelector<HTMLElement>('[tabindex="0"], button:not([disabled]), a[href], input, select, textarea') ?? next;
  if (target === next && !next.hasAttribute('tabindex')) next.tabIndex = -1;
  target.focus();
}

// ----- shell ------------------------------------------------------------------------------

function ShellLayout() {
  const [message, setMessage] = useState('');
  const announce = useCallback((text: string) => {
    // Re-announce identical text by clearing first.
    setMessage('');
    window.setTimeout(() => setMessage(text), 50);
  }, []);
  return (
    <AnnounceContext.Provider value={announce}>
      <AccessProvider announce={announce}>
        <ShellFrame announce={announce} />
        <div className="visually-hidden" role="status" aria-live="polite">
          {message}
        </div>
      </AccessProvider>
    </AnnounceContext.Provider>
  );
}

function ShellFrame({ announce }: { announce: (text: string) => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { settings, update } = useSettings();
  const access = useAccess();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const chord = useRef(0);
  const narrow = useNarrow();
  const [sheetOpen, setSheetOpen] = useState(false);
  const inspectorOpen = narrow ? sheetOpen : settings.inspectorOpen;
  const toggleInspector = useCallback(() => {
    if (narrow) setSheetOpen((o) => !o);
    else update({ inspectorOpen: !settings.inspectorOpen });
  }, [narrow, settings.inspectorOpen, update]);
  useEffect(() => {
    if (!narrow) setSheetOpen(false);
  }, [narrow]);

  const copyLink = useCallback(() => {
    void navigator.clipboard?.writeText(window.location.href).then(() => announce('Link to this view copied'));
  }, [announce]);

  const commands: PaletteCommand[] = [
    { id: 'inspector', label: 'Toggle inspector', hint: 'i', run: toggleInspector },
    { id: 'rail', label: 'Expand or collapse the navigation', hint: '\\', run: () => update({ railOpen: !settings.railOpen }) },
    {
      id: 'detail',
      label: settings.detail === 'simple' ? 'Show detailed view (evidence labels, hashes, method notes)' : 'Show simple view',
      run: () => update({ detail: settings.detail === 'simple' ? 'detailed' : 'simple' }),
    },
    {
      id: 'cvd',
      label: settings.sidePalette === 'cvd' ? 'Side colours: green/red' : 'Side colours: blue/orange (CVD palette)',
      run: () => update({ sidePalette: settings.sidePalette === 'cvd' ? 'default' : 'cvd' }),
    },
    {
      id: 'single',
      label: settings.singleKeys ? 'Turn single-key shortcuts off' : 'Turn single-key shortcuts on',
      run: () => update({ singleKeys: !settings.singleKeys }),
    },
    { id: 'link', label: 'Copy link to this view', hint: 'y', run: copyLink },
    { id: 'help', label: 'Keyboard shortcuts, glossary and settings', hint: '?', run: () => setHelpOpen(true) },
    access.mode === 'research'
      ? { id: 'signout', label: 'Sign out (remove the API key from this tab)', run: access.signOut }
      : { id: 'key', label: 'Enter API key (research access)', run: access.openKeyDialog },
  ];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (e.key === 'F6' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        focusRegion(e.shiftKey ? -1 : 1);
        return;
      }
      if (!settings.singleKeys || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector('dialog[open]')) return;
      if (Date.now() - chord.current < 1500) {
        chord.current = 0;
        const w = WORKSPACES.find((x) => x.chord === e.key);
        if (w) {
          e.preventDefault();
          navigate(w.path);
        }
        return;
      }
      switch (e.key) {
        case 'g':
          chord.current = Date.now();
          break;
        case '?':
          setHelpOpen(true);
          break;
        case '\\':
          update({ railOpen: !settings.railOpen });
          break;
        case 'i':
          toggleInspector();
          break;
        case 'y':
          copyLink();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [settings, update, navigate, copyLink, toggleInspector]);

  const [shellLayout] = useState(savedShellLayout);

  return (
    <div className={settings.railOpen ? 'shell shell-rail-open' : 'shell'}>
      <a className="skip-link" href="#main">
        Skip to workspace
      </a>
      <TopBar
        onPalette={() => setPaletteOpen(true)}
        onHelp={() => setHelpOpen(true)}
        inspectorOpen={inspectorOpen}
        onInspector={toggleInspector}
      />
      <Rail />
      <Group
        className="shell-area"
        orientation="horizontal"
        id="shell"
        defaultLayout={settings.inspectorOpen && !narrow ? shellLayout : undefined}
        onLayoutChanged={(layout, meta) => {
          if (meta.isUserInteraction) localStorage.setItem(INSPECTOR_LAYOUT_KEY, JSON.stringify(meta.requestedLayout ?? layout));
        }}
      >
        <Panel id="workspace" minSize="40%">
          <main id="main" tabIndex={-1} className="shell-main">
            <WorkspaceErrorBoundary key={location.pathname}>
              <Suspense fallback={<WorkspaceLoading />}>
                <Outlet />
              </Suspense>
            </WorkspaceErrorBoundary>
          </main>
        </Panel>
        {settings.inspectorOpen && !narrow ? (
          <>
            <Separator className="split-separator" aria-label="Resize workspace and inspector" />
            <Panel id="inspector" defaultSize="320px" minSize="240px" maxSize="560px">
              <Inspector onClose={() => update({ inspectorOpen: false })} />
            </Panel>
          </>
        ) : null}
      </Group>
      <StatusBar announce={announce} />
      {narrow ? <InspectorSheet open={sheetOpen} onClose={() => setSheetOpen(false)} /> : null}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />
      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}

export function Shell() {
  return (
    <SettingsProvider>
      <HealthProvider>
        <InspectorProvider>
          <ShellLayout />
        </InspectorProvider>
      </HealthProvider>
    </SettingsProvider>
  );
}
