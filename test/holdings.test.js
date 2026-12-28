// Unit tests for the data pipeline. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCsv,
  parseInvescoCsv,
  parseInvescoDngJson,
  parseFmpHoldings,
  parseSlickchartsHtml,
  parseSecNportHoldings,
  parseNasdaqConstituents,
  normalizeCompanyName,
  buildNameTickerMap,
  lookupTickerByName,
  validateHoldings,
  diffConstituents,
  monthKey,
  applyMonthlySnapshot,
  isFundOperation,
  buildRefreshStatus,
  validateHoldingsDocument,
  validateMonthlyDocument,
  validateRefreshStatus,
  dropSampleMonths,
  dropSamplePrices,
  cleanChangeEvents,
  applyPriceSnapshot,
  isFallbackSource,
  MIN_HOLDINGS,
} from '../lib/holdings.js';

/** Build N synthetic holdings whose weights sum to 100. */
function makeHoldings(n) {
  return Array.from({ length: n }, (_, i) => ({
    ticker: 'T' + i,
    name: 'Company ' + i,
    sector: 'Technology',
    weight: +(100 / n).toFixed(4),
    price: null,
    changePct: null,
  }));
}

test('parseCsv handles quotes, embedded commas and "" escapes', () => {
  const rows = parseCsv('a,b,c\n"x,y","he said ""hi""",z\n');
  assert.deepEqual(rows, [
    ['a', 'b', 'c'],
    ['x,y', 'he said "hi"', 'z'],
  ]);
});

test('parseCsv handles a newline inside a quoted field', () => {
  const rows = parseCsv('name,note\n"Acme","line1\nline2"');
  assert.equal(rows.length, 2);
  assert.equal(rows[1][1], 'line1\nline2');
});

test('parseInvescoCsv extracts holdings and skips cash rows', () => {
  const csv =
    'Fund Ticker,Holding Ticker,Name,Weight,Sector\n' +
    'QQQ,AAPL,Apple Inc,8.50,Technology\n' +
    'QQQ,MSFT,Microsoft Corp,7.90,Technology\n' +
    'QQQ,USD,Cash,0.10,--\n';
  const holdings = parseInvescoCsv(csv);
  assert.equal(holdings.length, 2);
  assert.equal(holdings[0].ticker, 'AAPL');
  assert.equal(holdings[0].weight, 8.5);
  assert.equal(holdings[1].sector, 'Technology');
});

test('parseInvescoCsv throws when required columns are missing', () => {
  assert.throws(() => parseInvescoCsv('foo,bar\n1,2\n3,4\n5,6\n7,8\n9,10\n11,12\n13,14\n15,16\n17,18\n'));
});

test('parseFmpHoldings maps the etf-holder shape', () => {
  const holdings = parseFmpHoldings([
    { asset: 'AAPL', name: 'Apple Inc', weightPercentage: 8.5 },
    { asset: 'MSFT', name: 'Microsoft Corp', weightPercentage: 7.9 },
    { asset: '', name: 'bad row', weightPercentage: 1 },
  ]);
  assert.equal(holdings.length, 2);
  assert.equal(holdings[0].ticker, 'AAPL');
});


test('parseSlickchartsHtml extracts ticker, name and weight', () => {
  const html =
    '<table><tr><th>Company</th><th>Symbol</th><th>Weight</th></tr>' +
    '<tr><td>Apple Inc</td><td>AAPL</td><td>12.85%</td></tr>' +
    '<tr><td>Microsoft Corp</td><td>MSFT</td><td>11.20%</td></tr></table>';
  const holdings = parseSlickchartsHtml(html);
  assert.equal(holdings.length, 2);
  assert.equal(holdings[0].ticker, 'AAPL');
  assert.equal(holdings[0].name, 'Apple Inc');
  assert.equal(holdings[0].weight, 12.85);
  assert.equal(holdings[1].ticker, 'MSFT');
});

test('parseSlickchartsHtml throws on empty or unmatched HTML', () => {
  assert.throws(() => parseSlickchartsHtml(''), /no table/);
  assert.throws(() => parseSlickchartsHtml('<html></html>'), /no table/);
});

test('parseInvescoCsv rejects an HTML body (retired download URL)', () => {
  assert.throws(() => parseInvescoCsv('<!DOCTYPE html><html><body>nope</body></html>'), /HTML/);
});

