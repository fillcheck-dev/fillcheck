// Jupiter quote (route the user would actually get). No transaction is built or sent.
export async function jupiterQuote({ inputMint, outputMint, amountRaw, slippageBps = 50 }, env = {}, fetchImpl = globalThis.fetch) {
  const base = env.JUP_API_KEY ? 'https://api.jup.ag/swap/v1' : 'https://lite-api.jup.ag/swap/v1';
  const qs = new URLSearchParams({ inputMint, outputMint, amount: String(amountRaw), slippageBps: String(slippageBps) });
  const headers = { accept: 'application/json' };
  if (env.JUP_API_KEY) headers['x-api-key'] = env.JUP_API_KEY;
  const res = await fetchImpl(`${base}/quote?${qs}`, { headers });
  if (!res.ok) throw new Error(`Jupiter quote failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const q = await res.json();
  return {
    inAmountRaw: q.inAmount,
    outAmountRaw: q.outAmount,
    minOutAmountRaw: q.otherAmountThreshold,
    slippageBps: q.slippageBps,
    jupiterPriceImpact: q.priceImpactPct ?? null, // as reported by Jupiter; not used in rules
    route: (q.routePlan || []).map((r) => `${r.swapInfo?.label || '?'} ${r.percent ?? ''}%`.trim()),
    contextSlot: q.contextSlot ?? null,
  };
}
