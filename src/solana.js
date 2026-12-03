// Solana mainnet RPC reads: a wallet's recent transactions and the token balance changes inside them.
import { WSOL } from './tokens.js';

export function rpcUrl(env = {}) {
  return env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
}

export function createRpc(env = {}, fetchImpl = globalThis.fetch, minIntervalMs = env.SOLANA_RPC_URL ? 50 : 350) {
  let last = 0;
  async function call(method, params) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const wait = last + minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      const res = await fetchImpl(rpcUrl(env), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, 1200 * (attempt + 1))); continue; }
      const j = await res.json();
      if (j.error) throw new Error(`Solana RPC ${method}: ${j.error.message}`);
      return j.result;
    }
    throw new Error(`Solana RPC ${method}: rate limited`);
  }
  return {
    signatures: (address, limit = 25, before) => call('getSignaturesForAddress', [address, before ? { limit, before } : { limit }]),
    transaction: (sig) => call('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]),
  };
}

const RENT_DUST_LAMPORTS = 2_500_000n; // ~0.0025 SOL: ATA rent / tips, not a swap leg

/**
 * Turn one parsed transaction into a swap seen from `wallet`'s point of view:
 * one token went out, one came in. Native SOL and wSOL are merged.
 * Returns null when the transaction is not a simple 2-leg swap for this wallet.
 */
export function extractSwap(tx, wallet) {
  if (!tx || !tx.meta || tx.meta.err) return null;
  const meta = tx.meta;
  const deltas = new Map(); // mint -> { raw: BigInt, decimals }
  const addDelta = (mint, raw, decimals) => {
    const cur = deltas.get(mint) || { raw: 0n, decimals };
    cur.raw += raw;
    deltas.set(mint, cur);
  };
  const key = (b) => `${b.accountIndex}`;
  const pre = new Map((meta.preTokenBalances || []).filter((b) => b.owner === wallet).map((b) => [key(b), b]));
  const post = new Map((meta.postTokenBalances || []).filter((b) => b.owner === wallet).map((b) => [key(b), b]));
  for (const k of new Set([...pre.keys(), ...post.keys()])) {
    const a = pre.get(k); const b = post.get(k);
    const mint = (a || b).mint; const decimals = (a || b).uiTokenAmount.decimals;
    addDelta(mint, BigInt(b?.uiTokenAmount.amount || '0') - BigInt(a?.uiTokenAmount.amount || '0'), decimals);
  }
  // Native SOL of the wallet (fee added back if the wallet paid it)
  const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
  const idx = keys.indexOf(wallet);
  let feeLamports = 0n;
  if (idx >= 0) {
    let d = BigInt(meta.postBalances[idx]) - BigInt(meta.preBalances[idx]);
    if (idx === 0) { feeLamports = BigInt(meta.fee); d += feeLamports; }
    if (d !== 0n) addDelta(WSOL, d, 9);
  }
  // Drop dust SOL movements (rent for new token accounts, tips) when there are other legs
  const sol = deltas.get(WSOL);
  if (sol && (sol.raw < 0n ? -sol.raw : sol.raw) <= RENT_DUST_LAMPORTS && deltas.size > 2) deltas.delete(WSOL);
  for (const [m, v] of deltas) if (v.raw === 0n) deltas.delete(m);
  const outs = [...deltas].filter(([, v]) => v.raw < 0n);
  const ins = [...deltas].filter(([, v]) => v.raw > 0n);
  if (outs.length !== 1 || ins.length !== 1) return null;
  const [soldMint, sold] = outs[0];
  const [boughtMint, bought] = ins[0];
  return {
    signature: tx.transaction.signatures?.[0] || null,
    slot: tx.slot,
    blockTime: tx.blockTime,
    sold: { mint: soldMint, amount: Number(-sold.raw) / 10 ** sold.decimals },
    bought: { mint: boughtMint, amount: Number(bought.raw) / 10 ** bought.decimals },
    feeSol: Number(feeLamports) / 1e9,
  };
}