test('parseInvescoDngJson reads the live DNG wrapper (cusip + holdings)', () => {
  const holdings = parseInvescoDngJson({
    cusip: 'QQQ',
    effectiveDate: '2026-08-24',
    totalNumberOfHoldings: 3,
    holdings: [
      { ticker: 'AAPL', issuerName: 'Apple Inc', percentageOfTotalNetAssets: 8.5 },
      { ticker: 'MSFT', issuerName: 'Microsoft Corp', percentageOfTotalNetAssets: 7.9 },
      { ticker: 'USD', issuerName: 'Cash', percentageOfTotalNetAssets: 0.1 },
    ],
  });
  assert.equal(holdings.length, 2);
  assert.equal(holdings[0].ticker, 'AAPL');
  assert.equal(holdings[0].weight, 8.5);
  assert.equal(holdings[1].name, 'Microsoft Corp');
});

test('parseInvescoDngJson unwraps a nested data payload', () => {
  const holdings = parseInvescoDngJson({
    data: { items: [{ symbol: 'NVDA', name: 'NVIDIA', weight: 9.6 }] },
  });
  assert.equal(holdings[0].ticker, 'NVDA');
  assert.equal(holdings[0].weight, 9.6);
});

test('parseInvescoDngJson throws when no holding rows exist', () => {
  assert.throws(() => parseInvescoDngJson({ ok: true }), /no holdings/);
});

test('normalizeCompanyName strips suffixes used by Nasdaq and SEC', () => {
  assert.equal(normalizeCompanyName('Apple Inc.'), 'apple');
  assert.equal(normalizeCompanyName('Alphabet Inc. Class A Common Stock'), 'alphabet class a');
  assert.equal(normalizeCompanyName('Walmart Inc. Common Stock'), 'walmart');
});

test('lookupTickerByName prefers exact then class-qualified titles', () => {
  const map = buildNameTickerMap(
    [{ ticker: 'AAPL', name: 'Apple Inc' }],
    { 'alphabet inc class a': 'GOOGL', 'alphabet inc class c': 'GOOG' }
  );
  assert.equal(lookupTickerByName('Apple Inc.', map), 'AAPL');
  assert.equal(lookupTickerByName('Alphabet Inc., Class A', map), 'GOOGL');
  assert.equal(lookupTickerByName('Alphabet Inc., Class C', map), 'GOOG');
});

test('parseNasdaqConstituents extracts ticker/name and ignores market cap', () => {
  const rows = parseNasdaqConstituents({
    data: { data: { rows: [
      { symbol: 'AAPL', companyName: 'Apple Inc. Common Stock', marketCap: '4,000,000' },
      { symbol: 'MSFT', companyName: 'Microsoft Corporation Common Stock' },
    ] } },
  });
  assert.deepEqual(rows, [
    { ticker: 'AAPL', name: 'Apple Inc. Common Stock' },
    { ticker: 'MSFT', name: 'Microsoft Corporation Common Stock' },
  ]);
});

test('parseSecNportHoldings maps names via title (class A/C) and reports unmapped', () => {
  const xml =
    '<edgarSubmission>' +
    '<invstOrSec><name>Apple Inc.</name><title>Apple Inc.</title>' +
    '<pctVal>8.1</pctVal><assetCat>EC</assetCat></invstOrSec>' +
    '<invstOrSec><name>Alphabet Inc.</name><title>Alphabet Inc., Class A</title>' +
    '<pctVal>3.4</pctVal><assetCat>EC</assetCat></invstOrSec>' +
    '<invstOrSec><name>Alphabet Inc.</name><title>Alphabet Inc., Class C</title>' +
    '<pctVal>3.2</pctVal><assetCat>EC</assetCat></invstOrSec>' +
    '<invstOrSec><name>Cash Collateral</name><title>Cash</title>' +
    '<pctVal>0.4</pctVal><assetCat>STIV</assetCat></invstOrSec>' +
    '<invstOrSec><name>Unknown NewCo</name><title>Unknown NewCo</title>' +
    '<pctVal>0.2</pctVal><assetCat>EC</assetCat></invstOrSec>' +
    '</edgarSubmission>';
  // Pad with enough mapped names so MIN_HOLDINGS is reachable after we test
  // the mapper on a realistic short snippet by stubbing via extra blocks.
  const extras = Array.from({ length: 80 }, (_, i) => (
    `<invstOrSec><name>Company ${i}</name><title>Company ${i}</title>` +
    `<pctVal>1.0</pctVal><assetCat>EC</assetCat></invstOrSec>`
  )).join('');
  const map = buildNameTickerMap(
    [
      { ticker: 'AAPL', name: 'Apple Inc' },
      ...Array.from({ length: 80 }, (_, i) => ({ ticker: 'T' + i, name: 'Company ' + i })),
    ],
    { 'alphabet inc class a': 'GOOGL', 'alphabet inc class c': 'GOOG' }
  );
  const { holdings, unmapped } = parseSecNportHoldings(xml + extras, map);
  assert.equal(holdings.find((h) => h.ticker === 'AAPL').weight, 8.1);
  assert.equal(holdings.find((h) => h.ticker === 'GOOGL').weight, 3.4);
  assert.equal(holdings.find((h) => h.ticker === 'GOOG').weight, 3.2);
  assert.ok(unmapped.some((u) => /Unknown NewCo/.test(u.name)));
  assert.ok(!holdings.some((h) => h.ticker === 'CASH'));
});

