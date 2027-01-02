import test from 'node:test';
import assert from 'node:assert/strict';
import {
  holdingContributionBps,
  sourceProvenance,
  dataQualityWarnings,
  concentrationAlert,
  parseAmount,
  portfolioExposure,
  amountInDollars,
  fundChangeSinceSnapshot,
} from '../lib/analytics.js';

test('holdingContributionBps computes weight times day change', () => {
  assert.equal(holdingContributionBps({ weight: 10, changePct: 2 }), 0.2);
  assert.equal(holdingContributionBps({ weight: 10, changePct: null }), null);
});

test('sourceProvenance maps pipeline sources to labels', () => {
  const p = sourceProvenance('sec-nport', 'yahoo');
  assert.match(p.weights, /SEC/);
  assert.match(p.prices, /Yahoo/);
});

test('dataQualityWarnings flags low holdings count', () => {
  const warnings = dataQualityWarnings({ count: 91, totalWeight: 92.3 }, null);
  assert.ok(warnings.some((w) => w.includes('91 holdings')));
});

test('concentrationAlert detects a series high', () => {
  const series = [
    { top10: 50 }, { top10: 51 }, { top10: 52 }, { top10: 55 },
  ];
  assert.match(concentrationAlert(series), /high/);
});

test('parseAmount accepts amounts as typed and rejects the rest', () => {
  assert.equal(parseAmount('$10,000.50'), 10000.5);
  assert.equal(parseAmount(2500), 2500);
  for (const bad of ['', '0', '-5', '1e3', 'abc', '1.2.3', null, NaN, Infinity]) {
    assert.equal(parseAmount(bad), null, String(bad));
  }
});

const FUND = [
  { ticker: 'AAPL', name: 'Apple Inc', sector: 'Technology', weight: 10, changePct: 25 },
  { ticker: 'GOOGL', name: 'Alphabet Inc', sector: 'Technology', weight: 4, changePct: 0 },
  { ticker: 'GOOG', name: 'Alphabet Inc', sector: 'Technology', weight: 3, changePct: 0 },
  { ticker: 'PEP', name: 'PepsiCo Inc', sector: 'Consumer Staples', weight: 82, changePct: 0 },
];

test('portfolioExposure adds direct holdings to the share held through the fund', () => {
  const x = portfolioExposure(FUND, 1000, { AAPL: 400, KO: 100 });
  const by = Object.fromEntries(x.companies.map((c) => [c.name, c]));
  assert.equal(x.total, 1500);
  assert.deepEqual([by['Apple Inc'].direct, by['Apple Inc'].viaFund], [400, 100]);
  assert.ok(Math.abs(by['Apple Inc'].pct - 100 / 3) < 1e-9);
  assert.equal(by.KO.inFund, false);
  assert.equal(x.overlap, 400, 'KO is not in the fund');
  assert.deepEqual(x.noDayChange, ['KO']);
  // $500 of Apple after a 25% rise was $400 the day before.
  assert.ok(Math.abs(x.dayMove - 100) < 1e-9);
});

test('portfolioExposure combines share classes and accounts for every dollar', () => {
  const x = portfolioExposure(FUND, 1000, { GOOG: 50 });
  const google = x.companies.find((c) => c.name === 'Alphabet Inc');
  assert.deepEqual(google.tickers, ['GOOGL', 'GOOG']);
  assert.equal(google.total, 120);
  assert.ok(Math.abs(x.sectors.reduce((s, v) => s + v.value, 0) - x.total) < 1e-9);
  assert.ok(Math.abs(x.sectors.find((s) => s.name === 'Cash and other').value - 10) < 1e-9);
});

test('portfolioExposure works without the fund', () => {
  const x = portfolioExposure(FUND, 0, { AAPL: 100 });
  assert.deepEqual([x.companies.length, x.overlap, x.companies[0].pct], [1, 0, 100]);
});

test('amountInDollars values shares at the current price', () => {
  assert.equal(amountInDollars({ amount: 500, unit: 'usd' }, null), 500);
  assert.equal(amountInDollars({ amount: 3, unit: 'shares' }, 100), 300);
  assert.equal(amountInDollars({ amount: 3, unit: 'shares' }, null), null);
  assert.equal(amountInDollars(null, 100), null);
});

test('fundChangeSinceSnapshot weighs price moves and skips unpriced holdings', () => {
  const move = fundChangeSinceSnapshot([
    { weight: 30, snapshotPrice: 100, price: 110 },
    { weight: 10, snapshotPrice: 50, price: 50 },
    { weight: 60, snapshotPrice: null, price: 20 },
  ]);
  assert.ok(Math.abs(move - 1.075) < 1e-9);
  assert.equal(fundChangeSinceSnapshot([]), 1);
});
