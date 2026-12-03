#!/usr/bin/env bash
# Fillcheck end-to-end demo. Works with no API key (keyless public CoinGecko/GeckoTerminal endpoints);
# set COINGECKO_API_KEY in .env for the Analyst/Pro API (faster, higher limits, deeper history).
set -euo pipefail
cd "$(dirname "$0")"
FC="node bin/fillcheck.mjs"
hr() { printf '\n\033[1;36m== %s ==\033[0m\n' "$1"; }

hr "0. Unit tests (offline, fixtures from real mainnet data)"
npm test --silent 2>&1 | grep -E '^ℹ (tests|pass|fail)'

hr "1. Which CoinGecko API mode is active (the key is never printed)"
$FC doctor | head -2

hr "2. Blue-chip swap: 10 SOL -> USDC (expect PASS)"
$FC check SOL USDC 10

hr "3. Same pair, careless slippage: 10 SOL -> USDC at 3% (expect WARN on worst case)"
$FC check SOL USDC 10 --slippage-bps 300

hr "4. Big order into a mid-cap: 20000 SOL -> WIF (size vs pool)"
$FC check SOL WIF 20000 || true

hr "5. A token launched minutes ago (expect BLOCK)"
NEW=$($FC new-token)
$FC check SOL "$NEW" 1 || true

hr "6. Execution audit of a real wallet's recent swaps"
WALLET="${1:-CQxT3rK4FtrGV8C6pieMwiqjPQUNXRjF3LoifQh9LYWE}"
$FC audit "$WALLET" --max 4

hr "Decision log (last 3 entries)"
tail -n 3 decisions.jsonl | cut -c1-220
