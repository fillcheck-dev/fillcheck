# Fillcheck

**Is this Solana swap fair, and what did my past swaps really cost?**

Fillcheck is a pre-trade guard and post-trade execution auditor for Solana traders, built on CoinGecko API data.

- **Pre-trade guard.** Takes the route Jupiter would actually give you and judges it against CoinGecko market data before you sign: quote vs fair value, worst case after slippage, trade size vs real pool liquidity, and token risk (freeze/mint authority, honeypot flag, holder concentration, pool age, GeckoTerminal trust score). You get **PASS / WARN / BLOCK**, the reason for each rule, and the CoinGecko endpoint behind each number. Every decision is appended to `decisions.jsonl`.
- **Execution audit.** Reads a wallet's recent swaps straight from Solana mainnet, prices every fill against the CoinGecko **1-minute candle** of the block it landed in, and totals the hidden cost of slippage and bad routes in USD and basis points, with an error band from candle highs and lows.

Built for the Long Tail hackathon (CoinGecko API x Superteam), Trading & Financial Markets track. New project, all code written from 1 Dec 2026.

> Track lens: *are the numbers right, and is the risk handled?* Fillcheck is built around that question. It never trusts a single price, it tells you how sure it is, and it refuses to judge when the data is not good enough.

![Pre-trade guard, PASS](docs/screenshots/01-check-pass.png)

## Who it is for

A Solana trader or a small fund desk who swaps through Jupiter, Phantom or a Telegram bot and wants two answers:

1. *Before:* "Is this quote fair, and is this token or pool a trap?" (one command or one click, before signing)
2. *After:* "How much did slippage and routing cost me last week?" (wallet address in, number out)

## Quick start (no key needed)

Requires Node.js 22+. No dependencies to install.

```bash
git clone https://github.com/fillcheck-dev/fillcheck.git && cd fillcheck
cp .env.example .env          # optional: add COINGECKO_API_KEY
npm test                      # 22 offline tests on fixtures from real mainnet data
./demo.sh                     # full end-to-end demo in the terminal (~1.5 min on the keyless API)
npm start                     # web UI on http://localhost:8787
```

CLI:

```bash
node bin/fillcheck.mjs check SOL USDC 10                    # PASS on a blue chip
node bin/fillcheck.mjs check SOL USDC 10 --slippage-bps 300 # WARN: worst case too loose
node bin/fillcheck.mjs check SOL WIF 20000                  # BLOCK: order is 35% of the main pool
node bin/fillcheck.mjs check SOL $(node bin/fillcheck.mjs new-token) 1   # BLOCK: token minted minutes ago
node bin/fillcheck.mjs audit <WALLET> --max 6               # execution audit of a wallet
node bin/fillcheck.mjs check SOL BONK 5 --json              # machine-readable result
node bin/fillcheck.mjs doctor                               # which API mode is active (never prints the key)
```

Tokens: `SOL, USDC, USDT, BONK, JUP, WIF, JTO, PYTH, RAY` or any Solana mint address. Rule thresholds can be overridden with `--config rules.json` (see `src/config.js`).

Shareable web links: `/?in=SOL&out=USDC&amount=10` and `/?tab=audit&wallet=<address>`; add `&showapi=1` to show the CoinGecko calls behind the result.

### API key

