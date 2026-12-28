// Pure data-pipeline helpers for the QQQQ tracker — no network, no I/O — so
// they can be unit-tested. Used by scripts/fetch-holdings.js.

// Bumped when the on-disk shape of any data/*.json file changes. Each written
// document is stamped with it so a future reader can detect a mismatch.
export const SCHEMA_VERSION = 1;

// A QQQ snapshot is the ~100 Nasdaq-100 constituents; reject anything wildly off.
export const MIN_HOLDINGS = 80;
export const MAX_HOLDINGS = 130;

/**
 * True for the cash, collateral and index-futures lines a fund file carries
 * next to its stocks. They are how the fund is run, not index constituents.
 */
export function isFundOperation(ticker, name = '') {
  // NQ + quarter letter + year digit is a Nasdaq-100 futures contract; monthly
  // history keeps tickers only, so these must be recognisable without a name.
  return /^(CASH|USD|EUR$|FUTPLGCSH|NQ[HMUZ]\d$|.*RECEIVABLE|.*PAYABLE|.*DEPOSIT)/i.test(ticker)
    || /\bindex futures?\b|^cash\b|\bcash collateral\b/i.test(name);
}

/** RFC-4180-ish CSV parser: handles quotes, embedded commas/newlines, "" escapes. */
export function parseCsv(text) {
  const rows = [];
  let row = [], cur = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; }
        else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

