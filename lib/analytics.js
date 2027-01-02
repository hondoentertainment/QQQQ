// Pure analytics helpers for the dashboard and refresh pipeline.

/** Approximate contribution of a holding's day move to the fund (weight × day%). */
export function holdingContributionBps(h) {
  if (!h || !Number.isFinite(h.weight) || !Number.isFinite(h.changePct)) return null;
  return +(h.weight * h.changePct / 100).toFixed(3);
}

/** Weighted average day move across priced holdings. */
export function weightedDayMove(holdings) {
  const priced = (holdings || []).filter((h) => Number.isFinite(h.changePct));
  if (!priced.length) return null;
  const wSum = priced.reduce((s, h) => s + h.weight, 0);
  if (!wSum) return null;
  return priced.reduce((s, h) => s + h.changePct * h.weight, 0) / wSum;
}

/** Human-readable provenance for weights and quotes. */
export function sourceProvenance(holdingsSource, quoteSource) {
  const weights = {
    invesco: 'Invesco',
    slickcharts: 'Slickcharts',
    fmp: 'Financial Modeling Prep',
    'sec-nport': 'SEC N-PORT filing (lagged)',
    'invesco-cached': 'Cached Invesco snapshot',
    'fmp-cached': 'Cached FMP snapshot',
    'slickcharts-cached': 'Cached Slickcharts snapshot',
    'sec-nport-cached': 'Cached SEC N-PORT snapshot',
    seed: 'Sample seed data',
  }[holdingsSource] || holdingsSource || 'Unknown';
  const prices = {
    fmp: 'Financial Modeling Prep',
    yahoo: 'Yahoo Finance (delayed ~15 min)',
  }[quoteSource] || quoteSource || 'Unknown';
  return { weights, prices };
}

/** Warnings when snapshot quality looks degraded. */
export function dataQualityWarnings(holdingsDoc, refreshStatus) {
  const warnings = [];
  const count = holdingsDoc?.count ?? holdingsDoc?.holdings?.length ?? 0;
  const total = holdingsDoc?.totalWeight ?? 0;
  if (count > 0 && count < 98) {
    warnings.push(`${count} holdings mapped (expected ~100)`);
  }
  if (total > 0 && (total < 95 || total > 105)) {
    warnings.push(`weights sum to ${total}%`);
  }
  if (refreshStatus?.unmappedCount > 0) {
    warnings.push(`${refreshStatus.unmappedCount} SEC names unmapped`);
  }
  if (refreshStatus?.quoteSuccessRate != null && refreshStatus.quoteSuccessRate < 0.9) {
    warnings.push(`only ${Math.round(refreshStatus.quoteSuccessRate * 100)}% quotes priced`);
  }
  return warnings;
}

/** Note when top-10 concentration is at a series high. */
export function concentrationAlert(series) {
  if (!Array.isArray(series) || series.length < 3) return null;
  const vals = series.map((p) => p.top10).filter(Number.isFinite);
  if (vals.length < 3) return null;
  const last = vals[vals.length - 1];
  const max = Math.max(...vals.slice(0, -1));
  if (last >= max - 0.05) {
    return `Top-10 concentration (${last.toFixed(1)}%) is at a ${series.length}-month high`;
  }
  return null;
}

/** Parse an amount as people type it ("$10,000", "12.5"); null unless positive. */
export function parseAmount(text) {
  const clean = String(text ?? '').replace(/[$,\s]/g, '');
  if (!/^\d*\.?\d+$|^\d+\.$/.test(clean)) return null;
  const n = Number(clean);
  return n > 0 && n <= 1e12 ? n : null;
}

/**
 * Dollar value of a saved amount. Shares follow the price, so a saved holding
 * stays current; null when there is no price to value them with.
 */
export function amountInDollars(entry, price) {
  if (!entry) return null;
  if (entry.unit !== 'shares') return entry.amount;
  return Number.isFinite(price) && price > 0 ? entry.amount * price : null;
}

/**
 * How far the fund has moved since the committed snapshot, as a multiplier,
 * from its holdings' prices then (`snapshotPrice`) and now (`price`).
 */
export function fundChangeSinceSnapshot(holdings) {
  let weight = 0;
  let moved = 0;
  for (const h of holdings) {
    if (!(h.price > 0) || !(h.snapshotPrice > 0)) continue;
    weight += h.weight;
    moved += h.weight * (h.price / h.snapshotPrice);
  }
  return weight > 0 ? moved / weight : 1;
}

/**
 * Look through a QQQ position to the companies inside it and add shares held
 * directly. `positions` maps ticker -> dollars. Share classes of one company
 * (GOOG, GOOGL) carry the same name in the fund's list and are combined.
 */
export function portfolioExposure(holdings, fundDollars, positions) {
  const companies = new Map();
  const sectors = {};
  const direct = new Map(Object.entries(positions));
  const inFund = new Map();
  const noDayChange = [];
  let invested = 0;
  let priced = 0;
  let dayMove = 0;

  const add = (key, ticker, sector, viaFund, held, inIndex) => {
    const c = companies.get(key) ||
      { name: key, tickers: [], viaFund: 0, direct: 0, inFund: inIndex };
    c.tickers.push(ticker);
    c.viaFund += viaFund;
    c.direct += held;
    companies.set(key, c);
    sectors[sector] = (sectors[sector] || 0) + viaFund + held;
    invested += viaFund + held;
  };

  for (const h of holdings) {
    inFund.set(h.ticker, h);
    const viaFund = fundDollars * h.weight / 100;
    const held = direct.get(h.ticker) || 0;
    if (!viaFund && !held) continue;
    add(h.name, h.ticker, h.sector, viaFund, held, true);
    if (Number.isFinite(h.changePct)) {
      // The amounts are today's values, so step back to the previous close.
      dayMove += (viaFund + held) * (1 - 1 / (1 + h.changePct / 100));
      priced += viaFund + held;
    } else if (held) noDayChange.push(h.ticker);
  }
  for (const [ticker, held] of direct) {
    if (inFund.has(ticker)) continue;
    add(ticker, ticker, 'Outside QQQ', 0, held, false);
    noDayChange.push(ticker);
  }

  const total = fundDollars + [...direct.values()].reduce((s, v) => s + v, 0);
  // The fund's weights stop just short of 100%: it also holds a little cash.
  const rest = total - invested;
  if (rest > total * 1e-6) sectors['Cash and other'] = rest;
  const pct = (v) => (total > 0 ? (v / total) * 100 : 0);
  return {
    total,
    dayMove: priced > 0 ? dayMove : null,
    noDayChange,
    // Dollars of directly held stock that QQQ also holds.
    overlap: fundDollars > 0
      ? [...companies.values()].filter((c) => c.inFund).reduce((s, c) => s + c.direct, 0)
      : 0,
    companies: [...companies.values()]
      .map((c) => ({ ...c, total: c.viaFund + c.direct, pct: pct(c.viaFund + c.direct) }))
      .sort((a, b) => b.total - a.total),
    sectors: Object.entries(sectors)
      .map(([name, value]) => ({ name, value, pct: pct(value) }))
      .sort((a, b) => b.value - a.value),
  };
}
