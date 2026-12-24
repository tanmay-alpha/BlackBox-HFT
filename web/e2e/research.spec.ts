// Research user: enter a key, set up a run in the Strategy Lab's essentials (same configuration
// as All settings), follow the job through the queue to completion, open the run and one order,
// compare it with a public demo run, cancel a second (queued) job, reload with the key kept in
// this tab's sessionStorage only, and sign out: the private run is then not visible.

import type { Page } from '@playwright/test';

import { expect, researchKey, shot, signIn, test } from './fixtures';

/** A public demo run seeded by `blackbox demo seed` (content-addressed, so stable). */
const DEMO_RUN = '253bbc23b342f373';

/** Switches the Strategy Lab form to All settings (all sections as tabs). */
async function advanced(page: Page): Promise<void> {
  await page.getByRole('group', { name: 'Form mode' }).getByRole('button', { name: 'All settings' }).click();
}

/** Sets the seed (a new experiment identity), submits and opens the job; returns its id from the URL. */
async function submitWithSeed(page: Page, seed: number): Promise<string> {
  await page.goto('/strategy');
  await advanced(page);
  await page.getByRole('tab', { name: /Seed/ }).click();
  const field = page.getByLabel('Seed', { exact: true }).and(page.locator('input'));
  await field.fill(String(seed));
  await field.blur();
  await page.getByTestId('lab-submit').click();
  await page.getByTestId('lab-next-job').click();
  await page.waitForURL(/\/sim\/jobs\//);
  return page.url().split('/sim/jobs/')[1].split(/[?#]/)[0];
}

/** Waits for the job on screen to complete and returns its run id. */
async function completedRun(page: Page): Promise<string> {
  await expect(page.getByTestId('job-detail')).toHaveAttribute('data-job-state', 'completed', { timeout: 150_000 });
  const runId = (await page.getByTestId('job-detail').locator('.job-run-links').first().getAttribute('data-run-id')) ?? '';
  expect(runId).toMatch(/^[0-9a-f]{16}$/);
  return runId;
}

test.describe('keyed research journey', () => {
  // Signing out leaves the page on private resources, which the API then answers with 404.
  // 404: private resources after sign-out. 409: a cancel that lost the race to job completion.
  test.use({ allowStatus: [404, 409] });

  test('guided setup, queue, forensics, comparison, cancel, reload, sign out', async ({ page }) => {
    const base = 1_000_000 + Math.floor(Math.random() * 1_000_000_000);

    await page.goto('/');
    await signIn(page);
    await expect(page.getByTestId('access-badge')).toHaveClass(/chip-research/);
    expect(await page.evaluate(() => sessionStorage.getItem('bb.apiKey'))).toBe(researchKey());
    expect(await page.evaluate(() => Object.values({ ...localStorage }).some((v) => v.includes('bbk_')))).toBe(false);

    // Essentials (the default): a starting point plus the settings that matter most, in plain units.
    await page.goto('/strategy?dataset=synthetic-demo');
    await expect(page.getByRole('heading', { level: 1, name: 'Run a simulation' })).toBeVisible();
    // Signed in: no "Running needs an API key" banner.
    await expect(page.getByTestId('lab-sign-in')).toHaveCount(0);
    // A starting-point card's radio is named by its short title and the strategy tag.
    await page.getByRole('radio', { name: 'Baseline Touch maker Passive maker', exact: true }).check();
    const modes = page.getByRole('group', { name: 'Form mode' });
    await expect(modes.getByRole('button', { name: 'Essentials' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('tab', { name: /Seed/ })).toHaveCount(0);
    for (const [label, value] of [
      ['Entry latency', '5'],
      ['Maker fee', '-0.5'],
      ['Taker fee', '3.5'],
    ] as const) {
      const input = page.getByLabel(label, { exact: true });
      await input.fill(value);
      await input.blur();
    }
    // The summary reads the setup back as a sentence.
    await expect(page.getByTestId('lab-summary-sentence')).toContainText('5 ms out / 1 ms back delay');
    await expect(page.getByTestId('lab-summary-sentence')).toContainText('maker rebate 0.5 bp, taker 3.5 bp');
    await expect(page.getByRole('region', { name: 'Validation' })).toContainText('Ready to run');
    // What changed sits behind "What this setup changes and assumes".
    await page.getByText('What this setup changes and assumes').click();
    const changed = page.getByRole('region', { name: 'Changed vs starting point' });
    await expect(changed).toContainText('Maker fee');
    await expect(changed).toContainText('-0.5 bp');
    await expect(changed).toContainText('5 ms');
    await shot(page, '08-lab-guided');

    // All settings shows the same configuration object, not a copy.
    await advanced(page);
    await page.getByRole('tab', { name: /Fees/ }).click();
    await expect(page.getByLabel('Maker fee', { exact: true })).toHaveValue('-0.5');
    await page.getByRole('tab', { name: /Seed/ }).click();
    await page.getByLabel('Seed', { exact: true }).and(page.locator('input')).fill(String(base));
    await page.getByLabel('Run label').fill(`e2e guided ${base}`);
    await page.getByTestId('lab-submit').click();
    // A new configuration is a new job, never reported as already simulated (PHASE3_REVIEW D1).
    const jobStatus = page.getByTestId('lab-job-status');
    await expect(jobStatus).toHaveText(/^(Queued|Running|Completed)\./);
    await expect(jobStatus).not.toContainText('Already simulated');
    // The Lab stays on the page with a progress card; it links the job.
    await page.getByTestId('lab-next-job').click();
    await page.waitForURL(/\/sim\/jobs\//);
    const jobA = page.url().split('/sim/jobs/')[1].split(/[?#]/)[0];
    await expect(page.getByTestId('job-detail')).toHaveAttribute('data-job-state', /created|queued|running|completed/);
    await shot(page, '09-workbench-job-submitted');

    // A second job: cancel it. A queued job is cancelled at once; a running one stops at its next
    // checkpoint (API_CONTRACT §8.5), so a small job may finish first. Both are valid outcomes.
    const jobB = await submitWithSeed(page, base + 1);
    expect(jobB).not.toBe(jobA);
    const detailB = page.getByTestId('job-detail');
    const stateB = await detailB.getAttribute('data-job-state');
    if (stateB !== 'completed') {
      await page.getByTestId('cancel-job').click();
      const final = stateB === 'queued' || stateB === 'created' ? /^cancelled$/ : /^(cancelled|completed)$/;
      await expect(detailB).toHaveAttribute('data-job-state', final, { timeout: 120_000 });
      await shot(page, '10-workbench-job-cancelled');
    }

    // Back to the first job: it completes and links to its run.
    await page.goto(`/sim/jobs/${jobA}`);
    const runId = await completedRun(page);
    await shot(page, '11-workbench-job-completed');

    // The run, then one order's forensics.
    await page.getByTestId('job-open-run').first().click();
    await expect(page).toHaveURL(new RegExp(`/forensics/${runId}`));
    await expect(page.getByRole("heading", { name: "Every order" })).toBeVisible();
    await page.locator(`a[href^="/forensics/${runId}/orders/"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`/forensics/${runId}/orders/\\d+`));
    await expect(page.getByText('simulated outcome').first()).toBeVisible();

    // Compare with a public demo run, typed into the picker (it is not in this workspace's list).
    await page.goto('/compare/pair');
    await page.locator('#cmp-pick-a').fill(runId);
    await page.locator('#cmp-pick-b').fill(DEMO_RUN);
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/compare/pair\\?a=${runId}&b=${DEMO_RUN}`));
    await page.getByRole('button', { name: 'Create comparison' }).click();
    // The full tables sit behind "All details" in the simple level.
    const details = page.getByText('All details: settings, every metric and each order');
    await expect(details).toBeVisible({ timeout: 30_000 });
    await details.click();
    await expect(page.getByText('Measured outcomes', { exact: false }).first()).toBeVisible();
    // Differing settings show their plain label, with the raw configuration path as the title.
    const makerFee = page.locator('th[title="execution.fees.maker"]').first();
    await expect(makerFee).toBeVisible();
    await expect(makerFee).toHaveText('Maker fee');
    await shot(page, '12-comparison-created');

    // Idempotent resubmission returns the stored run instead of a new job.
    await page.goto('/strategy');
    await advanced(page);
    await page.getByRole('radio', { name: 'Baseline Touch maker Passive maker', exact: true }).check();
    await page.getByRole('tab', { name: /Order latency/ }).click();
    await page.getByLabel('Entry latency', { exact: true }).fill('5');
    await page.getByRole('tab', { name: /Fees/ }).click();
    await page.getByLabel('Maker fee', { exact: true }).fill('-0.5');
    await page.getByLabel('Taker fee', { exact: true }).fill('3.5');
    await page.getByRole('tab', { name: /Seed/ }).click();
    await page.getByLabel('Seed', { exact: true }).and(page.locator('input')).fill(String(base));
    await page.getByTestId('lab-submit').click();
    const results = page.getByRole('region', { name: 'Job and results' });
    await expect(results.getByTestId('lab-job-status')).toContainText('Already simulated. This exact setup was simulated before');
    await expect(results.getByTestId('lab-next-report')).toHaveAttribute('href', `/reports/${runId}`);
    await page.getByTestId('lab-next-forensics').click();
    await expect(page).toHaveURL(new RegExp(`/forensics/${runId}`));

    // Reload: the key survives in this tab (sessionStorage) and research data stays readable.
    await page.goto(`/forensics/${runId}`);
    await page.reload();
    await expect(page.getByTestId('access-badge')).toHaveClass(/chip-research/);
    await expect(page.getByRole("heading", { name: "Every order" })).toBeVisible();

    // Report snapshot of the new run.
    await page.goto(`/reports/${runId}`);
    await expect(page.getByRole('article')).toContainText('BlackBox research report');
    await page.getByTestId('save-report').click();
    await expect(page).toHaveURL(/\/reports\/saved\//);
    await expect(page.getByText('matches')).toBeVisible();
    await shot(page, '13-saved-report');

    // Sign out on the private run: the key is cleared and the run is no longer shown.
    await page.goto(`/forensics/${runId}`);
    await expect(page.getByRole('heading', { name: 'Every order' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByTestId('access-badge')).toContainText('Demo mode');
    expect(await page.evaluate(() => sessionStorage.getItem('bb.apiKey'))).toBeNull();
    await expect(page.getByText(`Run ${runId} was not found`)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Enter API key' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Every order' })).toHaveCount(0);
  });
});

test.describe('refused key', () => {
  test.use({ allowStatus: [401] });
  test('a refused key is cleared and reported verbatim', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('access-badge').click();
    const dialog = page.getByRole('dialog', { name: 'Sign in with API key' });
    await dialog.getByLabel('API key').fill(`bbk_${'x'.repeat(43)}`);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('ERROR 401 unauthorized');
    expect(await page.evaluate(() => sessionStorage.getItem('bb.apiKey'))).toBeNull();
  });
});

test('sweep queue choices use readable model names', async ({ page }) => {
  await page.goto('/sim/sweep');
  const models = page.getByRole('group', { name: 'Y axis queue models' });
  for (const name of ['Risk-averse', 'Log probability', 'Log probability 2', 'Power probability', 'Power probability 2', 'Power probability 3']) {
    await expect(models.getByRole('checkbox', { name, exact: true })).toBeVisible();
  }
  await expect(models.getByRole('textbox', { name: 'Power probability exponent n, comma separated for several', exact: true })).toBeVisible();
  await expect(models).not.toContainText(/risk_adverse|log_prob|power_prob/);
});
