// Pre-trade guard: is this Jupiter quote fair against CoinGecko data, and how risky is the token and the route?
import { DEFAULT_CONFIG, mergeConfig } from './config.js';
import { resolveMint } from './tokens.js';
import { jupiterQuote } from './jupiter.js';

export const LEVEL = { PASS: 0, WARN: 1, BLOCK: 2 };
const NAMES = ['PASS', 'WARN', 'BLOCK'];

export function median(xs) {
  const v = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Fair USD price from several CoinGecko sources, plus how much they disagree (max distance from median, %). */
export function priceConsensus(sources) {
  const vals = Object.values(sources).filter((x) => Number.isFinite(x) && x > 0);
  const mid = median(vals);
  if (!mid) return { priceUsd: null, spreadPct: null, sources };
  const spreadPct = Math.max(...vals.map((x) => Math.abs(x / mid - 1) * 100));
  return { priceUsd: mid, spreadPct, sources };
}

// Higher-is-worse metric
function hi(value, { warnPct, blockPct }) {
  if (value === null || !Number.isFinite(value)) return LEVEL.WARN;
  return value >= blockPct ? LEVEL.BLOCK : value >= warnPct ? LEVEL.WARN : LEVEL.PASS;
}
// Lower-is-worse metric
function lo(value, { warn, block }) {
  if (value === null || !Number.isFinite(value)) return LEVEL.WARN;
  return value < block ? LEVEL.BLOCK : value < warn ? LEVEL.WARN : LEVEL.PASS;
}

/**
 * Pure rule engine. `facts` is everything we measured; returns metrics, per-rule results and a verdict.
 * Every rule records the value, the thresholds and the CoinGecko endpoint that produced the input.
 */
export function evaluate(facts, cfgOverride) {
  const cfg = mergeConfig(DEFAULT_CONFIG, cfgOverride);
  const { inAmount, outAmount, minOutAmount, inPrice, outPrice, outToken, inToken, outPools } = facts;
  const valueInUsd = inAmount * inPrice.priceUsd;
  const fairOut = valueInUsd / outPrice.priceUsd;
  const quoteGapPct = (outAmount / fairOut - 1) * 100;          // negative = you get less than fair
  const minOutGapPct = (minOutAmount / fairOut - 1) * 100;
  const credible = outPools.filter((p) => !p.suspicious);
  const ignored = outPools.length - credible.length;
  const deepest = credible[0] || null; // most traded credible pool
  const issuer = cfg.expectedAuthorities?.[outToken.address];
  const riskSide = outToken; // the token you end up holding
  const sizePct = deepest && deepest.reserveUsd > 0 ? (valueInUsd / deepest.reserveUsd) * 100 : null;
  const oldest = credible.map((p) => Date.parse(p.createdAt)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  const ageHours = oldest ? (facts.now - oldest) / 3_600_000 : null;
  const vol24 = credible.reduce((s, p) => s + (p.volume24hUsd || 0), 0);

  const rules = [];
  const add = (id, label, level, value, threshold, source, note) => rules.push({ id, label, level: NAMES[level], value, threshold, source, note });

  // A quote far ABOVE fair value is not a gift: it means the market reference (or the route) is unreliable.
  const tooGood = quoteGapPct > cfg.quoteVsMarket.blockPct ? LEVEL.WARN : LEVEL.PASS;
  add('quote_vs_market', 'Quote vs CoinGecko fair value', Math.max(hi(-quoteGapPct, cfg.quoteVsMarket), tooGood), round(quoteGapPct, 3), `warn < -${cfg.quoteVsMarket.warnPct}% or > +${cfg.quoteVsMarket.blockPct}%, block < -${cfg.quoteVsMarket.blockPct}%`,
    '/onchain/simple/networks/solana/token_price + /simple/price + /onchain/.../tokens/{address}/pools', `fair out = ${fmt(fairOut)} ${riskSide.symbol}, quoted ${fmt(outAmount)}${tooGood ? '; quote far above market: reference price unreliable' : ''}`);
  add('min_out_vs_market', 'Worst case after slippage', hi(-minOutGapPct, cfg.minOutVsMarket), round(minOutGapPct, 3), `warn < -${cfg.minOutVsMarket.warnPct}%, block < -${cfg.minOutVsMarket.blockPct}%`,
    'Jupiter otherAmountThreshold vs CoinGecko fair value', `min out ${fmt(minOutAmount)} ${riskSide.symbol}`);
  add('price_consensus_in', `${inToken.symbol} price sources agree`, hi(inPrice.spreadPct, cfg.priceConsensus), round(inPrice.spreadPct, 3), `warn ≥ ${cfg.priceConsensus.warnPct}%, block ≥ ${cfg.priceConsensus.blockPct}%`,
    '/onchain/simple/.../token_price, /simple/price, main pool price', sourcesNote(inPrice.sources));
  add('price_consensus_out', `${outToken.symbol} price sources agree`, hi(outPrice.spreadPct, cfg.priceConsensus), round(outPrice.spreadPct, 3), `warn ≥ ${cfg.priceConsensus.warnPct}%, block ≥ ${cfg.priceConsensus.blockPct}%`,
    '/onchain/simple/.../token_price, /simple/price, main pool price', sourcesNote(outPrice.sources));
  add('size_vs_pool', 'Trade size vs main pool', hi(sizePct, cfg.sizeVsDeepestPool), round(sizePct, 4), `warn ≥ ${cfg.sizeVsDeepestPool.warnPct}%, block ≥ ${cfg.sizeVsDeepestPool.blockPct}%`,
    '/onchain/networks/solana/tokens/{address}/pools', deepest ? `${deepest.name} on ${deepest.dex}, reserve $${fmt(deepest.reserveUsd)}${ignored ? `; ignored ${ignored} pools with implausible reserves` : ''}` : 'no credible pool found');
  add('deepest_pool', 'Main pool liquidity (USD)', lo(deepest?.reserveUsd ?? null, cfg.minDeepestPoolUsd), round(deepest?.reserveUsd ?? null, 0), `warn < $${fmt(cfg.minDeepestPoolUsd.warn)}, block < $${fmt(cfg.minDeepestPoolUsd.block)}`,
    '/onchain/networks/solana/tokens/{address}/pools', 'main pool = most traded pool with a plausible reserve');
  add('volume_24h', '24h volume, credible top pools (USD)', lo(vol24, cfg.minVolume24hUsd), round(vol24, 0), `warn < $${fmt(cfg.minVolume24hUsd.warn)}, block < $${fmt(cfg.minVolume24hUsd.block)}`,
    '/onchain/networks/solana/tokens/{address}/pools');
  add('pool_age', 'Oldest pool age (hours)', lo(ageHours, cfg.minPoolAgeHours), round(ageHours, 2), `warn < ${cfg.minPoolAgeHours.warn}h, block < ${cfg.minPoolAgeHours.block}h`,
    '/onchain/networks/solana/tokens/{address}/pools (pool_created_at)', 'top pools only; older pools may exist');
  add('freeze_authority', 'Freeze authority', issuer ? LEVEL.PASS : riskSide.freezeAuthority === 'yes' && cfg.blockOnFreezeAuthority ? LEVEL.BLOCK : riskSide.freezeAuthority === 'no' ? LEVEL.PASS : LEVEL.WARN,
    riskSide.freezeAuthority, 'block if yes', '/onchain/networks/solana/tokens/{address}/info', issuer ? `expected for ${issuer}` : 'issuer can freeze your token account');
  add('mint_authority', 'Mint authority', issuer ? LEVEL.PASS : riskSide.mintAuthority === 'yes' && cfg.warnOnMintAuthority ? LEVEL.WARN : riskSide.mintAuthority === 'no' ? LEVEL.PASS : LEVEL.WARN,
    riskSide.mintAuthority, 'warn if yes', '/onchain/networks/solana/tokens/{address}/info', issuer ? `expected for ${issuer}` : 'issuer can mint more supply');
  add('honeypot', 'Honeypot flag', riskSide.isHoneypot === 'yes' && cfg.blockOnHoneypot ? LEVEL.BLOCK : LEVEL.PASS,
    riskSide.isHoneypot, 'block if yes', '/onchain/networks/solana/tokens/{address}/info');
  add('top10_holders', 'Top-10 holders share (%)', riskSide.top10Pct === null ? LEVEL.PASS : hi(riskSide.top10Pct, { warnPct: cfg.top10HoldersPct.warn, blockPct: cfg.top10HoldersPct.block }), round(riskSide.top10Pct, 2),
    `warn ≥ ${cfg.top10HoldersPct.warn}%, block ≥ ${cfg.top10HoldersPct.block}%`, '/onchain/networks/solana/tokens/{address}/info', riskSide.top10Pct === null ? 'not reported' : undefined);
  add('gt_score', 'GeckoTerminal trust score', riskSide.gtScore === null ? LEVEL.WARN : lo(riskSide.gtScore, cfg.minGtScore), round(riskSide.gtScore, 1),
    `warn < ${cfg.minGtScore.warn}, block < ${cfg.minGtScore.block}`, '/onchain/networks/solana/tokens/{address}/info');

  const worst = Math.max(...rules.map((r) => LEVEL[r.level]));
  return {
    verdict: NAMES[worst],
    reasons: rules.filter((r) => r.level !== 'PASS').map((r) => `${r.level}: ${r.label} = ${r.value ?? 'n/a'} (${r.threshold})`),
    metrics: {
      tradeUsd: round(valueInUsd, 2),
      fairOut: round(fairOut, 9),
      quotedOut: outAmount,
      minOut: minOutAmount,
      quoteGapPct: round(quoteGapPct, 3),
      quoteGapUsd: round((outAmount - fairOut) * outPrice.priceUsd, 4),
      minOutGapPct: round(minOutGapPct, 3),
      sizeVsDeepestPoolPct: round(sizePct, 4),
    },
    rules,
  };
}

function sourcesNote(s) {
  return Object.entries(s || {}).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => `${k} $${fmt(v)}`).join(', ');
}
export function round(x, d) {
  if (x === null || x === undefined || !Number.isFinite(x)) return null;
  const f = 10 ** d;
  return Math.round(x * f) / f;
}
export function fmt(x) {
  if (x === null || x === undefined || !Number.isFinite(x)) return 'n/a';
  const a = Math.abs(x);
  if (a >= 1000) return x.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (a >= 1) return x.toLocaleString('en-US', { maximumFractionDigits: 4 });
  if (a === 0) return '0';
  return x.toPrecision(4);
}

/** Collect facts for one token from CoinGecko. */
async function tokenFacts(cg, mint) {
  const [info, pools] = await Promise.all([cg.tokenInfo(mint), cg.tokenPools(mint)]);
  return { info, pools };
}

/** Full pre-trade check: CoinGecko facts + Jupiter quote -> verdict. */
export async function checkSwap({ cg, env = {}, input, output, amount, slippageBps = 50, config, fetchImpl }) {
  const inputMint = resolveMint(input);
  const outputMint = resolveMint(output);
  if (inputMint === outputMint) throw new Error('input and output token are the same');
  const amt = Number(amount);
  if (!(amt > 0)) throw new Error('amount must be a positive number');

  const [inF, outF, simple] = await Promise.all([
    tokenFacts(cg, inputMint), tokenFacts(cg, outputMint), cg.tokenPrices([inputMint, outputMint]),
  ]);
  const agg = await cg.coinPrices([inF.info.coingeckoId, outF.info.coingeckoId]).catch(() => ({}));
  const consensusFor = (mint, f) => priceConsensus({
    onchain: simple[mint]?.priceUsd ?? NaN,
    aggregated: f.info.coingeckoId ? agg[f.info.coingeckoId]?.priceUsd ?? NaN : NaN,
    mainPool: f.pools.find((p) => !p.suspicious)?.tokenPriceUsd ?? NaN,
  });
  const inPrice = consensusFor(inputMint, inF);
  const outPrice = consensusFor(outputMint, outF);
  if (!inPrice.priceUsd || !outPrice.priceUsd) throw new Error('CoinGecko has no USD price for one of the tokens; refusing to judge the quote');

  const amountRaw = BigInt(Math.round(amt * 10 ** inF.info.decimals));
  const q = await jupiterQuote({ inputMint, outputMint, amountRaw, slippageBps }, env, fetchImpl);
  const outAmount = Number(q.outAmountRaw) / 10 ** outF.info.decimals;
  const minOutAmount = Number(q.minOutAmountRaw) / 10 ** outF.info.decimals;

  const result = evaluate({
    now: Date.now(), inAmount: amt, outAmount, minOutAmount, inPrice, outPrice,
    inToken: inF.info, outToken: outF.info, outPools: outF.pools,
  }, config);

  return {
    type: 'pre_trade_check',
    at: new Date().toISOString(),
    pair: `${inF.info.symbol} -> ${outF.info.symbol}`,
    input: { mint: inputMint, symbol: inF.info.symbol, amount: amt, priceUsd: inPrice.priceUsd },
    output: { mint: outputMint, symbol: outF.info.symbol, priceUsd: outPrice.priceUsd, gtScore: outF.info.gtScore },
    quote: { source: 'Jupiter', route: q.route, slippageBps: q.slippageBps, contextSlot: q.contextSlot, outAmount, minOutAmount, jupiterPriceImpact: q.jupiterPriceImpact },
    ...result,
    dataMode: cg.mode,
    attribution: cg.attribution,
  };
}
