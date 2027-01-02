// End-to-end smoke test: starts the static server and drives the dashboard
// in a headless browser to confirm it renders and is interactive.
// Run with: npm run test:e2e
//
// Needs a Chromium browser. CI installs one with `npx playwright install`;
// set CHROMIUM_PATH to point at a pre-provisioned browser in environments
// where Playwright's managed download is unavailable.
/* global innerWidth -- used inside page.evaluate() */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { server } from '../server.js';

const SEARCH = 'input[type="search"], input[type="text"]';

/** Poll until the holdings table has exactly `expected` rows. */
async function waitForRowCount(page, expected) {
  for (let i = 0; i < 30; i++) {
    if ((await page.locator('table tbody tr').count()) === expected) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`holdings table never settled at ${expected} rows`);
}

test('dashboard renders and is interactive', async (t) => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`http://127.0.0.1:${port}`);
  await page.waitForSelector('tr.row', { timeout: 15000 });

  await t.test('shows the header and the full holdings table', async () => {
    assert.match(await page.title(), /QQQQ Component Tracker/);
    assert.equal((await page.locator('h1').textContent())?.trim(), 'QQQQ Component Tracker');
    const rows = await page.locator('table tbody tr').count();
    assert.ok(rows > 50, `expected the full holdings table, got ${rows} rows`);
  });

  await t.test('filters the holdings table by ticker', async () => {
    await page.locator(SEARCH).first().fill('AAPL');
    await waitForRowCount(page, 1);
    await page.locator(SEARCH).first().fill('');
    await page.waitForSelector('table tbody tr:nth-child(2)', { timeout: 5000 });
  });

  await t.test('expands a holding row on click', async () => {
    await page.locator('table tbody tr').first().click();
    await page.waitForSelector('[aria-expanded="true"]', { timeout: 5000 });
  });

  await t.test('adds a holding to the comparison chart', async () => {
    await page.locator('#compareAdd').selectOption({ index: 1 });
    await page.waitForSelector('.cmp-chip', { timeout: 5000 });
    assert.equal(await page.locator('.cmp-chip').count(), 1);
    assert.equal(await page.locator('#compareChart svg').count(), 1);
  });

  await t.test('sorts the holdings table by ticker', async () => {
    await page.locator('th[data-sort="ticker"]').click();
    const tickers = (await page.locator('table tbody tr.row .tk').allTextContents())
      .map((t) => t.replace(/[▸☆★]/g, '').trim());
    const sorted = [...tickers].sort();
    assert.deepEqual(tickers, sorted);
  });

  await t.test('filters the holdings table by sector', async () => {
    const options = await page.locator('#sectorFilter option').allTextContents();
    const sector = options.find((o) => o && o !== 'All sectors');
    assert.ok(sector, 'expected at least one sector option');
    await page.locator('#sectorFilter').selectOption({ label: sector });
    const count = await page.locator('table tbody tr.row').count();
    assert.ok(count > 0 && count < 50, `expected a narrowed sector view, got ${count} rows`);
    await page.locator('#sectorFilter').selectOption({ label: 'All sectors' });
  });

  await t.test('exports the current view as CSV', async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#exportBtn').click(),
    ]);
    assert.match(download.suggestedFilename(), /^qqqq-holdings-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  await t.test('renders weight history and sector trend panels', async () => {
    await page.waitForSelector('#weightHistoryChart svg', { timeout: 5000 });
    await page.waitForSelector('#sectorTrendChart svg', { timeout: 5000 });
  });

  await t.test('chart points expose hover titles', async () => {
    const titles = await page.locator('#weightHistoryChart circle title').count();
    assert.ok(titles > 0, 'expected weight history chart hover titles');
    const sectorTitles = await page.locator('#sectorTrendChart circle title').count();
    assert.ok(sectorTitles > 0, 'expected sector trend chart hover titles');
  });

  await t.test('sorts by effect on the fund from the header', async () => {
    await page.locator('th[data-sort="contrib"] button').click();
    assert.equal(await page.getAttribute('th[data-sort="contrib"]', 'aria-sort'), 'descending');
    assert.match(page.url(), /sort=contrib/);
  });

  await t.test('keeps keyboard focus on a row when the data refreshes', async () => {
    const row = page.locator('.row-btn').nth(3);
    const ticker = await row.getAttribute('data-focus');
    await row.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), ticker);
    // Coming back online reloads the data, which redraws the table like a poll.
    await page.evaluate(() => {
      document.querySelector('tr.row').id = 'before';
      globalThis.dispatchEvent(new Event('online'));
    });
    await page.waitForSelector('#before', { state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), ticker);
  });

  await t.test('reads out a day from the performance chart', async () => {
    await page.locator('#perfChart svg').hover();
    assert.match(await page.locator('#perfNote').textContent(), /^\d{4}-\d{2}-\d{2} · \$/);
  });

  await t.test('fits a phone and can be sorted there', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#mobileSort').selectOption('ticker:asc');
    assert.equal(await page.locator('.row-btn').first().getAttribute('data-focus'), 'row-AAPL');
    const spill = await page.evaluate(() => [...document.querySelectorAll('tr.detail *')]
      .filter((el) => el.getBoundingClientRect().right > innerWidth + 1).length);
    assert.equal(spill, 0);
  });

  await t.test('names an order the phone menu does not list', async () => {
    await page.goto(`http://127.0.0.1:${port}/?sort=price:asc`);
    await page.waitForSelector('tr.row');
    assert.equal(await page.locator('#mobileSort').inputValue(), 'custom');
    // iOS can list hidden options, so picking the placeholder must do nothing.
    await page.evaluate(() => document.querySelector('#mobileSort')
      .dispatchEvent(new Event('change')));
    assert.match(page.url(), /sort=price(:|%3A)asc/);
  });

  await t.test('keeps a watchlist and filters to it', async () => {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForSelector('tr.row');
    await page.locator('[data-star="AAPL"]').click();
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), 'star-AAPL');
    await page.locator('#watchBtn').click();
    await waitForRowCount(page, 1);
    assert.equal(await page.locator('tr.detail').count(), 0, 'starring must not open the row');
    await page.locator('#watchBtn').click();
  });

  await t.test('says what changed only since the last visit', async () => {
    assert.equal(await page.locator('#digestBanner').isVisible(), false);
    await page.evaluate(() => localStorage.setItem('qqqq-last-visit', '2026-01-01T00:00:00Z'));
    await page.reload();
    await page.waitForSelector('#digestBanner:not([hidden])');
    assert.match(await page.locator('#digestBanner').textContent(), /Since your last visit/);
  });

  await t.test('works offline from the saved copy', async () => {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // now under the worker's control
    await page.waitForSelector('tr.row');
    await page.context().setOffline(true);
    await page.goto(`http://127.0.0.1:${port}/?sort=ticker:asc`);
    await page.waitForSelector('tr.row');
    assert.match(await page.locator('#statusBanner').textContent(), /offline/i);
    const quotes = await page.evaluate(() => fetch('/api/quotes').then(() => 'answered', () => 'failed'));
    assert.equal(quotes, 'failed', 'live quotes must not come from the saved copy');
    await page.context().setOffline(false);
  });

  await t.test('combines QQQ with stocks held directly, in this browser only', async () => {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForSelector('tr.row');
    const requests = [];
    page.on('request', (r) => requests.push(r.url() + (r.postData() || '')));
    await page.locator('#expFund').fill('$10,000');
    await page.locator('#expTicker').fill('aapl');
    await page.locator('#expAmount').fill('43210');
    await page.keyboard.press('Enter');
    assert.match(await page.locator('.exp-lead').textContent(), /Apple.*\$43,210 held directly plus \$\d+ inside QQQ/s);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'expTicker');
    assert.doesNotMatch(page.url() + requests.join(), /43210|10000/);

    // Shares are valued at the current price, so they need one.
    await page.locator('#expUnit').selectOption('shares');
    await page.locator('#expTicker').fill('KO');
    await page.locator('#expAmount').fill('10');
    await page.keyboard.press('Enter');
    assert.match(await page.locator('#expError').textContent(), /no price for KO/);
    await page.locator('#expTicker').fill('MSFT');
    await page.keyboard.press('Enter');
    assert.match(await page.locator('#expPositions').textContent(), /MSFT 10 shares, \$\d/);

    await page.locator('#expTicker').fill('<b>');
    await page.locator('#expAmount').fill('5');
    await page.keyboard.press('Enter');
    assert.match(await page.locator('#expError').textContent(), /ticker/);

    await page.reload();
    await page.waitForSelector('.exp-lead');
    await page.locator('#expPositions .cmp-chip').first().click();
    assert.equal(await page.locator('#expPositions .cmp-chip').count(), 1);
    await page.locator('#expClear').click();
    assert.ok(await page.locator('#expExample').isVisible());

    // Saved shares that can't be valued are named, not silently dropped.
    await page.evaluate(() => localStorage.setItem('qqqq-portfolio', JSON.stringify(
      { fund: null, positions: { ZZZZ: { amount: 5, unit: 'shares' } } })));
    await page.reload();
    await page.waitForSelector('tr.row');
    assert.match(await page.locator('#expResult').textContent(), /no price.*ZZZZ/);
    await page.locator('#expClear').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('qqqq-portfolio')), null);
  });

  await t.test('a failed first refresh raises no page error', async () => {
    // Without the service worker, whose saved copy would stand in for the network.
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/data/holdings.json*', (r) => r.abort());
    await page.route('**/api/refresh', (r) => r.abort());
    await page.goto(`http://127.0.0.1:${port}/`);
    assert.ok(await page.locator('#expFund').isDisabled(), 'nothing to calculate with yet');
    await page.locator('#refreshBtn').click();
    await page.waitForFunction(() => document.querySelector('#srStatus').textContent === 'Refresh failed.');
    assert.deepEqual(errors, []);
    await context.close();
  });
});
