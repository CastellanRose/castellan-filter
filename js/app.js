import { buildContext, buildPlan, fmtPrice, sampleMarket } from './engine.js';
import * as sol from './solana.js';

const $ = sel => document.querySelector(sel);
const DEFAULTS = {
  equity: 10000, floor: 9800, riskPerTrade: 150, maxNotional: 30000,
  leverage: 3, feePct: 0.015, minScore: 4, dailyStop: 150, todayPnl: 0,
};
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage off: keep in memory */ } },
};

let settings = { ...DEFAULTS, ...store.get('cf_settings', {}) };
let journal = store.get('cf_journal', []);
let lastScan = null;
const demo = new URLSearchParams(location.search).has('demo');

// ---------- data ----------
async function cg(path, params) {
  const q = new URLSearchParams({ path, ...params });
  const r = await fetch('/api/cg?' + q.toString());
  if (!r.ok) throw new Error(`CoinGecko request failed (${r.status})`);
  return r.json();
}

async function loadMarket(id) {
  if (demo) return { ...sampleMarket(id.length * 7 + 3), name: 'Sample coin', symbol: 'SAMPLE', sample: true };
  const ids = id === 'bitcoin' ? 'bitcoin' : `${id},bitcoin`;
  const [mk, o4, o30, daily] = await Promise.all([
    cg('coins/markets', { vs_currency: 'usd', ids, price_change_percentage: '1h,24h' }),
    cg(`coins/${id}/ohlc`, { vs_currency: 'usd', days: '14' }),
    cg(`coins/${id}/ohlc`, { vs_currency: 'usd', days: '1' }),
    cg(`coins/${id}/market_chart`, { vs_currency: 'usd', days: '60', interval: 'daily' }),
  ]);
  const coin = mk.find(c => c.id === id);
  const btc = mk.find(c => c.id === 'bitcoin');
  if (!coin) throw new Error(`No CoinGecko coin with id "${id}"`);
  return {
    name: coin.name, symbol: coin.symbol.toUpperCase(), sample: false,
    price: coin.current_price, high24: coin.high_24h, low24: coin.low_24h,
    vol24: coin.total_volume, change24: coin.price_change_percentage_24h,
    btc1h: btc?.price_change_percentage_1h_in_currency ?? 0,
    btc24: btc?.price_change_percentage_24h ?? 0,
    c4h: o4, c30m: o30, dailyCloses: daily.prices.map(p => p[1]),
  };
}

// ---------- scan ----------
function readForm() {
  for (const k of Object.keys(DEFAULTS)) {
    const v = parseFloat($('#' + k).value);
    if (isFinite(v)) settings[k] = v;
  }
  store.set('cf_settings', settings);
  const entry = parseFloat($('#entry').value);
  const stopL = parseFloat($('#stopLong').value);
  const stopS = parseFloat($('#stopShort').value);
  const gutDir = $('#gutDir').value;
  return {
    entry: isFinite(entry) ? entry : null,
    stopLong: isFinite(stopL) ? stopL : null,
    stopShort: isFinite(stopS) ? stopS : null,
    catalyst: $('#catalyst').checked,
    gut: gutDir ? { dir: gutDir, conf: parseFloat($('#gutConf').value) || null, kind: $('#gutKind').value } : null,
  };
}

async function runScan() {
  const id = ($('#customId').value.trim() || $('#coin').value).toLowerCase();
  const f = readForm();
  $('#status').textContent = 'Scanning ' + id + '...';
  $('#results').hidden = true;
  try {
    const m = await loadMarket(id);
    const ctx = buildContext(m);
    const base = { ...settings, entry: f.entry, catalyst: f.catalyst, gut: f.gut };
    const long = buildPlan('long', ctx, { ...base, stop: f.stopLong });
    const short = buildPlan('short', ctx, { ...base, stop: f.stopShort });
    lastScan = { id, m, ctx, long, short, gut: f.gut, at: new Date().toISOString() };
    render(lastScan);
    $('#status').textContent = '';
  } catch (e) {
    $('#status').textContent = e.message + (demo ? '' : '. Add ?demo to the address to try sample data.');
  }
}

