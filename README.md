# QQQQ Component Tracker

A web dashboard for every component of **QQQQ** with current weights, live
prices, and a month-by-month allocation history — plus a recurring cron job
that keeps the data fresh.

> **What is "QQQQ"?** `QQQQ` is the legacy ticker for the **Invesco QQQ Trust**
> (renamed to `QQQ` in 2011), the ETF that tracks the **Nasdaq-100 Index**. Its
> "components" are the ~100 Nasdaq-100 constituents — that's what this tracker
> shows.

## Features

- **All components in one table** — ticker, company, sector, index weight,
  live price, and day move, sortable and filterable.
- **Your real exposure** — enter the QQQ and stocks you hold to see how much of
  each company you own in total, directly and through the fund. Amounts stay in
  your browser.
- **Monthly allocation history** — every holding has a 6-month allocation
  sparkline; click a row for a full bar chart and month-by-month deltas.
- **Index change tracking** — additions/removals between refreshes are
  recorded and surfaced in a banner, with the full timeline in an **Index
  change history** panel.
- **Today's movers** — the biggest daily gainers and losers at a glance; click
  one to jump straight to its row.
- **Compare holdings** — overlay the monthly allocation history of several
  holdings on a single chart.
- **Per-component fundamentals** — market cap, P/E, and 52-week range for each
  holding, shown in its expanded detail view and the CSV export.
- **Fund performance** — the QQQ closing price charted over a rolling window,
  with the period return.
- **Sector allocation** breakdown of the whole fund.
- **Fund concentration trend** — top-5 and top-10 weight charted across the
  monthly history, plus a Herfindahl-index headline card, showing how
  concentrated the fund has become over time.
- **Methodology & disclosures** — an in-page panel documenting data sources,
  refresh cadence, price latency, and how each metric is computed.
- **Delayed-quote labelling** — quotes are shown as delayed (~15 min), never
  billed as a real-time feed.
- **Near real-time** — the view auto-refreshes; when self-hosted it also polls
  delayed quotes every 20s via the server.
- **Stale-data indicator** — a header badge and a footer health line flag when
  the committed snapshot has not been refreshed recently.
- **Watchlist** — star holdings and show only those; saved in your browser.
- **Works offline** — a service worker keeps the last-seen page and data. The
  network always wins when it is available.
- **Embeddable** — `embed.html` is a small top-10 table for other pages.
- **Shareable views** — the active filter, sort, expanded rows, and compared
  holdings are encoded in the URL; **Copy link** shares the exact view.
- **CSV export** of the current (filtered/sorted) holdings with monthly history.
- **Light & dark themes** — a header toggle that remembers your choice and
  falls back to the OS colour-scheme preference.
- **Responsive** — the holdings table collapses to a card layout on phones,
  with no horizontal scrolling.
- **Keyboard accessible** — sortable headers and expandable rows work without a
  mouse, with `aria-sort` / `aria-expanded` state; press `/` to jump to the
  filter box. A skip link, a screen-reader status region, labelled charts, and
  a `prefers-reduced-motion` pass round out the accessibility support.
- **Zero runtime dependencies** — plain HTML/CSS/JS frontend, a Node built-in
  static server, and fetch scripts using only the Node standard library.
  Unit-tested data pipeline and server (`npm test`); the only dev dependency
  is ESLint (`npm run lint`).

## Project layout

```
index.html / styles.css / app.js   The dashboard interface
server.js                          Zero-dep static server (+ /api/refresh, /api/quotes)
lib/holdings.js                    Pure, tested data-pipeline helpers
lib/quotes.js                      Shared live-quote fetching (FMP or Yahoo)
api/quotes.js                      Vercel serverless function for /api/quotes
scripts/fetch-holdings.js          Fetches holdings + prices, writes data/*.json
test/*.test.js                     Unit tests (data pipeline, quotes, server)
e2e/smoke.test.js                  Browser smoke test of the dashboard
data/holdings.json                 Current holdings snapshot
data/monthly-allocations.json      Per-ticker monthly allocation history
data/changes.json                 Log of constituent additions/removals
data/price-history.json            Daily QQQ closing prices (fund performance)
data/refresh-status.json           Last refresh run summary (source, quote rate)
vercel.json                        Vercel deploy config (static + function)
.github/workflows/ci.yml           Lints and runs the test suite on every PR
.github/workflows/refresh.yml      The recurring data-refresh cron job
.github/workflows/pages.yml        Deploys the dashboard to GitHub Pages
ROADMAP.md                         Planned features and project direction
CONTRIBUTING.md                    Contributor workflow and deployment notes
```

See [`ROADMAP.md`](ROADMAP.md) for where the project is headed.

## Run it locally

Requires Node.js 20+. The app itself has no runtime dependencies; run
`npm install` once to get the dev tooling (ESLint, Playwright, Vercel CLI)
for `lint` / `test` / `test:e2e`.

