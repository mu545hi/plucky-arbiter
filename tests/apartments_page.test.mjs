// Apartment mode on a phone, against a mocked Sheets API (made-up listings).
//   node tests/apartments_page.test.mjs      (needs the playwright package and its Chromium)
// Checks the lodging gestures (swipe, side and middle taps), the bottom bar, marks per plan / building,
// scores re-read after a save, plan changes (and the moved-row guard), pasted photo links, the
// bookmark's collector, failed saves and expired sign-in.
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const HERE = dirname(fileURLToPath(import.meta.url)), read = f => readFileSync(join(HERE, '..', f), 'utf8');
const OUT = process.env.SHOTS || join(HERE, 'shots'); mkdirSync(OUT, {recursive: true});
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? '  ok ' : '  FAIL'} ${msg}`); if (!ok) failed++; };
const id = n => String(n).repeat(32).slice(0, 32), url = n => `https://photos.zillowstatic.com/fp/${id(n)}-p_e.jpg`;
const T = 'Utility Score (Transit Groceries)', TD = 'Decision (Transit Groceries)';
const photos = [['Key', 'Photo ID', 'URL', 'Thumb', 'Label', 'Room', 'Class', 'Bath', 'Group', 'Twin', 'Also In', 'Flag', 'Plan'],
  ['zil:1', id(1), url(1), url(1), 'Living room', '', '', '', '', '', '', '', '?'],
  ['zil:1', id(2), url(2), url(2), 'Drawing <b>A</b>', '', '', '', '', '', '', 'Sliding panels', 'a'],
  ['zil:1', id(3), url(3), url(3), 'Lobby', '', '', '', '', '', '', '', '']];
