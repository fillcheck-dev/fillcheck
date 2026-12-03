#!/usr/bin/env node
// Fillcheck CLI: pre-trade guard and post-trade execution audit for Solana swaps, powered by CoinGecko API.
import { createServer } from 'node:http';
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { createCoinGecko } from '../src/coingecko.js';
import { checkSwap, fmt } from '../src/guard.js';
import { auditWallet } from '../src/audit.js';
import { createRpc } from '../src/solana.js';
import { handleApi } from '../src/api.js';
import { isSolanaAddress } from '../src/tokens.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
const env = process.env;

const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    if (v !== undefined) flags[k] = v;
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags[k] = argv[++i];
    else flags[k] = true;
  } else pos.push(a);
}
const tty = process.stdout.isTTY && !flags['no-color'];
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = c(1), dim = c(2), red = c(31), green = c(32), yellow = c(33), cyan = c(36);
const lvl = (l) => (l === 'PASS' ? green(l) : l === 'WARN' ? yellow(l) : red(l));

function usage() {
  console.log(`${bold('fillcheck')} - is this Solana swap fair, and what did my past swaps really cost?

  fillcheck check <IN> <OUT> <AMOUNT> [--slippage-bps 50] [--config rules.json] [--json]
      Pre-trade guard. Gets the Jupiter quote and judges it against CoinGecko prices,
      liquidity and token security. Verdict PASS / WARN / BLOCK. Appends to decisions.jsonl.
      IN/OUT: SOL, USDC, USDT, BONK, JUP, WIF, JTO, PYTH, RAY or any mint address.

  fillcheck audit <WALLET> [--max 6] [--json]
      Execution audit. Reads the wallet's recent swaps from Solana mainnet and prices every fill
      against the CoinGecko 1-minute candle of that moment: hidden cost in USD and bps.

  fillcheck new-token             Print the most active brand-new Solana token (CoinGecko new_pools)
  fillcheck serve [--port 8787]   Web UI + JSON API on http://localhost:8787
  fillcheck doctor                Show which CoinGecko API mode is active (never prints the key)

  Env: COINGECKO_API_KEY (optional; without it the keyless public CoinGecko/GeckoTerminal API is used),
       COINGECKO_API_TIER=pro|demo, SOLANA_RPC_URL, JUP_API_KEY`);
}