| Env | Effect |
|---|---|
| *(none)* | Keyless public endpoints: CoinGecko `/simple/price` and the public GeckoTerminal API (CoinGecko's onchain DEX data, same paths). Works out of the box for judges, but rate-limited (~30 calls/min), so an audit takes about a minute. |
| `COINGECKO_API_KEY` (+ `COINGECKO_API_TIER=pro`, default) | `https://pro-api.coingecko.com/api/v3` with the `x-cg-pro-api-key` header. Use the hackathon Analyst key here: 500 RPM, deeper minute history for older swaps. |
| `COINGECKO_API_TIER=demo` | Free CoinGecko Demo key on `api.coingecko.com` with `x-cg-demo-api-key`. |
| `SOLANA_RPC_URL` | Optional private RPC (the default public mainnet RPC is rate-limited). |
| `JUP_API_KEY` | Optional Jupiter key (`api.jup.ag`); default is keyless `lite-api.jup.ag`. |

The key is only ever sent as a request header. It is never logged, returned by the API, or shipped to the browser (tested in `test/coingecko.test.js`).

## How CoinGecko API is used

CoinGecko data drives every verdict and every dollar figure. Nothing is judged without it.

| CoinGecko endpoint | What Fillcheck does with it |
|---|---|
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | Onchain USD price, 24h volume and reserve of both swap legs |
| `GET /simple/price?ids=…` | Aggregated CEX+DEX market price (via the token's `coingecko_coin_id`), a second independent source |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Main pool (most traded pool with a plausible reserve), its spot price (third price source), liquidity, 24h volume, pool age |
| `GET /onchain/networks/solana/tokens/{address}/info` | Decimals, `coingecko_coin_id`, `gt_score`, `mint_authority`, `freeze_authority`, `is_honeypot`, holder count and top-10 share |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?token={address}&currency=usd` | The price at the exact minute of each historical swap, for the execution audit |
| `GET /onchain/networks/solana/new_pools` | Finds a freshly launched token for the demo |

How the numbers are kept honest:

- **Fair value is a median of three CoinGecko sources** (onchain token price, aggregated price, main pool price). Their disagreement is a rule of its own. During development the onchain simple price for SOL lagged the market by ~0.9% for minutes at a time; a single-source guard would have flagged every fair SOL quote as bad. The median ignores it, and the spread is shown.
- **Fake liquidity is filtered out.** Many Solana pools report billions of dollars of "reserve" because they pair USDC with an illiquid token, yet trade almost nothing (on 3 Dec, 19 of the top 20 USDC pools looked like this). Pools with reserve > 1000x their 24h volume (and > $10M) are ignored, and pools are ranked by real volume. The rule text says how many pools were ignored.
- **A quote that is too good is also a warning.** A quote more than 3% above fair value means the reference or the route is unreliable, not that you found free money.
- **The audit reports its confidence.** A fill is counted only if both legs have a candle in that exact minute and the candle range is under 3%. Stale or wide candles, or an absurd result (> 1000 bps), are shown as low confidence and kept out of the totals. Each cost comes with a best/worst band from candle highs and lows.
- **Attribution** follows the CoinGecko attribution guide: "Powered by CoinGecko API" (keyed mode) or "Price data provided by CoinGecko · On-chain data provided by GeckoTerminal" (keyless mode) under every result in the CLI and UI, and linked text in the page footer.

## How Solana is used

- **Onchain wallet data.** The execution audit reads the wallet's transactions from Solana mainnet RPC (`getSignaturesForAddress`, `getTransaction` with `jsonParsed`, including v1 transactions). It rebuilds what the wallet sold and bought from pre/post token balances and native SOL deltas (wSOL and SOL merged, fee added back, ATA rent filtered out), so it works for any aggregator, bot or DEX, not just Jupiter.
- **Wallet connect.** In the web UI, "Connect wallet" reads your public key from Phantom, Solflare or Backpack to audit your own fills. It is read-only and nothing is signed.
- **Jupiter routes.** The pre-trade guard judges the exact route the Jupiter aggregator returns for Solana mainnet (including the slot it was quoted at) and the slippage-adjusted minimum out.
- Token mints, decimals, mint/freeze authorities and pool addresses are all Solana-native facts.

## Screenshots

| | |
|---|---|
| ![PASS](docs/screenshots/01-check-pass.png) | ![BLOCK](docs/screenshots/02-check-block.png) |
| Blue-chip swap, every rule with its data source | A token minted minutes ago: price sources disagree 25%, no liquidity |
| ![Audit](docs/screenshots/03-audit.png) | ![CLI](docs/screenshots/04-cli-size-block.png) |
| Execution audit of a real wallet, with a low-confidence fill excluded | CLI: a $1.36M order into a $3.9M pool is blocked (quote 41% under fair value) |

## Architecture

```
bin/fillcheck.mjs      CLI (check, audit, new-token, serve, doctor)
src/coingecko.js       CoinGecko client: pro / demo / keyless modes, throttle, cache, retries, call log
src/guard.js           pre-trade facts + pure rule engine (evaluate) -> PASS/WARN/BLOCK
src/config.js          thresholds, expected-issuer list (USDC/USDT/PYUSD keep freeze authority by design)
src/jupiter.js         Jupiter quote
src/solana.js          Solana RPC + swap extraction from balance deltas
src/audit.js           candle lookup, execution cost + band, confidence, summary
src/api.js             HTTP API shared by the Node server and the Cloudflare Worker
web/index.html         single-page UI (no build step)
worker/                Cloudflare Worker (static assets + API; key kept in a Worker secret)
test/                  node:test suites, fixtures captured from mainnet and CoinGecko
```

Zero runtime dependencies: plain ES modules on `fetch`, so the same code runs in Node and on Cloudflare Workers.

## Deploy the live demo (Cloudflare Workers)

```bash
cd worker
npx wrangler login
npx wrangler secret put COINGECKO_API_KEY     # paste the key when asked; never in a file
npx wrangler deploy                           # prints https://fillcheck.<your-subdomain>.workers.dev
```

`MAX_AUDIT_SWAPS` (default 5 in `wrangler.toml`) keeps one audit under the free plan's subrequest limit. Set a private `SOLANA_RPC_URL` secret for reliable audits.

## Limits (stated, not hidden)

- The audit prices each leg at the minute candle of that token's main pool. If you traded in a different, thinner pool, your fill can differ from that candle for reasons other than slippage; such fills usually land in "low confidence".
- Only simple two-leg swaps are audited (one token out, one in). Multi-token transactions are skipped.
- Pool age uses the oldest pool among the token's top pools.
- Not financial advice. Fillcheck reads and judges; it never signs or sends a transaction.

## License

MIT