```bash
npm install                    # install dev tooling — one time
npm start                      # serve the dashboard at http://localhost:3000
npm run refresh                # refresh data/*.json once, right now
REFRESH_MINUTES=30 npm start   # serve + auto-refresh data every 30 min
npm run lint                   # lint the JavaScript sources
npm test                       # run the unit tests
npm run test:e2e               # browser smoke test (needs `npx playwright install chromium`)
```

## The recurring cron job

Data is refreshed by **`.github/workflows/refresh.yml`**, a scheduled GitHub
Actions workflow. It runs `scripts/fetch-holdings.js`, which:

1. Fetches QQQ holdings (ticker, name, sector, index weight) — from Invesco
   (current DNG API, then the legacy CSV), then Slickcharts, then Financial
   Modeling Prep if `FMP_API_KEY` is set, then the latest SEC N-PORT filing,
   then the last good data. Weights are never invented from market cap.
2. Fetches a live quote for each component (FMP if a key is set, else Yahoo).
3. Writes `data/holdings.json`, appends the current month's weights to
   `data/monthly-allocations.json`, and logs any constituent changes to
   `data/changes.json`.
4. Commits the updated data back to the repo.

Schedule: every 30 minutes during US market hours, plus a post-close snapshot.
Trigger it manually any time from the **Actions** tab ("Run workflow").

GitHub only runs scheduled workflows from the **repository default branch**.
Vercel publishes `main`, so `main` must be the default branch (**Settings →
General → Default branch**) for refreshed data to reach the live site.

If a data source is temporarily unreachable, the script falls back to the
last good data so the job stays green and the site keeps working. When that
happens the workflow opens (and later auto-closes) a GitHub issue, so a
silently stale dashboard gets noticed.

### Recommended: add an `FMP_API_KEY` secret

Invesco's download endpoint and Yahoo Finance both block automated requests,
so the free path can be unreliable. For dependable data, get a free API key
from [Financial Modeling Prep](https://site.financialmodelingprep.com/) and
add it to the repo:

**Settings → Secrets and variables → Actions → New repository secret**
— name `FMP_API_KEY`, value = your key.

`refresh.yml` already passes it through; locally, run
`FMP_API_KEY=yourkey npm run refresh` or put `FMP_API_KEY=yourkey` in a
`.env` file (gitignored — the npm scripts load it automatically).

## Near real-time prices

- The dashboard view re-reads the committed data every 60s.
- When self-hosted (`npm start`), the page also calls `GET /api/quotes` every
  20s; the server fetches fresh quotes (15s cache) so prices update between
  cron runs. On static hosting this call simply no-ops.
- Quotes from the free Yahoo / FMP tiers are **delayed by up to ~15 minutes**;
  the dashboard labels them as delayed and never as real-time.
- True tick-level streaming would require a paid market-data feed and is out
  of scope; cron + server polling gives near-real-time without one.

## Deploy as a site

### GitHub Pages

The dashboard is fully static. **`.github/workflows/pages.yml`** publishes it
to GitHub Pages on every push to `main` (including the cron's data commits).

One-time setup: **Settings → Pages → Source = "GitHub Actions"**, then add a
repository variable `ENABLE_PAGES` = `true` (**Settings → Secrets and
variables → Actions → Variables**). Without it the workflow skips itself.

### Vercel

**`vercel.json`** deploys the same static dashboard to Vercel, plus a
serverless function (**`api/quotes.js`**) that backs `GET /api/quotes` — so
live price polling works on Vercel (unlike GitHub Pages, where it no-ops).

One-time setup: import the repo at [vercel.com/new](https://vercel.com/new).
For reliable prices, add an `FMP_API_KEY` environment variable in the Vercel
project settings — without it the function falls back to Yahoo Finance.

The Vercel CLI is included as a dev dependency: run `npx vercel dev` to
preview the dashboard and the `/api/quotes` function together locally, or
`npx vercel deploy` to deploy from the command line. The CLI bundles many
transitive packages, so `npm audit` reports advisories from them — all
dev-only and never shipped to the app; see [`SECURITY.md`](SECURITY.md).

## Data sources & notes

- Holdings/weights: Invesco QQQ (DNG JSON or holdings CSV), Slickcharts
  Nasdaq-100 table, Financial Modeling Prep when `FMP_API_KEY` is set, or the
  latest SEC N-PORT filing. Last-good / seed is used only when every live
  source fails.
- Prices: Financial Modeling Prep (with key) or Yahoo Finance.
- The committed `data/*.json` ships with a **sample dataset** (`source: "seed"`)
  so the dashboard works immediately; the first successful cron run replaces it
  with live data.

- **Only observed data is kept.** Holdings went live on 2026-08-26 and QQQ prices
  on 2026-05-22. Each refresh drops the earlier sample values from the history
  files (`dropSampleMonths` / `dropSamplePrices` in `lib/holdings.js`).
- Cash, collateral and index-futures lines in the fund file are left out: they
  are not index constituents.
- New index members often arrive without a sector. Add them to
  `data/sector-overrides.json`.

For informational purposes only — not investment advice.
