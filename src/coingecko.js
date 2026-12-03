// CoinGecko API client for Fillcheck.
// Modes:
//   pro    -> COINGECKO_API_KEY set (Analyst/Lite/Pro key): https://pro-api.coingecko.com/api/v3 (+ /onchain)
//   demo   -> COINGECKO_API_KEY set and COINGECKO_API_TIER=demo: https://api.coingecko.com/api/v3 (+ /onchain)
//   public -> no key: keyless https://api.coingecko.com/api/v3 for /simple/price and the public
//             GeckoTerminal API (CoinGecko's onchain DEX data, same paths) for onchain endpoints.
// The key is only ever sent as a request header. It is never logged or returned.

const BASES = {
  pro: { coins: 'https://pro-api.coingecko.com/api/v3', onchain: 'https://pro-api.coingecko.com/api/v3/onchain', header: 'x-cg-pro-api-key', minIntervalMs: 130 },
  demo: { coins: 'https://api.coingecko.com/api/v3', onchain: 'https://api.coingecko.com/api/v3/onchain', header: 'x-cg-demo-api-key', minIntervalMs: 2100 },
  public: { coins: 'https://api.coingecko.com/api/v3', onchain: 'https://api.geckoterminal.com/api/v2', header: null, minIntervalMs: 2100 },
};

export const NETWORK = 'solana';

export function resolveMode(env = {}) {
  const key = (env.COINGECKO_API_KEY || '').trim();
  if (!key) return 'public';
  return (env.COINGECKO_API_TIER || 'pro').toLowerCase() === 'demo' ? 'demo' : 'pro';
}

export function createCoinGecko(env = {}, opts = {}) {
  const mode = resolveMode(env);
  const cfg = BASES[mode];
  const key = (env.COINGECKO_API_KEY || '').trim();
  const fetchImpl = opts.fetch || globalThis.fetch;
  const minIntervalMs = opts.minIntervalMs ?? cfg.minIntervalMs;
  const cache = new Map();
  const calls = [];
  let last = 0;
  let queue = Promise.resolve();

  async function throttle() {
    const p = queue.then(async () => {
      const wait = last + minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
    });
    queue = p.catch(() => {});
    return p;
  }

  async function get(kind, path, params = {}, ttlMs = 30_000) {
    const base = kind === 'coins' ? cfg.coins : cfg.onchain;
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
    const url = `${base}${path}${qs ? `?${qs}` : ''}`;
    const hit = cache.get(url);
    if (hit && hit.exp > Date.now()) return hit.data;
    const headers = { accept: 'application/json' };
    if (key && cfg.header) headers[cfg.header] = key;
    for (let attempt = 0; attempt < 4; attempt++) {
      await throttle();
      const t0 = Date.now();
      const res = await fetchImpl(url, { headers });
      calls.push({ endpoint: `${kind === 'coins' ? '' : '/onchain'}${path.replace(/\/[1-9A-HJ-NP-Za-km-z]{32,44}(?=\/|$)/g, '/{address}').replace(/token_price\/[^/?]+/, 'token_price/{addresses}')}`, status: res.status, ms: Date.now() - t0 });
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1) * (mode === 'pro' ? 1 : 3)));
        continue;
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const err = new Error(`CoinGecko ${res.status} on ${kind === 'coins' ? '' : '/onchain'}${path}: ${body.slice(0, 160)}`);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      cache.set(url, { data, exp: Date.now() + ttlMs });
      return data;
    }
    throw new Error(`CoinGecko rate limited on ${path} after retries`);
  }

  const num = (x) => (x === null || x === undefined || x === '' ? null : Number(x));

  return {
    mode,
    calls,
    attribution: mode === 'public'
      ? 'Price data provided by CoinGecko · On-chain data provided by GeckoTerminal (Powered by CoinGecko API)'
      : 'Powered by CoinGecko API (coingecko.com/en/api)',

    /** Onchain USD price, 24h volume and total reserve for up to 30 Solana token addresses. */
    async tokenPrices(addresses) {
      const d = await get('onchain', `/simple/networks/${NETWORK}/token_price/${addresses.join(',')}`, {
        include_24hr_vol: true, include_total_reserve_in_usd: true,
      }, 15_000);
      const a = d?.data?.attributes || {};
      const out = {};
      for (const addr of addresses) {
        out[addr] = {
          priceUsd: num(a.token_prices?.[addr] ?? a.token_prices?.[addr.toLowerCase()]),
          volume24hUsd: num(a.h24_volume_usd?.[addr]),
          reserveUsd: num(a.total_reserve_in_usd?.[addr]),
        };
      }
      return out;
    },

    /** Aggregated CoinGecko market price (CEX + DEX) for coin ids. */
    async coinPrices(ids) {
      const clean = ids.filter(Boolean);
      if (!clean.length) return {};
      const d = await get('coins', '/simple/price', { ids: clean.join(','), vs_currencies: 'usd', include_last_updated_at: true }, 15_000);
      const out = {};
      for (const id of clean) if (d[id]) out[id] = { priceUsd: num(d[id].usd), updatedAt: d[id].last_updated_at };
      return out;
    },

    /** Token metadata and security facts. */
    async tokenInfo(address) {
      const d = await get('onchain', `/networks/${NETWORK}/tokens/${address}/info`, {}, 300_000);
      return parseTokenInfo(d);
    },

    /** Top pools for a token (liquidity, volume, age, spot price). */
    async tokenPools(address) {
      const d = await get('onchain', `/networks/${NETWORK}/tokens/${address}/pools`, { page: 1 }, 60_000);
      return parsePools(d, address);
    },

    /** Newest Solana pools (used by the demo to find a fresh, risky token to test the guard on). */
    async newPools() {
      const d = await get('onchain', `/networks/${NETWORK}/new_pools`, { page: 1 }, 30_000);
      return (d?.data || []).map((p) => ({
        address: p.attributes.address, name: p.attributes.name,
        baseToken: (p.relationships?.base_token?.data?.id || '').replace(/^solana_/, ''),
        reserveUsd: Number(p.attributes.reserve_in_usd || 0), volume24hUsd: Number(p.attributes.volume_usd?.h24 || 0),
        createdAt: p.attributes.pool_created_at,
      }));
    },

    /** Minute OHLCV of a pool, priced in USD for `token` (address). Candles newest first. */
    async poolOhlcvMinute(pool, token, beforeTs, limit = 1000) {
      const d = await get('onchain', `/networks/${NETWORK}/pools/${pool}/ohlcv/minute`, {
        aggregate: 1, before_timestamp: beforeTs, limit, currency: 'usd', token,
      }, 600_000);
      return (d?.data?.attributes?.ohlcv_list || []).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
    },
  };
}

