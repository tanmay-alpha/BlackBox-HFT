// Landing page (`/`): the hero says what BlackBox is, the headline result carries the stored
// latency demo's numbers (checked against the API), the calls to action open the experiment and
// the market replay, old `/?…` links still open the experiment, a busy API shows a Retry that
// recovers, and a phone viewport has no horizontal overflow.

import type { APIRequestContext, Page } from '@playwright/test';

import { expect, shot, test } from './fixtures';

const TITLE = /See how speed changes a trading strategy.s results/;
const DEMO_ID = 'cost_of_latency';

interface Side {
  ms: number;
  filled: number;
  net: number;
  fees: number;
}

/** Thousands-grouped fixed decimals as the page prints them. */
const num = (x: number, digits: number) => Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

async function stored(request: APIRequestContext): Promise<{ fast: Side; slow: Side }> {
  const demos = (await (await request.get('/api/v1/demos')).json()) as { id: string; runs: { run_id: string | null }[] }[];
  const ids = (demos.find((d) => d.id === DEMO_ID)?.runs ?? []).flatMap((r) => (r.run_id ? [r.run_id] : []));
  expect(ids.length, 'both latency runs are stored').toBe(2);
  const sides = await Promise.all(
    ids.map(async (id) => {
      const run = (await (await request.get(`/api/v1/runs/${id}`)).json()) as {
        metrics: { orders_filled: number; net_pnl: number; fees: number };
        config: { execution: { order_latency: { entry_ns: string | number } } };
      };
      return {
        ms: Number(run.config.execution.order_latency.entry_ns) / 1e6,
        filled: run.metrics.orders_filled,
        net: run.metrics.net_pnl,
        fees: run.metrics.fees,
      };
    }),
  );
  sides.sort((a, b) => a.ms - b.ms);
  return { fast: sides[0], slow: sides[1] };
}

async function openHome(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
}

test('hero, headline numbers from the API, and the calls to action', async ({ page, request }) => {
  const s = await stored(request);
  await openHome(page);
  await expect(page.getByText('Trading strategy flight recorder')).toBeVisible();
  await expect(page.locator('.note-sim').first()).toContainText('not real trading');

  for (const k of ['fast', 'slow'] as const) {
    await expect(page.getByTestId(`home-filled-${k}`)).toHaveText(num(s[k].filled, 0));
    await expect(page.getByTestId(`home-net-${k}`)).toContainText(num(s[k].net, 2));
    await expect(page.getByTestId(`home-fees-${k}`)).toHaveText(num(s[k].fees, 2));
  }
  const change = Math.round(Math.abs((s.slow.filled - s.fast.filled) / s.fast.filled) * 100);
  await expect(page.locator('.home-takeaway')).toContainText(`${change}% ${s.slow.filled < s.fast.filled ? 'fewer' : 'more'} orders filled`);
  await shot(page, 'home-1440');

  await page.getByRole('link', { name: 'Explore the latency experiment' }).click();
  await expect(page).toHaveURL(/\/experiment$/);
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  await page.getByRole('link', { name: 'Replay the market' }).first().click();
  await expect(page).toHaveURL(/\/book/);
});

test('old experiment links (`/?…`) still open the experiment with their view state', async ({ page }) => {
  await page.goto('/?order=12');
  await expect(page).toHaveURL(/\/experiment\?order=12$/);
});

test.describe('busy API', () => {
  test.use({ allowStatus: [503] });

  test('shows a plain error with Retry, which recovers', async ({ page }) => {
    let fail = true;
    await page.route('**/api/v1/demos', (route) =>
      fail
        ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', message: 'busy' } }) })
        : route.continue(),
    );
    await openHome(page);
    const alert = page.locator('.home-result [role="alert"]');
    await expect(alert).toContainText('busy or briefly unavailable');
    fail = false;
    await alert.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('home-filled-fast')).toBeVisible();
  });
});

test('phone: everything stacks without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHome(page);
  await expect(page.getByTestId('home-filled-slow')).toBeVisible();
  const overflow = await page.evaluate(() => {
    const body = document.querySelector('.ws-body');
    return {
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      page: body ? body.scrollWidth - body.clientWidth : 0,
    };
  });
  expect(overflow).toEqual({ doc: 0, page: 0 });
  await shot(page, 'home-390');
});
