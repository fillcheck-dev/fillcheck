import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCoinGecko, resolveMode } from '../src/coingecko.js';

function fakeFetch(log) {
  return async (url, init) => {
    log.push({ url, headers: init.headers });
    return new Response(JSON.stringify({ data: { attributes: { token_prices: { A111111111111111111111111111111111: '2.5' } } } }), { status: 200 });
  };
}

test('mode selection', () => {
  assert.equal(resolveMode({}), 'public');
  assert.equal(resolveMode({ COINGECKO_API_KEY: 'k' }), 'pro');
  assert.equal(resolveMode({ COINGECKO_API_KEY: 'k', COINGECKO_API_TIER: 'demo' }), 'demo');
});

test('pro mode uses pro-api host and header; key never appears in URL or call log', async () => {
  const log = [];
  const secret = 'CG-SECRET-123';
  const cg = createCoinGecko({ COINGECKO_API_KEY: secret }, { fetch: fakeFetch(log), minIntervalMs: 0 });
  const p = await cg.tokenPrices(['A111111111111111111111111111111111']);
  assert.equal(p.A111111111111111111111111111111111.priceUsd, 2.5);
  assert.ok(log[0].url.startsWith('https://pro-api.coingecko.com/api/v3/onchain/simple/networks/solana/token_price/'));
  assert.equal(log[0].headers['x-cg-pro-api-key'], secret);
  assert.ok(!log[0].url.includes(secret));
  assert.ok(!JSON.stringify(cg.calls).includes(secret));
  assert.equal(cg.calls[0].endpoint, '/onchain/simple/networks/solana/token_price/{addresses}');
});

test('public mode uses GeckoTerminal for onchain and keyless CoinGecko for /simple/price, no auth header', async () => {
  const log = [];
  const cg = createCoinGecko({}, { fetch: fakeFetch(log), minIntervalMs: 0 });
  await cg.tokenPrices(['A111111111111111111111111111111111']);
  await cg.coinPrices(['solana']).catch(() => {});
  assert.ok(log[0].url.startsWith('https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/'));
  assert.ok(log[1].url.startsWith('https://api.coingecko.com/api/v3/simple/price?'));
  for (const l of log) assert.equal(Object.keys(l.headers).some((h) => h.startsWith('x-cg')), false);
});

test('responses are cached', async () => {
  const log = [];
  const cg = createCoinGecko({}, { fetch: fakeFetch(log), minIntervalMs: 0 });
  await cg.tokenPrices(['A111111111111111111111111111111111']);
  await cg.tokenPrices(['A111111111111111111111111111111111']);
  assert.equal(log.length, 1);
});
