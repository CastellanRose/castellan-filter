// Castellan Filter: stamp plans and results on Solana with the Memo program.
// No libraries: the transaction is built by hand and Phantom signs and sends it.
// Uses Solana devnet (the free test network) by default.

export const NETWORK = {
  name: 'devnet',
  label: 'Solana devnet (free test network)',
  rpc: 'https://api.devnet.solana.com',
  explorer: sig => `https://explorer.solana.com/tx/${sig}?cluster=devnet`,
};
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

// ---------- base58 ----------
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58encode(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  return '1'.repeat(zeros) + digits.reverse().map(d => ALPHABET[d]).join('');
}
export function b58decode(str) {
  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros++;
  const bytes = [];
  for (let i = zeros; i < str.length; i++) {
    const v = ALPHABET.indexOf(str[i]);
    if (v < 0) throw new Error('Not base58: ' + str[i]);
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  return new Uint8Array([...new Array(zeros).fill(0), ...bytes.reverse()]);
}

// Solana's "compact-u16" length prefix.
export function compactU16(n) {
  const out = [];
  for (;;) {
    let b = n & 0x7f; n >>= 7;
    if (n === 0) { out.push(b); return out; }
    out.push(b | 0x80);
  }
}

// A legacy transaction message with one Memo instruction.
// Accounts: [0] the wallet (signer, pays the fee), [1] the Memo program (read-only).
export function buildMemoMessage(payer, blockhash, memoText) {
  const payerKey = b58decode(payer), programKey = b58decode(MEMO_PROGRAM), hash = b58decode(blockhash);
  if (payerKey.length !== 32 || programKey.length !== 32 || hash.length !== 32) throw new Error('Bad key or blockhash length');
  const data = new TextEncoder().encode(memoText);
  if (data.length > 560) throw new Error('Memo too long');
  return new Uint8Array([
    1, 0, 1,                 // header: 1 signer, 0 read-only signers, 1 read-only non-signer
    ...compactU16(2), ...payerKey, ...programKey,
    ...hash,
    ...compactU16(1),        // one instruction
    1,                       // program = account 1 (Memo)
    ...compactU16(0),        // no accounts passed to Memo
    ...compactU16(data.length), ...data,
  ]);
}

// ---------- network ----------
async function rpc(method, params) {
  const r = await fetch(NETWORK.rpc, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'Solana request failed');
  return j.result;
}

export function provider() {
  const p = window.phantom?.solana ?? window.solana;
  return p && p.isPhantom ? p : null;
}

export async function connect() {
  const p = provider();
  if (!p) throw new Error('Phantom not found. Install it from phantom.com and reload.');
  const r = await p.connect();
  return r.publicKey.toString();
}

export async function balanceSol(address) {
  const r = await rpc('getBalance', [address, { commitment: 'confirmed' }]);
  return r.value / 1e9;
}

export async function airdrop(address) {
  return rpc('requestAirdrop', [address, 500000000]); // 0.5 test SOL
}

// Sign and send one memo. Returns the transaction signature.
export async function stamp(memoText) {
  const p = provider();
  if (!p || !p.publicKey) throw new Error('Connect Phantom first');
  const { value } = await rpc('getLatestBlockhash', [{ commitment: 'finalized' }]);
  const message = buildMemoMessage(p.publicKey.toString(), value.blockhash, memoText);
  // Phantom reads a whole unsigned transaction: 1 empty signature slot, then the message.
  const tx = new Uint8Array([...compactU16(1), ...new Uint8Array(64), ...message]);
  const res = await p.request({ method: 'signAndSendTransaction', params: { message: b58encode(tx) } });
  return res.signature;
}

// The text written on-chain. Short, readable JSON, so anyone can check it in the explorer.
const r6 = x => (typeof x === 'number' ? Number(x.toPrecision(6)) : x);
export function planMemo(j) {
  return JSON.stringify({
    app: 'castellan-filter', v: 1, kind: 'plan', at: j.at,
    coin: j.coin, side: j.side, entry: r6(j.entry), stop: r6(j.stop), target: r6(j.target),
    rr: j.rr, score: j.points + '/5', verdict: j.verdict, risk: j.riskUsd,
    gut: j.gut ? { dir: j.gut.dir, conf: j.gut.conf, kind: j.gut.kind } : null,
  });
}
export function resultMemo(j) {
  return JSON.stringify({
    app: 'castellan-filter', v: 1, kind: 'result', plan: j.planSig,
    outcome: j.outcome, R: j.resultR,
  });
}
