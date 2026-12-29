// Apartment mode on a phone, against a mocked Sheets API (made-up listings).
//   node tests/apartments_page.test.mjs      (needs the playwright package and its Chromium)
// Checks marks per plan / building, that scores are re-read after a save, plan changes (and the
// moved-row guard), pasted photo links, the bookmark's collector, failed saves and expired sign-in.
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
  RENTALS: () => [['Name', 'Area', 'Decision', 'Utility Score', T, TD, 'Key', 'URL'],
    ['Alder', 'North', 'Rejected', '0', String(Math.round(80 * term('zil:1'))), 'Candidate', 'zil:1', 'https://www.zillow.com/x/1_zpid'],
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
const tile = n => page.locator(`.tile[data-id="${id(n)}"]`), press = (n, k) => tile(n).locator(`[data-k="${k}"]`).tap();
const saved = () => page.waitForFunction(() => document.getElementById('apt-status').textContent === 'Saved');
const plan = i => page.locator('.plan b').nth(i).innerText();
try {
  console.log('Apartment mode');
  await page.goto('https://pa.test/index.html?apartments=1');
  await page.waitForSelector('.tile');
  check(await page.locator('.tile').count() === 3 && (await page.locator('#apt-home option').count()) === 2, 'open buildings listed, rejected one without photos left out');
  check(await page.locator('.tile b').count() === 0, 'sheet text is escaped');
  check(books.size === 1 && !books.has('12AJpufiet0VtgXl0X4HcZg3lVERyRqWCOomwTTMHdcg'), 'never touches the lodging sheet');
  const w = await page.evaluate(() => { const a = document.getElementById('apt'); return [a.scrollWidth, a.clientWidth]; });
  check(w[0] <= w[1], `no sideways scroll (${w})`);
  await page.screenshot({path: join(OUT, 'apt_1.png')});

  await press(2, 'strong dislike'); await saved();
  check(await plan(0) === '60' && await plan(1) === '0' && (await page.locator('#apt-head').innerText()).includes('Transit score 80'), 'a strong dislike on one plan zeroes that plan only');
  await press(2, 'strong dislike'); await saved();
  check(marks.at(-1)[2] === 'clear' && await plan(0) === '90', 'the same mark again clears it');
  await press(3, 'weak dislike'); await saved();
  check(await plan(0) === '63' && (await page.locator('#apt-head').innerText()).includes('Transit score 56'), 'a weak dislike on the building lowers everything once');
  await press(3, 'normal'); await saved();
  await press(1, 'strong dislike'); await saved();
  check(await plan(0) === '90' && (await tile(1).innerText()).includes('doesn’t change a score yet'), 'a dislike with no known plan changes nothing and says so');
  await tile(1).locator('select').selectOption('b'); await saved();
  check(photos[1][12] === 'b' && await plan(1) === '0', 'choosing the plan applies the dislike');
  [photos[1], photos[3]] = [photos[3], photos[1]];
  await tile(1).locator('select').selectOption('a');
  await page.waitForFunction(() => /photo tab changed/.test(document.getElementById('apt-status').textContent));
  check(photos[1][12] === '' && photos[3][12] === 'b' && await tile(1).locator('select').inputValue() === 'b', 'a sorted photo tab is never written to the wrong row');
  [photos[1], photos[3]] = [photos[3], photos[1]];
  await page.locator('#apt-reload').tap(); await page.waitForFunction(() => /Up to date/.test(document.getElementById('apt-status').textContent));

  await page.locator('#apt-who').tap(); await press(2, 'like'); await saved();
  check(marks.at(-1)[0] === 'T' && (await tile(1).innerText()).includes('J marked: strong dislike'), 'T’s marks are separate and J’s show');
  await page.locator('#apt-who').tap();

  await tile(2).locator('.ph').tap(); await page.waitForSelector('#apt-lb[open]');
  await page.waitForTimeout(200); await page.screenshot({path: join(OUT, 'apt_2.png')});
  await page.locator('#apt-lb [data-step="1"]').tap(); await page.locator('#apt-lb [data-k="like"]').tap(); await saved();
  check(marks.at(-1)[1] === `zil:1|${id(3)}`, 'marking works in the enlarged view'); await page.locator('#apt-lb [data-close]').tap();

  const before = photos.length;
  await page.locator('#apt-open-add').tap();
  await page.locator('#apt-paste').fill(`${id(1)}\tdup\n${id(4)}\tB2 One Bedroom\n${id(5)}\t\n{"u":"https:\\/\\/photos.zillowstatic.com\\/fp\\/${id(6)}-cc_ft_960.jpg"}`);
  check((await page.locator('#apt-found').innerText()).startsWith('3 new photos, 1 already added'), 'pasted links are recognised, repeats skipped');
  await page.locator('.pick button').nth(2).tap(); await page.screenshot({path: join(OUT, 'apt_3.png')});
  await page.locator('#apt-add-go').tap(); await page.waitForFunction(() => document.querySelectorAll('.tile').length === 5);
  check(photos.length === before + 2 && photos.at(-2)[12] === 'b' && photos.at(-1)[12] === '?' && photos.at(-1).length === 13, 'added with the named plan, or as unknown');

  mode = '500'; await press(3, 'normal'); await page.waitForFunction(() => /Not saved yet/.test(document.getElementById('apt-status').textContent));
  const n = marks.length; mode = 'ok';
  page.once('dialog', d => d.accept()); await page.reload(); await page.waitForFunction(() => document.getElementById('apt-status')?.textContent === 'Saved');
  check(marks.length === n + 1, 'a mark that failed to save is sent after a reload');
  await page.locator('#apt-copy').evaluate(b => b.click()); await page.waitForTimeout(100);
  const code = await page.evaluate(() => navigator.clipboard.readText());
  mode = '401'; let asked = ''; page.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await press(3, 'like'); await page.waitForFunction(() => /Signed out/.test(document.getElementById('apt-status').textContent));
  check(/sign-in expired/.test(asked) && JSON.parse(await page.evaluate(() => localStorage.getItem('pa_apt_pending'))).length === 1, 'an expired sign-in keeps the mark');

  const z = await ctx.newPage(); const says = []; z.on('dialog', d => { says.push(d.message()); d.accept(); });
  await z.route('https://zillow.test/**', r => r.fulfill({contentType: 'text/html', body: `<img src="${url(9)}" alt="another home">
    <dialog open>${[1, 2, 3].map(i => `<img src="${url(i)}" alt="A1 Studio">`).join('')}</dialog>`}));
  await z.goto('https://zillow.test/'); await z.bringToFront();
  await z.evaluate(c => { (0, eval)(decodeURIComponent(c.replace('javascript:', ''))); }, code); await z.waitForTimeout(200);
  const copied = await z.evaluate(() => navigator.clipboard.readText());
  check(says[0] === '3 photos copied. Paste them into the photo review page.' && copied === [1, 2, 3].map(i => `${id(i)}\tA1 Studio`).join('\n'), 'the bookmark copies only the open gallery');
} finally { await browser.close(); }
console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
