// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// four-in-a-row online relay, finto Firebase semantica RTDB vera, diretto off.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try { localStorage.setItem('four-in-a-row:muted', 'true'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(3000);

  const info = async p => p.evaluate(() => ({
    hudTurn: document.getElementById('hud-turn').textContent,
    hudScore: document.getElementById('hud-score').textContent,
    hudLeft: document.getElementById('hud-left').textContent,
    result: document.getElementById('result').textContent,
    red: document.querySelectorAll('#board .disc.p1:not(.ghost)').length,
    yellow: document.querySelectorAll('#board .disc.p2:not(.ghost)').length,
    win: document.querySelectorAll('#board .cell.win').length,
    cols: document.querySelectorAll('#board .col').length,
    panel: !document.getElementById('overlay').classList.contains('hidden'),
    ovName: document.getElementById('ov-name').textContent,
    ovText: document.getElementById('ov-text').textContent,
    primary: document.getElementById('ov-primary').textContent,
  }));
  const show = async label => console.log(label, 'HOST', JSON.stringify(await info(host)), 'GUEST', JSON.stringify(await info(guest)));
  await show('join');

  async function waitFor(fn, label, timeout = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(200); }
    console.log('TIMEOUT', label); await show(label);
    return false;
  }
  async function move(page, c, expectTotal, label) {
    await page.click(`#board .col[data-c="${c}"]`);
    return waitFor(async () => {
      const h = await info(host), g = await info(guest);
      return h.red + h.yellow === expectTotal && g.red + g.yellow === expectTotal;
    }, label + ' col ' + c);
  }
  // match1: host red bottom cols 0-3, guest yellow col 6 x3
  let ok1 = true, total = 0;
  const seq1 = [[host,0],[guest,6],[host,1],[guest,6],[host,2],[guest,6],[host,3]];
  for (const [p,c] of seq1) { total++; if (!await move(p,c,total,'match1')) { ok1 = false; break; } }
  const over1 = ok1 && await waitFor(async () => {
    const h = await info(host), g = await info(guest);
    return h.panel && g.panel && h.win === 4 && g.win === 4 && h.red === 4 && g.red === 4;
  }, 'match1 over');
  await show('match1 over');
  console.log('match1 ok', ok1 && over1);

  let ok2 = false;
  if (ok1 && over1) {
    await guest.click('#ov-primary');
    await sleep(800);
    await host.click('#ov-primary');
    const started = await waitFor(async () => {
      const h = await info(host), g = await info(guest);
      return !h.panel && !g.panel && h.red + h.yellow === 0 && g.red + g.yellow === 0
        && /your turn/.test(g.hudTurn) && /red/.test(g.hudLeft) && /Move 1/.test(g.hudLeft);
    }, 'rematch start guest red');
    await show('rematch');
    console.log('rematch started guest red first:', started);
    if (started) {
      ok2 = true; total = 0;
      const seq2 = [[guest,0],[host,6],[guest,1],[host,6],[guest,2],[host,6],[guest,3]];
      for (const [p,c] of seq2) { total++; if (!await move(p,c,total,'match2')) { ok2 = false; break; } }
      const over2 = ok2 && await waitFor(async () => {
        const h = await info(host), g = await info(guest);
        return h.panel && g.panel && h.win === 4 && g.win === 4 && h.red === 4 && g.red === 4;
      }, 'match2 over');
      await show('match2 over');
      ok2 = ok2 && over2;
      console.log('match2 ok', ok2);
    }
  }
  console.log('--- ERROR LOGS (' + logs.length + ') ---');
  logs.slice(0, 15).forEach(l => console.log(l));
  await browser.close(); server.close();
  process.exit(logs.length || !ok1 || !ok2 ? 2 : 0);
})().catch(e => { console.error('SCRIPT FAIL', e.message); logs.slice(0, 15).forEach(l => console.log(l)); process.exit(1); });