test('parseSecNportHoldings throws when too few names map to tickers', () => {
  const xml =
    '<invstOrSec><name>Only One</name><title>Only One</title>' +
    '<pctVal>50</pctVal><assetCat>EC</assetCat></invstOrSec>';
  assert.throws(() => parseSecNportHoldings(xml, new Map()), /mapped only/);
});

test('validateHoldings accepts a well-formed snapshot', () => {
  const h = makeHoldings(100);
  assert.equal(validateHoldings(h), h);
});

test('validateHoldings rejects too few holdings', () => {
  assert.throws(() => validateHoldings(makeHoldings(MIN_HOLDINGS - 1)), /at least/);
});

test('validateHoldings rejects too many holdings', () => {
  assert.throws(() => validateHoldings(makeHoldings(200)), /at most/);
});

test('validateHoldings rejects a weight sum far from 100%', () => {
  const h = makeHoldings(100);
  h[0].weight = 60; // pushes the total well past 110%
  assert.throws(() => validateHoldings(h), /weights sum/);
});

test('validateHoldings rejects duplicate tickers', () => {
  const h = makeHoldings(100);
  h[1].ticker = h[0].ticker;
  assert.throws(() => validateHoldings(h), /duplicate/);
});

test('validateHoldings rejects an invalid weight', () => {
  const h = makeHoldings(100);
  h[5].weight = 0;
  assert.throws(() => validateHoldings(h), /invalid weight/);
});

test('diffConstituents reports additions and removals', () => {
  const prev = [{ ticker: 'A', name: 'A' }, { ticker: 'B', name: 'B' }];
  const next = [{ ticker: 'B', name: 'B' }, { ticker: 'C', name: 'C' }];
  const { added, removed } = diffConstituents(prev, next);
  assert.deepEqual(added, [{ ticker: 'C', name: 'C' }]);
  assert.deepEqual(removed, [{ ticker: 'A', name: 'A' }]);
});

test('diffConstituents reports nothing when membership is unchanged', () => {
  const same = [{ ticker: 'A', name: 'A' }];
  const { added, removed } = diffConstituents(same, same);
  assert.equal(added.length, 0);
  assert.equal(removed.length, 0);
});

test('monthKey formats a UTC year-month', () => {
  assert.equal(monthKey(new Date('2026-03-09T12:00:00Z')), '2026-03');
  assert.equal(monthKey(new Date('2026-11-30T23:59:00Z')), '2026-11');
});

test('applyMonthlySnapshot records the current month without mutating input', () => {
  const monthly = { fund: 'QQQ', months: ['2026-01'], allocations: { AAPL: { '2026-01': 8.0 } } };
  const out = applyMonthlySnapshot(monthly, [{ ticker: 'AAPL', weight: 8.4 }], '2026-02', 24);
  assert.deepEqual(out.months, ['2026-01', '2026-02']);
  assert.equal(out.allocations.AAPL['2026-02'], 8.4);
  assert.equal(out.allocations.AAPL['2026-01'], 8.0);
  assert.equal(monthly.months.length, 1, 'input must not be mutated');
});