const marks = [['Reviewer', 'Photo Key', 'Mark', 'At']];
function term(key, plan) {   // the sheet's Photo Term
  const now = new Map(); for (const [w, k, m] of marks.slice(1)) now.set(w + k, [k, m]);
  let t = 1;
  for (const [k, m] of now.values()) {
    const p = photos.find(r => r[0] + '|' + r[1] === k); if (!p || p[0] !== key || (p[12] !== '' && p[12] !== plan)) continue;
    if (m === 'strong dislike') t = 0; else if (m === 'weak dislike') t = Math.min(t, 0.7);
  }
  return t;
}
const sheet = {
  RENTALS: () => [['Name', 'Area', 'Decision', 'Utility Score', T, TD, 'Key', 'URL', 'All-in Min'],
    ['Alder', 'North', 'Rejected', '0', String(Math.round(80 * term('zil:1'))), 'Candidate', 'zil:1', 'https://www.zillow.com/x/1_zpid', '$1,500'],
    ['Birch', 'South', 'Candidate', '50', '50', 'Candidate', 'zil:2', 'https://www.zillow.com/x/2_zpid'],
    ['Cedar', 'South', 'Rejected', '5', '5', 'Rejected', 'zil:3', 'https://www.zillow.com/x/3_zpid']],
  RENTALS_PLANS: () => [['Plan', T, TD, 'Lowest Rent', 'Units', 'Notes', 'Bedroom Separation', 'Listing Key', 'Plan ID'],
    ['A1 1 bed', String(Math.round(90 * term('zil:1', 'a'))), 'Candidate', '$1,500', '101', '', 'Full wall', 'zil:1', 'a'],
    ['B2 1 bed', String(Math.round(60 * term('zil:1', 'b'))), 'Candidate', '$1,900', '', '', 'Unknown', 'zil:1', 'b']],
  RENTALS_PHOTOS: () => photos, RENTALS_MARKS: () => marks,
};
let mode = 'ok';
const browser = await chromium.launch();
const ctx = await browser.newContext({...devices['iPhone 13'], hasTouch: true, permissions: ['clipboard-read', 'clipboard-write']});
await ctx.addInitScript(() => { if (!sessionStorage.getItem('x')) { sessionStorage.setItem('x', 1); sessionStorage.setItem('pa_token', JSON.stringify({t: 'x', expires: Date.now() + 36e5})); localStorage.setItem('pa_reviewer', 'J'); } });
const svg = r => r.fulfill({contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450"><rect width="600" height="450" fill="#456"/></svg>'});
await ctx.route('https://pa.test/**', r => new URL(r.request().url()).pathname.endsWith('.js')
  ? r.fulfill({contentType: 'text/javascript', body: read('apartments.js')}) : r.fulfill({contentType: 'text/html', body: read('index.html')}));
await ctx.route('https://photos.zillowstatic.com/**', svg);
await ctx.route('https://accounts.google.com/**', r => r.fulfill({body: 'google'}));
const books = new Set();
await ctx.route('https://sheets.googleapis.com/**', r => {
  const q = r.request(), u = new URL(q.url()), path = decodeURIComponent(u.pathname);
  books.add(path.split('/')[3]);
  if (mode === '401') return r.fulfill({status: 401, json: {}});
  if (q.method() === 'POST') {
    if (mode === '500') return r.fulfill({status: 500, json: {error: {message: 'down'}}});
    const b = q.postDataJSON();
    if (path.endsWith(':append')) (path.includes('RENTALS_MARKS') ? marks : photos).push(...b.values);
    else for (const d of b.data) { const m = /^RENTALS_PHOTOS!M(\d+)$/.exec(d.range); photos[m[1] - 1][12] = d.values[0][0]; }
    return r.fulfill({json: {}});
  }
  return r.fulfill({json: {valueRanges: u.searchParams.getAll('ranges').map(g => {
    const all = sheet[g.split('!')[0].replace(/'/g, '')](), m = /!A(\d+):B\1$/.exec(g);
    return {values: m ? [all[m[1] - 1].slice(0, 2)] : all};
  })}});
});
const page = await ctx.newPage();
page.on('pageerror', e => { console.log('  page error:', e.message); failed++; });
const now = () => page.evaluate(() => items[pos]?.photo.id), text = s => page.locator(s).innerText();
const saved = () => page.waitForFunction(() => !pending.length && !saving).then(() => page.waitForTimeout(450));
const go = n => page.evaluate(i => { pos = items.findIndex(x => x.photo.id === i); render(); }, id(n));
const score = k => page.locator('.apt-plan', {hasText: k}).locator('b').textContent();
async function swipe(dx, dy = 0, fingers = 1) {
  const c = await ctx.newCDPSession(page), b = await page.locator('#stage').boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
  const at = f => Array.from({length: fingers}, (_, i) => ({x: x + dx * f + i * 30, y: y + dy * f, id: i}));
  await c.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: at(0)});
  for (const f of [.3, .6, 1]) await c.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: at(f)});
  await c.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []}); await page.waitForTimeout(60);
}
async function tapStage(f) { const b = await page.locator('#stage').boundingBox(); await page.touchscreen.tap(b.x + b.width * f, b.y + b.height / 2); await page.waitForTimeout(60); }
try {
  console.log('Apartment mode, on the lodging screen');
  photos.push(['zil:2', id(8), url(8), url(8), 'Birch kitchen', 'Kitchen', '', '', '', '', '', '', '']);
  await page.goto('https://pa.test/index.html?apartments=1');
  await page.waitForSelector('#app.visible');
  check(await page.locator('#stage').isVisible() && await page.locator('#strip img').count() === 3 && await now() === id(1), 'one large photo and the filmstrip, best building first');
  check((await text('#progress')).includes('4 unreviewed') && (await text('#apt-name')) === 'Alder · 80', 'progress and the building’s score show');
  check(books.size === 1 && !books.has('12AJpufiet0VtgXl0X4HcZg3lVERyRqWCOomwTTMHdcg'), 'never touches the lodging sheet');
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth, ...[...document.querySelectorAll('#actions button')].map(b => b.scrollWidth - b.clientWidth)]);
  check(w[0] <= w[1] && Math.max(...w.slice(2)) <= 0, `no sideways scroll, bar labels fit (${w})`);
  await swipe(-120); check(await now() === id(2), 'swipe left: next unreviewed');
  await page.screenshot({path: join(OUT, 'apt_1.png')});
  check((await text('#apt-what')) === 'Drawing <b>A</b>' && await page.locator('#apt-what b').count() === 0, 'sheet text is escaped');
  await swipe(120); check(await now() === id(1), 'swipe right: previous unreviewed');
  await tapStage(.9); check(await now() === id(2), 'tap the right side: next unreviewed');
  await swipe(0, -120, 2); check(await now() === id(8), 'two fingers up: next building');
  await swipe(0, 120, 2); check(await now() === id(1), 'two fingers down: previous building');

  await go(2); const seq = [];
  for (let i = 0; i < 4; i++) { await tapStage(.5); seq.push(await page.evaluate(() => OWN[items[pos].pk] || 'clear')); }
  check(seq.join(' > ') === 'like > weak dislike > strong dislike > clear', `tap the middle: ${seq.join(' > ')}`);
  await saved(); await page.locator('#info-btn').tap();

  const vis = await page.evaluate(() => { const r = document.getElementById('side').getBoundingClientRect(), c = document.getElementById('apt-cap').getBoundingClientRect();
    return [r.height, r.bottom <= c.top + 1, !!document.elementFromPoint(r.x + r.width / 2, r.y + 30)?.closest('#side'), document.getElementById('photo').getBoundingClientRect().height]; });
  check(vis[0] > 120 && vis[1] && vis[2] && vis[3] > 50, `details open beside a smaller photo (${vis})`);
  await page.screenshot({path: join(OUT, 'apt_info.png')}); await page.locator('#info-btn').tap();
  await page.locator('#act-dislike').tap(); await saved();
  check(await score('B2') === '60' && await score('A1') === '0' && (await text('#apt-name')) === 'Alder · 80' && (await text('#banner')) === 'Floor plan rejected', 'Strong on one plan zeroes that plan only');
  check((await page.locator('#strip img').nth(1).getAttribute('class')).includes('strong') && (await text('#flash')) === 'A1 1 bed: 90 → 0', 'filmstrip and score change show');
  await page.screenshot({path: join(OUT, 'apt_2.png')});
  await page.locator('#act-dislike').tap(); await saved();
  check(marks.at(-1)[2] === 'normal' && await score('A1') === '90', 'the same button again: normal');
  await go(3); await page.locator('#act-weak').tap(); await saved();
  check(await score('A1') === '63' && (await text('#apt-name')) === 'Alder · 56', 'Weak on the building lowers everything once');
  await page.keyboard.press('3'); await saved();
  check((await text('#banner')) === 'Building rejected' && (await text('#progress')).includes('1 unreviewed'), 'a rejected building drops out of the round');
  await page.keyboard.press('0'); await saved(); check(marks.at(-1)[2] === 'clear', 'key 0 clears');
  await go(1); await page.locator('#act-like').tap(); check((await text('#progress')).includes('2 unreviewed'), 'a like doesn’t skip the building’s other photos');
  await page.locator('#act-dislike').tap(); await saved();
  check(await score('A1') === '90' && (await page.locator('#apt-plan').getAttribute('class')).includes('ask'), 'a dislike with no known plan changes nothing and asks');
  await page.locator('#apt-plan').selectOption('b'); await saved();
  check(photos[1][12] === 'b' && await score('B2') === '0', 'choosing the plan applies it');
  [photos[1], photos[3]] = [photos[3], photos[1]];
  await page.locator('#apt-plan').selectOption('a'); await page.waitForFunction(() => /photo tab changed/.test(document.getElementById('save').textContent));
  check(photos[1][12] === '' && photos[3][12] === 'b' && await page.locator('#apt-plan').inputValue() === 'b', 'a sorted photo tab is never written to the wrong row');
  [photos[1], photos[3]] = [photos[3], photos[1]];
  marks.push(['T', `zil:1|${id(3)}`, 'weak dislike', 'x']); await page.locator('#refresh-btn').tap(); await page.waitForTimeout(400); await go(3);
  check((await text('#apt-what')).includes('T: weak dislike'), 'T’s marks show');
  await page.locator('#bulk-btn').tap(); await page.locator('#bulk-ok').tap(); await saved();
  check((await text('#progress')).includes(' 0 unreviewed') && marks.filter(m => m[2] === 'normal').length >= 3, 'mark seen as normal');

  const before = photos.length;
  await page.locator('#info-btn').tap(); await page.locator('#apt-open').tap();
  await page.locator('#apt-paste').fill(`${id(1)}\tdup\n${id(4)}\tB2 One Bedroom\n${id(5)}\t5th image of 1 Main St\n{"u":"https:\\/\\/photos.zillowstatic.com\\/fp\\/${id(6)}-cc_ft_960.jpg"}`);
  check((await text('#apt-found')).startsWith('3 new photos, 1 already added'), 'pasted links are recognised, repeats skipped');
  await page.locator('#apt-pick button').nth(2).tap(); await page.screenshot({path: join(OUT, 'apt_3.png')});
  await page.locator('#apt-go').tap(); await page.waitForFunction(() => items[pos]?.photo.id.startsWith('4'));
  const [p4, p5] = photos.slice(-2);
  check(photos.length === before + 2 && p4[12] === 'b' && p4[5] === '' && p5[12] === '?' && p5[4] === '' && p5.length === 13, 'added with the named plan or as unknown; filler captions dropped');
  await go(5); check((await text('#apt-what')) === 'Room not labelled', 'an unlabelled photo says so');

  mode = '500'; await page.locator('#act-like').tap(); await page.waitForFunction(() => /save failed/.test(document.getElementById('save').textContent));
  const n = marks.length; mode = 'ok';
  page.once('dialog', d => d.accept()); await page.reload(); await page.waitForSelector('#app.visible'); await saved();
  check(marks.length === n + 1, 'a mark that failed to save is sent after a reload');
  check(await now() === id(5), 'a reload keeps your place');
  await page.locator('#apt-copy').evaluate(b => b.click()); await page.waitForTimeout(100);
  const code = await page.evaluate(() => navigator.clipboard.readText());
  mode = '401'; let asked = ''; page.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await page.locator('#act-weak').tap(); await page.waitForFunction(() => /signed out/.test(document.getElementById('save').textContent));
  check(/sign-in expired/.test(asked) && await page.evaluate(() => JSON.parse(localStorage.getItem('pa_pending|RENTALS')).length) === 1, 'an expired sign-in keeps the mark');

  // The bookmark, on a stand-in Zillow page (real pages may be laid out differently)
  mode = 'ok';
  const cache = {k: {property: {zpid: 1, responsivePhotos: [1, 7].map(i => ({caption: '', url: url(i), mixedSources: {jpeg: [{url: url(i)}]}})),
    building: {floorPlans: [{name: 'B2', photos: [{url: url(4)}, {url: url(9)}]}], photos: [{caption: 'Roof', url: url(8)}]}, nearbyHomes: [{photos: [{url: url(6)}]}]}}};
  const html = (extra = '') => `<h1>5 Main St #2</h1><p>See all 7 photos</p><img src="${url(6)}" alt="another home">${extra}`;
  const data = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({props: {searchPageState: {cat1: {searchResults: {listResults: [{carouselPhotos: [{url: url(6)}]}]}}}, gdpClientCache: JSON.stringify({...cache, pad: 'x'.repeat(400)})}})}</script>`;
  let body = html(data);
  await ctx.route('https://www.zillow.com/**', r => r.fulfill({contentType: 'text/html', body: `<meta name=viewport content="width=device-width">${body}`}));
  const run = async () => { const z = await ctx.newPage(); z.on('pageerror', e => { console.log('  zillow page error:', e.message); failed++; }); z.on('request', r => { if (!/zillow\.com|photos\.zillowstatic/.test(r.url())) sent.push(r.url()); });
    await z.goto('https://www.zillow.com/homedetails/5-Main-St/1_zpid/'); await z.evaluate(c => { (0, eval)(decodeURIComponent(c.replace('javascript:', ''))); }, code); return z; };
  const sent = [];
  let z = await run(); const barText = await z.locator('#pa-bar').innerText();
  check(barText.startsWith('5 photos found of 7.') && !barText.includes('For the rest'), `reads the page’s own data, not nearby homes: ${barText.split('\n')[0]}`);
  await z.screenshot({path: join(OUT, 'apt_bar.png')}); check(!sent.length, 'the bookmark sends nothing by itself');
  await z.locator('#pa-bar button', {hasText: 'Copy'}).tap(); await z.waitForTimeout(100);
  const copied = await z.evaluate(() => navigator.clipboard.readText());
  check(copied === ['page\t/homedetails/5-Main-St/1_zpid/\t5 Main St #2', `${id(1)}\t`, `${id(7)}\t`, `${id(4)}\tB2`, `${id(9)}\tB2`, `${id(8)}\tRoof`].join('\n'), 'copies IDs with captions and plan names');
  const [r] = await Promise.all([ctx.waitForEvent('page'), z.locator('#pa-bar button', {hasText: 'Send'}).tap()]);
  await r.waitForSelector('#auth-screen.visible, #apt-add[open]');
  if (await r.locator('#auth-screen.visible').count()) { await r.evaluate(() => sessionStorage.setItem('pa_token', JSON.stringify({t: 'x', expires: Date.now() + 36e5}))); await r.reload(); }
  await r.waitForSelector('#apt-add[open]');
  check(await r.locator('#apt-home').inputValue() === 'zil:1' && (await r.locator('#apt-found').innerText()).startsWith('3 new photos, 2 already added') && !r.url().includes('#'), 'Send opens Add photos with the building chosen, even after signing in');
  await r.locator('#apt-go').tap(); await r.waitForFunction(() => !document.getElementById('apt-add').open);
  check(photos.at(-2)[12] === 'b' && photos.at(-2)[1] === id(9), 'a photo listed under a plan goes to that plan'); await r.close();
  body = html(`<dialog open>${[1, 2, 3].map(i => `<img src="${url(i)}" alt="A1 Studio">`).join('')}</dialog>`);
  z = await run(); check((await z.locator('dialog #pa-bar').innerText()).startsWith('3 photos found of 7. For the rest'), 'without page data: reads the open gallery and says what’s missing');
  body = '<h1>x</h1>'; z = await run(); check((await z.locator('#pa-bar').innerText()).startsWith('No photos found'), 'no photos: says so');
} finally { await browser.close(); }
console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
