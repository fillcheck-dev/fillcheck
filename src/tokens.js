// Well-known Solana mints, so a user can type SOL or USDC instead of an address.
export const WSOL = 'So11111111111111111111111111111111111111112';
export const KNOWN = {
  SOL: WSOL,
  WSOL,
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  JTO: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
  PYTH: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
  RAY: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
};
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function resolveMint(input) {
  if (!input) throw new Error('token is required');
  const up = String(input).trim().toUpperCase();
  if (KNOWN[up]) return KNOWN[up];
  const raw = String(input).trim();
  if (B58.test(raw)) return raw;
  throw new Error(`Unknown token "${input}". Use a mint address or one of: ${Object.keys(KNOWN).join(', ')}`);
}

export function isSolanaAddress(s) {
  return B58.test(String(s || '').trim());
}