test('applyMonthlySnapshot prunes history beyond maxMonths', () => {
  const monthly = {
    months: ['2026-01', '2026-02', '2026-03'],
    allocations: { AAPL: { '2026-01': 1, '2026-02': 2, '2026-03': 3 } },
  };
  const out = applyMonthlySnapshot(monthly, [{ ticker: 'AAPL', weight: 4 }], '2026-04', 2);
  assert.deepEqual(out.months, ['2026-03', '2026-04']);
  assert.deepEqual(Object.keys(out.allocations.AAPL).sort(), ['2026-03', '2026-04']);
});

test('isFallbackSource flags cached and seed sources but not live ones', () => {
  assert.equal(isFallbackSource('invesco'), false);
  assert.equal(isFallbackSource('fmp'), false);
  assert.equal(isFallbackSource('slickcharts'), false);
  assert.equal(isFallbackSource('sec-nport'), false);
  assert.equal(isFallbackSource('invesco-cached'), true);
  assert.equal(isFallbackSource('slickcharts-cached'), true);
  assert.equal(isFallbackSource('fmp-cached'), true);
  assert.equal(isFallbackSource('sec-nport-cached'), true);
  assert.equal(isFallbackSource('seed'), true);
});

test('applyPriceSnapshot records a new day and keeps history sorted', () => {
  const out = applyPriceSnapshot(
    [{ date: '2026-05-21', close: 480 }], '2026-05-22', 485, 180
  );
  assert.deepEqual(out, [
    { date: '2026-05-21', close: 480 },
    { date: '2026-05-22', close: 485 },
  ]);
});

test('applyPriceSnapshot is idempotent for a same-day re-run', () => {
  const history = [{ date: '2026-05-22', close: 480 }];
  const out = applyPriceSnapshot(history, '2026-05-22', 491, 180);
  assert.deepEqual(out, [{ date: '2026-05-22', close: 491 }]);
});

test('applyPriceSnapshot prunes to the most recent maxDays entries', () => {
  const history = [
    { date: '2026-05-19', close: 1 },
    { date: '2026-05-20', close: 2 },
    { date: '2026-05-21', close: 3 },
  ];
  const out = applyPriceSnapshot(history, '2026-05-22', 4, 2);
  assert.deepEqual(out, [
    { date: '2026-05-21', close: 3 },
    { date: '2026-05-22', close: 4 },
  ]);
});

test('applyPriceSnapshot ignores a non-finite close', () => {
  const history = [{ date: '2026-05-21', close: 480 }];
  assert.deepEqual(applyPriceSnapshot(history, '2026-05-22', null, 180), history);
});

test('isFundOperation flags cash, collateral and futures but not stocks', () => {
  assert.ok(isFundOperation('NQH7', 'CME E-Mini NASDAQ 100 Index Future'));
  assert.ok(isFundOperation('NQZ6'));
  assert.ok(isFundOperation('EUR', 'CASH &amp; EQUIVALENTS'));
  assert.ok(isFundOperation('FUTPLGCSH', 'CASH COLLATERAL'));
  assert.ok(!isFundOperation('AAPL', 'Apple Inc'));
  assert.ok(!isFundOperation('NFLX', 'Netflix Inc'));
});

test('parseInvescoDngJson leaves out index futures', () => {
  const out = parseInvescoDngJson({ holdings: [
    { ticker: 'AAPL', issuerName: 'Apple Inc', percentageOfTotalNetAssets: 7.5 },
    { ticker: 'NQH7', issuerName: 'CME E-Mini NASDAQ 100 Index Future',
      percentageOfTotalNetAssets: 0.012 },
  ] });
  assert.deepEqual(out.map((h) => h.ticker), ['AAPL']);
});

test('applyMonthlySnapshot drops a holding that left during the month', () => {
  const monthly = { months: ['2026-11', '2026-12'],
    allocations: { AAPL: { '2026-12': 8 }, ODFL: { '2026-11': 0.2, '2026-12': 0.2 } } };
  const out = applyMonthlySnapshot(monthly, [{ ticker: 'AAPL', weight: 7.5 }], '2026-12');
  assert.deepEqual(out.allocations.ODFL, { '2026-11': 0.2 });
  assert.equal(out.allocations.AAPL['2026-12'], 7.5);
});

