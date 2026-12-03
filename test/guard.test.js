import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, priceConsensus, median } from '../src/guard.js';
import { parsePools, parseTokenInfo } from '../src/coingecko.js';
import { readFileSync } from 'node:fs';

const fx = (f) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
const NOW = Date.parse('2026-12-03T06:30:00Z');
const safeToken = { address: 'X', symbol: 'TKN', gtScore: 80, mintAuthority: 'no', freezeAuthority: 'no', isHoneypot: 'no', top10Pct: 30 };
const pool = { name: 'TKN / SOL', dex: 'orca', reserveUsd: 5_000_000, volume24hUsd: 2_000_000, createdAt: '2025-01-01T00:00:00Z', suspicious: false };
const base = {
  now: NOW, inAmount: 10, inPrice: priceConsensus({ a: 100 }), outPrice: priceConsensus({ a: 2 }),
  inToken: { symbol: 'SOL' }, outToken: safeToken, outPools: [pool],
};

test('median and consensus spread', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  const c = priceConsensus({ onchain: 100, aggregated: 101, mainPool: 98 });
  assert.equal(c.priceUsd, 100);
  assert.ok(Math.abs(c.spreadPct - 2) < 1e-9);
  assert.equal(priceConsensus({ a: NaN }).priceUsd, null);
});

test('fair quote passes', () => {
  // 10 SOL * $100 = $1000 -> fair 500 TKN at $2
  const r = evaluate({ ...base, outAmount: 499, minOutAmount: 497 });
  assert.equal(r.verdict, 'PASS');
  assert.equal(r.metrics.fairOut, 500);
  assert.equal(r.metrics.quoteGapPct, -0.2);
  assert.equal(r.metrics.quoteGapUsd, -2);
});

test('quote 4% under fair value is blocked', () => {
  const r = evaluate({ ...base, outAmount: 480, minOutAmount: 478 });
  assert.equal(r.verdict, 'BLOCK');
  assert.equal(r.rules.find((x) => x.id === 'quote_vs_market').level, 'BLOCK');
});

test('loose slippage alone gives WARN', () => {
  const r = evaluate({ ...base, outAmount: 499, minOutAmount: 488 }); // -2.4%
  assert.equal(r.verdict, 'WARN');
});

test('trade too large for the pool is blocked', () => {
  const r = evaluate({ ...base, inAmount: 6000, outAmount: 299_000, minOutAmount: 298_000 }); // $600k vs $5M pool = 12%
  assert.equal(r.rules.find((x) => x.id === 'size_vs_pool').level, 'BLOCK');
});

test('freeze authority blocks, except for expected issuers like USDC', () => {
  const frozen = { ...safeToken, freezeAuthority: 'yes' };
  assert.equal(evaluate({ ...base, outToken: frozen, outAmount: 499, minOutAmount: 497 }).verdict, 'BLOCK');
  const usdc = { ...frozen, address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', mintAuthority: 'yes' };
  assert.equal(evaluate({ ...base, outToken: usdc, outAmount: 499, minOutAmount: 497 }).verdict, 'PASS');
});

test('new pool and low trust score', () => {
  const young = { ...pool, createdAt: '2026-12-03T04:30:00Z' }; // 2h old
  const r = evaluate({ ...base, outPools: [young], outToken: { ...safeToken, gtScore: 10 }, outAmount: 499, minOutAmount: 497 });
  assert.equal(r.rules.find((x) => x.id === 'pool_age').level, 'BLOCK');
  assert.equal(r.rules.find((x) => x.id === 'gt_score').level, 'BLOCK');
});

test('custom config overrides thresholds', () => {
  const r = evaluate({ ...base, outAmount: 499, minOutAmount: 497 }, { quoteVsMarket: { warnPct: 0.1 } });
  assert.equal(r.rules.find((x) => x.id === 'quote_vs_market').level, 'WARN');
});

test('every rule names its data source', () => {
  const r = evaluate({ ...base, outAmount: 499, minOutAmount: 497 });
  for (const rule of r.rules) assert.ok(rule.source && rule.threshold, rule.id);
});

test('parse CoinGecko token info fixture (BONK)', () => {
  const i = parseTokenInfo(fx('token-info-bonk.json'));
  assert.equal(i.symbol, 'Bonk');
  assert.equal(i.decimals, 5);
  assert.equal(i.coingeckoId, 'bonk');
  assert.equal(i.freezeAuthority, 'no');
  assert.ok(i.top10Pct > 0 && i.top10Pct < 100);
});

test('parse pools: price taken from the right side, fake reserves pushed down', () => {
  const pools = parsePools(fx('token-pools-bonk.json'), 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263');
  assert.ok(pools.length >= 1);
  assert.ok(pools[0].tokenPriceUsd > 0 && pools[0].tokenPriceUsd < 0.001); // BONK price, not SOL price
  const fake = parsePools({ data: [
    { attributes: { address: 'A', reserve_in_usd: '9000000000', volume_usd: { h24: '100000' } }, relationships: { base_token: { data: { id: 'solana_T' } } } },
    { attributes: { address: 'B', reserve_in_usd: '18000000', volume_usd: { h24: '80000000' } }, relationships: { base_token: { data: { id: 'solana_T' } } } },
  ] }, 'T');
  assert.equal(fake[0].address, 'B');
  assert.equal(fake[1].suspicious, true);
});

test('quote far above fair value is a warning, not a bargain', () => {
  const r = evaluate({ ...base, outAmount: 600, minOutAmount: 597 }); // +20%
  assert.equal(r.rules.find((x) => x.id === 'quote_vs_market').level, 'WARN');
});