// ---------- render ----------
const tick = ok => ok ? '<span class="ok">✓</span>' : '<span class="no">✗</span>';

function planCard(p, ctx) {
  const cls = p.verdict === 'Trade' ? 'v-trade' : p.verdict === 'Wait' ? 'v-wait' : 'v-no';
  const unitsTxt = p.units >= 100 ? p.units.toFixed(0) : p.units >= 1 ? p.units.toFixed(2) : p.units.toPrecision(3);
  return `
  <article class="card">
    <header><h3>${p.side === 'long' ? 'Long (buy)' : 'Short (sell)'}</h3><span class="badge ${cls}">${p.verdict}</span></header>
    <p class="why">${p.verdictWhy}</p>
    <table class="plan">
      <tr><td>Entry</td><td>${fmtPrice(p.entry)}</td></tr>
      <tr><td>Stop</td><td>${fmtPrice(p.stop)} <small>(${p.stopPct.toFixed(2)}%, ${p.stopWhy})</small></td></tr>
      <tr><td>Target</td><td>${fmtPrice(p.target)} <small>(${p.targetWhy})</small></td></tr>
      <tr><td>Reward:risk</td><td>${p.rr.toFixed(2)}R after fees</td></tr>
      ${Math.abs(p.firstProfit - p.entry) < Math.abs(p.target - p.entry) ? `<tr><td>First profit</td><td>${fmtPrice(p.firstProfit)} <small>(1.5R: take a partial, then trail)</small></td></tr>` : ''}
      ${p.nextWall ? `<tr><td>Next wall</td><td>${fmtPrice(p.nextWall.price)} <small>(${p.nextWall.why}; ${p.rrNext.toFixed(2)}R if price gets through the first wall)</small></td></tr>` : ''}
    </table>
    <h4>Gates (all must pass)</h4>
    <ul class="checks">${p.gates.map(g => `<li>${tick(g.pass)} <b>${g.id}</b> ${g.text} <small>need ${g.need}</small></li>`).join('')}</ul>
    <h4>Score ${p.points}/5</h4>
    <ul class="checks">${p.score.map(s => `<li>${tick(s.pass)} <b>${s.id}</b> ${s.text}</li>`).join('')}</ul>
    <h4>Size</h4>
    <ul class="checks plain">
      <li>Risk <b>$${p.riskUsd.toFixed(2)}</b> <small>(${p.capNote}; gut: ${p.gutNote})</small></li>
      <li>Size <b>${unitsTxt}</b> coins = $${p.notional.toFixed(0)} position ${p.sizeNote ? `<small>(${p.sizeNote})</small>` : ''}</li>
      <li>Margin $${p.margin.toFixed(0)} at ${settings.leverage}x. Liquidation is roughly ${p.liqPct.toFixed(0)}% away ${p.liqSafe ? '(stop hits well before it)' : '<b class="no">(stop is too close to liquidation)</b>'}</li>
    </ul>
    <button class="log" data-side="${p.side}">Log this plan</button>
  </article>`;
}

function render(s) {
  const { m, ctx } = s;
  $('#market').innerHTML = `
    <h2>${m.name} <small>${m.symbol}</small> ${fmtPrice(m.price)}
      <small class="${m.change24 >= 0 ? 'ok' : 'no'}">${m.change24 >= 0 ? '+' : ''}${(m.change24 ?? 0).toFixed(2)}% 24h</small></h2>
    <p>24h range ${fmtPrice(ctx.low24)} to ${fmtPrice(ctx.high24)}.
       4h EMA20 ${fmtPrice(ctx.ema20)}, EMA50 ${fmtPrice(ctx.ema50)}.
       Daily RSI ${ctx.dailyRsi == null ? '-' : ctx.dailyRsi.toFixed(0)}.
       BTC ${s.m.btc1h >= 0 ? '+' : ''}${(s.m.btc1h ?? 0).toFixed(2)}% last hour, ${(s.m.btc24 ?? 0).toFixed(2)}% 24h.</p>
    <p class="source">${m.sample ? '<b>SAMPLE DATA, not live prices.</b> Remove ?demo from the address for live data.' : 'Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener">Coingecko API</a>'}</p>`;
  $('#cards').innerHTML = planCard(s.long, ctx) + planCard(s.short, ctx);
  $('#results').hidden = false;
  document.querySelectorAll('button.log').forEach(b => b.onclick = () => logPlan(b.dataset.side));
}

