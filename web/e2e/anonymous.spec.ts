// Anonymous visitor: the public demo workspace, read-only. Every stored result can be opened;
// every mutating control is visible, locked, and opens the key dialog instead of acting.

import { expect, shot, test } from './fixtures';

interface RunItem {
  run_id: string;
}

test('anonymous read-only story: overview, forensics, risk, compare, report, system', async ({ page, request }) => {
  // A fresh database: `serve.mjs` stored the demo experiments with `demo seed --wait`.
  let items: RunItem[] = [];
  await expect
    .poll(
      async () => {
        const res = await request.get('/api/v1/runs?workspace=demo&limit=10');
        items = res.ok() ? ((await res.json()) as { items: RunItem[] }).items : [];
        return items.length;
      },
      { timeout: 150_000, intervals: [2_000] },
    )
    .toBeGreaterThanOrEqual(2);
  const [a, b] = items;

  // `/` is Home; the latency experiment is `/experiment` (explore.spec.ts); the experiments
  // catalogue is `/experiments`.
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: /See how speed changes a trading strategy/ })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Workspaces' });
  for (const name of ['Home', 'Latency experiment', 'Replay the market', 'Run a simulation', 'Results']) {
    await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
  }
  // The other tools sit behind "More tools", closed by default.
  const more = nav.getByRole('button', { name: 'More tools' });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(nav.getByRole('link', { name: 'Compare runs' })).toBeHidden();

  await page.goto('/experiments');
  // Inside "More tools": the group opens by itself.
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link', { name: 'All experiments' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('access-badge')).toContainText('Demo mode');
  await expect(page.getByRole('button', { name: 'Sign in with API key' })).toBeVisible();
  // Simple status bar: plain words, the full details behind "Status details".
  await expect(page.locator('.sb-api')).toContainText('Demo server online');
  await expect(page.getByRole('contentinfo', { name: 'Status' })).toContainText('Simulated results \u2014 not real trading');
  await page.getByRole('button', { name: 'Status details' }).click();
  await expect(page.getByTestId('sb-mode')).toContainText('Demo mode (read-only)');
  await expect(page.getByTestId('sb-worker')).toContainText('Worker');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sb-worker')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Recent results' })).toBeVisible();
  await shot(page, '01-overview-demo');

  // Simple | Detailed persists across a reload.
  const detail = page.getByRole('group', { name: 'Detail level' });
  await detail.getByRole('button', { name: 'Detailed' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-detail', 'detailed');
  await expect(page.locator('.sb-api')).toContainText('API ok');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-detail', 'detailed');
  await expect(detail.getByRole('button', { name: 'Detailed' })).toHaveAttribute('aria-pressed', 'true');
  await detail.getByRole('button', { name: 'Simple' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-detail', 'simple');

  // Strategy Lab: the submit button is locked and opens the key dialog.
  await page.goto('/strategy');
  const submit = page.getByTestId('lab-submit');
  await expect(submit).toHaveAttribute('aria-disabled', 'true');
  await expect(submit).toHaveAttribute('data-locked', 'true');
  await shot(page, '02-strategy-lab-demo');
  // aria-disabled (not `disabled`) keeps it focusable; Playwright treats it as disabled, so force.
  await submit.click({ force: true });
  await expect(page.getByRole('dialog', { name: 'Sign in with API key' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Execution Forensics of a demo run.
  await page.goto(`/forensics/${a.run_id}`);
  await expect(page.getByText(/^This simulation (made|lost|broke even)/)).toBeVisible();
  await shot(page, '03-forensics-run');

  // Risk & P&L: the answer sentence first, plain chart titles, every metric behind "All metrics".
  await page.goto(`/risk/${a.run_id}`);
  await expect(page.getByRole('heading', { level: 2, name: /^(Made|Lost|Broke even)/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Money over time' })).toBeVisible();
  await page.getByText('All metrics', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Run metrics' })).toBeVisible();
  await shot(page, '04-risk-performance');

  // Compare two runs: either a stored comparison or a locked "Create comparison".
  await page.goto(`/compare/pair?a=${a.run_id}&b=${b.run_id}`);
  await expect(page).toHaveURL(new RegExp(`a=${a.run_id}`));
  await expect(page.getByRole('heading', { level: 1, name: 'Compare two runs' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'What changed between these two runs' }).or(page.getByRole('button', { name: /^Create comparison/ }).first()),
  ).toBeVisible();
  await shot(page, '05-compare-pair');

  // Research report: the answer at a glance, the report, the manifest behind "Reproducibility details".
  await page.goto(`/reports/${a.run_id}`);
  await expect(page.locator('.report-answer')).toContainText(/(lost|made|broke even, at) [\d.,]+ after fees/);
  await expect(page.getByRole('article')).toContainText('BlackBox research report');
  await expect(page.getByTestId('report-manifest')).toContainText(a.run_id);
  await expect(page.getByTestId('save-report')).toHaveAttribute('aria-disabled', 'true');
  await shot(page, '06-research-report');

  // System health from /status, readiness on demand.
  await page.goto('/system');
  await expect(page.getByTestId('system-build')).toBeVisible();
  await page.getByTestId('check-ready').click();
  await expect(page.getByRole('row', { name: /Database/ })).toBeVisible();
  await shot(page, '07-system');

  // Simulation Workbench is readable; nothing can be cancelled without a key.
  await page.goto('/sim?state=all');
  await expect(page.getByRole('heading', { name: 'Job queue' })).toBeVisible();
  await shot(page, '08-workbench-demo');
});
