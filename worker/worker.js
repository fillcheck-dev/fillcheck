// Cloudflare Worker: serves the web UI (static assets from ../web) and the JSON API.
// The CoinGecko key lives in a Worker secret (wrangler secret put COINGECKO_API_KEY) and never reaches the browser.
import { handleApi } from '../src/api.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
};
