// Production research journey (one bounded experiment) against the deployed frontend and API.
// Run only on purpose: `PROD_RESEARCH_KEY=… npx playwright test -c playwright.prod.config.ts
// e2e-prod/research.prod.spec.ts`. The key is read from the environment, typed into the access
// dialog and never logged. Evidence (ids, states, timings) is written to
// `../docs/rebuild/prod-research-evidence.json` when the target is the deployed product.

import { writeFileSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import { API_URL, IS_PRODUCTION, WEB_URL as ORIGIN } from './env';

const API = `${API_URL}/api/v1`;
const KEY = process.env.PROD_RESEARCH_KEY ?? '';
const DEMO_RUN = '253bbc23b342f373';

test.skip(!KEY, 'PROD_RESEARCH_KEY is not set');

test('bounded keyed experiment: submit, complete, inspect, compare, report, reload, sign out', async ({ page, request }, testInfo) => {
  test.setTimeout(600_000);
  const evidence: Record<string, unknown> = { started_at: new Date().toISOString() };
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const screenshot = (name: string) => page.screenshot({
    path: IS_PRODUCTION ? `../docs/rebuild/img/${name}.png` : testInfo.outputPath(`${name}.png`),
  });

  // The top bar's "Sign in with API key" action opens the key dialog.
  const signIn = async () => {
    await page.locator('header.topbar').getByRole('button', { name: 'Sign in with API key' }).click();
    const dialog = page.getByRole('dialog', { name: 'Sign in with API key' });
    await dialog.getByLabel('API key').fill(KEY);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('access-badge')).toHaveAttribute('data-access', 'research');
  };

  const status = await (await request.get(`${API}/status`, { headers: { Origin: ORIGIN } })).json();
  evidence.backend_git_sha = status.git_sha;

  // 1–6: Strategy Lab (1 starting point, 2 adjust, 3 run), key, dataset, a small change, validation.
  await page.goto('/strategy?dataset=synthetic-demo');
  await expect(page.getByRole('heading', { level: 1, name: 'Run a simulation' })).toBeVisible();
  await signIn();
  await expect(page.getByTestId('lab-sign-in')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Baseline Touch maker Passive maker', exact: true }).check();
  await expect(page.getByRole('group', { name: 'Form mode' }).getByRole('button', { name: 'Essentials' })).toHaveAttribute('aria-pressed', 'true');
  const entry = page.getByLabel('Entry latency', { exact: true });
  await entry.fill('5');
  await entry.blur();
  await expect(page.getByTestId('lab-summary-sentence')).toContainText('5 ms out / 1 ms back delay');
  await expect(page.getByRole('region', { name: 'Validation' })).toContainText('Ready to run');
  await page.getByText('What this setup changes and assumes').click();
  await expect(page.getByRole('region', { name: 'Changed vs starting point' })).toContainText('5 ms');
  const seed = 2_026_111_500 + Math.floor(Math.random() * 1_000_000);
  evidence.seed = seed;
  await page.getByRole('group', { name: 'Form mode' }).getByRole('button', { name: 'All settings' }).click();
  await page.getByRole('tab', { name: /Seed/ }).click();
  await page.getByLabel('Seed', { exact: true }).and(page.locator('input')).fill(String(seed));
  await page.getByLabel('Run label').fill(`prod acceptance ${seed}`);
  await screenshot('prodj-01-lab');

  // 7–10: submit; observe states until completed.
  const t0 = Date.now();
  await page.getByTestId('lab-submit').click();
  // A new seed is a new configuration: a new job, never an already simulated run.
  const jobStatus = page.getByTestId('lab-job-status');
  await expect(jobStatus).toHaveText(/^(Queued|Running|Completed)\./);
  await expect(jobStatus).not.toContainText('Already simulated');
  await page.getByTestId('lab-next-job').click();
  await page.waitForURL(/\/sim\/jobs\//);
  const jobId = page.url().split('/sim/jobs/')[1].split(/[?#]/)[0];
  evidence.job_id = jobId;
  const detail = page.getByTestId('job-detail');
  const states: { state: string | null; at_ms: number }[] = [];
  for (;;) {
    const s = await detail.getAttribute('data-job-state');
    if (states.at(-1)?.state !== s) states.push({ state: s, at_ms: Date.now() - t0 });
    if (s === 'completed' || s === 'failed' || s === 'cancelled') break;
    if (Date.now() - t0 > 300_000) break;
    await page.waitForTimeout(500);
  }
  evidence.ui_states = states;
  await expect(detail).toHaveAttribute('data-job-state', 'completed');
  const runId = (await detail.locator('.job-run-links').first().getAttribute('data-run-id')) ?? '';
  expect(runId).toMatch(/^[0-9a-f]{16}$/);
  evidence.run_id = runId;
  await screenshot('prodj-02-job-completed');

  const auth = { Origin: ORIGIN, Authorization: `Bearer ${KEY}` };
  const job = await (await request.get(`${API}/jobs/${jobId}`, { headers: auth })).json();
  evidence.job = {
    state: job.state, attempt: job.attempt, queued_at_ns: job.queued_at_ns, started_at_ns: job.started_at_ns,
    finished_at_ns: job.finished_at_ns, progress: job.progress, platform: job.platform,
  };
  const runRes = await request.get(`${API}/runs/${runId}`, { headers: auth });
  const run = await runRes.json();
  evidence.run = {
    status: runRes.status(), result_sha256: run.result_sha256, config_sha256: run.config_sha256,
    platform: run.platform, fills: run.metrics?.fill_count, orders: run.metrics?.orders_submitted, net_pnl: run.metrics?.net_pnl,
  };

  // 11–14: run, orders, replay, one order's forensics.
  await page.goto(`/forensics/${runId}`);
  await expect(page.getByRole('heading', { name: 'Every order' })).toBeVisible();
  await page.locator(`a[href^="/forensics/${runId}/orders/"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/forensics/${runId}/orders/\\d+`));
  await screenshot('prodj-03-order');
  await page.goto(`/book/runs/${runId}`);
  await expect(page.getByRole('heading', { level: 1, name: /^Watching the .* strategy trade · / })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.heatmap-wrap canvas')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.error-box, .ex-error')).toHaveCount(0);
  await screenshot('prodj-04-replay');

  // 15: comparison with the public demo run (aligned; the configs differ in latency and seed).
  const cmpRes = await request.post(`${API}/comparisons`, { headers: auth, data: { run_a: DEMO_RUN, run_b: runId } });
  const cmp = await cmpRes.json();
  evidence.comparison = { status: cmpRes.status(), id: cmp.id, eligibility: cmp.eligibility, diffs: (cmp.config_diffs ?? []).map((d: { path: string }) => d.path) };
  expect([200, 201]).toContain(cmpRes.status());

  // 16: report.
  const rep = await request.get(`${API}/runs/${runId}/report`, { headers: auth });
  const text = await rep.text();
  evidence.report = { status: rep.status(), bytes: text.length, has_title: text.includes('BlackBox research report') };
  expect(rep.status()).toBe(200);

  // 17–18: reload, persistence.
  await page.goto(`/forensics/${runId}`);
  await page.reload();
  await expect(page.getByTestId('access-badge')).toHaveAttribute('data-access', 'research');
  await expect(page.getByRole('heading', { name: 'Every order' })).toBeVisible();

  // 19–21: sign out; private run hidden in the UI and refused anonymously by the API.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByTestId('access-badge')).toContainText('Demo mode');
  await expect(page.getByText(`Run ${runId} was not found`)).toBeVisible();
  await screenshot('prodj-05-signed-out');
  const anon = await request.get(`${API}/runs/${runId}`, { headers: { Origin: ORIGIN } });
  evidence.anonymous_run_status = anon.status();
  expect(anon.status()).toBe(404);

  // 22: sign in again; access restored.
  await signIn();
  await expect(page.getByRole('heading', { name: 'Every order' })).toBeVisible();
  evidence.reauth_ok = true;

  evidence.page_errors = errors;
  evidence.finished_at = new Date().toISOString();
  if (IS_PRODUCTION) writeFileSync('../docs/rebuild/prod-research-evidence.json', JSON.stringify(evidence, null, 2));
  expect(errors).toEqual([]);
});
