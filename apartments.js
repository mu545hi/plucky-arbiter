// Apartment mode (?apartments=1): the lodging review's screen on the apartment search's own Google
// Sheet. index.html loads this file before it reads the sheet. Everything not replaced here (swipes,
// filmstrip, order, "seen", saving, filters) is index.html's own code, so the two stay the same.
//   Units           one row per unit or floor plan; scores are formulas. Building Key ties it to its
//                   building's photos, and Unit ID (when set) to photos of that plan alone
//   RENTALS_PHOTOS  one row per photo; Plan = '' (whole building), a Unit ID, or '?' (one plan, not
//                   known which: its marks are kept but don't change a score)
//   RENTALS_MARKS   append-only log (Reviewer, Photo Key, Mark, At), last row wins
(() => {
BOOK = '1P8JlAuWzTZVsjef0u8OurcKid9esxqnxgn1zKTc1S28';
const WEAK = 'weak dislike', STRONG = 'strong dislike', disliked = m => m === WEAK || m === STRONG;
const T = 'Utility Score (Transit Groceries)', TD = 'Decision (Transit Groceries)', SCORES_AT = ['Units!A:CZ'];
let homes = {}, plans = [], theirs = {};   // theirs: the other reviewer's marks, {photo key: {T: mark}}
const plansOf = k => plans.filter(p => p.key === k);
const planOf = p => plans.find(x => x.key === p.key && x.id === p.plan);

// ---------- reading ----------
function table(values) {
  const [h = [], ...rows] = values || [];
  return rows.map((r, i) => Object.assign(Object.fromEntries(h.map((k, j) => [k, String(r[j] ?? '').trim()])), {_row: i + 2}));
}
function readScores([values]) {
  const rows = table(values).filter(r => r['Building Key']).map(r => ({...r, _t: +r[T] || 0}));
  homes = {}; plans = [];
  for (const r of rows) {
    const key = r['Building Key'], was = homes[key], open = r.Decision !== 'Rejected' || r[TD] !== 'Rejected';
    // a building shows its best unit's scores, and stays in the round while any unit is in it
    if (!was || r._t > was.transit) homes[key] = {key, name: r.Name, area: r.Area, url: r.URL, transit: r._t, walking: +r['Utility Score'] || 0,
      open, decision: r[TD], rent: r['All-in Min'] || '', rail: r['Nearest Light Rail'] || '', address: r.Address || '', reason: r.Reasoning || ''};
    homes[key].open ||= open || !!was?.open;
    if (r['Unit ID']) plans.push({key, id: r['Unit ID'], name: r.Unit, transit: r._t, rent: r['All-in Min'], decision: r[TD], units: r['Unit Numbers'],
      bedroom: r['Bedroom Separation'], island: r['Kitchen Island']});
  }
}
readAll = async () => batchGet([...SCORES_AT, 'RENTALS_PHOTOS!A:M', 'RENTALS_MARKS!A:D']);
ingest = got => {
  readScores(got);
  HDR = []; GROUPS = {}; TWINS = {}; setCopies(); REUSE = {photos: {}, listings: {}}; parseQueue(null); parseCmpLog([]);
  LISTINGS = {};
  for (const r of table(got[1])) if (r.Key && r['Photo ID'])
    (LISTINGS[r.Key] ||= {photos: []}).photos.push({key: r.Key, id: r['Photo ID'], url: safeUrl(r.URL), thumb: safeUrl(r.Thumb || r.URL),
      label: r.Label, room: r.Room, cls: 'room', bath: false, flag: r.Flag, plan: r.Plan || '', row: r._row});
  ROWS = Object.values(homes).filter(h => LISTINGS[h.key]).map(h => ({key: h.key, url: h.url, name: h.name, district: h.area, details: {}, deals: '',
    dealScan: '', night: h.rent.replace(/[$,]/g, '') || '0', rank: 1000 - h.transit, notes: ''}));   // best transit score first
  parseMarks(got[2] || []);
  theirs = {};
  for (const [who, pk, m] of (got[2] || []).slice(1)) if (pk && who !== REVIEWER) { const o = theirs[pk] ||= {}; if (!m || m === 'clear') delete o[who]; else o[who] = m; }
  for (const [, pk, m, at] of pending) { if (m === 'clear') { delete OWN[pk]; delete OWN_AT[pk]; } else { OWN[pk] = m; OWN_AT[pk] = at; } }
  deriveMarks();
};
const baseReload = reloadData;
reloadData = async user => { await baseReload(false); if (user) flash(`${ROWS.length} buildings with photos`); };

// ---------- what a mark means ----------
const allMarks = pk => [MARKS[pk], ...Object.values(theirs[pk] || {})].filter(Boolean);
const strongAt = (key, plan) => (LISTINGS[key]?.photos || []).some(p => p.plan === plan && allMarks(key + '|' + p.id).includes(STRONG));
const ruledOut = p => strongAt(p.key, '') ? 'building' : p.plan && p.plan !== '?' && strongAt(p.key, p.plan) ? 'plan' : '';
listingStatus = key => {
  if (strongAt(key, '')) return 'rejected';
  const ms = (LISTINGS[key]?.photos || []).map(p => MARKS[key + '|' + p.id]), like = ms.includes('like'), no = ms.some(disliked);
  return like && no ? 'mixed' : like ? 'liked' : '';
};
// A like doesn't finish a building here: only a strong dislike takes its other photos out of the round.
eligible = it => !MARKS[it.pk] && !ruledOut(it.photo);
bulkCandidates = () => [...viewed].filter(pk => !MARKS[pk] && LISTINGS[pk.split('|')[0]]);
mark = kind => {
  const it = items[pos]; if (!it) return;
  if (kind === 'dislike') kind = WEAK;   // key 2
  const now = kind === null ? null : OWN[it.pk] === kind ? 'normal' : kind;
  postMarks({[it.pk]: now});
  if (disliked(now) && it.photo.plan === '?') flash('Saved, but not counted: choose a plan below');
  else if (now === STRONG) flash(it.photo.plan ? 'Floor plan rejected' : 'Building rejected');
};
rejectListing = () => mark(STRONG);
cycleMark = () => { const it = items[pos]; if (it) mark({like: WEAK, [WEAK]: STRONG, [STRONG]: null}[OWN[it.pk]] ?? (OWN[it.pk] === STRONG ? null : 'like')); };

// ---------- scores: the sheet works them out; read them again after each save ----------
let reading = null;
scheduleScores = () => { clearTimeout(reading); reading = setTimeout(rereadScores, 300); };
async function rereadScores() {
  if (pending.length) return;   // the save that's coming asks again
  const it = items[pos], was = it && homes[it.lkey]?.transit, plan = it && planOf(it.photo), planWas = plan?.transit;
  try { readScores(await batchGet(SCORES_AT)); }
  catch (e) { return e instanceof AuthError ? authLost() : showSave('Saved. Couldn’t re-read the scores: ' + e.message, true); }
  render(); showSave('');
  if (!it) return;
  const h = homes[it.lkey], p = planOf(it.photo);
  if (p && p.transit !== planWas) flash(`${p.name}: ${planWas} → ${p.transit}`);
  else if (h && h.transit !== was) flash(`${h.name}: ${was} → ${h.transit}`);
}
async function setPlan(p, plan) {
  const was = p.plan;
  p.plan = plan; render(); showSave('saving…');
  try {   // the row may have moved if someone sorted the tab: check before writing to it
    const [[r = []] = []] = await batchGet([`RENTALS_PHOTOS!A${p.row}:B${p.row}`]);
    if (r[0] !== p.key || r[1] !== p.id) throw new Error('the photo tab changed. Press ↻ sheet and try again');
    await batchUpdate([{range: `RENTALS_PHOTOS!M${p.row}`, values: [[plan]]}]);
    showSave(''); scheduleScores();
  } catch (e) { p.plan = was; render(); showSave('Plan not saved: ' + e.message, true); if (e instanceof AuthError) authLost(); }
}

// ---------- screen ----------
document.head.insertAdjacentHTML('beforeend', `<style>
#mark-badge.weak { background: #9a5b00; } #mark-badge.strong { background: #b03a2e; }
#strip img.weak { opacity: 1; border-color: #e08e0b; } #strip img.strong { opacity: 1; border-color: #c0392b; }
#act-weak { background: #3f2c0a; border-color: #7a5410; color: #f5bd6b; } #act-dislike { background: #4a1a16; }
#actions button { min-width: 0; font-size: 14px; }
#apt-cap { flex-shrink: 0; display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 6px 10px; background: #161616; border-top: 1px solid #333; font-size: 13px; }
#apt-cap > div { min-width: 0; } #apt-cap b { color: #eee; } #apt-what { color: #aaa; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
#apt-cap label { flex: 0 0 45%; max-width: 240px; color: #888; font-size: 11px; } #apt-plan { width: 100%; font-size: 13px; padding: 7px 6px; } #apt-plan.ask { border-color: #e08e0b; color: #f5bd6b; }
#stage { min-height: 0; overflow: hidden; } #flag-badge { max-width: calc(100% - 28px); } #stage.flagged #banner { top: 46px; }
@media (max-width: 820px) { #header.open #price-wrap, #header.open #clear-seen-btn { display: none; } #main.info #side { max-height: none; flex: 0 0 62%; } #main.info #banner, #main.info #flag-badge { display: none !important; } }
.apt-plan { padding: 3px 0; border-top: 1px solid #2a2a2a; } .apt-plan b { display: inline-block; min-width: 26px; } .apt-plan.cur { color: #f0b27a; }
#apt-add { margin: auto; width: min(94vw, 640px); max-height: 90vh; overflow: auto; background: #1c1c1c; color: #bbb; border: 1px solid #444; border-radius: 10px; padding: 18px; font-size: 14px; line-height: 1.5; }
#apt-add::backdrop { background: rgba(0,0,0,.7); } #apt-add h3 { color: #eee; margin: 0 0 8px; } #apt-add p { margin: 8px 0; }
#apt-add button, #apt-add select { font-size: 14px; padding: 9px 12px; } #apt-add select { width: 100%; }
#apt-add textarea { width: 100%; height: 90px; background: #222; color: #eee; border: 1px solid #444; border-radius: 6px; padding: 8px; font-size: 16px; }
#apt-pick { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 6px; } #apt-pick button { padding: 0; overflow: hidden; border: 2px solid #27ae60; }
#apt-pick button[aria-pressed=false] { opacity: .25; border-color: #444; } #apt-pick img { display: block; width: 100%; aspect-ratio: 4/3; object-fit: cover; }
</style>`);
$('strip').insertAdjacentHTML('beforebegin', `<div id="apt-cap"><div><b id="apt-name"></b><div id="apt-what"></div></div>
  <label>Marks count for<select id="apt-plan"></select></label></div>`);
$('act-like').textContent = 'Like';
$('act-dislike').textContent = 'Strong'; $('act-dislike').setAttribute('aria-label', 'Strong dislike'); $('act-dislike').onclick = () => mark(STRONG);
$('act-like').insertAdjacentHTML('afterend', '<button id="act-weak" aria-label="Weak dislike">Weak</button>');
$('act-weak').onclick = () => mark(WEAK);
$('refresh-btn').insertAdjacentHTML('afterend', '<button id="apt-open" class="wide">Add photos</button>');
$('unavail-chk').parentElement.style.display = 'none'; $('unavail-chk').parentElement.classList.remove('wide');
$('price-wrap').firstElementChild.textContent = '$/month'; $('price-wrap').title = 'Lowest monthly rent. Leave blank for no limit.';
Object.keys(PHOTO_VIEWS).forEach(k => delete PHOTO_VIEWS[k]);
Object.assign(PHOTO_VIEWS, {rooms: () => true, inside: p => !['Floor plan', 'Shared space'].includes(p.room), plans: p => p.room === 'Floor plan',
  disliked: p => allMarks(p.key + '|' + p.id).some(disliked), flagged: p => !!p.flag});
VIEW_ORDER.splice(0, VIEW_ORDER.length, 'rooms', 'inside', 'plans', 'disliked', 'flagged');
$('photo-view').innerHTML = [['rooms', 'All photos'], ['inside', 'Rooms'], ['plans', 'Floor plans'], ['disliked', 'Disliked'], ['flagged', 'Flagged']]
  .map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
for (const td of document.querySelectorAll('#help-dialog td')) {
  if (td.textContent === 'cycle like → dislike → clear') td.textContent = 'cycle like → weak → strong → clear';
  if (td.textContent.startsWith('like / dislike (again')) { td.textContent = 'like / weak dislike / strong dislike (again: normal) / clear'; td.previousElementSibling.innerHTML = '<kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> <kbd>0</kbd>'; }
  if (td.textContent.startsWith('reject the listing')) td.textContent = 'strong dislike';
}
$('help-title').insertAdjacentHTML('afterend', `<p style="margin:0">A strong dislike sets the score to 0 and a weak one to 0.7 of it, for the plan or building under the photo.
  Marks for “one plan, not sure which” wait until you choose.</p>`);
document.addEventListener('keydown', e => {   // index.html handles the other keys
  if (e.key !== '3' || e.metaKey || e.ctrlKey || e.altKey || /SELECT|INPUT|TEXTAREA/.test(e.target.tagName) || $('apt-add').open
      || $('help-overlay').classList.contains('visible') || $('bulk-overlay').classList.contains('visible')) return;
  e.preventDefault(); mark(STRONG);
});

window.aptReady = () => takeIncoming();   // index.html calls it once the screen is up
const baseRender = render;
render = () => {
  baseRender();
  $('progress').innerHTML = $('progress').innerHTML.replace(/<span class="wide-txt">[^<]*\b0 other photos hidden<\/span>/, '');
  const it = items[pos];
  $('apt-cap').style.display = it ? '' : 'none';
  if (!it) { if (!ROWS.length) $('empty').innerHTML = 'No photos yet.<br>Tap ⓘ, then Add photos.'; return; }
  const p = it.photo, h = homes[it.lkey], m = MARKS[it.pk], out = ruledOut(p), ps = plansOf(it.lkey), plan = planOf(p);
  $('mark-badge').textContent = {like: '♥ LIKE', [WEAK]: 'WEAK DISLIKE', [STRONG]: '✗ STRONG DISLIKE', normal: 'seen'}[m] || '';
  $('stage').classList.toggle('rejected', !!out);
  if (out) { $('banner').className = 'rejected'; $('banner').textContent = out === 'building' ? 'Building rejected' : 'Floor plan rejected'; }
  else { $('banner').className = ''; $('banner').textContent = ''; }
  $('stage').classList.toggle('flagged', !!p.flag);
  $('flag-badge').textContent = p.flag ? '⚑ ' + p.flag : '';
  for (const im of $('strip').children) { const s = MARKS[im.dataset.pk]; if (disliked(s)) { im.classList.remove('seen'); im.classList.add(s === WEAK ? 'weak' : 'strong'); } }

  $('apt-name').textContent = `${h.name} · ${h.transit}`;
  const other = Object.entries(theirs[it.pk] || {}).map(([w, x]) => `${w}: ${x}`).join(', ');
  $('apt-what').textContent = [p.room && p.label.toLowerCase().includes(p.room.toLowerCase()) ? '' : p.room, p.label || (p.room ? '' : 'Room not labelled'), other].filter(Boolean).join(' · ');
  const opts = [['', 'Whole building'], ['?', 'One plan, not sure which'], ...ps.map(x => [x.id, x.name])];
  if (!opts.some(o => o[0] === p.plan)) opts.push([p.plan, p.plan]);
  $('apt-plan').parentElement.style.display = ps.length || p.plan ? '' : 'none';
  $('apt-plan').innerHTML = opts.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');
  $('apt-plan').value = p.plan;
  $('apt-plan').classList.toggle('ask', p.plan === '?' && allMarks(it.pk).some(disliked));

  $('l-meta').innerHTML = [`<b>Transit ${h.transit}</b> · walking ${h.walking} · ${esc(h.decision)}`, [h.area, h.rail && 'light rail: ' + h.rail, h.rent && 'from ' + h.rent].filter(Boolean).map(esc).join(' · '),
    ...ps.sort((a, b) => b.transit - a.transit).map(x => `<div class="apt-plan ${x === plan ? 'cur' : ''}"><b>${x.transit}</b> ${esc([x.name, x.rent, x.bedroom && x.bedroom !== 'Unknown' && 'bedroom: ' + x.bedroom.toLowerCase(),
      x.island && x.island !== 'Unknown' && (x.island === 'Yes' ? 'island' : 'no island'), x.units && 'units ' + x.units].filter(Boolean).join(' · '))}</div>`)].filter(Boolean).join('<br>').replace(/<br>(?=<div)|(?<=<\/div>)<br>/g, '');
  $('l-notes').innerHTML = h.reason ? `<div class="notes">${esc(h.reason)}</div>` : '';
  $('p-info').innerHTML = `Photo ${it.i + 1} / ${it.n}` + (p.flag ? `<div class="flagnote">⚑ ${esc(p.flag)}</div>` : '');
};
$('apt-plan').onchange = e => { e.target.blur(); const it = items[pos]; if (it) setPlan(it.photo, e.target.value); };

// ---------- add photos ----------
const photoUrl = id => `https://photos.zillowstatic.com/fp/${id}-uncropped_scaled_within_1536_1152.webp`;
const thumbUrl = id => `https://photos.zillowstatic.com/fp/${id}-p_e.jpg`;
const ROOMS = [['Floor plan', /floor ?plan/i], ['Bathroom', /bath/i], ['Kitchen', /kitchen/i], ['Living room', /living/i], ['Bedroom', /\bbedroom\b(?! apartment)/i], ['Laundry', /laundry|washer/i]];
function parsePasted(text) {   // [{id, label}] in order; takes the bookmark's lines, links, or page source
  const out = new Map(), t = text.replace(/\\u002[fF]|\\\//g, '/');
  for (const line of t.split('\n')) {
    const tidy = /^([0-9a-f]{32})(?:\t(.*))?$/.exec(line.trim());
    if (tidy) { if (!out.has(tidy[1])) out.set(tidy[1], (tidy[2] || '').trim().slice(0, 80)); continue; }
    for (const m of line.matchAll(/photos\.zillowstatic\.com\/fp\/([0-9a-f]{32})/g)) if (!out.has(m[1])) out.set(m[1], '');
  }
  return [...out].map(([id, label]) => ({id, label: /^(\d+\w\w image of|building photo)/i.test(label) ? '' : label}));   // Zillow's fillers say nothing
}
const codeIn = label => /\b[A-Z]\d{1,2}[a-z]?\b/.exec(label)?.[0].toLowerCase();
function guessPlan(label, ps) {   // "B5 One Bedroom" → the plan named B5; otherwise unknown
  return !ps.length ? '' : (codeIn(label) && ps.find(p => p.name.toLowerCase().split(/[\s,]/)[0] === codeIn(label))?.id) || '?';
}
// The bookmark's first line says which page it ran on: find that listing or building.
function homeOf(text) {
  const [, path, title] = /^page\t([^\t\n]*)\t?(.*)$/m.exec(text) || []; if (!path) return '';
  const zpid = /\/(\d+)_zpid/.exec(path)?.[1], words = t => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), at = words(`${path} ${title}`);
  if (homes['zil:' + zpid]) return 'zil:' + zpid;
  const hit = Object.values(homes).filter(h => (h.address && at.includes(words(h.address))) || at.includes(words(h.name)));
  return hit.length === 1 ? hit[0].key : '';
}
const guessRoom = label => codeIn(label) ? '' : ROOMS.find(([, re]) => re.test(label))?.[0] || '';   // "B5 One Bedroom" names a plan, not a room
// The bookmark: runs on a Zillow listing or building page you have open. It reads the photo list the page
// has already loaded (its embedded data, else the pictures on screen), makes no requests, and shows a bar
// with Send and Copy. A tap does the sending: Safari won't let a bookmark use the clipboard by itself.
function collect(REVIEW) {
  const old = document.getElementById('pa-bar'); if (old) old.remove();
  if (!/(^|\.)zillow\.com$/.test(location.hostname)) return alert('Open a Zillow listing or building page first.');
  const ID = /zillowstatic\.com\/fp\/([0-9a-f]{32})/;
  // Lists of other homes, people and logos: not this listing's photos.
  const SKIP = /nearby|similar|comps|recommend|homeslike|collection|agent|broker|attribution|logo|profile|breadcrumb|streetview|staticmap|advert|searchresults|listresults|mapresults|searchpagestate/i;
  const tidy = t => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const listed = new Map(), add = (m, id, label) => { if (!m.has(id) || !m.get(id)) m.set(id, tidy(label)); };
  let left = 400000;
  const walk = (v, plan, caption) => {
    if (left-- < 0 || v === null) return;
    if (typeof v === 'string') {
      const m = ID.exec(v);
      if (m && v.length < 400) add(listed, m[1], caption || plan);
      else if (v.length > 400 && /^[\[{]/.test(v)) { try { walk(JSON.parse(v), plan, ''); } catch (e) {} }
      return;
    }
    if (typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(x => walk(x, plan, caption));
    const cap = typeof v.caption === 'string' && v.caption ? v.caption : caption;
    for (const k of Object.keys(v)) {
      if (SKIP.test(k)) continue;
      if (/floor_?plans?$/i.test(k) && Array.isArray(v[k])) v[k].forEach(p => walk(p, p && typeof p.name === 'string' ? p.name : plan, ''));
      else walk(v[k], plan, cap);
    }
  };
  document.querySelectorAll('script[type="application/json"], script#__NEXT_DATA__').forEach(e => { try { walk(JSON.parse(e.textContent), '', ''); } catch (x) {} });
  const onScreen = root => {
    const m = new Map();
    root.querySelectorAll('img, source').forEach(e => {
      for (const x of `${e.currentSrc || ''} ${e.src || ''} ${e.srcset || ''}`.matchAll(/zillowstatic\.com\/fp\/([0-9a-f]{32})/g)) add(m, x[1], e.alt);
    });
    return m;
  };
  let gallery = new Map();
  document.querySelectorAll('[role=dialog], dialog').forEach(d => { const m = onScreen(d); if (m.size > gallery.size) gallery = m; });
  let best = listed.size >= gallery.size ? listed : gallery;
  if (best.size < 3) { const m = onScreen(document); if (m.size > best.size) best = m; }
  const says = Math.max(0, ...[...document.body.innerText.matchAll(/see all (\d+) photos/gi)].map(m => +m[1]));
  const n = best.size, text = [`page\t${location.pathname}\t${tidy((document.querySelector('h1') || {}).innerText)}`, ...[...best].map(([id, label]) => id + '\t' + label)].join('\n');
  const bar = document.createElement('div'); bar.id = 'pa-bar';
  bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#111;color:#fff;font:16px/1.4 system-ui,sans-serif;padding:14px 14px calc(14px + env(safe-area-inset-bottom));display:flex;flex-wrap:wrap;gap:10px;align-items:center';
  const msg = document.createElement('div'); msg.style.cssText = 'flex:1 1 100%';
  msg.textContent = !n ? 'No photos found on this page.' : `${n} photos found${says ? ' of ' + says : ''}.` + (n < says - 2 ? ' For the rest, reload the page and run this again, or open the gallery and scroll to the end first.' : '');
  bar.append(msg);
  const button = (label, fn, main) => { const b = document.createElement('button'); b.textContent = label; b.onclick = fn;
    b.style.cssText = `font:inherit;padding:11px 16px;border-radius:9px;border:1px solid #555;color:#fff;background:${main ? '#1a6fb0' : '#333'}`; bar.append(b); return b; };
  if (n) {
    button('Send to photo review', () => { window.open(REVIEW + '#photos=' + encodeURIComponent(text), '_blank'); }, true);
    const c = button('Copy', () => { navigator.clipboard.writeText(text).then(() => { c.textContent = 'Copied'; }, () => prompt('Copy this:', text)); });
  }
  button('Close', () => bar.remove());
  (document.querySelector('dialog[open]') || document.body).append(bar);
}
const BOOKMARK = 'javascript:' + encodeURIComponent(`(${collect})(${JSON.stringify(location.origin + location.pathname + '?apartments=1')})`);
document.body.insertAdjacentHTML('beforeend', `<dialog id="apt-add" aria-labelledby="apt-add-title"><h3 id="apt-add-title">Add photos</h3>
  <select id="apt-home" aria-label="Building"></select>
  <p>Open the <a id="apt-link" target="_blank" rel="noopener noreferrer">listing</a> on Zillow in your browser, then open your bookmarks list and tap “Zillow photos”. In the bar that appears, tap Send, or Copy and paste here.</p>
  <textarea id="apt-paste" aria-label="Photo links" placeholder="Paste photo links"></textarea><p id="apt-found"></p><div id="apt-pick"></div>
  <p><button id="apt-go" disabled>Add photos</button> <button id="apt-close">Close</button></p>
  <details><summary>Set up the bookmark</summary><p>Bookmark any page and name it “Zillow photos”. Edit the bookmark and replace its address with this code.</p><p><button id="apt-copy">Copy the code</button></p></details></dialog>`);
let found = [];
function renderFound() {
  const n = found.filter(f => f.on).length;
  $('apt-pick').innerHTML = found.map((f, i) => `<button data-i="${i}" aria-pressed="${f.on}" aria-label="${esc(f.label || 'Photo ' + (i + 1))}"><img src="${thumbUrl(f.id)}" alt="" loading="lazy" referrerpolicy="no-referrer"></button>`).join('');
  $('apt-go').disabled = !n; $('apt-go').textContent = n ? `Add ${n} photos` : 'Add photos';
}
function readPaste() {
  const key = $('apt-home').value, text = $('apt-paste').value, got = parsePasted(text), have = new Set((LISTINGS[key]?.photos || []).map(p => p.id));
  $('apt-link').href = safeUrl(homes[key]?.url);
  found = got.filter(f => !have.has(f.id)).map(f => ({...f, on: true}));
  const old = got.length - found.length;
  $('apt-found').textContent = !text.trim() ? '' : !got.length ? 'No Zillow photo links in that text.'
    : `${found.length} new photos${old ? `, ${old} already added` : ''}. Tap any that belong to another listing to leave them out.`;
  renderFound();
}
$('apt-open').onclick = e => {
  e.target.blur();
  $('apt-home').innerHTML = Object.values(homes).filter(h => h.open || LISTINGS[h.key]).sort((a, b) => b.transit - a.transit)
    .map(h => `<option value="${esc(h.key)}">${h.transit} · ${esc(h.name)} (${LISTINGS[h.key]?.photos.length || 'no'} photos)</option>`).join('');
  if (items[pos]) $('apt-home').value = items[pos].lkey;
  readPaste(); $('apt-add').showModal();
};
function takeIncoming() {   // photos sent by the bookmark (index.html kept them through any sign-in)
  let text = ''; try { text = localStorage.getItem('pa_apt_incoming') || ''; localStorage.removeItem('pa_apt_incoming'); } catch (e) {}
  if (!text) return;
  $('apt-open').click(); $('apt-paste').value = text; pasted();
}
function pasted() {
  const text = $('apt-paste').value, key = homeOf(text);
  if (key && [...$('apt-home').options].some(o => o.value === key)) $('apt-home').value = key;
  readPaste();
  if (text.startsWith('page\t') && !key) $('apt-found').textContent += ' I couldn’t tell which building this is: choose it above.';
}
$('apt-add').addEventListener('keydown', e => e.stopPropagation());   // typing there mustn't mark photos
$('apt-home').onchange = readPaste; $('apt-paste').oninput = pasted; $('apt-close').onclick = () => $('apt-add').close();
$('apt-pick').onclick = e => { const b = e.target.closest('button'); if (b) { found[+b.dataset.i].on = !found[+b.dataset.i].on; renderFound(); } };
$('apt-copy').onclick = () => navigator.clipboard.writeText(BOOKMARK).then(() => { $('apt-copy').textContent = 'Copied'; }, () => prompt('Copy this code:', BOOKMARK));
$('apt-go').onclick = async () => {
  const key = $('apt-home').value, ps = plansOf(key), rows = found.filter(f => f.on)
    .map(f => [key, f.id, photoUrl(f.id), thumbUrl(f.id), f.label, guessRoom(f.label), 'room', '', '', '', '', '', guessPlan(f.label, ps)]);
  $('apt-go').disabled = true;
  try {
    await api(`/values/${encodeURIComponent('RENTALS_PHOTOS!A:M')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {method: 'POST', body: JSON.stringify({values: rows})});
  } catch (e) { $('apt-found').textContent = 'Not added: ' + e.message; renderFound(); if (e instanceof AuthError) authLost(); return; }
  $('apt-paste').value = ''; $('apt-add').close();
  await reloadData(false);
  const j = items.findIndex(x => x.pk === `${key}|${rows[0][1]}`); if (j >= 0) { pos = j; render(); }
  flash(`${rows.length} photos added`);
};
})();
