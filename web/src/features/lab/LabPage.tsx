// Strategy Lab: a guided builder in three steps. 1 Pick a starting point (market data, strategy and
// a ready-made preset); 2 Adjust (optional: the essentials, or every setting of `fields.ts` under
// "All settings"; both edit the same `RunConfig`); 3 Run (plain validation, the single submit and,
// after it, a progress card with the next actions). Wide screens keep a sticky summary that reads
// the configuration back as a sentence. Method, raw values and the counterfactual "Compare with…"
// sit behind `MoreInfo`; identifiers show in the detailed level. Submitting enqueues an experiment
// job (`POST /api/v1/experiments`); the same configuration returns the live job or the stored run.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, Check, KeyRound, Layers, ListOrdered, TriangleAlert, Zap } from 'lucide-react';

import { api } from '../../api/client';
import { toWire } from '../../api/normalize';
import type { DatasetSummary, Run, RunDetail, SubmitExperimentResult } from '../../api/model';
import type { Preset, RunConfig } from '../../api/types';
import { JsonBlock } from '../../components/data';
import { assumptionsLabel, queueModelLabel, STRATEGY_INFO } from '../../components/describe';
import { fmtBytes, fmtDuration, fmtInt } from '../../components/fmt';
import { pathLabel, runLabelText, useDemoTitles } from '../../components/labels';
import { Tabs } from '../../components/Tabs';
import { Badge, Empty, ErrorBox, MoreInfo, Spinner, useAsync } from '../../components/ui';
import { GatedButton, useAccess } from '../../shell/access';
import { useAnnounce } from '../../shell/announce';
import { paths } from '../../shell/paths';
import { useDetail } from '../../shell/settings';
import { Workspace } from '../../shell/Workspace';
import { FieldRow, fieldDomId } from './FieldInput';
import { ScriptedOrdersEditor } from './ScriptedOrdersEditor';
import { buildSections, startingConfig } from './fields';
import type { Field, Section } from './fields';
import { collectProblems } from './problems';
import { jobStages, jobView, runReadiness } from './progress';
import type { Job, JobView } from './progress';
import {
  ROLE_LABEL,
  assumptionChips,
  assumptionRows,
  changeDelta,
  changeValue,
  delayText,
  feesText,
  humanChips,
  presetChips,
  presetShortTitle,
  sizeEstimate,
  strategyRole,
  whyItMatters,
} from './review';
import type { Chip, StrategyRole } from './review';
import { configAdvisories, diffConfigs } from './validate';
import type { ConfigChange } from './validate';
import './lab.css';

type SubmitMode = 'run' | 'scenario_b';
type FormMode = 'guided' | 'advanced';

/** Where the values currently in the form came from. Shown so nothing looks like a preset by accident. */
type Origin =
  | { type: 'defaults' }
  | { type: 'preset'; id: string; title: string; loaded: RunConfig }
  | { type: 'run'; runId: string; loaded: RunConfig };

/** The last accepted submission, kept on the page so the next steps stay one click away. */
interface Submission {
  result: SubmitExperimentResult;
  /** Scenario A of a counterfactual submission. */
  scenarioA: string | null;
  /** The submitted configuration, serialized: the progress card notes when the form has moved on. */
  configKey: string;
}

const MODE_STORAGE_KEY = 'bb.lab.mode';
const SCOPE = 'lab';
const STRATEGY_FIELD = 'strategy.kind.type';
const TERMINAL: Record<string, true> = { completed: true, failed: true, cancelled: true, expired: true };
const STEP_PICK = 'lab-step-pick';
/** Starting-point cards shown before "Show more" in the simple level. */
const FIRST_PRESETS = 5;
const STEP_ADJUST = 'lab-step-adjust';
const STEP_RUN = 'lab-step-run';

const ROLE_ICON: Record<StrategyRole, typeof Layers> = { maker: Layers, taker: Zap, scripted: ListOrdered };

const MODELED_TITLE =
  'An execution assumption. Results produced under it are estimates of what could have happened, not observations.';

/**
 * The essentials, each with a one-line plain explanation. The fields are the same descriptors as
 * "All settings" (same ids, getters and setters on the same `RunConfig`); only the explanation is
 * shorter. A field the selected strategy or latency model lacks is left out.
 */
const GUIDED_GROUPS: {
  title: string;
  modeled: boolean;
  fields: Record<string, string>;
  absent: (latencyModel: string) => string;
}[] = [
  {
    title: 'Order size',
    modeled: false,
    fields: { 'strategy.kind.order_qty': 'How much each order asks to buy or sell.' },
    absent: () => 'A scripted strategy places a fixed list of orders with their own sizes; edit the list under All settings \u203a Strategy.',
  },
  {
    title: 'Latency (delay)',
    modeled: true,
    fields: {
      'execution.order_latency.entry_ns': 'How long an order takes to reach the exchange.',
      'execution.order_latency.response_ns': 'How long the exchange\u2019s reply takes to come back.',
    },
    absent: (model) => `This setup uses a ${model} delay; change it under All settings \u203a Order latency.`,
  },
  {
    title: 'Fees',
    modeled: true,
    fields: {
      'execution.fees.maker': 'Paid when a resting order is filled (an order that traded). Negative means a rebate you receive.',
      'execution.fees.taker': 'Paid when an order trades straight away against the book.',
    },
    absent: () => '',
  },
  {
    title: 'Risk limit',
    modeled: false,
    fields: {
      'risk.max_position': 'The largest position the strategy may hold, counting orders still waiting. Orders beyond it are refused.',
    },
    absent: () => '',
  },
];

/** The plain name of a strategy kind; unknown kinds (newer servers) show as sent. */
function strategyName(type: string | null): string {
  return type !== null && type in STRATEGY_INFO ? STRATEGY_INFO[type as keyof typeof STRATEGY_INFO].label : (type ?? 'unknown strategy');
}

function runOptionLabel(r: Run, titles: ReadonlyMap<string, string>): string {
  const name = r.label ? `${runLabelText(r.label, titles)} \u00b7 ` : '';
  return `${name}${r.run_id} \u00b7 ${strategyName(r.strategy_kind)} \u00b7 ${r.dataset.id}`;
}

/** A field's current value in display units, for the summary. */
function shownValue(field: Field<RunConfig> | undefined, c: RunConfig): string | null {
  if (!field) return null;
  return changeValue(field, JSON.stringify(field.get(c)) ?? 'null');
}

function scrollToStep(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  el.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
}

