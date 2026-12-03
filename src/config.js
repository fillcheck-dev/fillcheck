// Default risk thresholds. Override with a JSON file (CLI --config) or query params.
export const DEFAULT_CONFIG = {
  quoteVsMarket: { warnPct: 1.0, blockPct: 3.0 },     // quote worse than CoinGecko fair value by this much
  minOutVsMarket: { warnPct: 2.0, blockPct: 5.0 },     // worst case allowed by slippage setting
  priceConsensus: { warnPct: 1.5, blockPct: 5.0 },     // disagreement between CoinGecko price sources
  sizeVsDeepestPool: { warnPct: 2.0, blockPct: 10.0 }, // trade USD / deepest pool reserve USD
  minDeepestPoolUsd: { warn: 100_000, block: 10_000 },
  minVolume24hUsd: { warn: 50_000, block: 5_000 },
  minPoolAgeHours: { warn: 72, block: 6 },
  top10HoldersPct: { warn: 50, block: 80 },
  minGtScore: { warn: 40, block: 15 },
  blockOnFreezeAuthority: true,
  warnOnMintAuthority: true,
  blockOnHoneypot: true,
  // Regulated stablecoins keep mint/freeze authority by design; report it, don't block on it.
  expectedAuthorities: {
    EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC (Circle)',
    Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT (Tether)',
    '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'PYUSD (Paxos)',
  },
};

export function mergeConfig(base, override = {}) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(override || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') out[k] = { ...out[k], ...v };
    else out[k] = v;
  }
  return out;
}