/** Walk a DNG / FMP-style payload for the first array of holding-like rows. */
function findHoldingsRows(data, depth = 0) {
  if (depth > 6 || data == null) return null;
  const looksLike = (row) => row && typeof row === 'object' && !Array.isArray(row)
    && (row.ticker || row.symbol || row.holdingTicker || row.asset)
    && (
      row.percentageOfTotalNetAssets != null
      || row.weight != null
      || row.weightPercentage != null
      || row.percentage != null
      || row.percentOfPortfolio != null
    );
  if (Array.isArray(data)) {
    if (data.length && looksLike(data[0])) return data;
    for (const item of data) {
      const found = findHoldingsRows(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof data === 'object') {
    for (const key of ['holdings', 'fundHoldings', 'holding', 'data', 'items', 'rows']) {
      if (key in data) {
        const found = findHoldingsRows(data[key], depth + 1);
        if (found) return found;
      }
    }
    for (const v of Object.values(data)) {
      const found = findHoldingsRows(v, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Parse Invesco's current DNG holdings JSON (the product-page API that replaced
 * the retired CSV download). Accepts an array or a wrapped { holdings: [...] }.
 */
export function parseInvescoDngJson(data) {
  const rows = findHoldingsRows(data);
  if (!rows) throw new Error('Invesco DNG response has no holdings rows');
  const holdings = [];
  for (const r of rows) {
    const ticker = String(r.ticker || r.symbol || r.holdingTicker || '').trim().toUpperCase();
    const name = String(r.issuerName || r.name || r.securityName || ticker).trim();
    const weight = Number(
      r.percentageOfTotalNetAssets ?? r.weightPercentage ?? r.weight ?? r.percentage
    );
    if (!ticker || !Number.isFinite(weight) || weight <= 0) continue;
    if (isFundOperation(ticker, name)) continue;
    holdings.push({
      ticker,
      name,
      sector: String(r.sector || r.sectorName || '').trim() || 'Unclassified',
      weight: +weight.toFixed(3),
      price: null,
      changePct: null,
    });
  }
  if (!holdings.length) throw new Error('Invesco DNG JSON had no holdings rows');
  return holdings;
}

/** Scan the first rows of a CSV for a plausible holdings header line. */
function findCsvHeaderRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const header = rows[i].map((h) => h.trim().toLowerCase());
    const hasTicker = header.some((h) =>
      h.includes('ticker') || h.includes('symbol')
    );
    const hasWeight = header.some((h) =>
      h.includes('weight') || h.includes('percent') || h.includes('net assets')
    );
    if (hasTicker && hasWeight) return i;
  }
  return 0;
}

/** Parse an Invesco QQQ holdings CSV into holding records. */
export function parseInvescoCsv(text) {
  if (String(text).trimStart().startsWith('<')) {
    throw new Error('Invesco response is HTML, not CSV');
  }
  const rows = parseCsv(text).filter((r) => r.some((c) => c && c.trim()));
  if (rows.length < 2) throw new Error('Invesco CSV has no data rows');

  const headerIdx = findCsvHeaderRow(rows);
  const header = rows[headerIdx].map((h) => h.trim().toLowerCase());
  const col = (...keys) => {
    for (const k of keys) {
      const idx = header.findIndex((h) => h.includes(k));
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const iTicker = col('holding ticker', 'ticker', 'symbol');
  const iName = col('name', 'company');
  const iWeight = col('weight', 'percentageoffund', 'percent', '% of net assets', 'net assets');
  const iSector = col('sector');
  if (iTicker < 0 || iWeight < 0) throw new Error('Invesco CSV columns not recognised');

  const holdings = [];
  for (const r of rows.slice(headerIdx + 1)) {
    const ticker = (r[iTicker] || '').trim().toUpperCase();
    const name = (iName >= 0 ? r[iName] : '').trim() || ticker;
    const weight = parseFloat((r[iWeight] || '').replace(/[%,\s]/g, ''));
    if (!ticker || !Number.isFinite(weight) || weight <= 0) continue;
    if (isFundOperation(ticker, name)) continue;
    holdings.push({
      ticker,
      name,
      sector: (iSector >= 0 ? r[iSector] : '').trim() || 'Unclassified',
      weight: +weight.toFixed(3),
      price: null,
      changePct: null,
    });
  }
  return holdings;
}

/** Parse a Financial Modeling Prep etf-holder response into holding records. */
export function parseFmpHoldings(arr) {
  const rows = Array.isArray(arr) ? arr : arr?.holdings;
  if (!Array.isArray(rows)) throw new Error('FMP response is not an array');
  const holdings = [];
  for (const r of rows) {
    const ticker = String(r.asset || r.symbol || r.ticker || '').trim().toUpperCase();
    const weight = Number(
      r.weightPercentage ?? r.weight ?? r.percentage ?? r.percentOfPortfolio
    );
    const name = String(r.name || r.assetName || ticker).trim();
    if (!ticker || !Number.isFinite(weight) || weight <= 0) continue;
    if (isFundOperation(ticker, name)) continue;
    holdings.push({
      ticker,
      name,
      sector: String(r.sector || r.sectorName || '').trim() || 'Unclassified',
      weight: +weight.toFixed(3),
      price: null,
      changePct: null,
    });
  }
  return holdings;
}

/** Strip HTML tags and decode the handful of entities a table cell can carry. */
function cellText(html) {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/**
 * Parse the Slickcharts Nasdaq-100 page into holding records.
 * Key-free live source used when Invesco/FMP are unreachable.
 */
export function parseSlickchartsHtml(html) {
  if (typeof html !== 'string') throw new Error('Slickcharts response is not text');
  const table = html.match(/<table[\s\S]*?<\/table>/i)?.[0];
  if (!table) throw new Error('Slickcharts: no table found');
  const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) => m[0]);
  if (rows.length < 2) throw new Error('Slickcharts: table has no rows');

  const cells = (row, tag) => {
    const open = '<' + tag;
    const close = '</' + tag + '>';
    const out = [];
    let i = 0;
    while (true) {
      const start = row.indexOf(open, i);
      if (start < 0) break;
      const gt = row.indexOf('>', start);
      if (gt < 0) break;
      const end = row.indexOf(close, gt + 1);
      if (end < 0) break;
      out.push(cellText(row.slice(gt + 1, end)));
      i = end + close.length;
    }
    return out;
  };

  const header = cells(rows[0], 'th').map((h) => h.toLowerCase());
  const col = (...keys) => {
    for (const k of keys) {
      const idx = header.findIndex((h) => h.includes(k));
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const iCompany = col('company', 'name');
  const iSymbol = col('symbol', 'ticker');
  const iWeight = col('weight', 'portfolio', 'percent');
  if (iSymbol < 0 || iWeight < 0) throw new Error('Slickcharts: columns not recognised');

  const holdings = [];
  for (const row of rows.slice(1)) {
    const td = cells(row, 'td');
    if (!td.length) continue;
    const ticker = (td[iSymbol] || '').trim().toUpperCase();
    const weight = parseFloat((td[iWeight] || '').replace(/[%,\s]/g, ''));
    if (!ticker || !Number.isFinite(weight) || weight <= 0) continue;
    holdings.push({
      ticker,
      name: (iCompany >= 0 ? td[iCompany] : '').trim() || ticker,
      sector: 'Unclassified',
      weight: +weight.toFixed(3),
      price: null,
      changePct: null,
    });
  }
  if (!holdings.length) throw new Error('Slickcharts HTML had no holdings rows');
  return holdings;
}

/** Normalize a company name for cross-source ticker matching. */
export function normalizeCompanyName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[.,']/g, '')
    .replace(/\b(inc|corp|corporation|ltd|plc|co|company|adr|sa|se|ag|the|ordinary shares|common stock|common shares|capital stock)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Build a normalized company-name → ticker map from a prior snapshot and overrides. */
export function buildNameTickerMap(holdings, overrides = {}) {
  const map = new Map();
  const add = (name, ticker) => {
    const key = name && normalizeCompanyName(name);
    if (key && ticker) map.set(key, String(ticker).toUpperCase());
  };
  for (const h of holdings || []) add(h?.name, h?.ticker);
  for (const [name, ticker] of Object.entries(overrides || {})) add(name, ticker);
  return map;
}

/** Resolve a company name to a ticker using a prior name map. */
export function lookupTickerByName(name, nameToTicker) {
  if (!name) return null;
  const norm = normalizeCompanyName(name);
  // "Common Stock" normalizes to nothing, and '' would match every company.
  if (!norm) return null;
  if (nameToTicker.has(norm)) return nameToTicker.get(norm);

  for (const [key, ticker] of nameToTicker) {
    if (norm.includes(key) || key.includes(norm)) return ticker;
  }

  const words = norm.split(' ').filter((w) => w.length > 2);
  let best = null;
  let bestScore = 0;
  for (const [key, ticker] of nameToTicker) {
    const keyWords = key.split(' ').filter(Boolean);
    const score = words.filter((w) =>
      keyWords.some((kw) => kw.startsWith(w) || w.startsWith(kw))
    ).length;
    if (score > bestScore) {
      bestScore = score;
      best = ticker;
    }
  }
  return bestScore >= 2 ? best : null;
}

/**
 * Extract ticker + name pairs from Nasdaq's public list-type quote API
 * (`/api/quote/list-type/nasdaq100`). Used only to resolve SEC names to
 * tickers — never as a weight source (those market caps are not QQQ weights).
 */
export function parseNasdaqConstituents(data) {
  const rows = data?.data?.data?.rows;
  if (!Array.isArray(rows)) throw new Error('Nasdaq list-type response has no rows');
  const out = [];
  for (const r of rows) {
    const ticker = String(r.symbol || r.ticker || '').trim().toUpperCase();
    const name = String(r.companyName || r.name || '').trim();
    if (!ticker) continue;
    out.push({ ticker, name: name || ticker });
  }
  if (!out.length) throw new Error('Nasdaq list-type response had no constituents');
  return out;
}

/**
 * Parse an SEC N-PORT primary_doc.xml into holdings. Tickers are resolved via
 * `nameToTicker` (last snapshot + overrides + Nasdaq names). Returns
 * `{ holdings, unmapped }` — unmapped names are omitted, not invented.
 */
export function parseSecNportHoldings(xml, nameToTicker = new Map()) {
  const holdings = [];
  const unmapped = [];
  const seen = new Set();
  for (const m of String(xml).matchAll(/<invstOrSec>([\s\S]*?)<\/invstOrSec>/g)) {
    const block = m[1];
    const name = block.match(/<name>([^<]+)/)?.[1]?.trim();
    const title = block.match(/<title>([^<]+)/)?.[1]?.trim();
    const pct = parseFloat(block.match(/<pctVal>([^<]+)/)?.[1]);
    const assetCat = block.match(/<assetCat>([^<]+)/)?.[1];
    const label = name || title;
    if ((!name && !title) || !Number.isFinite(pct) || pct <= 0) continue;
    // Checked before the name lookup, whose loose matching could give a futures
    // line some company's ticker.
    if (isFundOperation('', name) || isFundOperation('', title)) continue;
    if (assetCat === 'STIV' || assetCat === 'DBT' || assetCat === 'RA') continue;
    // The title tells share classes apart, but only when it names the company:
    // a bare "Class A Common Stock" would loosely match someone else's class.
    const issuer = normalizeCompanyName(name || '').split(' ')[0];
    const titleNamesIssuer = !issuer || normalizeCompanyName(title || '').startsWith(issuer);
    const ticker =
      (titleNamesIssuer && lookupTickerByName(title, nameToTicker)) ||
      lookupTickerByName(name, nameToTicker);
    if (!ticker) {
      unmapped.push({ name: label, weight: +pct.toFixed(3) });
      continue;
    }
    if (seen.has(ticker)) continue;
    seen.add(ticker);
    holdings.push({
      ticker,
      name: label || ticker,
      sector: 'Unclassified',
      weight: +pct.toFixed(3),
      price: null,
      changePct: null,
    });
  }
  if (holdings.length < MIN_HOLDINGS) {
    throw new Error(`SEC N-PORT: mapped only ${holdings.length} holdings`);
  }
  return { holdings, unmapped };
}

/** Structured summary written to data/refresh-status.json after each run. */
export function buildRefreshStatus({
  runAt,
  holdingsSource,
  quoteSource,
  holdingsCount,
  pricedCount,
  totalWeight,
  unmappedCount = 0,
  unmappedSample = [],
  attempts = [],
  fallback = false,
}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    runAt,
    holdingsSource,
    quoteSource,
    holdingsCount,
    pricedCount,
    totalWeight: Number.isFinite(totalWeight) ? +totalWeight.toFixed(2) : null,
    unmappedCount,
    unmappedSample: unmappedSample.slice(0, 8),
    quoteSuccessRate: holdingsCount
      ? +((pricedCount / holdingsCount).toFixed(4))
      : 0,
    fallback,
    attempts,
  };
}

/**
 * Throw if a holdings array looks malformed, so a bad source can't silently
 * corrupt the committed data. Returns the holdings unchanged when valid.
 */
export function validateHoldings(holdings, label = 'source') {
  const n = Array.isArray(holdings) ? holdings.length : 0;
  if (n < MIN_HOLDINGS) {
    throw new Error(`${label}: ${n} holdings (expected at least ${MIN_HOLDINGS})`);
  }
  if (n > MAX_HOLDINGS) {
    throw new Error(`${label}: ${n} holdings (expected at most ${MAX_HOLDINGS})`);
  }
  const seen = new Set();
  for (const h of holdings) {
    if (!h || !h.ticker || typeof h.ticker !== 'string') {
      throw new Error(`${label}: holding with missing ticker`);
    }
    if (!Number.isFinite(h.weight) || h.weight <= 0) {
      throw new Error(`${label}: ${h.ticker} has invalid weight ${h.weight}`);
    }
    if (seen.has(h.ticker)) throw new Error(`${label}: duplicate ticker ${h.ticker}`);
    seen.add(h.ticker);
  }
  const total = holdings.reduce((s, h) => s + h.weight, 0);
  if (!(total > 90 && total < 110)) {
    throw new Error(`${label}: weights sum to ${total.toFixed(1)}% (expected ~100%)`);
  }
  return holdings;
}

/** Validate a holdings.json document before it is committed. */
export function validateHoldingsDocument(doc, label = 'holdings.json') {
  if (!doc || typeof doc !== 'object') {
    throw new Error(`${label}: document is missing`);
  }
  if (doc.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`${label}: schemaVersion ${doc.schemaVersion} != ${SCHEMA_VERSION}`);
  }
  if (doc.fund !== 'QQQ' || !doc.asOf || !doc.source) {
    throw new Error(`${label}: missing fund/asOf/source`);
  }
  validateHoldings(doc.holdings, label);
  return doc;
}

/** Validate a monthly-allocations.json document before it is committed. */
export function validateMonthlyDocument(doc, label = 'monthly-allocations.json') {
  if (!doc || typeof doc !== 'object') {
    throw new Error(`${label}: document is missing`);
  }
  if (doc.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`${label}: schemaVersion ${doc.schemaVersion} != ${SCHEMA_VERSION}`);
  }
  if (!Array.isArray(doc.months) || !doc.allocations) {
    throw new Error(`${label}: missing months or allocations`);
  }
  return doc;
}

/** Validate refresh-status.json before it is committed. */
export function validateRefreshStatus(doc, label = 'refresh-status.json') {
  if (!doc || typeof doc !== 'object') {
    throw new Error(`${label}: document is missing`);
  }
  if (doc.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`${label}: schemaVersion ${doc.schemaVersion} != ${SCHEMA_VERSION}`);
  }
  if (!doc.runAt || !doc.holdingsSource || !doc.quoteSource) {
    throw new Error(`${label}: missing run summary fields`);
  }
  if (!Number.isFinite(doc.quoteSuccessRate)) {
    throw new Error(`${label}: quoteSuccessRate is invalid`);
  }
  return doc;
}

/** Constituents added to / removed from the index between two snapshots. */
export function diffConstituents(prevHoldings, nextHoldings) {
  const prev = new Set((prevHoldings || []).map((h) => h.ticker));
  const next = new Set((nextHoldings || []).map((h) => h.ticker));
  return {
    added: (nextHoldings || [])
      .filter((h) => !prev.has(h.ticker))
      .map((h) => ({ ticker: h.ticker, name: h.name })),
    removed: (prevHoldings || [])
      .filter((h) => !next.has(h.ticker))
      .map((h) => ({ ticker: h.ticker, name: h.name })),
  };
}

export function monthKey(d) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function applyMonthlySnapshot(monthly, holdings, mk, maxMonths = 24) {
  const months = Array.isArray(monthly?.months) ? [...monthly.months] : [];
  if (!months.includes(mk)) months.push(mk);
  months.sort();
  const kept = months.slice(-maxMonths);
  const keep = new Set(kept);

  const allocations = {};
  for (const [ticker, rec] of Object.entries(monthly?.allocations || {})) {
    allocations[ticker] = {};
    for (const [m, w] of Object.entries(rec)) {
      if (keep.has(m)) allocations[ticker][m] = w;
    }
  }
  // The month reflects its latest snapshot, so a holding that left mid-month
  // must not keep a weight there (the month would sum to more than 100%).
  for (const rec of Object.values(allocations)) delete rec[mk];
  for (const h of holdings) {
    allocations[h.ticker] = allocations[h.ticker] || {};
    allocations[h.ticker][mk] = h.weight;
  }
  return { fund: monthly?.fund || 'QQQ', months: kept, allocations };
}

// The project launched on a sample dataset. Holdings became live on 2026-08-26
// and QQQ prices on 2026-05-22; anything earlier was invented, not observed.
export const FIRST_LIVE_MONTH = '2026-08';
export const FIRST_LIVE_PRICE_DATE = '2026-05-22';

// Market holidays recorded as trading days before quotes carried a trade time.
const HOLIDAYS_RECORDED = new Set([
  '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
]);

/**
 * Drop sample values from the monthly history. Sample tickers that were never
 * really held stop at FIRST_LIVE_MONTH, the month the live source took over.
 */
export function dropSampleMonths(monthly) {
  if (!monthly) return monthly;
  const months = (monthly.months || []).filter((m) => m >= FIRST_LIVE_MONTH);
  const pastFirstMonth = months.some((m) => m > FIRST_LIVE_MONTH);
  const allocations = {};
  for (const [ticker, rec] of Object.entries(monthly.allocations || {})) {
    if (isFundOperation(ticker)) continue;
    const live = Object.entries(rec).filter(([m]) => m >= FIRST_LIVE_MONTH);
    if (!live.length) continue;
    if (pastFirstMonth && live.every(([m]) => m === FIRST_LIVE_MONTH)) continue;
    allocations[ticker] = Object.fromEntries(live);
  }
  return { ...monthly, months, allocations };
}

/** Drop sample prices and holidays from the fund price history. */
export function dropSamplePrices(history) {
  return (Array.isArray(history) ? history : [])
    .filter((e) => e.date >= FIRST_LIVE_PRICE_DATE && !HOLIDAYS_RECORDED.has(e.date));
}

/** Drop cash and futures lines from the change log, and events left empty. */
export function cleanChangeEvents(events) {
  const stocks = (list) => (list || []).filter((x) => !isFundOperation(x.ticker, x.name));
  return (Array.isArray(events) ? events : [])
    .map((ev) => ({ ...ev, added: stocks(ev.added), removed: stocks(ev.removed) }))
    .filter((ev) => ev.added.length || ev.removed.length);
}

export function isFallbackSource(source) {
  return source !== 'invesco' && source !== 'fmp'
    && source !== 'slickcharts' && source !== 'sec-nport';
}

export function applyPriceSnapshot(history, dateKey, close, maxDays = 180) {
  const byDate = new Map();
  for (const e of Array.isArray(history) ? history : []) {
    if (e && typeof e.date === 'string' && Number.isFinite(e.close)) {
      byDate.set(e.date, e.close);
    }
  }
  if (typeof dateKey === 'string' && Number.isFinite(close)) {
    byDate.set(dateKey, close);
  }
  return [...byDate.entries()]
    .map(([date, c]) => ({ date, close: c }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .slice(-maxDays);
}
