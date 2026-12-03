// Private relay to the CoinGecko API.
// The API key lives only in a Vercel setting (COINGECKO_API_KEY), never in the page or the code,
// so nobody who opens the site or the GitHub repo can see it.
// Only the few read-only CoinGecko paths the app needs are allowed through.

const ALLOWED = [
  /^coins\/markets$/,
  /^coins\/[a-z0-9-]+\/ohlc$/,
  /^coins\/[a-z0-9-]+\/market_chart$/,
  /^search$/,
];

module.exports = async (req, res) => {
  const { path = '', ...params } = req.query || {};
  if (!ALLOWED.some(rx => rx.test(path))) {
    res.status(400).json({ error: 'Path not allowed' });
    return;
  }
  const key = process.env.COINGECKO_API_KEY;
  if (!key) {
    res.status(500).json({ error: 'COINGECKO_API_KEY is not set in Vercel' });
    return;
  }
  const url = new URL('https://pro-api.coingecko.com/api/v3/' + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  try {
    const r = await fetch(url, { headers: { 'x-cg-pro-api-key': key, accept: 'application/json' } });
    const body = await r.text();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    res.status(r.status).send(body);
  } catch (e) {
    res.status(502).json({ error: 'Could not reach CoinGecko' });
  }
};