async function main() {
  const cmd = pos[0];
  if (!cmd || cmd === 'help' || flags.help) return usage();
  if (cmd === 'doctor') {
    const cg = createCoinGecko(env);
    console.log(`CoinGecko mode: ${bold(cg.mode)}${env.COINGECKO_API_KEY ? ' (key is set, hidden)' : ' (no key: keyless public endpoints, low rate limit)'}`);
    console.log(`Solana RPC: ${env.SOLANA_RPC_URL ? 'custom (hidden)' : 'public mainnet-beta'}`);
    const r = await handleApi(new Request('http://x/api/health'), env);
    console.log(await r.text());
    return;
  }
  if (cmd === 'check') {
    const [, input, output, amount] = pos;
    if (!input || !output || !amount) return usage();
    const cg = createCoinGecko(env);
    const config = flags.config ? JSON.parse(readFileSync(flags.config, 'utf8')) : undefined;
    const r = await checkSwap({ cg, env, input, output, amount, slippageBps: Number(flags['slippage-bps'] || 50), config });
    r.apiCalls = cg.calls;
    appendFileSync(join(root, 'decisions.jsonl'), JSON.stringify({ at: r.at, pair: r.pair, amount: r.input.amount, verdict: r.verdict, reasons: r.reasons, metrics: r.metrics, dataMode: r.dataMode }) + '\n');
    if (flags.json) return console.log(JSON.stringify(r, null, 2));
    console.log(`\n${bold('Pre-trade check')}  ${r.input.amount} ${r.pair}   ${dim(`(${r.at})`)}`);
    console.log(`Route (Jupiter): ${r.quote.route.join(' → ')}   slippage ${r.quote.slippageBps} bps`);
    console.log(`Fair value (CoinGecko): ${fmt(r.metrics.fairOut)} ${r.output.symbol}   quoted: ${fmt(r.quote.outAmount)}   min out: ${fmt(r.quote.minOutAmount)}`);
    const gap = r.metrics.quoteGapPct;
    console.log(`Quote vs market: ${gap < 0 ? red(gap + '%') : green('+' + gap + '%')} (${r.metrics.quoteGapUsd < 0 ? '-' : '+'}$${fmt(Math.abs(r.metrics.quoteGapUsd))} on a $${fmt(r.metrics.tradeUsd)} trade)\n`);
    for (const rule of r.rules) {
      console.log(`  ${lvl(rule.level).padEnd(tty ? 14 : 5)} ${rule.label.padEnd(36)} ${String(rule.value ?? 'n/a').padStart(14)}  ${dim(rule.threshold)}${rule.note ? dim('  · ' + rule.note) : ''}`);
    }
    console.log(`\n${bold('Verdict:')} ${lvl(r.verdict)}${r.reasons.length ? '\n  ' + r.reasons.join('\n  ') : ''}`);
    console.log(dim(`\n${r.attribution} · mode: ${r.dataMode} · ${r.apiCalls.length} CoinGecko calls · logged to decisions.jsonl · not financial advice`));
    return;
  }
  if (cmd === 'audit') {
    const wallet = pos[1];
    if (!isSolanaAddress(wallet)) return usage();
    const cg = createCoinGecko(env);
    const max = Number(flags.max || 6);
    const r = await auditWallet({ cg, rpc: createRpc(env), wallet, before: flags.before, limit: max * 3, maxSwaps: max, onProgress: (m) => !flags.json && process.stderr.write(dim(`  … ${m}\n`)) });
    r.apiCalls = cg.calls;
    if (flags.json) return console.log(JSON.stringify(r, null, 2));
    console.log(`\n${bold('Execution audit')}  ${wallet}`);
    for (const s of r.swaps) {
      const lowc = s.confidence?.level === 'low' ? yellow(`  [low confidence: ${s.confidence.reasons.join('; ')}]`) : '';
      const bps = (x) => `${x.toFixed(1)} bps`;
      const cost = s.cost ? `${s.cost.costBps >= 0 ? red(bps(s.cost.costBps)) : green(bps(s.cost.costBps))}  $${s.cost.costUsd.toFixed(2)}  ${dim(`band ${s.cost.bandBps[0].toFixed(0)}..${s.cost.bandBps[1].toFixed(0)} bps`)}` : yellow('unpriced');
      console.log(`  ${dim(s.time.slice(0, 19).replace('T', ' '))}Z  sold ${fmt(s.sold.amount)} ${s.sold.symbol} → ${fmt(s.bought.amount)} ${s.bought.symbol}   ${cost}  ${dim(s.signature.slice(0, 12) + '…')}${lowc}`);
    }
    const m = r.summary;
    console.log(`\n${bold('Total')} (high-confidence fills only): ${m.swapsPriced}/${m.swapsFound} swaps, ${m.swapsLowConfidence} low-confidence and ${m.swapsUnpriced} unpriced shown but excluded · volume $${fmt(m.volumeUsd)} · hidden cost ${bold('$' + fmt(m.hiddenCostUsd))} (${fmt(m.hiddenCostBps)} bps, band $${fmt(m.hiddenCostBandUsd[0])}..$${fmt(m.hiddenCostBandUsd[1])}) · network fees $${fmt(m.networkFeesUsd)}`);
    if (m.worstSwap) console.log(`Worst fill: ${m.worstSwap.signature} (${m.worstSwap.costBps} bps)`);
    console.log(dim(`\nPositive cost = value lost vs the CoinGecko 1-minute candle mid ((high+low)/2) of the pricing pool; the band uses candle high/low.\n${r.attribution} · mode: ${r.dataMode} · ${r.apiCalls.length} CoinGecko calls`));
    return;
  }
  if (cmd === 'new-token') {
    const cg = createCoinGecko(env);
    const pools = (await cg.newPools()).filter((p) => p.volume24hUsd > 2000 && p.reserveUsd > 1000).sort((a, b) => b.volume24hUsd - a.volume24hUsd);
    if (!pools.length) throw new Error('no active new pool right now');
    if (flags.json) return console.log(JSON.stringify(pools.slice(0, 5), null, 2));
    console.log(pools[0].baseToken);
    process.stderr.write(dim(`${pools[0].name}: created ${pools[0].createdAt}, reserve $${fmt(pools[0].reserveUsd)}, 24h volume $${fmt(pools[0].volume24hUsd)} (CoinGecko /onchain/networks/solana/new_pools)\n`));
    return;
  }
  if (cmd === 'serve') {
    const port = Number(flags.port || env.PORT || 8787);
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
    createServer(async (req, res) => {
      const url = new URL(req.url, `http://localhost:${port}`);
      if (url.pathname.startsWith('/api/')) {
        const r = await handleApi(new Request(url), env);
        res.writeHead(r.status, Object.fromEntries(r.headers));
        return res.end(await r.text());
      }
      const file = join(root, 'web', url.pathname === '/' ? 'index.html' : url.pathname.replace(/\.\./g, ''));
      if (!existsSync(file)) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
      res.end(readFileSync(file));
    }).listen(port, () => console.log(`Fillcheck UI on http://localhost:${port}  (CoinGecko mode: ${createCoinGecko(env).mode})`));
    return;
  }
  usage();
}

main().catch((e) => { console.error(red(`Error: ${e.message}`)); process.exit(1); });