test('dropSampleMonths keeps only observed months and real holdings', () => {
  const monthly = { fund: 'QQQ', months: ['2026-07', '2026-08', '2026-09'], allocations: {
    AAPL: { '2026-07': 8.1, '2026-08': 7.5, '2026-09': 7.3 },
    AZN: { '2026-07': 0.3, '2026-08': 0.3 }, // sample-only ticker
    NQU6: { '2026-08': 0.1, '2026-09': 0.1 },
  } };
  const out = dropSampleMonths(monthly);
  assert.deepEqual(out.months, ['2026-08', '2026-09']);
  assert.deepEqual(out.allocations, { AAPL: { '2026-08': 7.5, '2026-09': 7.3 } });
  assert.deepEqual(dropSampleMonths(out), out); // safe to run on every refresh
});

test('dropSamplePrices removes sample closes and holidays', () => {
  const out = dropSamplePrices([
    { date: '2026-05-21', close: 485.98 }, { date: '2026-05-22', close: 717.54 },
    { date: '2026-05-25', close: 717.54 }, { date: '2026-05-26', close: 730.28 },
  ]);
  assert.deepEqual(out.map((e) => e.date), ['2026-05-22', '2026-05-26']);
});

test('cleanChangeEvents drops fund-operation rows and empty events', () => {
  const future = { ticker: 'NQZ6', name: 'CME E-Mini NASDAQ 100 Index Future' };
  const khc = { ticker: 'KHC', name: 'Kraft Heinz Co/The' };
  const out = cleanChangeEvents([
    { date: 'b', added: [], removed: [future] },
    { date: 'a', added: [future], removed: [khc] },
  ]);
  assert.deepEqual(out, [{ date: 'a', added: [], removed: [khc] }]);
});

test('parseFmpHoldings leaves out cash and futures', () => {
  const out = parseFmpHoldings([
    { asset: 'AAPL', name: 'Apple Inc', weightPercentage: 7.5 },
    { asset: 'NQH7', name: 'CME E-Mini NASDAQ 100 Index Future', weightPercentage: 0.01 },
    { asset: 'EUR', name: 'Cash & equivalents', weightPercentage: 0.01 },
  ]);
  assert.deepEqual(out.map((h) => h.ticker), ['AAPL']);
});

test('parseSecNportHoldings never maps a futures line to a company', () => {
  const row = (name, pct) => `<invstOrSec><name>${name}</name><title>${name}</title>` +
    `<pctVal>${pct}</pctVal><assetCat>EC</assetCat></invstOrSec>`;
  const names = Array.from({ length: 80 }, (_, i) => `Company${i} Holdings`);
  const map = new Map(names.map((n, i) => [n.toLowerCase(), `T${i}`]));
  map.set('nasdaq', 'NDAQ');
  const xml = names.map((n) => row(n, 1)).join('') + row('CME NASDAQ 100 Index Future', 0.1);
  const { holdings, unmapped } = parseSecNportHoldings(xml, map);
  assert.ok(!holdings.some((h) => h.ticker === 'NDAQ'));
  assert.equal(unmapped.length, 0);
});

test('parseFmpHoldings maps the stable etf/holdings shape', () => {
  const holdings = parseFmpHoldings({
    holdings: [
      { symbol: 'NVDA', name: 'NVIDIA Corp', weight: 9.6, sector: 'Technology' },
      { symbol: 'AAPL', name: 'Apple Inc', weight: 8.1 },
    ],
  });
  assert.equal(holdings.length, 2);
  assert.equal(holdings[0].ticker, 'NVDA');
  assert.equal(holdings[0].sector, 'Technology');
});

test('applyMonthlySnapshot updates the current month on a same-month re-run', () => {
  const monthly = {
    months: ['2026-05'],
    allocations: { AAPL: { '2026-05': 8.0 } },
  };
  const out = applyMonthlySnapshot(monthly, [{ ticker: 'AAPL', weight: 8.4 }], '2026-05', 24);
  assert.deepEqual(out.months, ['2026-05']);
  assert.equal(out.allocations.AAPL['2026-05'], 8.4);
});

test('parseSecNportHoldings reports unmapped SEC names', () => {
  const nameMap = buildNameTickerMap(
    Array.from({ length: 80 }, (_, i) => ({
      ticker: 'T' + i,
      name: 'Company ' + i,
    }))
  );
  let block = '';
  for (let i = 0; i < 80; i++) {
    block += `<invstOrSec><name>Company ${i}</name><pctVal>1.1</pctVal><assetCat>EC</assetCat></invstOrSec>`;
  }
  block += '<invstOrSec><name>Unknown Corp XYZ</name><pctVal>1.2</pctVal><assetCat>EC</assetCat></invstOrSec>';
  const { unmapped, holdings } = parseSecNportHoldings(block, nameMap);
  assert.equal(unmapped.length, 1);
  assert.equal(holdings.length, 80);
});