// ---------- journal ----------
function logPlan(side) {
  if (!lastScan) return;
  const p = lastScan[side];
  journal.unshift({
    at: lastScan.at, coin: lastScan.m.symbol, id: lastScan.id, side,
    entry: p.entry, stop: p.stop, target: p.target, rr: +p.rr.toFixed(2),
    points: p.points, verdict: p.verdict, riskUsd: +p.riskUsd.toFixed(2),
    gut: lastScan.gut, outcome: 'open', resultR: null, sample: lastScan.m.sample,
  });
  store.set('cf_journal', journal);
  renderJournal();
  $('#journal').scrollIntoView({ behavior: 'smooth' });
}

function gutRight(j) {
  if (!j.gut || !j.gut.dir || j.outcome === 'open' || j.outcome === 'skipped') return null;
  const agreed = j.gut.dir === j.side;
  return (j.outcome === 'win' && agreed) || (j.outcome === 'loss' && !agreed);
}

function renderJournal() {
  const done = journal.filter(j => j.outcome === 'win' || j.outcome === 'loss' || j.outcome === 'even');
  const wins = done.filter(j => j.outcome === 'win').length;
  const rs = done.map(j => j.resultR).filter(x => typeof x === 'number');
  const guts = journal.map(gutRight).filter(x => x !== null);
  $('#stats').innerHTML = `
    <div><b>${journal.length}</b><span>plans</span></div>
    <div><b>${done.length ? Math.round(wins / done.length * 100) + '%' : '-'}</b><span>win rate</span></div>
    <div><b>${rs.length ? (rs.reduce((a, b) => a + b, 0) / rs.length).toFixed(2) + 'R' : '-'}</b><span>average R</span></div>
    <div><b>${guts.length ? Math.round(guts.filter(Boolean).length / guts.length * 100) + '%' : '-'}</b><span>gut right</span></div>
    <div><b>${journal.filter(j => j.planSig).length}</b><span>stamped on Solana</span></div>`;
  $('#jrows').innerHTML = journal.map((j, i) => `
    <tr>
      <td>${new Date(j.at).toLocaleString()}</td>
      <td>${j.coin}${j.sample ? ' <small>(sample)</small>' : ''}</td>
      <td>${j.side}</td>
      <td>${fmtPrice(j.entry)} / ${fmtPrice(j.stop)} / ${fmtPrice(j.target)}</td>
      <td>${j.rr}R, ${j.points}/5, ${j.verdict}</td>
      <td>${j.gut ? `${j.gut.dir} ${j.gut.conf ? j.gut.conf + '%' : ''} ${j.gut.kind}` : '-'}</td>
      <td><select data-i="${i}" class="outcome">
        ${['open', 'win', 'loss', 'even', 'skipped'].map(o => `<option ${o === j.outcome ? 'selected' : ''}>${o}</option>`).join('')}
      </select></td>
      <td><input data-i="${i}" class="resR" type="number" step="0.1" value="${j.resultR ?? ''}" placeholder="R"></td>
      <td>${solCell(j, i)}</td>
    </tr>`).join('');
  document.querySelectorAll('select.outcome').forEach(el => el.onchange = () => { journal[el.dataset.i].outcome = el.value; save(); });
  document.querySelectorAll('input.resR').forEach(el => el.onchange = () => { const v = parseFloat(el.value); journal[el.dataset.i].resultR = isFinite(v) ? v : null; save(); });
  document.querySelectorAll('button.stamp').forEach(b => b.onclick = () => stampRow(+b.dataset.i, b.dataset.kind, b));
}

// ---------- Solana ----------
function solCell(j, i) {
  if (j.sample) return '<small>sample, not stamped</small>';
  const link = (sig, label) => `<a href="${sol.NETWORK.explorer(sig)}" target="_blank" rel="noopener">${label} ✓</a>`;
  const parts = [];
  parts.push(j.planSig ? link(j.planSig, 'plan') : `<button class="stamp secondary" data-i="${i}" data-kind="plan">Stamp plan</button>`);
  const closed = ['win', 'loss', 'even'].includes(j.outcome);
  if (j.planSig && closed) parts.push(j.resultSig ? link(j.resultSig, 'result') : `<button class="stamp secondary" data-i="${i}" data-kind="result">Stamp result</button>`);
  return parts.join(' ');
}

