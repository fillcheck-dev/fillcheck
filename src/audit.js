// Post-trade execution audit: for each swap in a wallet, compare the fill with the CoinGecko
// minute candle at that moment and add up the hidden cost.
import { WSOL } from './tokens.js';
import { round } from './guard.js';

/** Find the 1-minute candle covering unix time `ts` (candles: {t,o,h,l,c}). */
export function candleAt(candles, ts) {
  const minute = Math.floor(ts / 60) * 60;
  const exact = candles.find((c) => c.t === minute);
  if (exact) return { ...exact, exact: true };
  // no trade in that minute: use the latest earlier candle's close, flagged as stale
  const prev = candles.filter((c) => c.t < minute).sort((a, b) => b.t - a.t)[0];
  if (prev && minute - prev.t <= 30 * 60) return { t: prev.t, o: prev.c, h: prev.c, l: prev.c, c: prev.c, exact: false, staleSec: minute - prev.t };
  return null;
}

/** Mid price of a candle for valuation, with its range as the error band. */
export const mid = (c) => (c.h + c.l) / 2;

/**
 * Pure cost math. cost > 0 means the wallet received less value than it gave at market prices.
 * Band: best case values the sold leg at the candle low and the bought leg at the high; worst case the opposite.
 */
export function executionCost(swap, soldCandle, boughtCandle) {
  const vIn = swap.sold.amount * mid(soldCandle);
  const vOut = swap.bought.amount * mid(boughtCandle);
  const costUsd = vIn - vOut;
  const bestUsd = swap.sold.amount * soldCandle.l - swap.bought.amount * boughtCandle.h;
  const worstUsd = swap.sold.amount * soldCandle.h - swap.bought.amount * boughtCandle.l;
  return {
    valueSoldUsd: vIn,
    valueBoughtUsd: vOut,
    costUsd,
    costBps: vIn > 0 ? (costUsd / vIn) * 10_000 : null,
    bandUsd: [bestUsd, worstUsd],
    bandBps: vIn > 0 ? [(bestUsd / vIn) * 10_000, (worstUsd / vIn) * 10_000] : null,
  };
}

/** A fill is judged only when both legs have a candle in the exact minute and the candles are tight. */
export function confidence(sc, bc, cost, maxRangePct = 3, maxAbsBps = 1000) {
  const reasons = [];
  if (!sc.exact || !bc.exact) reasons.push('no trade in that minute for one leg (stale candle)');
  const range = (c) => (c.h - c.l) / ((c.h + c.l) / 2) * 100;
  if (range(sc) > maxRangePct || range(bc) > maxRangePct) reasons.push(`candle range > ${maxRangePct}%`);
  if (Math.abs(cost.costBps) > maxAbsBps) reasons.push(`|cost| > ${maxAbsBps} bps: pricing pool likely differs from the pool traded`);
  return { level: reasons.length ? 'low' : 'high', reasons };
}

export function summarize(rows) {
  const priced = rows.filter((r) => r.cost && r.confidence?.level === 'high');
  const sum = (f) => priced.reduce((s, r) => s + f(r), 0);
  const volume = sum((r) => r.cost.valueSoldUsd);
  const cost = sum((r) => r.cost.costUsd);
  const fees = rows.reduce((s, r) => s + (r.feeUsd || 0), 0);
  const worst = [...priced].sort((a, b) => b.cost.costBps - a.cost.costBps)[0] || null;
  return {
    swapsFound: rows.length,
    swapsPriced: priced.length,
    swapsLowConfidence: rows.filter((r) => r.cost && r.confidence?.level === 'low').length,
    swapsUnpriced: rows.filter((r) => !r.cost).length,
    volumeUsd: round(volume, 2),
    hiddenCostUsd: round(cost, 2),
    hiddenCostBps: volume > 0 ? round((cost / volume) * 10_000, 1) : null,
    hiddenCostBandUsd: [round(sum((r) => r.cost.bandUsd[0]), 2), round(sum((r) => r.cost.bandUsd[1]), 2)],
    networkFeesUsd: round(fees, 4),
    worstSwap: worst ? { signature: worst.signature, costBps: round(worst.cost.costBps, 1), costUsd: round(worst.cost.costUsd, 2) } : null,
  };
}

