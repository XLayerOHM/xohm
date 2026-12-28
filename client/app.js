// xOHM (3,3) app on X Layer: metrics + live rebase from /api/metrics (read from chain), actions signed by your wallet against XOhmReserve.
(function () {
  const $ = (id) => document.getElementById(id);
  const SEL = { allowance: 'dd62ed3e', approve: '095ea7b3', stake: 'a694fc3a', unstake: '2e17de78', unstakeAll: '35322f37', bond: '9940686e', claim: '4e71d92d', rebase: 'af14052c' };
  let M = null, A = null, CFG = null, wallet = localStorage.getItem('xohm_w') || '';
  let anchor = null, stakeMode = 'stake';
  const isW = (s) => /^0x[a-fA-F0-9]{40}$/.test(s || '');
  const commas = (n, d) => Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  const px = (n) => !(n > 0) ? '0' : n >= 1 ? n.toFixed(2) : n >= 0.01 ? n.toFixed(4) : n.toFixed(Math.min(12, 2 - Math.floor(Math.log10(n))));
  const money = (n) => '$' + (n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n.toFixed(2));
  const tok = (n) => n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? commas(n, 0) : commas(n, 2);
  const pct = (n) => (n * 100).toLocaleString('en-US', { maximumFractionDigits: n < 0.01 ? 3 : 2 }) + '%';
  const fitApy = (el, n) => { if (!el) return; const t = commas(n, 0) + '%'; el.textContent = t; if (!el.dataset.px) el.dataset.px = parseFloat(getComputedStyle(el).fontSize) || 28; const base = +el.dataset.px; el.style.fontSize = t.length > 12 ? Math.max(17, Math.round(base * 12 / t.length * 1.25)) + 'px' : ''; el.style.overflowWrap = 'anywhere'; };
  const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
  const hms = (s) => { s = Math.max(0, Math.floor(s)); return Math.floor(s / 3600) + ':' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  function toast(t, err) { const e = $('toast'); e.textContent = t; e.className = 'toast show' + (err ? ' err' : ''); clearTimeout(e._t); e._t = setTimeout(() => (e.className = 'toast'), 3600); }

  // ---- views ----
  function show(v) { document.querySelectorAll('.tab[data-view]').forEach((x) => x.classList.toggle('on', x.dataset.view === v)); ['dash', 'stake', 'bond', 'calc'].forEach((s) => $(s).classList.toggle('hide', s !== v)); if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v); scrollTo(0, 0); }
  addEventListener('hashchange', () => { const v = location.hash.slice(1); if (['dash', 'stake', 'bond', 'calc'].includes(v)) show(v); });
  if (['stake', 'bond', 'calc'].includes(location.hash.slice(1))) show(location.hash.slice(1));

  // ---- wallet (EIP-6963; OKX Wallet, MetaMask, Rabby, Trust first) ----
  function renderWallet() { const b = $('connectBtn'); if (wallet) { b.textContent = short(wallet); b.classList.add('connected'); b.title = 'Disconnect'; } else { b.textContent = 'Connect'; b.classList.remove('connected'); b.title = ''; } }
  function setWallet(a) {
    if (a && isW(a)) { wallet = a; localStorage.setItem('xohm_w', a); renderWallet(); loadAccount(); }
    else { wallet = ''; A = null; localStorage.removeItem('xohm_w'); renderWallet(); ['yStaked', 'yBalance', 'yNext'].forEach((id) => ($(id).textContent = '—')); renderYourBonds(); }
  }
  const WALLETS = new Map(); let chosen = null;
  window.addEventListener('eip6963:announceProvider', (e) => { const { info, provider } = e.detail || {}; if (info && provider) WALLETS.set(info.uuid, { info, provider }); });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  function legacy() { const w = window.ethereum || window.okxwallet; if (!w) return []; const list = [...(w.providers && w.providers.length ? w.providers : [w])]; if (window.okxwallet && !list.includes(window.okxwallet) && !list.some((p) => p.isOkxWallet || p.isOKExWallet)) list.unshift(window.okxwallet);
    return list.map((p) => { const [name, rdns] = p === window.okxwallet || p.isOkxWallet || p.isOKExWallet ? ['OKX Wallet', 'com.okex.wallet'] : p.isTrust || p.isTrustWallet ? ['Trust Wallet', 'com.trustwallet.app'] : p.isRabby ? ['Rabby', 'io.rabby'] : p.isMetaMask ? ['MetaMask', 'io.metamask'] : ['Browser wallet', 'legacy']; return { info: { name, rdns, icon: '' }, provider: p }; }); }
  const rank = (w) => { const i = [/okx|okex/i, /metamask/i, /rabby/i, /trust/i].findIndex((r) => r.test(w.info.rdns + w.info.name)); return i < 0 ? 4 : i; };
  function wallets() { const all = WALLETS.size ? [...WALLETS.values()] : legacy(); return all.sort((a, b) => rank(a) - rank(b)); }
  const EVM = () => chosen || null;
  const RABBY_ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#7084ff"/><path d="M8 19c0-5 4-9 10-9 4 0 6 2 6 4 0 3-4 3-8 3h-2c2 2 5 3 8 2-1 3-4 5-8 5-4 0-6-2-6-5z" fill="#fff"/></svg>');
  const MM_ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#f6851b"/><path d="M7 8l8 6-1.5-3.6zM25 8l-8 6 1.5-3.6zM9 20l2 4 4-1zM23 20l-2 4-4-1zM11 15l5 2 5-2-1 4h-8z" fill="#fff"/></svg>');
  const OKX_ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#000"/><path d="M7 7h6v6H7zM19 7h6v6h-6zM13 13h6v6h-6zM7 19h6v6H7zM19 19h6v6h-6z" fill="#fff"/></svg>');
  const TW_ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0500ff"/><path d="M16 6l9 3c0 9-3 14-9 17-6-3-9-8-9-17z" fill="#fff"/></svg>');
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
  function menu() { const ws = wallets(), out = [];
    const has = (re) => ws.find((w) => re.test(w.info.rdns + ' ' + w.info.name));
    const known = [
      [/okx|okex/i, 'OKX Wallet', OKX_ICON, mobile ? 'https://web3.okx.com/download?deeplink=' + encodeURIComponent('okx://wallet/dapp/url?dappUrl=' + encodeURIComponent(location.href)) : 'https://web3.okx.com/download'],
      [/trust/i, 'Trust Wallet', TW_ICON, 'https://trustwallet.com/download'],
      [/metamask/i, 'MetaMask', MM_ICON, mobile ? 'https://metamask.app.link/dapp/' + location.host + location.pathname : 'https://metamask.io/download/'],
      [/rabby/i, 'Rabby', RABBY_ICON, 'https://rabby.io'],
    ];
    const used = new Set();
    for (const [re, name, icon, install] of known) { const w = has(re); if (w) { used.add(w); out.push({ ...w, info: { ...w.info, icon: w.info.icon || icon } }); } else out.push({ info: { name, icon }, install }); }
    for (const w of ws) if (!used.has(w)) out.push({ ...w, info: { ...w.info, icon: w.info.icon || '/mark.svg' } }); return out; }
  function pick() { return new Promise((res) => { const ws = menu();
    const m = document.createElement('div'); m.className = 'wpick'; m.innerHTML = '<div class="wbox2"><div class="pt">Connect a wallet</div><div class="psub">xOHM runs on X Layer. Gas is paid in OKB.</div>' + ws.map((w, i) => '<button data-i="' + i + '"><img src="' + esc(w.info.icon) + '" alt="">' + esc(w.info.name) + (w.install ? '<span class="inst">' + (mobile && /MetaMask|OKX/.test(w.info.name) ? 'open app' : 'install') + ' ↗</span>' : '<span class="inst ok">detected</span>') + '</button>').join('') + '<button class="cx">Cancel</button></div>';
    document.body.appendChild(m); m.onclick = (e) => { const bt = e.target.closest('button'); if (!bt && e.target !== m) return; m.remove(); const w = bt && bt.dataset.i != null ? ws[+bt.dataset.i] : null;
      if (w && w.install) { window.open(w.install, '_blank', 'noopener'); return res(null); } res(w); }; }); }
  async function connect() {
    const w = await pick(); if (!w) return false; chosen = w.provider;
    try { const acc = await chosen.request({ method: 'eth_requestAccounts' }); if (acc && isW(acc[0])) { setWallet(acc[0]); toast('Connected ' + w.info.name + ' ' + short(acc[0])); ensureChain().catch(() => {}); if (chosen.on) chosen.on('accountsChanged', (a) => setWallet(a && a[0])); return true; } }
    catch (e) { chosen = null; toast('Connection rejected', true); } return false;
  }
  $('connectBtn').onclick = async () => { if (wallet) { setWallet(''); chosen = null; toast('Wallet disconnected'); return; } await new Promise((r) => setTimeout(r, 60)); connect(); };
  setTimeout(async () => { if (!wallet) return; const w = wallets()[0]; if (!w) return; try { const a = await w.provider.request({ method: 'eth_accounts' }); if (a && a.map((x) => x.toLowerCase()).includes(wallet.toLowerCase())) chosen = w.provider; } catch (e) {} }, 400);
  renderWallet();

  async function ensureChain() {
    if (!EVM()) throw new Error('reconnect your wallet to continue');
    if (!CFG) await loadConfig(); const idHex = '0x' + (+CFG.chainId).toString(16);
    const cur = await EVM().request({ method: 'eth_chainId' }); if (cur === idHex) return;
    try { await EVM().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: idHex }] }); }
    catch (e) { try { await EVM().request({ method: 'wallet_addEthereumChain', params: [{ chainId: idHex, chainName: CFG.chainName, nativeCurrency: { name: 'OKB', symbol: 'OKB', decimals: 18 }, rpcUrls: [CFG.rpcUrl], blockExplorerUrls: [CFG.explorer] }] }); }
      catch (e2) { throw new Error('switch your wallet to X Layer (chain ' + CFG.chainId + ') to continue'); } }
  }

  // ---- fetch ----
  async function loadConfig() { try { CFG = await (await fetch('/api/config')).json(); for (const [k, v] of [['x', CFG.x], ['gh', CFG.github]]) document.querySelectorAll('[data-' + k + ']').forEach((a) => { if (v) { a.href = v; a.hidden = false; } }); } catch (e) {} }
  async function loadMetrics() { try { const m = await (await fetch('/api/metrics')).json(); if (m.error) return; M = m; reanchor(); renderMetrics(); renderBonds(); renderAccount(); } catch (e) {} }
  async function loadAccount() { if (!isW(wallet) || !M || !M.live) return; try { const a = await (await fetch('/api/account?w=' + wallet)).json(); if (a.error) return; A = a; A.at = Date.now(); reanchor(); renderAccount(); renderYourBonds(); } catch (e) {} }
  function reanchor() { if (!M || !M.live) return; anchor = { index: M.index, nextIn: M.nextRebaseIn, t: Date.now(), shares: A && A.staked ? A.staked / A.index : 0, totalStaked: M.totalStaked }; }

  // ---- render ----
  function roiRows() { const roi = (d) => grow(d) - 1; fitApy($('yApy'), M.apy); $('yRoi5').textContent = '+' + pct(roi(5)); $('yRoi7').textContent = '+' + pct(roi(7)); $('yRoi30').textContent = '+' + pct(roi(30)); $('yLast').textContent = lasts(); }
  const grow = (d) => Math.min(M.maxGrowth || Infinity, Math.pow(1 + M.rate, (d * 86400) / M.rebaseSec)); // never more than the pool holds
  const lasts = () => M.runwayDays == null ? '—' : M.runwayDays >= 365 ? (M.runwayDays / 365).toFixed(1) + ' yr' : M.runwayDays >= 1 ? Math.round(M.runwayDays) + ' days' : (M.runwayDays * 24).toFixed(1) + ' h';
  function renderMetrics() {
    if (!M) return;
    if (M.mint) { const bar = $('ca'); bar.classList.remove('pre'); $('caV').textContent = M.mint; $('caCopy').style.display = ''; bar.href = (CFG ? CFG.explorer : 'https://web3.okx.com/explorer/x-layer/evm') + '/token/' + M.mint; bar.target = '_blank'; }
    $('mPrice').textContent = M.price ? '$' + px(M.price) : '—'; $('mMc').textContent = M.marketCap ? 'mcap ' + money(M.marketCap) : 'once the pool is live';
    if (!M.live) { M.rate = 0.01; M.rebaseSec = 28800; M.apy = (Math.pow(1.01, 1095) - 1) * 100; fitApy($('mApy'), M.apy); $('mApyNote').textContent = 'At the current rate of 1% every 8 hours, while rewards last'; roiRows(); calc(); return; }
    fitApy($('mApy'), M.apy); $('mApyNote').textContent = !(M.free > 0) ? 'The reward pool is empty. Rebases start paying when it is loaded.' : '+' + (M.rate * 100).toFixed(2) + '% every 8 hours, compounding while rewards last';
    $('mTreasury').textContent = M.treasury ? money(M.treasury) : M.treasuryOkb.toFixed(3) + ' OKB'; $('mBacking').textContent = M.treasuryOkb.toFixed(4) + ' OKB';
    $('mRatio').textContent = pct(M.stakingRatio) + ' of supply' + ', ' + M.stakers + (M.stakers === 1 ? ' staker' : ' stakers');
    $('mRunway').textContent = lasts();
    $('mFree').textContent = 'of rewards at this rate';
    $('mEpoch').textContent = M.epoch; $('mNextRw').textContent = '+' + tok(M.nextReward) + ' xOHM';
    $('bHeld').textContent = tok(M.held); $('bStk').textContent = tok(M.totalStaked); $('bOwed').textContent = tok(M.bondOwed); $('bFree').textContent = tok(M.free);
    if (CFG) { $('resLink').href = CFG.explorer + '/address/' + M.reserve; $('resLink').textContent = 'View on the explorer'; }
    roiRows();
    if (M.leaderboard && M.leaderboard.length) { $('lbPanel').style.display = 'block'; $('lbRows').innerHTML = M.leaderboard.map((b, i) => `<div class="row"><span><span class="rk">${i + 1}</span> <b class="mono">${b.wallet}</b></span><span><b class="tl">${tok(b.staked)} xOHM</b> <span class="mut">${pct(b.share)}</span></span></div>`).join(''); }
    $('stBar').style.width = Math.min(100, M.stakingRatio * 100).toFixed(2) + '%'; $('stRatioLbl').textContent = pct(M.stakingRatio) + ' staked';
    if (M.tape && M.tape.length) { const ago = (t) => { if (!t) return ''; const s = Math.max(1, (Date.now() - t) / 1000); return s < 60 ? Math.floor(s) + 's' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'; };
      const lab = { stake: ['Stake', 'up'], unstake: ['Unstake', 'dn'], bond: ['Bond', 'ac'], claim: ['Claim', 'ac'] };
      $('stRows').innerHTML = M.tape.map((e) => { const [l, c] = lab[e.type] || [e.type, '']; const amt = e.type === 'bond' ? e.okb.toFixed(4) + ' OKB → ' + tok(e.amount) : tok(e.amount); return `<div class="trow"><span class="side ${c}">${l}</span><span class="mono">${e.w}</span><span class="mono r">${amt} xOHM</span><a class="r" href="${CFG ? CFG.explorer : ''}/address/${e.addr}" target="_blank" rel="noopener">${ago(e.t)}</a></div>`; }).join(''); }
    calc();
    $('preStake').style.display = 'none';
  }
  $('caCopy').onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (!M || !M.mint) return; navigator.clipboard && navigator.clipboard.writeText(M.mint); $('caCopy').textContent = 'Copied'; setTimeout(() => ($('caCopy').textContent = 'Copy'), 1200); };
  function renderAccount() { if (!A || !M || !M.live) return; $('yBalance').textContent = tok(A.wallet) + ' xOHM'; $('yNext').textContent = '+' + (A.staked * M.rate).toFixed(4) + ' xOHM'; }
  let bondDrawn = '';
  function renderBonds() {
    if (!M || !M.live) { $('bondCards').innerHTML = '<div class="note" style="margin-top:0">Bonds open when the contract goes live on X Layer.</div>'; return; }
    const b = M.bonds[0], key = [b.open, b.xohmPerOkb, b.discount, b.assetUsd, M.price].join('|'); if (key === bondDrawn) return; bondDrawn = key;
    const typed = ($('bondAmt_okb') || {}).value || '';
    $('bondCards').innerHTML = `
      <div class="bond"><div class="bh"><span class="asset okb">O</span><h3>OKB</h3><div class="disc">${b.open ? (b.discount * 100).toFixed(1) + '% off' : 'Closed'}</div></div>
        <div class="br"><span>Vesting</span><b>${+b.vestDays.toFixed(2)} days, linear</b></div><div class="br"><span>Largest bond</span><b>${tok(b.maxPayout)} xOHM</b></div>
        <div class="br"><span>Bond rate</span><b class="mono">${tok(b.xohmPerOkb)} xOHM / OKB</b></div>
        <div class="br"><span>Market rate</span><b class="mono">${tok(b.marketPerOkb)} xOHM / OKB</b></div>
        <div class="br"><span>Bond price</span><b class="mono">${b.price ? '$' + px(b.price) : '—'}${M.price ? ' <span class="mut">vs $' + px(M.price) + '</span>' : ''}</b></div>
        <div class="br"><span>You receive</span><b class="mono tl" id="bondOut_okb">—</b></div>
        <div class="bf"><input id="bondAmt_okb" type="text" inputmode="decimal" placeholder="OKB amount" value="${typed}"><button data-bond="okb" ${b.open ? '' : 'disabled'}>Bond</button></div>
      </div>
      <div class="bond"><div class="bh"><span class="asset whype">%</span><h3>How the quote works</h3></div>
        <div class="psub" style="margin-top:0">The bond rate is the market rate divided by one minus the discount. The market rate is posted to the contract and expires after 24 hours, so an old quote closes the market by itself. Your payout is reserved in the contract the moment you bond, and the owner cannot withdraw it.</div></div>`;
    const el = $('bondAmt_okb'), out = () => { const v = parseFloat(el.value) || 0; $('bondOut_okb').textContent = v > 0 ? tok(v * b.xohmPerOkb) + ' xOHM' : '—'; }; el.addEventListener('input', out); out();
    $('bondCards').querySelector('[data-bond]').addEventListener('click', doBond);
  }
  function renderYourBonds() {
    if (!A) { $('yourBonds').innerHTML = '<div class="psub">Connect your wallet to see your bonds.</div>'; return; }
    if (!A.bonds || !A.bonds.length) { $('yourBonds').innerHTML = '<div class="psub">No active bonds yet.</div>'; return; }
    $('yourBonds').innerHTML = A.bonds.map((b) => `<div class="yb"><span>OKB bond, <b class="mono">${tok(b.payout)}</b> xOHM</span><div class="prog"><i style="width:${(b.pct * 100).toFixed(0)}%"></i></div><span class="tl mono"><b>${tok(b.claimable)}</b> claimable</span></div>`).join('') +
      '<div class="brow"><button class="btn primary" id="claimBtn">Claim ' + tok(A.claimable) + ' xOHM</button></div>';
    $('claimBtn').onclick = () => send(CFG.reserve, enc(SEL.claim), 0n, 'Claim');
  }

  // ---- transactions ----
  const pad = (h) => String(h).replace(/^0x/, '').padStart(64, '0');
  const enc = (sel, ...a) => '0x' + sel + a.map((x) => pad(typeof x === 'bigint' ? x.toString(16) : x)).join('');
  const units = (amt, dec = 18) => { const s = String(amt).trim(); if (!/^\d*\.?\d*$/.test(s) || !s || s === '.') return 0n; const [i, f = ''] = s.split('.'); return BigInt(i || '0') * 10n ** BigInt(dec) + BigInt((f + '0'.repeat(dec)).slice(0, dec) || '0'); };
  async function rpc(method, params) { const r = await fetch(CFG.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; }
  async function ready() { if (!M || !M.live) { toast('XOhmReserve is not live on X Layer yet', true); return false; } if (!wallet || !EVM()) { if (!(await connect())) return false; } await ensureChain(); return true; }
  async function send(to, data, value = 0n, label = 'Transaction') {
    try {
      if (!(await ready())) return false;
      const hash = await EVM().request({ method: 'eth_sendTransaction', params: [{ from: wallet, to, data, value: '0x' + value.toString(16) }] });
      toast(label + ' sent · waiting for X Layer');
      for (let i = 0; i < 90; i++) { await new Promise((r) => setTimeout(r, 1500)); const rc = await rpc('eth_getTransactionReceipt', [hash]); if (rc) { if (rc.status !== '0x1') throw new Error(label + ' reverted'); toast(label + ' confirmed on X Layer'); setTimeout(() => { loadMetrics(); loadAccount(); }, 600); return true; } }
      throw new Error(label + ' not confirmed yet, refresh in a minute');
    } catch (e) { toast(e && e.message ? e.message.slice(0, 140) : 'transaction rejected', true); return false; }
  }
  $('segStake').onclick = () => { stakeMode = 'stake'; $('segStake').classList.add('on'); $('segUnstake').classList.remove('on'); $('stakeBtn').textContent = 'Stake'; };
  $('segUnstake').onclick = () => { stakeMode = 'unstake'; $('segUnstake').classList.add('on'); $('segStake').classList.remove('on'); $('stakeBtn').textContent = 'Unstake'; };
  let maxAll = false;
  $('stakeMax').onclick = () => { if (!A) return; const v = BigInt(stakeMode === 'stake' ? A.walletWei : A.stakedWei), f = String(v % 10n ** 18n).padStart(18, '0').replace(/0+$/, ''); $('stakeAmt').value = v / 10n ** 18n + (f ? '.' + f : ''); maxAll = stakeMode === 'unstake'; };
  $('stakeAmt').addEventListener('input', () => (maxAll = false));
  $('stakeBtn').onclick = async () => {
    const raw = $('stakeAmt').value, w = units(raw); if (!w) return toast('enter an amount', true);
    if (!(await ready())) return;
    if (stakeMode === 'unstake' && A && A.heldFor - (Date.now() - A.at) / 1000 > 0) return toast('Unstaking opens in ' + hms(A.heldFor - (Date.now() - A.at) / 1000), true);
    if (stakeMode === 'stake') {
      const al = BigInt(await rpc('eth_call', [{ to: M.mint, data: enc(SEL.allowance, wallet, CFG.reserve) }, 'latest']) || 0);
      if (al < w && !(await send(M.mint, enc(SEL.approve, CFG.reserve, w), 0n, 'Approval'))) return;
      if (await send(CFG.reserve, enc(SEL.stake, w), 0n, 'Stake')) { $('stakeAmt').value = ''; toast('Staked ' + tok(+raw) + ' xOHM'); }
    } else if (await send(CFG.reserve, maxAll ? enc(SEL.unstakeAll) : enc(SEL.unstake, w), 0n, 'Unstake')) { $('stakeAmt').value = ''; maxAll = false; }
  };
  async function doBond() {
    const b = M && M.bonds && M.bonds[0]; if (!b || !b.open) return toast('bonds are closed right now', true);
    const raw = ($('bondAmt_okb') || {}).value || '', w = units(raw); if (!w) return toast('enter an OKB amount', true);
    const quote = w * units(String(b.xohmPerOkb)) / 10n ** 18n, min = quote * 99n / 100n;
    if (b.maxPayout && Number(quote) / 1e18 > b.maxPayout) return toast('max per bond is ' + tok(b.maxPayout) + ' xOHM', true);
    if (await send(CFG.reserve, enc(SEL.bond, min), w, 'Bond')) { $('bondAmt_okb').value = ''; toast('Bonded ' + raw + ' OKB → ' + tok(Number(quote) / 1e18) + ' xOHM vesting'); }
  }
  $('rebaseBtn').onclick = () => send(CFG.reserve, enc(SEL.rebase), 0n, 'Rebase');

  // ---- live tick ----
  function tick() {
    if (!anchor || !M || !M.live) return; const nextIn = Math.max(0, anchor.nextIn - (Date.now() - anchor.t) / 1000), cds = nextIn > 0 ? hms(nextIn) : 'Ready';
    $('mRebase').textContent = cds; $('yRebase').textContent = nextIn > 0 ? hms(nextIn) : 'ready to call'; $('mIndex').textContent = anchor.index.toFixed(6);
    $('rebaseBtn').style.display = nextIn > 0 ? 'none' : '';
    $('mStaked').textContent = tok(anchor.totalStaked);
    if (A) $('yStaked').textContent = (anchor.shares * anchor.index).toFixed(4) + ' xOHM';
    $('ring').style.setProperty('--p', (1 - nextIn / M.rebaseSec) * 360 + 'deg');
    if (A) { const h = Math.max(0, A.heldFor - (Date.now() - A.at) / 1000); $('heldNote').textContent = A.staked && h > 0 ? 'Unstaking opens in ' + hms(h) : ''; }
  }
  function calc() { if (!M || !M.rate) return; const amt = parseFloat($('calcAmt').value) || 0, days = +$('calcDays').value; $('calcDaysL').textContent = days; $('calcPrice').textContent = M.price ? '$' + px(M.price) : '—';
    const out = amt * grow(days); $('calcOut').textContent = tok(out) + ' xOHM'; $('calcMult').textContent = (out / (amt || 1)).toFixed(2) + '× your stake'; $('calcUsd').textContent = M.price ? money(out * M.price) : '—'; $('calcProfit').textContent = M.price ? '+' + money((out - amt) * M.price) : '+' + tok(out - amt) + ' xOHM'; }
  $('calcAmt').addEventListener('input', calc); $('calcDays').addEventListener('input', calc);
  loadConfig().then(loadMetrics).then(() => { if (wallet) loadAccount(); });
  setInterval(loadMetrics, 6000); setInterval(() => { if (wallet) loadAccount(); }, 8000); renderYourBonds(); setInterval(tick, 250);
})();