async function stampRow(i, kind, btn) {
  const j = journal[i];
  btn.disabled = true; btn.textContent = 'Check Phantom...';
  try {
    if (!sol.provider()?.publicKey) await connectWallet();
    const sig = await sol.stamp(kind === 'plan' ? sol.planMemo(j) : sol.resultMemo(j));
    if (kind === 'plan') { j.planSig = sig; j.planStampedAt = new Date().toISOString(); }
    else { j.resultSig = sig; j.resultStampedAt = new Date().toISOString(); }
    save();
    $('#walletStatus').textContent = 'Stamped. It can take a few seconds to show in the explorer.';
    refreshBalance();
  } catch (e) {
    btn.disabled = false; btn.textContent = kind === 'plan' ? 'Stamp plan' : 'Stamp result';
    $('#walletStatus').textContent = stampError(e);
  }
}

function stampError(e) {
  const m = (e && e.message) || String(e);
  if (/reject|denied|cancel/i.test(m)) return 'You cancelled it in Phantom. Nothing was sent.';
  if (/blockhash|not found/i.test(m)) return 'Phantom may be on the wrong network. In Phantom: Settings, Developer Settings, turn on Testnet Mode and choose Solana Devnet.';
  if (/insufficient|debit|0x1/i.test(m)) return 'Not enough test SOL. Press "Get free test SOL" first.';
  return 'Could not stamp: ' + m;
}

async function connectWallet() {
  const addr = await sol.connect();
  $('#walletAddr').textContent = addr.slice(0, 4) + '...' + addr.slice(-4);
  $('#connect').textContent = 'Connected';
  await refreshBalance();
  return addr;
}

async function refreshBalance() {
  const p = sol.provider();
  if (!p?.publicKey) return;
  try { $('#walletBal').textContent = (await sol.balanceSol(p.publicKey.toString())).toFixed(4) + ' test SOL'; }
  catch { $('#walletBal').textContent = 'balance unavailable'; }
}

async function getTestSol() {
  try {
    const addr = sol.provider()?.publicKey ? sol.provider().publicKey.toString() : await connectWallet();
    $('#walletStatus').textContent = 'Asking the test network for 0.5 free SOL...';
    await sol.airdrop(addr);
    setTimeout(refreshBalance, 4000);
    $('#walletStatus').textContent = 'Requested. The balance updates in a few seconds.';
  } catch (e) {
    $('#walletStatus').innerHTML = 'The free faucet is busy (it limits requests). Try <a href="https://faucet.solana.com" target="_blank" rel="noopener">faucet.solana.com</a> with your Phantom address.';
  }
}
function save() { store.set('cf_journal', journal); renderJournal(); }

function exportCsv() {
  const cols = ['at', 'coin', 'side', 'entry', 'stop', 'target', 'rr', 'points', 'verdict', 'riskUsd', 'gutDir', 'gutConf', 'gutKind', 'outcome', 'resultR'];
  const rows = journal.map(j => [j.at, j.coin, j.side, j.entry, j.stop, j.target, j.rr, j.points, j.verdict, j.riskUsd,
    j.gut?.dir ?? '', j.gut?.conf ?? '', j.gut?.kind ?? '', j.outcome, j.resultR ?? '']);
  const csv = [cols, ...rows].map(r => r.join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'castellan-filter-journal.csv';
  a.click();
}

// ---------- start ----------
for (const k of Object.keys(DEFAULTS)) $('#' + k).value = settings[k];
$('#scan').onclick = runScan;
$('#export').onclick = exportCsv;
$('#connect').onclick = () => connectWallet().catch(e => $('#walletStatus').textContent = e.message);
$('#airdrop').onclick = getTestSol;
$('#netLabel').textContent = sol.NETWORK.label;
if (demo) $('#demoNote').hidden = false;
renderJournal();