export function parseTokenInfo(d) {
  const a = d?.data?.attributes || {};
  const n = (x) => (x === null || x === undefined || x === '' ? null : Number(x));
  return {
    address: a.address,
    symbol: a.symbol,
    name: a.name,
    decimals: a.decimals,
    coingeckoId: a.coingecko_coin_id || null,
    gtScore: n(a.gt_score),
    gtVerified: !!a.gt_verified,
    mintAuthority: a.mint_authority ?? 'unknown',
    freezeAuthority: a.freeze_authority ?? 'unknown',
    isHoneypot: a.is_honeypot ?? 'unknown',
    holders: n(a.holders?.count),
    top10Pct: n(a.holders?.distribution_percentage?.top_10),
    devHoldingPct: n(a.developer_holding_percentage),
  };
}

export function parsePools(d, tokenAddress) {
  const pools = (d?.data || []).map((p) => {
    const a = p.attributes || {};
    const baseId = p.relationships?.base_token?.data?.id || '';
    const isBase = baseId.endsWith(`_${tokenAddress}`);
    return {
      address: a.address,
      name: a.name,
      dex: p.relationships?.dex?.data?.id || null,
      reserveUsd: Number(a.reserve_in_usd || 0),
      volume24hUsd: Number(a.volume_usd?.h24 || 0),
      createdAt: a.pool_created_at || null,
      tokenPriceUsd: Number(isBase ? a.base_token_price_usd : a.quote_token_price_usd) || null,
      priceChange1hPct: Number(a.price_change_percentage?.h1 ?? NaN),
    };
  });
  // reserve_in_usd can be inflated by pools paired with illiquid or fake tokens (billions of "reserve",
  // almost no volume). Flag those and rank the rest by real 24h volume.
  for (const p of pools) p.suspicious = isSuspiciousPool(p);
  pools.sort((x, y) => (x.suspicious - y.suspicious) || ((x.reserveUsd <= 0) - (y.reserveUsd <= 0)) || (y.volume24hUsd - x.volume24hUsd));
  return pools;
}

export const SUSPICIOUS_RESERVE_TO_VOLUME = 1000;
export function isSuspiciousPool(p) {
  return p.reserveUsd > 10_000_000 && p.reserveUsd > SUSPICIOUS_RESERVE_TO_VOLUME * Math.max(p.volume24hUsd, 1);
}