/** Orchestrate: RPC -> swaps -> CoinGecko pools + minute OHLCV -> cost per swap. */
export async function auditWallet({ cg, rpc, wallet, limit = 20, maxSwaps = 10, before, onProgress = () => {} }) {
  const sigs = (await rpc.signatures(wallet, limit, before)).filter((s) => !s.err);
  onProgress(`found ${sigs.length} recent successful transactions`);
  const swaps = [];
  for (const s of sigs) {
    if (swaps.length >= maxSwaps) break;
    const tx = await rpc.transaction(s.signature);
    const sw = extractSwapSafe(tx, wallet);
    if (sw) { swaps.push(sw); onProgress(`swap ${swaps.length}: ${s.signature.slice(0, 10)}…`); }
  }

  const poolCache = new Map();
  const tokenMeta = new Map();
  async function pricingPool(mint) {
    if (!poolCache.has(mint)) {
      const pools = await cg.tokenPools(mint).catch(() => []);
      poolCache.set(mint, pools.find((p) => !p.suspicious) || null);
    }
    return poolCache.get(mint);
  }
  async function symbol(mint) {
    if (!tokenMeta.has(mint)) tokenMeta.set(mint, await cg.tokenInfo(mint).then((i) => i.symbol).catch(() => mint.slice(0, 4) + '…'));
    return tokenMeta.get(mint);
  }
  const candleWindows = new Map(); // pool|mint -> [{ from, to, candles }]
  async function candle(mint, ts) {
    const pool = await pricingPool(mint);
    if (!pool) return null;
    const k = `${pool.address}|${mint}`;
    const wins = candleWindows.get(k) || [];
    let win = wins.find((w) => ts >= w.from && ts < w.to);
    if (!win) {
      // one request covers up to 1000 minutes before this swap; later swaps usually reuse it
      const before = Math.floor(ts / 60) * 60 + 60;
      const candles = await cg.poolOhlcvMinute(pool.address, mint, before, 1000).catch(() => []);
      if (!candles.length) return null;
      win = { from: Math.min(...candles.map((c) => c.t)) + 30 * 60, to: before, candles };
      if (win.from > ts) win.from = ts; // short history: still use what we have
      wins.push(win);
      candleWindows.set(k, wins);
    }
    const c = candleAt(win.candles, ts);
    return c ? { ...c, pool: pool.address, poolName: pool.name } : null;
  }

  const rows = [];
  for (const sw of swaps) {
    const [sc, bc, solC] = await Promise.all([
      candle(sw.sold.mint, sw.blockTime), candle(sw.bought.mint, sw.blockTime),
      sw.feeSol ? candle(WSOL, sw.blockTime) : null,
    ]);
    const row = {
      signature: sw.signature,
      time: new Date(sw.blockTime * 1000).toISOString(),
      sold: { ...sw.sold, symbol: await symbol(sw.sold.mint) },
      bought: { ...sw.bought, symbol: await symbol(sw.bought.mint) },
      fillPrice: sw.sold.amount / sw.bought.amount,
      feeSol: sw.feeSol,
      feeUsd: solC ? sw.feeSol * mid(solC) : null,
      pricing: sc && bc ? { soldPool: sc.poolName, boughtPool: bc.poolName, soldExactMinute: sc.exact, boughtExactMinute: bc.exact } : null,
      cost: sc && bc ? executionCost(sw, sc, bc) : null,
      candles: sc && bc ? { sold: pickC(sc), bought: pickC(bc) } : null,
      note: sc && bc ? undefined : 'no CoinGecko minute candle for one leg (unpriced, excluded from totals)',
    };
    if (row.cost) row.confidence = confidence(sc, bc, row.cost);
    rows.push(row);
    onProgress(`priced ${rows.length}/${swaps.length}`);
  }
  return { type: 'execution_audit', wallet, at: new Date().toISOString(), summary: summarize(rows), swaps: rows, dataMode: cg.mode, attribution: cg.attribution };
}

import { extractSwap } from './solana.js';
function extractSwapSafe(tx, wallet) {
  try { return extractSwap(tx, wallet); } catch { return null; }
}

const pickC = (c) => ({ minute: new Date(c.t * 1000).toISOString(), o: c.o, h: c.h, l: c.l, c: c.c, exactMinute: c.exact });
