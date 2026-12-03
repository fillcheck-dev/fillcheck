import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { candleAt, executionCost, summarize, confidence, auditWallet } from '../src/audit.js';
import { extractSwap } from '../src/solana.js';

const tx = JSON.parse(readFileSync(new URL('./fixtures/swap-tx-v1.json', import.meta.url))).result;

test('extract a 2-leg swap from a real v1 mainnet transaction', () => {
  // 31rAZa… paid 3.1 USDC and received 123,185.577427 of token 527PdU… in this tx (Bonk only routed through)
  const sw = extractSwap(tx, '31rAZaBKTCfT2jJig3ajQBBvaChJivGGWp7VRZ8u6g7f');
  assert.equal(sw.sold.mint, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
  assert.equal(sw.sold.amount, 3.1);
  assert.equal(sw.bought.mint.slice(0, 6), '527PdU');
  assert.equal(sw.bought.amount, 123185.577427);
  assert.equal(sw.feeSol, 0); // not the fee payer
  assert.equal(sw.blockTime, 1796278767);
});

test('non-participant wallet gives no swap; failed tx gives no swap', () => {
  assert.equal(extractSwap(tx, '11111111111111111111111111111111'), null);
  assert.equal(extractSwap({ ...tx, meta: { ...tx.meta, err: { x: 1 } } }, '31rAZaBKTCfT2jJig3ajQBBvaChJivGGWp7VRZ8u6g7f'), null);
});

test('candle lookup: exact minute, stale fallback, too old', () => {
  const cs = [{ t: 1200, o: 1, h: 2, l: 1, c: 1.5 }, { t: 600, o: 1, h: 1, l: 1, c: 1.2 }];
  assert.equal(candleAt(cs, 1230).exact, true);
  const stale = candleAt(cs, 700 + 60 * 5);
  assert.equal(stale.exact, false);
  assert.equal(stale.c, 1.2);
  assert.equal(candleAt(cs, 600 + 31 * 60 + 600), null);
});

test('execution cost math and band', () => {
  const sw = { sold: { amount: 10 }, bought: { amount: 990 } };
  const sc = { h: 101, l: 99, exact: true }; // mid 100 -> $1000 given
  const bc = { h: 1.0, l: 1.0, exact: true }; // $990 received
  const c = executionCost(sw, sc, bc);
  assert.equal(c.costUsd, 10);
  assert.equal(c.costBps, 100);
  assert.deepEqual(c.bandUsd, [0, 20]);
  assert.equal(confidence(sc, bc, c).level, 'high');
  assert.equal(confidence({ ...sc, exact: false }, bc, c).level, 'low');
  assert.equal(confidence({ h: 110, l: 90, exact: true }, bc, c).level, 'low');
});

test('summary only counts high-confidence fills', () => {
  const rows = [
    { signature: 'a', feeUsd: 0.01, confidence: { level: 'high' }, cost: { valueSoldUsd: 1000, costUsd: 10, costBps: 100, bandUsd: [0, 20] } },
    { signature: 'b', feeUsd: 0.01, confidence: { level: 'low' }, cost: { valueSoldUsd: 1000, costUsd: -500, costBps: -5000, bandUsd: [-600, -400] } },
    { signature: 'c', feeUsd: 0, cost: null },
  ];
  const s = summarize(rows);
  assert.equal(s.swapsPriced, 1);
  assert.equal(s.swapsLowConfidence, 1);
  assert.equal(s.swapsUnpriced, 1);
  assert.equal(s.hiddenCostUsd, 10);
  assert.equal(s.hiddenCostBps, 100);
  assert.equal(s.worstSwap.signature, 'a');
});

test('auditWallet end to end with stubbed RPC and CoinGecko', async () => {
  const W = '31rAZaBKTCfT2jJig3ajQBBvaChJivGGWp7VRZ8u6g7f';
  const rpc = { signatures: async () => [{ signature: 'sig1', err: null }], transaction: async () => tx };
  const t = Math.floor(1796278767 / 60) * 60;
  const cg = {
    mode: 'stub', attribution: 'Data by CoinGecko API',
    tokenPools: async (m) => [{ address: 'P_' + m.slice(0, 4), name: 'pool', suspicious: false }],
    tokenInfo: async (m) => ({ symbol: m.startsWith('EPj') ? 'USDC' : 'TKN' }),
    poolOhlcvMinute: async (pool) => pool === 'P_EPjF'
      ? [{ t, o: 1, h: 1, l: 1, c: 1 }]
      : [{ t, o: 0.0000245, h: 0.0000246, l: 0.0000244, c: 0.0000245 }],
  };
  const r = await auditWallet({ cg, rpc, wallet: W, maxSwaps: 1 });
  assert.equal(r.swaps.length, 1);
  const s = r.swaps[0];
  assert.equal(s.sold.symbol, 'USDC');
  // 3.1 USDC given, 123185.577427 * 0.0000245 = $3.018 received -> cost ≈ $0.082 (≈ 264 bps)
  assert.ok(Math.abs(s.cost.costUsd - (3.1 - 123185.577427 * 0.0000245)) < 1e-9);
  assert.equal(r.summary.swapsPriced, 1);
});
