// Castellan Filter: the scan engine.
// Pure functions only (no network, no page), so the math can be tested on its own.
// Candles are CoinGecko OHLC rows: [timeMs, open, high, low, close].

const H = 2, L = 3, C = 4;

export function ema(values, n) {
  if (values.length === 0) return [];
  const k = 2 / (n + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
  return out;
}

// Wilder RSI on closes; returns the latest value (or null if not enough data).
export function rsi(closes, n = 14) {
  if (closes.length < n + 1) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  gain /= n; loss /= n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

// Average candle range of the last n candles (a simple "normal swing" size).
export function avgRange(candles, n) {
  const rows = candles.slice(-n);
  if (rows.length === 0) return 0;
  return rows.reduce((s, r) => s + (r[H] - r[L]), 0) / rows.length;
}

// Swing points: a candle whose high (low) is the highest (lowest) of k candles on each side.
export function pivots(candles, k = 2) {
  const highs = [], lows = [];
  for (let i = k; i < candles.length - k; i++) {
    let isHigh = true, isLow = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      // Strict on the left, allow a tie on the right, so a double top/bottom still counts once.
      if (j < i ? candles[j][H] >= candles[i][H] : candles[j][H] > candles[i][H]) isHigh = false;
      if (j < i ? candles[j][L] <= candles[i][L] : candles[j][L] < candles[i][L]) isLow = false;
    }
    if (isHigh) highs.push({ price: candles[i][H], i });
    if (isLow) lows.push({ price: candles[i][L], i });
  }
  return { highs, lows };
}

// How many candles came within tol (as a fraction) of a level with their high or low.
export function touches(level, candles, tol = 0.004) {
  let n = 0;
  for (const r of candles) {
    if (Math.abs(r[H] - level) / level <= tol || Math.abs(r[L] - level) / level <= tol) n++;
  }
  return n;
}

export function fmtPrice(p) {
  if (p == null || !isFinite(p)) return '-';
  const a = Math.abs(p);
  if (a >= 10000) return p.toFixed(0);
  if (a >= 10) return p.toFixed(2);
  if (a >= 1) return p.toFixed(4);
  return Number(p.toPrecision(5)).toString();
}

// Market context shared by both sides.
export function buildContext(m) {
  // m: { price, high24, low24, vol24, change24, btc1h, btc24, c4h, c30m, dailyCloses }
  const closes4h = m.c4h.map(r => r[C]);
  const ema20 = ema(closes4h, 20).at(-1);
  const ema50 = ema(closes4h, 50).at(-1);
  const piv4h = pivots(m.c4h, 2);
  const piv30 = pivots(m.c30m, 2);
  const dailyRsi = rsi(m.dailyCloses, 14);
  const atr30 = avgRange(m.c30m, 12);
  const high24 = m.high24 ?? Math.max(...m.c30m.map(r => r[H]));
  const low24 = m.low24 ?? Math.min(...m.c30m.map(r => r[L]));
  // Walls: places price has turned before or tends to react to.
  const walls = [];
  for (const p of piv4h.highs) walls.push({ price: p.price, why: '4h swing high' });
  for (const p of piv4h.lows) walls.push({ price: p.price, why: '4h swing low' });
  if (ema20) walls.push({ price: ema20, why: '4h EMA20' });
  if (ema50 && m.c4h.length >= 50) walls.push({ price: ema50, why: '4h EMA50' });
  walls.push({ price: high24, why: '24h high' });
  walls.push({ price: low24, why: '24h low' });
  // Levels tested 2+ times (for S2).
  const tested = [...piv4h.highs, ...piv4h.lows]
    .map(p => ({ price: p.price, n: touches(p.price, m.c4h) }))
    .filter(x => x.n >= 2);
  return { ...m, high24, low24, ema20, ema50, piv4h, piv30, dailyRsi, atr30, walls, tested };
}

// One side's full plan: stop, target, gates, score, verdict and size.
export function buildPlan(side, ctx, s) {
  const long = side === 'long';
  const entry = s.entry ?? ctx.price;
  const atr = ctx.atr30 || entry * 0.005;

  // Stop: beyond the nearest 30m swing, plus a quarter of a normal 30m candle,
  // and never closer than one normal candle or 0.5% (stops under 0.35% went 0-for-16).
  let stop = s.stop ?? null, stopWhy = 'your stop';
  if (stop == null) {
    // Only swings from the last 12 hours (24 x 30m candles) count as the structure to hide behind.
    // If there's none, use the extreme of the last 3 hours (6 x 30m candles).
    const recentFrom = ctx.c30m.length - 24;
    const recent = ctx.c30m.slice(-6);
    if (long) {
      const below = ctx.piv30.lows.filter(p => p.i >= recentFrom && p.price < entry).map(p => p.price);
      const swing = below.length ? Math.max(...below) : Math.min(...recent.map(r => r[L]));
      stop = swing - 0.25 * atr; stopWhy = below.length ? 'under the nearest 30m swing low' : 'under the last 3 hours of 30m lows';
    } else {
      const above = ctx.piv30.highs.filter(p => p.i >= recentFrom && p.price > entry).map(p => p.price);
      const swing = above.length ? Math.min(...above) : Math.max(...recent.map(r => r[H]));
      stop = swing + 0.25 * atr; stopWhy = above.length ? 'over the nearest 30m swing high' : 'over the last 3 hours of 30m highs';
    }
    const minDist = Math.max(entry * 0.005, atr);
    if (long ? stop >= entry : stop <= entry) {
      stop = long ? entry - minDist : entry + minDist;
      stopWhy = 'one normal 30m swing past entry (no structure on that side of your entry)';
    } else if (Math.abs(entry - stop) < minDist) {
      stop = long ? entry - minDist : entry + minDist;
      stopWhy += ', widened to one normal 30m swing';
    }
  }
  const risk = Math.abs(entry - stop);
  const stopPct = risk / entry * 100;

  // Target: just in front of the nearest wall in the trade's direction.
  const ahead = ctx.walls
    .filter(w => long ? w.price > entry * 1.003 : w.price < entry * 0.997)
    .sort((a, b) => long ? a.price - b.price : b.price - a.price);
  let target, targetWhy, nextWall = ahead[1] || null, openAir = false;
  if (ahead.length) {
    target = long ? ahead[0].price * 0.999 : ahead[0].price * 1.001;
    targetWhy = 'just in front of the ' + ahead[0].why;
  } else {
    openAir = true;
    target = long ? entry + 3 * risk : entry - 3 * risk;
    targetWhy = 'no wall in the last 14 days, so 3R is used';
  }
  const reward = Math.abs(target - entry);
  const feeCost = 2 * (s.feePct / 100) * entry;
  const rr = (reward - feeCost) / (risk + feeCost);
  const firstProfit = long ? entry + 1.5 * risk : entry - 1.5 * risk;
  const rrNext = nextWall ? (Math.abs(nextWall.price - entry) - feeCost) / (risk + feeCost) : null;

  // Hard gates (fail any = no trade).
  const gates = [
    { id: 'G1', pass: ctx.vol24 >= 100000, text: `24h volume $${Math.round(ctx.vol24).toString()}`, need: 'at least $100000 (check the spread on your exchange too)' },
    { id: 'G2', pass: stopPct >= 0.5, text: `stop is ${stopPct.toFixed(2)}% away`, need: 'at least 0.5%' },
    { id: 'G3', pass: rr >= 3, text: `${rr.toFixed(2)}R after fees to the target`, need: 'at least 3R' },
    { id: 'G4', pass: stopPct * s.leverage <= 20, text: `stop ${stopPct.toFixed(2)}% x ${s.leverage}x = ${(stopPct * s.leverage).toFixed(1)}%`, need: 'at most 20%' },
    { id: 'G5', pass: !s.catalyst, text: s.catalyst ? 'big news is due while the trade is open' : 'no big news marked', need: 'no CPI, Fed, jobs data or vote during the trade' },
  ];

  // Scored conditions (need minScore of 5).
  const dayRange = (ctx.high24 - ctx.low24) / ctx.low24 * 100;
  const pos = ctx.high24 > ctx.low24 ? (entry - ctx.low24) / (ctx.high24 - ctx.low24) : 0.5;
  const nearTested = ctx.tested.find(t => Math.abs(t.price - entry) / entry <= 0.01);
  const r = ctx.dailyRsi;
  const btc = ctx.btc1h ?? 0;
  const score = [
    { id: 'S1', pass: dayRange >= 3, text: `day range ${dayRange.toFixed(1)}% (need 3%+)` },
    { id: 'S2', pass: !!nearTested, text: nearTested ? `entry within 1% of ${fmtPrice(nearTested.price)}, tested ${nearTested.n} times` : 'no level tested 2+ times within 1% of entry' },
    { id: 'S3', pass: long ? pos <= 0.75 : pos >= 0.25, text: `entry sits at ${(pos * 100).toFixed(0)}% of the day's range (${long ? 'longs want 75% or lower' : 'shorts want 25% or higher'})` },
    { id: 'S4', pass: r == null ? false : (long ? r < 75 : r > 25), text: r == null ? 'daily RSI not available' : `daily RSI ${r.toFixed(0)} (${long ? 'longs want under 75' : 'shorts want over 25'})` },
    { id: 'S5', pass: long ? btc >= 0 : btc <= 0, text: `BTC last hour ${btc >= 0 ? '+' : ''}${btc.toFixed(2)}% (${long ? 'longs want BTC flat or up' : 'shorts want BTC flat or down'})` },
  ];
  const points = score.filter(x => x.pass).length;
  const gatesOk = gates.every(g => g.pass);
  const verdict = !gatesOk ? 'No trade' : points >= s.minScore ? 'Trade' : 'Wait';
  const verdictWhy = !gatesOk
    ? 'Failed ' + gates.filter(g => !g.pass).map(g => g.id).join(', ')
    : points >= s.minScore ? `All gates pass and ${points}/5 conditions` : `Gates pass but only ${points}/5 conditions (need ${s.minScore})`;

  // Gut method: calm hunch with the data = full, calm hunch against = half, urge = skip.
  let gutFactor = 1, gutNote = 'no gut call given';
  if (s.gut && s.gut.dir) {
    if (s.gut.kind === 'urge') { gutFactor = 0; gutNote = 'urge: skip'; }
    else if (s.gut.dir === side) { gutFactor = 1; gutNote = 'calm hunch agrees: normal size'; }
    else { gutFactor = 0.5; gutNote = 'calm hunch disagrees: half size'; }
  }

  // Size: risk divided by stop distance, capped by half of today's room and the max position.
  const room = s.equity - s.floor;
  let riskCap = s.riskPerTrade;
  let capNote = `$${s.riskPerTrade} per trade`;
  if (isFinite(room) && room > 0 && room / 2 < riskCap) { riskCap = room / 2; capNote = `half of today's $${room.toFixed(0)} room`; }
  // Daily stop: measured from today's start (the reset), so wins add room and losses take it away.
  const dayLeft = (s.dailyStop ?? Infinity) + (s.todayPnl ?? 0);
  if (dayLeft < riskCap) { riskCap = Math.max(0, dayLeft); capNote = `what's left of today's $${s.dailyStop} loss limit`; }
  if (dayLeft <= 0) capNote = `today's $${s.dailyStop} loss limit is reached: stop for the day`;
  if (!(room > 0)) { riskCap = 0; capNote = 'no room left above the floor'; }
  let riskUsd = riskCap * gutFactor;
  let units = risk > 0 ? riskUsd / risk : 0;
  let notional = units * entry;
  let sizeNote = '';
  if (notional > s.maxNotional) {
    units = s.maxNotional / entry; notional = s.maxNotional; riskUsd = units * risk;
    sizeNote = `trimmed to the $${s.maxNotional} max position`;
  }
  const margin = notional / s.leverage;
  const liqPct = 100 / s.leverage;
  const liqSafe = stopPct < liqPct * 0.8;

  return {
    side, entry, stop, stopWhy, stopPct, target, targetWhy, nextWall, rrNext, openAir, rr, firstProfit,
    gates, score, points, verdict, verdictWhy,
    gutFactor, gutNote, riskUsd, capNote, units, notional, margin, liqPct, liqSafe, sizeNote,
  };
}

// Deterministic sample market so the page can be tried without a key. Clearly labelled as sample.
export function sampleMarket(seed = 7, base = 180) {
  let x = seed;
  const rnd = () => { x = (x * 16807) % 2147483647; return x / 2147483647; };
  const now = Date.now();
  const walk = (n, stepMs, vol, start) => {
    const out = []; let p = start;
    for (let i = n - 1; i >= 0; i--) {
      const o = p; const c = o * (1 + (rnd() - 0.48) * vol);
      const h = Math.max(o, c) * (1 + rnd() * vol * 0.6);
      const l = Math.min(o, c) * (1 - rnd() * vol * 0.6);
      out.push([now - i * stepMs, o, h, l, c]); p = c;
    }
    return out;
  };
  const daily = walk(60, 864e5, 0.04, base * 0.8);
  const c4h = walk(84, 144e5, 0.015, daily.at(-14)[C]);
  const c30m = walk(48, 18e5, 0.006, c4h.at(-6)[C]);
  const price = c30m.at(-1)[C];
  return {
    price, high24: Math.max(...c30m.map(r => r[H])), low24: Math.min(...c30m.map(r => r[L])),
    vol24: 250000000, change24: (price / c30m[0][1] - 1) * 100, btc1h: 0.2, btc24: -1.1,
    c4h, c30m, dailyCloses: daily.map(r => r[C]),
  };
}
