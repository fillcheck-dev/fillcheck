// Shared HTTP API used by the local Node server and the Cloudflare Worker.
import { createCoinGecko } from './coingecko.js';
import { checkSwap } from './guard.js';
import { auditWallet } from './audit.js';
import { createRpc } from './solana.js';
import { isSolanaAddress } from './tokens.js';

const json = (data, status = 200) => new Response(JSON.stringify(data, null, 2), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' },
});

export async function handleApi(request, env = {}) {
  const url = new URL(request.url);
  try {
    if (url.pathname === '/api/health') {
      const cg = createCoinGecko(env);
      return json({ ok: true, dataMode: cg.mode, attribution: cg.attribution });
    }
    if (url.pathname === '/api/check') {
      const cg = createCoinGecko(env);
      const p = url.searchParams;
      const r = await checkSwap({
        cg, env, input: p.get('in'), output: p.get('out'), amount: p.get('amount'),
        slippageBps: Math.min(5000, Math.max(1, Number(p.get('slippageBps') || 50))),
      });
      r.apiCalls = cg.calls;
      return json(r);
    }
    if (url.pathname === '/api/audit') {
      const wallet = (url.searchParams.get('wallet') || '').trim();
      if (!isSolanaAddress(wallet)) return json({ error: 'wallet must be a Solana address' }, 400);
      const cg = createCoinGecko(env);
      const maxSwaps = Math.min(Number(env.MAX_AUDIT_SWAPS || 10), Math.max(1, Number(url.searchParams.get('max') || 6)));
      const r = await auditWallet({ cg, rpc: createRpc(env), wallet, limit: maxSwaps * 3, maxSwaps });
      r.apiCalls = cg.calls;
      return json(r);
    }
    return json({ error: 'not found' }, 404);
  } catch (e) {
    return json({ error: String(e.message || e) }, 502);
  }
}