function StepHead({ n, id, title, lede, aside }: { n: number; id: string; title: string; lede: ReactNode; aside?: ReactNode }) {
  return (
    <header className="lab-step-head">
      <span className="lab-step-num" aria-hidden="true">
        {n}
      </span>
      <div className="lab-step-titles">
        <h2 id={`${id}-title`} tabIndex={-1}>
          <span className="visually-hidden">{`Step ${n} of 3: `}</span>
          {title}
        </h2>
        <p className="lab-lede">{lede}</p>
      </div>
      {aside ? <div className="lab-step-aside">{aside}</div> : null}
    </header>
  );
}

/** Changed settings as a list (readable on a phone): label, old → new (signed difference) in form units, why it matters. */
function ChangeList({
  caption,
  a,
  b,
  changes,
  fields,
  detailed,
}: {
  caption: string;
  a: string;
  b: string;
  changes: ConfigChange[];
  fields: Map<string, Field<RunConfig>>;
  detailed: boolean;
}) {
  return (
    <div className="col">
      <p className="lab-changes-caption">{caption}</p>
      <ul className="lab-changes">
        {changes.map((c) => {
          const f = fields.get(c.path);
          const delta = changeDelta(f, c.a, c.b);
          return (
            <li key={c.path} className="lab-change">
              <div className="lab-change-head">
                <span className="lab-change-label" title={c.path}>{f ? f.label : pathLabel(c.path)}</span>
                <span className="lab-change-values">
                  <span className="visually-hidden">{`${a}: `}</span>
                  <span className="num">{changeValue(f, c.a, c.path)}</span>
                  <span aria-hidden="true"> {'\u2192'} </span>
                  <span className="visually-hidden">{`, ${b}: `}</span>
                  <span className="num lab-change-new">{changeValue(f, c.b, c.path)}</span>
                  {delta ? <span className="num lab-change-delta"> ({delta})</span> : null}
                </span>
              </div>
              <p className="lab-change-why">
                {whyItMatters(c.path)}
                {detailed ? <span className="lab-change-path mono" title={c.path}> {c.path}</span> : null}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Detailed level: a card's raw assumptions; one a variant changes is marked in text, not colour only. */
function ChipList({ id, chips }: { id: string; chips: Chip[] }) {
  if (chips.length === 0) return null;
  return (
    <span className="lab-chips" id={id}>
      <span className="visually-hidden">Key assumptions: </span>
      {chips.map((c) => (
        <span
          key={c.key}
          className={c.differs ? 'lab-chip lab-chip-diff' : 'lab-chip'}
          title={c.differs ? 'Differs from the value most presets share' : undefined}
        >
          {c.differs ? <span className="lab-chip-mark" aria-hidden="true">{'\u2260'}</span> : null}
          {c.text}
          {c.differs ? <span className="visually-hidden"> (differs from most presets)</span> : null}
          <span className="visually-hidden">;</span>
        </span>
      ))}
    </span>
  );
}

/** Simple level: two plain chips (delay, fees). */
function HumanChips({ id, config }: { id: string; config: RunConfig }) {
  return (
    <span className="lab-chips" id={id}>
      <span className="visually-hidden">Key settings: </span>
      {humanChips(config).map((t) => (
        <span key={t} className="lab-chip">
          {t}
          <span className="visually-hidden">;</span>
        </span>
      ))}
    </span>
  );
}

const STAGE_WORD = { done: 'done', current: 'now', todo: 'not yet', error: 'ended', skipped: 'did not start' } as const;
const STAGE_NAME: Record<string, string> = { Completed: 'Done' };

/** After a submission: queued → running → done in plain words, then the next actions. */
function ProgressCard({ submission, view, stale, detailed }: { submission: Submission; view: JobView; stale: boolean; detailed: boolean }) {
  const stages = jobStages(view);
  const job: Job | null = view.job;
  const runId = submission.result.experiment.run_id;
  const ready = view.ready;
  const failed = view.phase === 'failed' || view.phase === 'none';
  const scenarioA = submission.scenarioA;
  const est = submission.result.experiment.estimate;
  return (
    <section className={`lab-progress lab-progress-${view.phase}`} aria-label="Job and results" data-testid="lab-progress">
      {stages.length > 0 ? (
        <ol className="lab-job-stages" aria-label="Job progress">
          {stages.map((s) => (
            <li key={s.label} className={`lab-stage lab-stage-${s.state}`} aria-current={s.state === 'current' ? 'step' : undefined}>
              <span className="lab-stage-mark" aria-hidden="true">
                {s.state === 'done' ? <Check size={14} strokeWidth={3} /> : s.state === 'error' ? <TriangleAlert size={14} /> : null}
              </span>
              <span>{STAGE_NAME[s.label] ?? s.label}</span>
              <span className="visually-hidden">{`: ${STAGE_WORD[s.state]}`}</span>
            </li>
          ))}
        </ol>
      ) : null}
      <p className="lab-progress-text" role="status" data-testid="lab-job-status">
        <strong className="lab-job-headline">{view.headline}.</strong> {view.detail}
      </p>
      {stale ? <p className="lab-lede muted">You have changed the form since; this card is about the setup you submitted.</p> : null}
      {ready ? (
        <div className="lab-progress-actions">
          <Link to={paths.report(runId)} className="btn btn-primary cta lab-cta" data-testid="lab-next-report">
            See results <ArrowRight size={16} aria-hidden="true" />
          </Link>
          <Link to={paths.bookRun(runId)} className="btn cta-secondary lab-cta" data-testid="lab-next-replay">
            Replay it
          </Link>
          <Link
            to={paths.comparePair(scenarioA ?? runId, scenarioA ? runId : undefined)}
            className="btn cta-secondary lab-cta"
            data-testid="lab-next-compare"
          >
            {scenarioA ? 'Compare with scenario A' : 'Compare with baseline'}
          </Link>
        </div>
      ) : (
        <p className="lab-lede muted">
          {failed ? 'No results were produced. Check the job page for the reason.' : 'Results open here as soon as the run is done. You can leave this page; the job keeps going.'}
        </p>
      )}
      <p className="lab-progress-more">
        {job ? (
          <Link to={paths.job(job.id)} data-testid="lab-next-job">
            {TERMINAL[job.state] ? 'Job details' : 'Follow the job'}
            {detailed ? <span className="mono"> {job.id}</span> : null}
          </Link>
        ) : null}
        {ready ? (
          <>
            <Link to={paths.run(runId)} data-testid="lab-next-forensics">
              Order by order
            </Link>
            <Link to={paths.riskRun(runId)} data-testid="lab-next-risk">
              Risk and P&amp;L (profit and loss)
            </Link>
          </>
        ) : null}
      </p>
      {detailed ? (
        <p className="lab-lede muted">
          Run id <span className="mono">{runId}</span>.
          {est ? (
            <>
              {' '}
              Server estimate: <span className="num">{fmtInt(est.ticks)}</span> evaluations, at most{' '}
              <span className="num">{fmtInt(est.tape_events_upper)}</span> tape events (<span className="num">{fmtBytes(est.output_bytes_upper)}</span>).
            </>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

export default function LabPage() {
  const announce = useAnnounce();
  const access = useAccess();
  const detailed = useDetail() === 'detailed';
  const [searchParams, setSearchParams] = useSearchParams();
  const datasetParam = searchParams.get('dataset');
  const fromParam = searchParams.get('from');
  const uid = useId();

  const datasets = useAsync((signal) => api.datasets({ signal }).then((c) => c.items), []);
  const runs = useAsync((signal) => api.runs({}, { signal }), []);
  const fromRun = useAsync<RunDetail | null>(
    (signal) => (fromParam ? api.run(fromParam, { signal }) : Promise.resolve(null)),
    [fromParam],
  );

  const [datasetId, setDatasetId] = useState<string | null>(null);
  const [config, setConfig] = useState<RunConfig | null>(null);
  const [origin, setOrigin] = useState<Origin>({ type: 'defaults' });
  const demoTitles = useDemoTitles();
  const [baseRunId, setBaseRunId] = useState('');
  const [label, setLabel] = useState('');
  const [submitting, setSubmitting] = useState<SubmitMode | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [submitNote, setSubmitNote] = useState<ReactNode>(null);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [activeSection, setActiveSection] = useState('strategy');
  const [showAllPresets, setShowAllPresets] = useState(false);
  const [mode, setModeState] = useState<FormMode>(() =>
    window.localStorage.getItem(MODE_STORAGE_KEY) === 'advanced' ? 'advanced' : 'guided',
  );
  const setMode = (m: FormMode) => {
    setModeState(m);
    window.localStorage.setItem(MODE_STORAGE_KEY, m);
  };
  // A field to focus once the form shows it; a fresh object per request re-runs the effect.
  const [focusRequest, setFocusRequest] = useState<{ fieldId: string } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  const presets = useAsync<Preset[]>(
    (signal) => (datasetId ? api.presets(datasetId, { signal }) : Promise.resolve([])),
    [datasetId],
  );

  const dataset: DatasetSummary | null = datasets.data?.find((d) => d.id === datasetId) ?? null;
  const instrument = dataset?.current_version?.instrument ?? null;

  // Initial form contents, decided once: the run named by ?from=, else the dataset named by
  // ?dataset= (or the first installed one) with starting values.
  const fromLoading = fromParam !== null && fromRun.loading;
  useEffect(() => {
    if (config !== null || fromLoading) return;
    if (fromRun.data) {
      const run = fromRun.data;
      setDatasetId(run.config.dataset_id);
      setConfig(run.config);
      setOrigin({ type: 'run', runId: run.run_id, loaded: run.config });
      setBaseRunId(run.run_id);
      return;
    }
    const list = datasets.data;
    if (!list || list.length === 0) return;
    const chosen = list.find((d) => d.id === datasetParam) ?? list[0];
    setDatasetId(chosen.id);
    setConfig(startingConfig(chosen.id, chosen.current_version?.instrument ?? null));
    setOrigin({ type: 'defaults' });
  }, [config, fromLoading, fromRun.data, datasets.data, datasetParam]);

  const sections = useMemo(
    () => (config ? buildSections(config, { instrument, presets: presets.data ?? [] }) : []),
    [config, instrument, presets.data],
  );
  const fieldsById = useMemo(() => new Map(sections.flatMap((s) => s.fields.map((f) => [f.id, f] as const))), [sections]);
  const sectionOf = useMemo(() => new Map(sections.flatMap((s) => s.fields.map((f) => [f.id, s.id] as const))), [sections]);
  // The strategy kind is chosen in step 1; the All settings Strategy tab holds its parameters.
  const advancedSections: Section[] = useMemo(
    () => sections.map((s) => (s.id === 'strategy' ? { ...s, fields: s.fields.filter((f) => f.id !== STRATEGY_FIELD) } : s)),
    [sections],
  );

  // One problem per field; a server rule about a flagged field is attached to it (D3).
  const problems = useMemo(() => (config ? collectProblems(sections, config) : null), [config, sections]);
  const fieldProblems = problems?.fields ?? [];
  const ruleProblems = problems?.rules ?? [];
  const invalidBySection = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of problems?.fields ?? []) m.set(p.sectionId, (m.get(p.sectionId) ?? 0) + 1);
    return m;
  }, [problems]);
  const advisories = useMemo(() => (config ? configAdvisories(config, instrument) : []), [config, instrument]);

  // List items carry no configuration; scenario A's comes from `GET /runs/{id}`.
  const baseRunDetail = useAsync<RunDetail | null>(
    (signal) =>
      baseRunId === '' ? Promise.resolve(null) : fromRun.data?.run_id === baseRunId ? Promise.resolve(fromRun.data) : api.run(baseRunId, { signal }),
    [baseRunId, fromRun.data],
  );
  const baseRun = baseRunDetail.data?.run_id === baseRunId ? baseRunDetail.data : null;
  const changesVsA = useMemo(() => (config && baseRun ? diffConfigs(baseRun.config, config) : []), [config, baseRun]);
  // With no preset loaded, the changes are counted against the starting values of the dataset.
  const startConfig = useMemo(() => (datasetId ? startingConfig(datasetId, instrument) : null), [datasetId, instrument]);
  const reference = origin.type !== 'defaults' ? origin.loaded : startConfig;
  const originChanges = useMemo(() => (config && reference ? diffConfigs(reference, config) : []), [config, reference]);
  const estimate = useMemo(() => (config ? sizeEstimate(config, dataset) : null), [config, dataset]);

  // Follow the submitted job until it ends, so the run's views become links when it completes.
  useEffect(() => {
    const first = submission?.result.job ?? null;
    setJob(first);
    if (!first || TERMINAL[first.state]) return;
    const ctrl = new AbortController();
    let timer: number | undefined;
    const poll = async () => {
      try {
        const j = await api.job(first.id, { signal: ctrl.signal });
        setJob(j);
        if (TERMINAL[j.state]) {
          announce(`Job ${j.id} ${j.state}.`);
          return;
        }
        timer = window.setTimeout(() => void poll(), 2000);
      } catch {
        if (!ctrl.signal.aborted) timer = window.setTimeout(() => void poll(), 5000);
      }
    };
    timer = window.setTimeout(() => void poll(), 1500);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [submission, announce]);

  useEffect(() => {
    if (focusRequest === null) return;
    const el = document.getElementById(fieldDomId(SCOPE, focusRequest.fieldId));
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  }, [focusRequest]);

  /** Shows a field (All settings and its section unless the essentials or step 1 have it) and focuses it. */
  const focusField = (fieldId: string) => {
    const guided = GUIDED_GROUPS.some((g) => fieldId in g.fields);
    if (fieldId !== STRATEGY_FIELD && !(mode === 'guided' && guided)) {
      setMode('advanced');
      setActiveSection(sectionOf.get(fieldId) ?? 'strategy');
    }
    setFocusRequest({ fieldId });
  };

  const edit = (next: RunConfig) => {
    setConfig(next);
    setSubmitError(null);
    setSubmitNote(null);
  };

  const changeDataset = (id: string) => {
    setDatasetId(id);
    setSubmitError(null);
    setSubmitNote(null);
    const ds = datasets.data?.find((d) => d.id === id) ?? null;
    setConfig((c) => (c ? { ...c, dataset_id: id } : startingConfig(id, ds?.current_version?.instrument ?? null)));
    setSearchParams({ dataset: id }, { replace: true });
  };

  const applyPreset = (p: Preset) => {
    // `api.presets(datasetId)` already rebound the preset to the selected dataset.
    edit(p.config);
    setOrigin({ type: 'preset', id: p.id, title: p.title, loaded: p.config });
  };

  // A fresh visit starts from the reference scenario (with fees), not the zero-fee defaults; a run
  // named by ?from= or any choice the visitor already made is left alone.
  const autoPicked = useRef(false);
  useEffect(() => {
    if (autoPicked.current || fromParam !== null || origin.type !== 'defaults' || !presets.data || presets.data.length === 0) return;
    autoPicked.current = true;
    const baseline = presets.data.find((p) => p.id.includes('baseline')) ?? presets.data[0];
    edit(baseline.config);
    setOrigin({ type: 'preset', id: baseline.id, title: baseline.title, loaded: baseline.config });
  }, [presets.data, fromParam, origin.type]);

  const applyDefaults = () => {
    if (!datasetId) return;
    edit(startingConfig(datasetId, instrument));
    setOrigin({ type: 'defaults' });
  };

  const loadBaseRun = () => {
    if (!baseRun) return;
    setDatasetId(baseRun.config.dataset_id);
    edit(baseRun.config);
    setOrigin({ type: 'run', runId: baseRun.run_id, loaded: baseRun.config });
  };

  const problemCount = problems?.count ?? 0;
  const blocked = problemCount > 0;
  /** Jump to the first problem: its field when it has one, else the Run step's list. */
  const jumpToProblem = () => {
    const first = fieldProblems[0];
    if (first) focusField(first.fieldId);
    else scrollToStep(STEP_RUN);
  };

  /** What the submission returned, in words (UI_DESIGN_SPEC §11.4: idempotence reported honestly). */
  const outcomeText = (r: SubmitExperimentResult): string => {
    if (r.run) return `Already simulated \u2014 stored run ${r.run.run_id} returned.`;
    if (r.job && !r.created) return `The same experiment is already ${r.job.state}: existing job ${r.job.id} returned (first label wins).`;
    if (r.job) return `Job ${r.job.id} ${r.job.state}${r.job.queue_position !== null ? `, position #${r.job.queue_position}` : ''}.`;
    return `Experiment ${r.experiment.id} is ${r.experiment.status}.`;
  };

  const submit = async (how: SubmitMode) => {
    if (!config || blocked || submitting) return;
    if (!access.hasScope('run')) {
      if (access.mode !== 'research') access.openKeyDialog();
      return;
    }
    setSubmitting(how);
    setSubmitError(null);
    setSubmitNote(null);
    try {
      const trimmed = label.trim();
      const result = await api.submitExperiment(config, trimmed === '' ? null : trimmed);
      const runId = result.experiment.run_id;
      announce(outcomeText(result));
      if (how === 'scenario_b' && runId === baseRunId) {
        setSubmitNote(
          `This setup is the same experiment as scenario A (run ${runId}): identical inputs give an identical run. Change at least one setting to get a scenario B.`,
        );
      } else {
        setSubmission({ result, scenarioA: how === 'scenario_b' ? baseRunId : null, configKey: JSON.stringify(config) });
        window.requestAnimationFrame(() => {
          resultRef.current?.scrollIntoView({ block: 'nearest' });
          resultRef.current?.focus({ preventScroll: true });
        });
      }
    } catch (e) {
      setSubmitError(e);
    } finally {
      setSubmitting(null);
    }
  };

  // Ctrl+Enter submits from anywhere in the workspace; `submit` refuses an invalid configuration.
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void submitRef.current('run');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The preset cards decide the layout of step 1; rendering the steps before the first preset list
  // arrives made the whole page jump when the cards appeared (CLS 0.20, PHASE32_PERFORMANCE).
  const presetsPending = presets.loading && !presets.data && !presets.error;
  const loadingInitial = (datasets.loading && !datasets.data) || fromLoading || (config === null && !datasets.error) || presetsPending;
  const noDatasets = datasets.data !== null && datasets.data !== undefined && datasets.data.length === 0;
  const ready = config !== null && datasets.data;
  const notReady = !ready ? 'Loading\u2026' : blocked ? 'Fix the problems listed above first.' : submitting !== null ? 'Submitting\u2026' : null;

  const view = submission ? jobView(submission.result, job) : null;
  // The summary reports the job only while the form still holds the submitted configuration.
  const readiness = runReadiness(
    problemCount,
    view && submission?.configKey === JSON.stringify(config) ? view.phase : null,
    access.loading || access.hasScope('run'),
  );

  // Step 3 in view: its own Run button is the one primary action, so the summary drops its button.
  const [runInView, setRunInView] = useState(false);
  const hasConfig = config !== null;
  useEffect(() => {
    const el = hasConfig ? document.getElementById(STEP_RUN) : null;
    if (!el) return;
    const obs = new IntersectionObserver(([entry]) => setRunInView(entry.isIntersecting), {
      root: el.closest('.ws-body-scroll'),
      rootMargin: '0px 0px -35% 0px',
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasConfig, loadingInitial]);

  const active = advancedSections.find((s) => s.id === activeSection) ?? advancedSections[0] ?? null;
  const latencyModel = changeValue(fieldsById.get('execution.order_latency.type'), JSON.stringify(config?.execution.order_latency.type ?? null));
  const strategyField = fieldsById.get(STRATEGY_FIELD);
  const synthetic = dataset?.kind === 'synthetic';
  const startName =
    origin.type === 'preset'
      ? `starting point \u201c${presetShortTitle(origin.title, origin.loaded.strategy.kind.type)}\u201d`
      : origin.type === 'run'
        ? `run ${origin.runId}`
        : 'cautious defaults';
  const allPresets = presets.data ?? [];
  // A few cards at first (plus the selected one); the rest one click away.
  const presetList =
    showAllPresets || detailed
      ? allPresets
      : allPresets.filter((p, i) => i < FIRST_PRESETS || (origin.type === 'preset' && origin.id === p.id));
  const hiddenPresets = allPresets.length - presetList.length;
  const chips = useMemo(() => presetChips((presets.data ?? []).map((p) => p.config)), [presets.data]);
  const startChips = startConfig ? assumptionChips(startConfig).map((c) => ({ ...c, differs: false })) : [];
  const canRun = access.hasScope('run');
  const showKeyBanner = !access.loading && !canRun;

  // ----- step 1 --------------------------------------------------------------------------------

  const presetName = `${uid}-preset`;
  const stepPick = config ? (
    <section className="lab-step" id={STEP_PICK} aria-labelledby={`${STEP_PICK}-title`}>
      <StepHead
        n={1}
        id={STEP_PICK}
        title="Pick a starting point"
        lede="Each starting point is a complete, ready-to-run setup that asks one question. You can change any of it in step 2."
      />
      <div className="lab-pick-fields">
        <div className="field">
          <label className="field-label" htmlFor="lab-dataset">
            Market data
          </label>
          <div className="field-control">
            <select id="lab-dataset" value={datasetId ?? ''} onChange={(e) => changeDataset(e.target.value)}>
              {datasetId === null ? <option value="">none</option> : null}
              {dataset === null && datasetId !== null ? <option value={datasetId}>{datasetId} (not installed)</option> : null}
              {(datasets.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                  {detailed ? ` (${d.id})` : ''}
                  {d.kind === 'synthetic' ? ' \u2014 synthetic' : ''}
                </option>
              ))}
            </select>
          </div>
          <span className="field-help">
            {dataset ? (
              <>
                {synthetic ? 'Generated data that behaves like a market, not a real one. ' : 'Recorded from a real market. '}
                {detailed && dataset.current_version ? (
                  <>
                    v{dataset.current_version.version}, tick <span className="mono">{dataset.current_version.instrument.tick_size}</span>, lot{' '}
                    <span className="mono">{dataset.current_version.instrument.lot_size}</span>.{' '}
                  </>
                ) : null}
                <Link to={paths.bookDataset(dataset.id)} className="lab-ds-link">
                  See it in the order book
                </Link>
              </>
            ) : (
              'This dataset is not installed on the server; a run on it will be rejected.'
            )}
          </span>
        </div>
        {strategyField ? <FieldRow field={strategyField} obj={config} onChange={edit} scope={SCOPE} /> : null}
      </div>

      <fieldset className="lab-presets">
        <legend className="lab-group-title">Starting point</legend>
        {presets.error ? <ErrorBox error={presets.error} onRetry={presets.reload} /> : null}
        {presets.loading ? <Spinner label="Loading starting points" /> : null}
        <div className="lab-cards">
          {presetList.map((p) => {
            const checked = origin.type === 'preset' && origin.id === p.id;
            const t = `${uid}-p-${p.id}`;
            const kind = p.config.strategy.kind.type;
            const role = strategyRole(kind);
            const Icon = role ? ROLE_ICON[role] : null;
            return (
              <div key={p.id} className={checked ? 'lab-preset lab-preset-on' : 'lab-preset'} data-role={role ?? undefined}>
                <label className="lab-card" title={detailed ? p.title : undefined}>
                  <span className="lab-card-top">
                    <input
                      type="radio"
                      name={presetName}
                      value={p.id}
                      checked={checked}
                      onChange={() => applyPreset(p)}
                      aria-labelledby={`${t}-t ${t}-k`}
                      aria-describedby={`${t}-q ${t}-a`}
                    />
                    <span className="lab-card-title" id={`${t}-t`}>
                      {presetShortTitle(p.title, kind)}
                    </span>
                    {checked ? (
                      <span className="lab-card-state">
                        <Check size={14} strokeWidth={3} aria-hidden="true" /> Selected
                      </span>
                    ) : null}
                  </span>
                  <span className="lab-card-kind" id={`${t}-k`}>
                    {Icon ? <Icon size={14} aria-hidden="true" /> : null}
                    <span>{strategyName(kind)}</span>
                    {role ? (
                      <>
                        <span className="lab-card-sep" aria-hidden="true">
                          {'\u00b7'}
                        </span>
                        <span className="lab-card-role">{ROLE_LABEL[role]}</span>
                      </>
                    ) : null}
                  </span>
                  <span className="lab-card-q" id={`${t}-q`}>
                    {p.demonstrates}
                  </span>
                  {detailed ? <ChipList id={`${t}-a`} chips={chips[allPresets.indexOf(p)] ?? []} /> : <HumanChips id={`${t}-a`} config={p.config} />}
                </label>
                {detailed ? (
                  <div className="lab-card-more">
                    <p className="lab-lede">{p.description}</p>
                    <p className="mono small wrap-anywhere">{assumptionsLabel(p.config)}</p>
                  </div>
                ) : null}
              </div>
            );
          })}
          <div className={origin.type === 'defaults' ? 'lab-preset lab-preset-on' : 'lab-preset'}>
            <label className="lab-card">
              <span className="lab-card-top">
                <input
                  type="radio"
                  name={presetName}
                  value=""
                  checked={origin.type === 'defaults'}
                  onChange={applyDefaults}
                  aria-labelledby={`${uid}-def-t`}
                  aria-describedby={`${uid}-def-d ${uid}-def-a`}
                />
                <span className="lab-card-title" id={`${uid}-def-t`}>
                  Cautious defaults
                </span>
                {origin.type === 'defaults' ? (
                  <span className="lab-card-state">
                    <Check size={14} strokeWidth={3} aria-hidden="true" /> Selected
                  </span>
                ) : null}
              </span>
              <span className="lab-card-kind">Any strategy</span>
              <span className="lab-card-q" id={`${uid}-def-d`}>
                The smallest valid order sizes and the most cautious assumptions. A blank slate to build on.
              </span>
              {startConfig ? (
                detailed ? <ChipList id={`${uid}-def-a`} chips={startChips} /> : <HumanChips id={`${uid}-def-a`} config={startConfig} />
              ) : null}
            </label>
          </div>
          {origin.type === 'run' ? (
            <div className="lab-preset lab-preset-on">
              <label className="lab-card">
                <span className="lab-card-top">
                  <input type="radio" name={presetName} value={origin.runId} checked readOnly aria-labelledby={`${uid}-run-t`} />
                  <span className="lab-card-title" id={`${uid}-run-t`}>
                    An earlier run{detailed ? <span className="mono"> {origin.runId}</span> : null}
                  </span>
                  <span className="lab-card-state">
                    <Check size={14} strokeWidth={3} aria-hidden="true" /> Selected
                  </span>
                </span>
                <span className="lab-card-q">The setup of a run you opened, ready to change and run again.</span>
              </label>
            </div>
          ) : null}
        </div>
        {hiddenPresets > 0 ? (
          <button type="button" className="btn-link lab-more-presets" onClick={() => setShowAllPresets(true)}>
            Show {hiddenPresets} more starting point{hiddenPresets === 1 ? '' : 's'}
          </button>
        ) : null}
        {presets.data && presets.data.length === 0 ? (
          <p className="lab-lede">There are no ready-made starting points for this market data; start from the cautious defaults.</p>
        ) : null}
      </fieldset>
    </section>
  ) : null;

  // ----- step 2 --------------------------------------------------------------------------------

  const guidedForm = config ? (
    <div className="lab-guided">
      {GUIDED_GROUPS.map((g) => {
        const rows = Object.entries(g.fields).flatMap(([id, help]) => {
          const f = fieldsById.get(id);
          return f ? [{ ...f, help }] : [];
        });
        const absent = rows.length === 0 ? g.absent(latencyModel) : '';
        return (
          <fieldset key={g.title} className="lab-group">
            <legend className="lab-group-title">
              <span>{g.title}</span>
              {g.modeled && detailed ? (
                <Badge kind="modeled" title={MODELED_TITLE}>
                  modeled
                </Badge>
              ) : null}
            </legend>
            <div className="lab-fields">
              {rows.map((f) => (
                <FieldRow key={f.id} field={f} obj={config} onChange={edit} scope={SCOPE} />
              ))}
            </div>
            {absent ? <p className="lab-lede">{absent}</p> : null}
          </fieldset>
        );
      })}
    </div>
  ) : null;

  const stepAdjust =
    config && active ? (
      <section className="lab-step" id={STEP_ADJUST} aria-labelledby={`${STEP_ADJUST}-title`}>
        <StepHead
          n={2}
          id={STEP_ADJUST}
          title="Adjust (optional)"
          lede={
            mode === 'guided'
              ? 'The few settings that change a result the most. Skip this step to run the starting point as it is.'
              : 'Every setting, by section. The essentials show the same values.'
          }
          aside={
            <div className="lab-mode" role="group" aria-label="Form mode">
              <button type="button" aria-pressed={mode === 'guided'} onClick={() => setMode('guided')}>
                Essentials
              </button>
              <button type="button" aria-pressed={mode === 'advanced'} onClick={() => setMode('advanced')}>
                All settings
              </button>
            </div>
          }
        />
        {mode === 'guided' ? (
          guidedForm
        ) : (
          <Tabs
            label="Configuration sections"
            className="lab-tabs"
            active={active.id}
            onChange={setActiveSection}
            tabs={advancedSections.map((s) => {
              const n = invalidBySection.get(s.id) ?? 0;
              return { id: s.id, label: s.title, count: n > 0 ? `${n} to fix` : undefined };
            })}
          >
            <fieldset className="lab-group">
              <legend className="lab-group-title">
                <span>{active.title}</span>
                {active.modeled && detailed ? (
                  <Badge kind="modeled" title={MODELED_TITLE}>
                    modeled
                  </Badge>
                ) : null}
              </legend>
              <p className="lab-lede">{active.description}</p>
              {active.id === 'strategy' ? (
                <p className="lab-lede">
                  Strategy: <strong>{strategyName(config.strategy.kind.type)}</strong> (chosen in step 1).
                </p>
              ) : null}
              <div className="lab-fields">
                {active.fields.map((f) => (
                  <FieldRow key={f.id} field={f} obj={config} onChange={edit} scope={SCOPE} />
                ))}
              </div>
              {active.id === 'strategy' && config.strategy.kind.type === 'scripted' ? (
                <ScriptedOrdersEditor
                  orders={config.strategy.kind.orders}
                  onChange={(orders) => edit({ ...config, strategy: { ...config.strategy, kind: { type: 'scripted', orders } } })}
                />
              ) : null}
            </fieldset>
          </Tabs>
        )}
      </section>
    ) : null;

  // ----- step 3 --------------------------------------------------------------------------------

  const referenceName = origin.type === 'preset' ? 'Starting point' : origin.type === 'run' ? `Run ${origin.runId}` : 'Cautious defaults';
  const stepRun = config ? (
    <section className="lab-step" id={STEP_RUN} aria-labelledby={`${STEP_RUN}-title`}>
      <StepHead n={3} id={STEP_RUN} title="Run" lede="Send the setup to the simulator. It replays the market and works out which orders would have traded." />

      <div className="lab-check" role="region" aria-label="Validation">
        {blocked ? (
          <div className="lab-problems-box" role="alert">
            <p className="lab-problems-head">
              <TriangleAlert size={16} aria-hidden="true" />
              {problemCount === 1 ? 'One thing to fix before running:' : `${problemCount} things to fix before running:`}
            </p>
            <ul className="lab-problems">
              {fieldProblems.map((p) => (
                <li key={`f-${p.fieldId}`}>
                  <button type="button" className="btn-link" onClick={() => focusField(p.fieldId)}>
                    {p.text}
                  </button>
                  {detailed && problems?.rawByField.has(p.fieldId) ? (
                    <span className="lab-problem-raw">
                      {problems.rawByField.get(p.fieldId)?.map((t) => (
                        <span key={t} className="mono">
                          {t}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </li>
              ))}
              {ruleProblems.map((p, i) => (
                <li key={`r-${i}`}>{p}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="lab-ready">
            <Check size={16} strokeWidth={3} aria-hidden="true" /> {canRun ? 'Ready to run.' : 'This setup is valid.'}
            <span className="muted">
              {' '}
              {originChanges.length === 0
                ? `Unchanged from the ${startName}.`
                : `${originChanges.length} setting${originChanges.length === 1 ? '' : 's'} changed from the ${startName}.`}
            </span>
          </p>
        )}
        {advisories.length > 0 ? (
          <div className="lab-advice" role="note">
            <p className="lab-advice-head">Worth checking</p>
            <ul>
              {advisories.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <form
        className="lab-run"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit('run');
        }}
      >
        <div className="field lab-label-field">
          <label className="field-label" htmlFor="lab-label">
            Run label <span className="field-unit">optional</span>
          </label>
          <div className="field-control">
            <input id="lab-label" type="text" value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. slower line" />
          </div>
        </div>
        <div className="lab-submit-row">
          <GatedButton
            className="btn-primary cta lab-submit"
            onClick={() => void submit('run')}
            blockedReason={notReady}
            title="Run this setup (Ctrl+Enter)"
            data-testid="lab-submit"
          >
            {submitting === 'run' ? 'Starting\u2026' : 'Run simulation'}
          </GatedButton>
          {submitting !== null ? <Spinner label="Submitting the experiment" /> : null}
          <span className="lab-lede muted">
            {canRun
              ? blocked
                ? 'Fix the problems above first.'
                : 'Running the same setup twice returns the earlier result instead of simulating again.'
              : 'Running needs an API key.'}
          </span>
        </div>
      </form>
      {submitError !== null ? <ErrorBox error={submitError} /> : null}
      {submitNote ? (
        <p className="notice" role="status">
          {submitNote}
        </p>
      ) : null}

      <div ref={resultRef} tabIndex={-1} className="lab-result-anchor">
        {view && submission ? (
          <ProgressCard submission={submission} view={view} stale={submission.configKey !== JSON.stringify(config)} detailed={detailed} />
        ) : null}
      </div>

      <p className="note-sim lab-note-sim">
        Simulated results on {synthetic ? 'synthetic' : 'replayed'} market data {'\u2014'} not real trading.
      </p>

      <MoreInfo summary="What this setup changes and assumes" className="lab-more">
        <section className="lab-block" aria-label="Changed vs starting point">
          <h3 className="lab-group-title">What you changed</h3>
          {originChanges.length === 0 ? (
            <p className="lab-lede">
              Nothing: this is the {startName} as it is.{origin.type === 'preset' ? ' Running it reproduces the preset.' : ''}
            </p>
          ) : (
            <ChangeList
              caption={`${originChanges.length} setting${originChanges.length === 1 ? ' differs' : 's differ'} from the ${startName}.`}
              a={referenceName}
              b="This setup"
              changes={originChanges}
              fields={fieldsById}
              detailed={detailed}
            />
          )}
        </section>

        <section className="lab-block" aria-label="Modeling assumptions">
          <h3 className="lab-group-title">How orders are assumed to fill</h3>
          <p className="lab-lede">
            The simulator cannot see real queues, so it estimates them. Every fill and fee in the results is an estimate under these
            assumptions, not an observation.
          </p>
          <dl className="lab-assume">
            {assumptionRows(config, reference).map((r) => (
              <div key={r.key} className="lab-assume-row">
                <dt>
                  {r.label}
                  {r.changed ? <span className="lab-changed-tag"> (changed)</span> : null}
                </dt>
                <dd>
                  <span className="lab-assume-value">{r.value}</span>
                  <span className="lab-assume-help">{r.help}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="lab-block" aria-label="Size estimate">
          <h3 className="lab-group-title">How big the run is</h3>
          {estimate ? (
            <p className="lab-lede">
              About <span className="num">{fmtInt(estimate.ticks)}</span> strategy decisions, one every{' '}
              <span className="num">{fmtDuration(config.strategy.interval_ns)}</span> across{' '}
              <span className="num">{fmtDuration(estimate.spanNs)}</span> of market data (<span className="num">{fmtInt(estimate.rows)}</span>{' '}
              market events).
            </p>
          ) : (
            <p className="lab-lede">Not available: the market data has no current version or the decision interval is invalid.</p>
          )}
          <p className="lab-lede">
            Random seed <span className="num">{config.seed}</span>: the same seed, setup and data always give the same result.{' '}
            <button type="button" className="btn-link" onClick={() => focusField('seed')}>
              Change seed
            </button>
          </p>
        </section>
      </MoreInfo>

      <details className="more-info lab-compare" open={fromParam !== null || undefined}>
        <summary>Compare with an existing run (what-if)</summary>
        <section className="col more-info-body" aria-label="Compare with">
          <p className="lab-lede">
            Pick an earlier run as scenario A, then run this setup as scenario B to compare the two decision by decision. A comparison shows
            where decisions and outcomes diverged; it does not attribute a P&amp;L difference to a single setting.
          </p>
          {runs.error ? <ErrorBox error={runs.error} onRetry={runs.reload} /> : null}
          <div className="field">
            <label className="field-label" htmlFor="lab-base-run">
              Scenario A
            </label>
            <div className="field-control">
              <select
                id="lab-base-run"
                value={baseRunId}
                onChange={(e) => {
                  setBaseRunId(e.target.value);
                  setSubmitNote(null);
                }}
              >
                <option value="">none</option>
                {baseRunId !== '' && !runs.data?.items.some((r) => r.run_id === baseRunId) ? <option value={baseRunId}>{baseRunId}</option> : null}
                {(runs.data?.items ?? []).map((r) => (
                  <option key={r.run_id} value={r.run_id}>
                    {runOptionLabel(r, demoTitles)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="row">
            <button type="button" onClick={loadBaseRun} disabled={baseRun === null}>
              Load A&apos;s setup into the form
            </button>
            {runs.loading || baseRunDetail.loading ? <Spinner label="Loading runs" /> : null}
            {runs.data?.incomplete ? <span className="lab-lede">first {runs.data.items.length} runs listed</span> : null}
          </div>
          <ErrorBox error={baseRunDetail.error} onRetry={baseRunDetail.reload} />
          {baseRun ? (
            <>
              {detailed ? <p className="mono small wrap-anywhere">A: {assumptionsLabel(baseRun.config)}</p> : null}
              {changesVsA.length === 0 ? (
                <p className="notice">The form is identical to scenario A. Running it would return A itself.</p>
              ) : (
                <ChangeList
                  caption={`What scenario B changes relative to A (${changesVsA.length} setting${changesVsA.length === 1 ? '' : 's'}).`}
                  a="A"
                  b="B (this form)"
                  changes={changesVsA}
                  fields={fieldsById}
                  detailed={detailed}
                />
              )}
            </>
          ) : null}
          <div className="row">
            <GatedButton
              onClick={() => void submit('scenario_b')}
              blockedReason={baseRunId === '' ? 'Pick a scenario A run first.' : notReady}
              data-testid="lab-submit-b"
            >
              {submitting === 'scenario_b' ? 'Starting\u2026' : 'Run as scenario B'}
            </GatedButton>
            {baseRunId === '' ? <span className="lab-lede muted">Pick a scenario A run above first.</span> : null}
          </div>
        </section>
      </details>

      {detailed && !blocked ? (
        <JsonBlock
          summary="Request body (POST /api/v1/experiments, ns values and seed as decimal strings)"
          value={{ config: toWire.config(config), label: label.trim() === '' ? null : label.trim() }}
        />
      ) : null}
    </section>
  ) : null;

  // ----- summary -------------------------------------------------------------------------------

  const orderQty = config ? shownValue(fieldsById.get('strategy.kind.order_qty'), config) : null;
  const riskLimit = config ? shownValue(fieldsById.get('risk.max_position'), config) : null;
  const delay = config ? delayText(config.execution.order_latency) : '';
  const fees = config ? feesText(config) : '';
  const summary = config ? (
    <aside className="lab-summary" aria-label="Your simulation">
      <h2 className="lab-summary-title">Your simulation</h2>
      <p className="lab-summary-sentence" data-testid="lab-summary-sentence">
        Replay <strong>{dataset?.title ?? datasetId}</strong> with a <strong>{strategyName(config.strategy.kind.type).toLowerCase()}</strong>{' '}
        strategy, <strong>{delay}</strong> delay, <strong>{fees}</strong>.
      </p>
      <dl className="lab-summary-list">
        <div>
          <dt>Starting point</dt>
          <dd>
            {origin.type === 'preset'
              ? presetShortTitle(origin.title, origin.loaded.strategy.kind.type)
              : origin.type === 'run'
                ? 'An earlier run'
                : 'Cautious defaults'}
          </dd>
        </div>
        {orderQty ? (
          <div>
            <dt>Order size</dt>
            <dd className="num">{orderQty}</dd>
          </div>
        ) : null}
        {riskLimit ? (
          <div>
            <dt>Risk limit</dt>
            <dd className="num">{riskLimit}</dd>
          </div>
        ) : null}
        <div>
          <dt>Your changes</dt>
          <dd>{originChanges.length === 0 ? 'none' : `${originChanges.length} setting${originChanges.length === 1 ? '' : 's'}`}</dd>
        </div>
        {detailed ? (
          <>
            <div>
              <dt>Queue model</dt>
              <dd>{queueModelLabel(config.execution.queue_model)}</dd>
            </div>
            <div>
              <dt>Seed</dt>
              <dd className="mono">{config.seed}</dd>
            </div>
          </>
        ) : null}
      </dl>
      {detailed && originChanges.length > 0 ? (
        <ul className="lab-summary-changes">
          {originChanges.slice(0, 4).map((c) => {
            const f = fieldsById.get(c.path);
            return (
              <li key={c.path}>
                <span title={c.path}>{f ? f.label : pathLabel(c.path)}</span>{' '}
                <span className="num">
                  {changeValue(f, c.a, c.path)} {'\u2192'} {changeValue(f, c.b, c.path)}
                </span>
              </li>
            );
          })}
          {originChanges.length > 4 ? <li>{`+${originChanges.length - 4} more`}</li> : null}
        </ul>
      ) : null}
      <p
        className={
          readiness.state === 'blocked' || readiness.state === 'failed'
            ? 'lab-summary-state lab-summary-bad'
            : readiness.state === 'needs-key'
              ? 'lab-summary-state lab-summary-key'
              : 'lab-summary-state lab-summary-ok'
        }
        data-testid="lab-readiness"
      >
        {readiness.state === 'needs-key' ? (
          <KeyRound size={16} aria-hidden="true" />
        ) : readiness.state === 'blocked' || readiness.state === 'failed' ? (
          <TriangleAlert size={16} aria-hidden="true" />
        ) : (
          <Check size={16} strokeWidth={3} aria-hidden="true" />
        )}
        {readiness.status}
      </p>
      {readiness.state === 'needs-key' ? (
        <button type="button" className="btn-primary lab-summary-go" onClick={access.openKeyDialog}>
          Sign in with API key
        </button>
      ) : runInView ? null : (
        <button type="button" className="btn-primary lab-summary-go" onClick={blocked ? jumpToProblem : () => scrollToStep(STEP_RUN)}>
          {blocked ? 'Fix the first problem' : 'Go to Run'}
        </button>
      )}
      {view && submission ? <p className="lab-lede muted">Last run: {view.headline.toLowerCase()}.</p> : null}
    </aside>
  ) : null;

  const keyBanner = showKeyBanner ? (
    <div className="lab-key-banner" role="note">
      <KeyRound size={20} aria-hidden="true" className="lab-key-icon" />
      <p>
        <strong>Running needs an API key</strong> {'\u2014'} you can still explore the ready-made results.
      </p>
      <div className="lab-key-actions">
        <Link to={paths.runs()} className="btn cta-secondary">
          Browse results
        </Link>
        <button type="button" className="btn-primary" onClick={access.openKeyDialog} data-testid="lab-sign-in">
          Sign in with API key
        </button>
      </div>
    </div>
  ) : null;

  let body: ReactNode;
  if (datasets.error || fromRun.error) {
    body = (
      <div className="col pad">
        {datasets.error ? <ErrorBox error={datasets.error} onRetry={datasets.reload} /> : null}
        {fromRun.error ? <ErrorBox error={fromRun.error} onRetry={fromRun.reload} /> : null}
      </div>
    );
  } else if (noDatasets) {
    body = (
      <Empty>
        <p>No market data is installed, so there is nothing to replay.</p>
        <p>
          Create some with <code>blackbox synth</code> or <code>blackbox ingest-tardis</code>; see <Link to={paths.datasets()}>Datasets</Link>.
        </p>
      </Empty>
    );
  } else if (loadingInitial || !ready) {
    body = <Spinner label="Loading market data and starting points" />;
  } else {
    body = (
      <>
        {keyBanner}
        <div className="lab">
          <div className="lab-main">
            {stepPick}
            {stepAdjust}
            {stepRun}
          </div>
          {summary}
        </div>
      </>
    );
  }

  return (
    <Workspace context={datasetId} scroll ownHeading>
      <div className="lab-page">
        <header className="lab-hero">
          <p className="lab-eyebrow">Simulator</p>
          <h1 className="lab-title">Run a simulation</h1>
          <p className="lab-hero-lede">
            Test a trading strategy on replayed market data in three steps: pick a starting point, adjust it if you like, and run it.
          </p>
        </header>
        {body}
      </div>
    </Workspace>
  );
}