test('buildRefreshStatus records quote success rate and attempts', () => {
  const status = buildRefreshStatus({
    runAt: '2026-05-22T12:00:00.000Z',
    holdingsSource: 'fmp',
    quoteSource: 'yahoo',
    holdingsCount: 100,
    pricedCount: 95,
    attempts: [{ source: 'fmp', ok: true, count: 100 }],
    fallback: false,
  });
  assert.equal(status.quoteSuccessRate, 0.95);
  assert.equal(status.holdingsSource, 'fmp');
  assert.equal(status.attempts.length, 1);
});

test('lookupTickerByName resolves partial and token-overlap names', () => {
  const map = buildNameTickerMap([
    { ticker: 'MSFT', name: 'Microsoft Corp.' },
    { ticker: 'AAPL', name: 'Apple Inc.' },
  ]);
  assert.equal(lookupTickerByName('Microsoft Corporation', map), 'MSFT');
  assert.equal(lookupTickerByName('Apple Inc', map), 'AAPL');
  assert.equal(lookupTickerByName('Totally Unknown Co', map), null);
});

test('validateHoldingsDocument accepts a well-formed snapshot', () => {
  const doc = {
    schemaVersion: 1,
    fund: 'QQQ',
    asOf: '2026-05-22T00:00:00.000Z',
    source: 'sec-nport',
    holdings: makeHoldings(80),
  };
  assert.equal(validateHoldingsDocument(doc).fund, 'QQQ');
});

test('validateHoldingsDocument rejects wrong schemaVersion', () => {
  assert.throws(
    () => validateHoldingsDocument({ schemaVersion: 2, fund: 'QQQ', asOf: 'x', source: 'seed', holdings: makeHoldings(10) }),
    /schemaVersion/
  );
});

test('validateMonthlyDocument accepts months and allocations', () => {
  const doc = {
    schemaVersion: 1,
    fund: 'QQQ',
    months: ['2026-05'],
    allocations: { AAPL: { '2026-05': 8.1 } },
  };
  assert.equal(validateMonthlyDocument(doc).months.length, 1);
});

test('validateRefreshStatus requires pipeline summary fields', () => {
  const doc = {
    schemaVersion: 1,
    runAt: '2026-05-22T00:00:00.000Z',
    holdingsSource: 'sec-nport',
    quoteSource: 'yahoo',
    quoteSuccessRate: 0.98,
  };
  assert.equal(validateRefreshStatus(doc).quoteSource, 'yahoo');
  assert.throws(() => validateRefreshStatus({ schemaVersion: 1 }), /missing run summary/);
});

test('a generic security title falls through to the issuer name', () => {
  const map = buildNameTickerMap([{ ticker: 'ZZZ', name: 'Common Stock' }, { ticker: 'AAPL', name: 'Apple Inc' }]);
  assert.equal(lookupTickerByName('Common Stock', map), null);
  assert.equal(lookupTickerByName('Unrelated Holdings', map), null);
  assert.equal(lookupTickerByName('Apple Inc', map), 'AAPL');
});

test('parseSecNportHoldings ignores a class-only title in favour of the issuer', () => {
  const names = Array.from({ length: 100 }, (_, i) => ({ ticker: `T${i}`, name: `Firm${i}x Inc` }));
  const map = buildNameTickerMap([
    { ticker: 'GOOGL', name: 'Alphabet Inc Class A' }, { ticker: 'GOOG', name: 'Alphabet Inc Class C' }, ...names,
  ]);
  const row = (name, title) =>
    `<invstOrSec><name>${name}</name><title>${title}</title><pctVal>1</pctVal><assetCat>EC</assetCat></invstOrSec>`;
  const xml = names.map((n) => row(n.name, 'Class A Common Stock')).join('') +
    row('Alphabet Inc', 'Alphabet Inc Class C');
  const { holdings } = parseSecNportHoldings(xml, map);
  assert.equal(holdings.length, 101);
  assert.equal(holdings[0].ticker, 'T0');
  assert.equal(holdings.at(-1).ticker, 'GOOG');
});
