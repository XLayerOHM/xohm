// xOHM: static site + read-only API. Every number is read from XOhmReserve on X Layer; this server holds no funds, no keys and no ledger.
// Stakers and activity come from contract storage, not event logs, so any node can serve them.
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'client');
const PORT = process.env.PORT || 8418;
const NET = process.env.CHAIN === 'testnet'
  ? { chainId: 1952, name: 'X Layer Testnet', rpc: ['https://testrpc.xlayer.tech/terigon'], explorer: 'https://web3.okx.com/explorer/x-layer-testnet/evm' }
  : { chainId: 196, name: 'X Layer', rpc: ['https://rpc.xlayer.tech', 'https://xlayerrpc.okx.com'], explorer: 'https://web3.okx.com/explorer/x-layer/evm' };
const RPCS = process.env.RPC_URL ? [process.env.RPC_URL] : NET.rpc;
const addr = (v) => (/^0x[0-9a-fA-F]{40}$/.test(v || '') ? v.toLowerCase() : '');
const RESERVE = addr(process.env.RESERVE_ADDR || '');
let XOHM = addr(process.env.XOHM_ADDR || '0x93382a0ff6c2d7a6371d8ee21e0d5430b613695f'); // with a reserve set, the token is read from it, so the reserve must be deployed for this token
const SITE = (process.env.SITE_URL || 'https://xlayerohm.xyz').replace(/\/+$/, '');

const config = () => ({ chainId: NET.chainId, chainName: NET.name, rpcUrl: process.env.PUBLIC_RPC_URL || RPCS[0], explorer: NET.explorer, reserve: RESERVE, mint: XOHM, treasury: (M && M.treasuryAddr) || addr(process.env.TREASURY_WALLET || '0x658F23399e228A4769F32eE398AE651128886C18'), x: process.env.X_URL || 'https://x.com/XLayerOHM', github: process.env.GITHUB_URL || 'https://github.com/XLayerOHM/xohm' });

// ---------- JSON-RPC (reads go out in batches; the next node is tried if one fails) ----------
let rid = 0, node = 0;
const CHUNK = 10;
async function post(calls) {
  let err;
  for (let k = 0; k < RPCS.length; k++) {
    try {
      const body = calls.map(([method, params]) => ({ jsonrpc: '2.0', id: ++rid, method, params }));
      const r = await fetch(RPCS[node % RPCS.length], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      const j = await r.json(); if (!Array.isArray(j)) throw new Error((j.error && j.error.message) || 'rpc');
      const by = new Map(j.map((x) => [x.id, x]));
      return body.map((b) => { const x = by.get(b.id); if (!x || x.error || x.result == null) throw new Error((x && x.error && x.error.message) || 'rpc'); return x.result; });
    } catch (e) { err = e; node++; }
  }
  throw err;
}
async function batch(calls) { const parts = []; for (let i = 0; i < calls.length; i += CHUNK) parts.push(post(calls.slice(i, i + CHUNK))); return (await Promise.all(parts)).flat(); }
const pad = (h) => String(h).replace(/^0x/, '').padStart(64, '0');
const enc = (sel, ...a) => '0x' + sel + a.map((x) => pad(typeof x === 'number' ? x.toString(16) : x)).join('');
const read = (to, data, at = 'latest') => ['eth_call', [{ to, data }, at]];
const big = (h) => BigInt(!h || h === '0x' ? 0 : h);
const words = (h) => (h.slice(2).match(/.{64}/g) || []).map((w) => BigInt('0x' + w));
const adr = (w) => '0x' + pad(w.toString(16)).slice(-40);
const S = {
  staked: '0b76619b', free: '1370128e', rate: '2c4e722e', index: '2986c0e5', epochNumber: 'f4145a83', nextEpoch: 'aea0e78b',
  bondOwed: '9233bcaa', bondsOpen: '4b58c535', bondPrice: 'd7ccfb0b', discountBps: '6c1f5633', vestSeconds: '8f77b8c8',
  maxPayout: 'e0176de8', priceUpdatedAt: 'b11c4eec', treasury: '61d027b3', nextReward: '6da4fe26', stakerCount: 'dff69787', xohm: '309dcb14',
};
const F = { balanceOf: '70a08231', claimable: '402914f5', totalSupply: '18160ddd', bondsOf: '9570370f', heldUntil: '1d42f2a6', tape: '0919f846', stakers: 'ebf65aa5' };
const KIND = ['stake', 'unstake', 'bond', 'claim'], PAGE = 500, MAX_PAGES = 20;
const num = (b) => Number(b) / 1e18;
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);

