// Renders client/og.png from the live landing hero. node test/og.cjs (server on :8418)
const pp = require(process.env.PUPPETEER || 'puppeteer-core'), path = require('path');
setTimeout(() => process.exit(1), 40000).unref();
(async () => {
  const b = await pp.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });
  const p = await b.newPage(); await p.setViewport({ width: 1200, height: 630 });
  await p.goto('http://localhost:8418/', { waitUntil: 'load' });
  await p.addStyleTag({ content: 'header.top,.strip,section.s,.final,.foot,.hero .cta,.lede,.term .kv{display:none!important}.hero{height:630px!important;padding:120px 0 0!important}.lede{font-size:21px!important}.hero .wrap{grid-template-columns:1.2fr .8fr!important;padding:0 60px!important}h1{font-size:92px!important}' });
  await p.evaluate(() => dispatchEvent(new Event('resize'))); await new Promise((r) => setTimeout(r, 1200));
  await p.evaluate(() => { document.getElementById('tApy').textContent = '5,393,817%'; const s = document.querySelectorAll('.term .th span'); [...s].find((e) => /epoch/i.test(e.textContent) && (e.textContent = 'at launch')); }); await p.screenshot({ path: path.join(__dirname, '../client/og.png') }); await b.close(); process.exit();
})();
