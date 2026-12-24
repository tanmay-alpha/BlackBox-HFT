// The workspaces in the navigation, each backed by `/api/v1` endpoints (API_CONTRACT.md §8) or a
// published artefact. Five primary destinations a first-time visitor needs (Home, the latency
// experiment, the market replay, the simulator and its results), then every other tool behind a
// collapsible "More tools" group.

import {
  BookOpen,
  Compass,
  Cpu,
  Database,
  FileText,
  FlaskConical,
  GitCompareArrows,
  House,
  LayoutDashboard,
  Layers,
  ListOrdered,
  LineChart,
  Microscope,
  Server,
  Sigma,
  SlidersHorizontal,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { paths } from './paths';

/** `primary`: always visible; `more`: inside the collapsible "More tools" group. */
export type NavGroup = 'primary' | 'more';

export interface WorkspaceDef {
  id:
    | 'home'
    | 'research'
    | 'explore'
    | 'overview'
    | 'data'
    | 'book'
    | 'market'
    | 'strategy'
    | 'sim'
    | 'studies'
    | 'queuelab'
    | 'forensics'
    | 'risk'
    | 'compare'
    | 'reports'
    | 'system';
  name: string;
  /** Short name for the phone header, where the full name would be cut off. */
  short: string;
  group: NavGroup;
  /** One-line plain description (rail tooltip, command palette hint). */
  blurb: string;
  /** Second key of the `g` chord. */
  chord: string;
  path: string;
  icon: LucideIcon;
  /** Whether a pathname belongs to this workspace. */
  owns: (pathname: string) => boolean;
}

const under = (prefix: string) => (p: string) => p === prefix || p.startsWith(`${prefix}/`);

export const WORKSPACES: WorkspaceDef[] = [
  { id: 'home', name: 'Home', short: 'Home', group: 'primary', blurb: 'What BlackBox does and where to start', chord: 'h', path: paths.home(), icon: House, owns: (p) => p === '/' },
  { id: 'explore', name: 'Latency experiment', short: 'Experiment', group: 'primary', blurb: 'Does a faster connection pay? 1 ms vs 50 ms', chord: 'e', path: paths.explore(), icon: FlaskConical, owns: under('/experiment') },
  { id: 'book', name: 'Replay the market', short: 'Replay', group: 'primary', blurb: 'Watch the order book move, event by event', chord: 'b', path: paths.book(), icon: BookOpen, owns: under('/book') },
  { id: 'strategy', name: 'Run a simulation', short: 'Simulate', group: 'primary', blurb: 'Configure a strategy and simulate it', chord: 'l', path: paths.strategy(), icon: SlidersHorizontal, owns: under('/strategy') },
  { id: 'forensics', name: 'Results', short: 'Results', group: 'primary', blurb: 'Every simulated run, its fills and P&L', chord: 'f', path: paths.runs(), icon: Microscope, owns: under('/forensics') },
  { id: 'research', name: 'Research findings', short: 'Findings', group: 'more', blurb: 'The questions studied and what was found', chord: 'n', path: paths.research(), icon: Compass, owns: under('/research') },
  { id: 'overview', name: 'All experiments', short: 'Experiments', group: 'more', blurb: 'Every ready-made experiment', chord: 'o', path: paths.overview(), icon: LayoutDashboard, owns: under('/experiments') },
  { id: 'compare', name: 'Compare runs', short: 'Compare', group: 'more', blurb: 'Two or more runs side by side', chord: 'c', path: paths.compare(), icon: GitCompareArrows, owns: under('/compare') },
  { id: 'risk', name: 'Risk & P&L', short: 'Risk & P&L', group: 'more', blurb: 'Profit and loss, drawdown and exposure', chord: 'r', path: paths.risk(), icon: LineChart, owns: under('/risk') },
  { id: 'reports', name: 'Reports', short: 'Reports', group: 'more', blurb: 'Printable research reports', chord: 'p', path: paths.reports(), icon: FileText, owns: under('/reports') },
  { id: 'sim', name: 'Jobs & sweeps', short: 'Jobs', group: 'more', blurb: 'Queued simulations and parameter sweeps', chord: 'w', path: paths.sim(), icon: Cpu, owns: under('/sim') },
  { id: 'studies', name: 'Execution studies', short: 'Studies', group: 'more', blurb: 'Published studies of execution quality', chord: 's', path: paths.studies(), icon: Sigma, owns: under('/studies') },
  { id: 'queuelab', name: 'Queue model lab', short: 'Queue lab', group: 'more', blurb: 'How queue position changes fills', chord: 'q', path: paths.queueLab(), icon: ListOrdered, owns: under('/queue-lab') },
  { id: 'data', name: 'Datasets', short: 'Datasets', group: 'more', blurb: 'The market data available to replay', chord: 'm', path: paths.datasets(), icon: Database, owns: under('/data') },
  { id: 'market', name: 'Market data workbench', short: 'L3 data', group: 'more', blurb: 'Order-level (L3) data, step by step', chord: 'k', path: paths.market(), icon: Layers, owns: under('/market') },
  { id: 'system', name: 'System status', short: 'System', group: 'more', blurb: 'Server health, build and access', chord: 'a', path: paths.system(), icon: Server, owns: under('/system') },
];

export const PRIMARY_WORKSPACES = WORKSPACES.filter((w) => w.group === 'primary');
export const MORE_WORKSPACES = WORKSPACES.filter((w) => w.group === 'more');

export function workspaceFor(pathname: string): WorkspaceDef | undefined {
  return WORKSPACES.find((w) => w.owns(pathname));
}