// ---------- prices (cached): OKB from OKX, xOHM from its X Layer pools on GeckoTerminal ----------
const px = { okb: 0, xohm: 0, mcap: 0, at: 0 };
async function prices() {
  if (Date.now() - px.at < 30000) return px; px.at = Date.now();
  const get = async (u) => (await fetch(u, { signal: AbortSignal.timeout(6000) })).json();
  await Promise.all([
    get('https://www.okx.com/api/v5/market/ticker?instId=OKB-USDT').then((j) => { px.okb = +j.data[0].last || px.okb; }).catch(() => {}),
    XOHM && NET.chainId === 196 ? get('https://api.geckoterminal.com/api/v2/networks/x-layer/tokens/' + XOHM).then((j) => { const a = j.data.attributes; px.xohm = +a.price_usd || px.xohm; px.mcap = +(a.market_cap_usd || a.fdv_usd) || px.mcap; }).catch(() => {}) : null,
  ]);
  return px;
}

// ---------- metrics ----------
let M = null, mAt = 0, busy = null;
function metrics() {
  if (M && Date.now() - mAt < 4000) return M;
  if (!busy) busy = build().finally(() => (busy = null));
  if (M) { busy.catch((e) => console.error('metrics', e.message)); if (Date.now() - mAt < 30000) return M; }
  return busy;
}
async function build() {
  if (!RESERVE) { const [P, [h]] = await Promise.all([prices(), batch([['eth_blockNumber', []]])]); M = { live: false, chain: NET.name, block: Number(h), mint: XOHM, price: P.xohm, marketCap: P.mcap }; mAt = Date.now(); return M; }
  // every read is pinned to one block, so the balance sheet always adds up
  const [tokH, blk] = await batch([read(RESERVE, '0x' + S.xohm), ['eth_getBlockByNumber', ['latest', false]]]);
  if (!XOHM) XOHM = adr(big(tokH));
  const at = blk.number, keys = Object.keys(S);
  const [res, P] = await Promise.all([batch([...keys.map((k) => read(RESERVE, '0x' + S[k], at)), read(XOHM, enc(F.balanceOf, RESERVE), at), read(XOHM, '0x' + F.totalSupply, at), read(RESERVE, '0x' + F.tape, at)]), prices()]);
  const v = {}; keys.forEach((k, i) => (v[k] = big(res[i])));
  const [heldH, supH, tapeH] = res.slice(keys.length);
  const now = Number(blk.timestamp), treasury = adr(v.treasury), count = Number(v.stakerCount);
  const pages = Math.min(MAX_PAGES, Math.ceil(count / PAGE));
  const more = await batch([['eth_getBalance', [treasury, at]], ...Array.from({ length: pages }, (_, i) => read(RESERVE, enc(F.stakers, i * PAGE, PAGE), at))]);
  const treOkb = num(big(more[0])), list = [];
  for (const h of more.slice(1)) { const w = words(h), n = Number(w[2]), o = Number(w[1]) / 32 + 1; for (let i = 0; i < n; i++) list.push([adr(w[3 + i]), w[o + i]]); }
  list.sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0));
  const t = words(tapeH), tape = [];
  for (let i = 0; i < Number(t[1]); i++) { const [who, kind, time, amount, okb] = t.slice(2 + i * 5, 7 + i * 5); tape.push({ w: short(adr(who)), addr: adr(who), type: KIND[Number(kind)], amount: num(amount), okb: num(okb), t: Number(time) * 1000 }); }
  const rate = Number(v.rate) / 1e6, rebaseSec = 28800, staked = num(v.staked), free = num(v.free), sup = num(big(supH));
  const perOkb = num(v.bondPrice), disc = Number(v.discountBps) / 10000, fresh = now <= Number(v.priceUpdatedAt) + 86400;
  M = {
    live: true, chain: NET.name, block: Number(at), now, reserve: RESERVE, mint: XOHM, treasuryAddr: treasury,
    rate, rebaseSec, apy: free > 0 ? (Math.pow(1 + rate, 1095) - 1) * 100 : 0, index: num(v.index), epoch: Number(v.epochNumber), nextRebaseIn: Math.max(0, Number(v.nextEpoch) - now),
    totalStaked: staked, free, held: num(big(heldH)), bondOwed: num(v.bondOwed), nextReward: num(v.nextReward), supply: sup, stakingRatio: sup ? staked / sup : 0,
    runwayDays: staked * rate > 0 ? Math.log(1 + free / staked) / Math.log(1 + rate) / 3 : null, // compounding, if nobody else joins
    maxGrowth: staked > 0 ? 1 + free / staked : null,
    treasuryOkb: treOkb, treasury: treOkb * P.okb, price: P.xohm, marketCap: P.mcap || P.xohm * sup,
    bonds: [{ open: v.bondsOpen === 1n && fresh && perOkb > 0, discount: disc, xohmPerOkb: perOkb, marketPerOkb: perOkb * (1 - disc), price: perOkb && P.okb ? P.okb / perOkb : 0, vestDays: Number(v.vestSeconds) / 86400, maxPayout: num(v.maxPayout) }],
    stakers: count, tape,
    leaderboard: list.slice(0, 8).map(([a, s]) => { const x = num((s * v.index) / 10n ** 18n); return { wallet: short(a), staked: x, share: staked ? x / staked : 0 }; }),
  };
  mAt = Date.now(); return M;
}

async function account(w) {
  if (!RESERVE || !addr(w)) return { error: 'bad wallet' };
  const m = await metrics();
  const r = await batch([read(RESERVE, enc(F.balanceOf, w)), read(XOHM, enc(F.balanceOf, w)), read(RESERVE, enc(F.claimable, w)), read(RESERVE, enc(F.bondsOf, w)), read(RESERVE, enc(F.heldUntil, w)), ['eth_getBalance', [w, 'latest']], ['eth_getBlockByNumber', ['latest', false]]]);
  const now = Number(r[6].timestamp), d = words(r[3]), bonds = [];
  for (let i = 0; i < Number(d[1] || 0n) && i < 200; i++) {
    const [p, c, start, end] = d.slice(2 + i * 4, 6 + i * 4), payout = num(p), claimed = num(c), pct = end > start ? Math.min(1, Math.max(0, (now - Number(start)) / Number(end - start))) : 1;
    if (c < p) bonds.push({ payout, claimed, pct, claimable: Math.max(0, payout * pct - claimed), end: Number(end) });
  }
  // exact wei strings go to the MAX button, so nothing is lost to float rounding
  return { staked: num(big(r[0])), stakedWei: big(r[0]).toString(), index: m.index, wallet: num(big(r[1])), walletWei: big(r[1]).toString(), claimable: num(big(r[2])), okb: num(big(r[5])), heldFor: Math.max(0, Number(big(r[4])) - now), bonds };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const PAGES = { '/': '/landing.html', '/app': '/index.html', '/docs': '/docs.html' };
const json = (res, o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };

http.createServer(async (req, res) => {
  let url; try { url = new URL(req.url, 'http://x'); url.pathname = decodeURIComponent(url.pathname); } catch (_) { res.writeHead(400); return res.end(); }
  try {
    if (url.pathname === '/api/config') return json(res, config());
    if (url.pathname === '/api/metrics') return json(res, await metrics());
    if (url.pathname === '/api/account') return json(res, await account(url.searchParams.get('w') || ''));
  } catch (e) { console.error(url.pathname, e.message); return json(res, { error: 'X Layer is not answering, retrying' }, 502); }
  const file = path.normalize(path.join(ROOT, PAGES[url.pathname] || url.pathname));
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    const ext = path.extname(file);
    if (ext === '.html') { const h = String(req.headers.host || ''); buf = buf.toString().replaceAll('__SITE__', SITE || (/^[\w.:-]+$/.test(h) ? 'https://' + h : '')); } // share tags need absolute links
    res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
}).listen(PORT, () => console.log(`xOHM on http://localhost:${PORT} (${NET.name})`));
