// Apartment mode (?apartments=1): photo review for the apartment search, on its own Google Sheet.
// index.html handles sign-in and the reviewer, then loads this file. Nothing about the listings is
// stored in this repo: photos load from the listing site, everything else from the sheet.
//   RENTALS         one row per building; scores are formulas
//   RENTALS_PLANS   one row per floor plan, scored on its own size, rent and photo marks
//   RENTALS_PHOTOS  one row per photo; Plan = '' (whole building), a Plan ID, or '?' (one plan, not
//                   known which: its marks are kept but don't change a score)
//   RENTALS_MARKS   append-only log (Reviewer, Photo Key, Mark, At), last row wins
'use strict';
(() => {
BOOK = '1P8JlAuWzTZVsjef0u8OurcKid9esxqnxgn1zKTc1S28';
const MARKS_A = [['like', 'Like'], ['normal', 'Normal'], ['weak dislike', 'Weak dislike'], ['strong dislike', 'Strong dislike']];
const PHOTO_HDR = ['Key', 'Photo ID', 'URL', 'Thumb', 'Label', 'Room', 'Class', 'Bath', 'Group', 'Twin', 'Also In', 'Flag', 'Plan'];
const FILTERS = [['all', 'All'], ['todo', 'Not marked'], ['disliked', 'Disliked'], ['flagged', 'Flagged']];
const PENDING = 'pa_apt_pending';
let homes = [], plans = [], photos = [], marks = {};   // marks: 'J' + '\n' + photo key → mark
let cur = null, filter = 'all', list = [], idx = 0, found = [];
let pending = [], saving = false;
try { pending = JSON.parse(localStorage.getItem(PENDING) || '[]'); } catch (e) {}
const keep = () => { try { localStorage.setItem(PENDING, JSON.stringify(pending)); } catch (e) {} };

// ---------- photo links ----------
const photoUrl = id => `https://photos.zillowstatic.com/fp/${id}-uncropped_scaled_within_1536_1152.webp`;
const thumbUrl = id => `https://photos.zillowstatic.com/fp/${id}-p_e.jpg`;
const img = u => /^https:\/\//.test(u) ? esc(u) : '';
function parsePasted(text) {   // [{id, label}] in order; takes the bookmark's lines, links, or page source
  const out = new Map(), t = text.replace(/\\u002[fF]|\\\//g, '/');
  for (const line of t.split('\n')) {
    const tidy = /^([0-9a-f]{32})(?:\t(.*))?$/.exec(line.trim());
    if (tidy) { if (!out.has(tidy[1])) out.set(tidy[1], (tidy[2] || '').trim().slice(0, 80)); continue; }
    for (const m of line.matchAll(/photos\.zillowstatic\.com\/fp\/([0-9a-f]{32})/g)) if (!out.has(m[1])) out.set(m[1], '');
  }
  return [...out].map(([id, label]) => ({id, label}));
}
function guessPlan(label, ps) {   // "B5 One Bedroom" → the plan named B5; otherwise unknown
  if (!ps.length) return '';
  const code = /\b[A-Z]\d{1,2}[a-z]?\b/.exec(label)?.[0].toLowerCase();
  return (code && ps.find(p => p.name.toLowerCase().split(/[\s,]/)[0] === code)?.id) || '?';
}
// Runs on a page you have open: copies the IDs of the photos it has loaded. Looks in the open gallery first.
function collect() {
  const pick = root => {
    const m = new Map();
    root.querySelectorAll('img, source').forEach(e => {
      for (const x of `${e.currentSrc || ''} ${e.src || ''} ${e.srcset || ''}`.matchAll(/zillowstatic\.com\/fp\/([0-9a-f]{32})/g))
        if (!m.has(x[1]) || !m.get(x[1])) m.set(x[1], (e.alt || '').replace(/\s+/g, ' '));
    });
    return m;
  };
  let best = new Map();
  document.querySelectorAll('[role=dialog], dialog').forEach(d => { const m = pick(d); if (m.size > best.size) best = m; });
  if (best.size < 3) best = pick(document);
  const text = [...best].map(([id, alt]) => id + '\t' + alt).join('\n');
  const n = best.size;
  if (!n) return alert('No Zillow photos found on this page.');
  navigator.clipboard.writeText(text).then(() => alert(n + ' photos copied. Paste them into the photo review page.'),
    () => prompt('Copy this, then paste it into the photo review page:', text));
}
const BOOKMARK = 'javascript:' + encodeURIComponent(`(${collect})()`);

// ---------- reading ----------
function table(values) {
  const [h = [], ...rows] = values;
  return rows.map((r, i) => Object.assign(Object.fromEntries(h.map((k, j) => [k, String(r[j] ?? '').trim()])), {_row: i + 2}));
}
const T = 'Utility Score (Transit Groceries)', TD = 'Decision (Transit Groceries)';
function readScores([a, b]) {
  homes = table(a).filter(r => r.Key).map(r => ({key: r.Key, name: r.Name, area: r.Area, url: r.URL, transit: +r[T] || 0,
    walking: +r['Utility Score'] || 0, open: r.Decision !== 'Rejected' || r[TD] !== 'Rejected', decision: r[TD]}));
  plans = table(b).filter(r => r['Plan ID']).map(r => ({key: r['Listing Key'], id: r['Plan ID'], name: r.Plan, transit: +r[T] || 0,
    rent: r['Lowest Rent'], decision: r[TD], units: r.Units, notes: r.Notes, bedroom: r['Bedroom Separation']}));
}
const SCORE_RANGES = ['RENTALS!A:DH', 'RENTALS_PLANS!A:U'];
async function readAll() {
  const got = await batchGet([...SCORE_RANGES, 'RENTALS_PHOTOS!A:M', 'RENTALS_MARKS!A:D']);
  readScores(got);
  photos = table(got[2]).filter(r => r.Key && r['Photo ID']).map(r => ({key: r.Key, id: r['Photo ID'], url: r.URL, thumb: r.Thumb || r.URL,
    label: r.Label, flag: r.Flag, plan: r.Plan || '', row: r._row}));
  marks = {};
  for (const [who, pk, m] of [...got[3].slice(1), ...pending]) if (pk) { if (!m || m === 'clear') delete marks[who + '\n' + pk]; else marks[who + '\n' + pk] = m; }
}
const pk = p => p.key + '|' + p.id;
const markOf = (p, who = REVIEWER) => marks[who + '\n' + pk(p)] || '';
const mine = () => photos.filter(p => p.key === cur);
const plansOf = k => plans.filter(p => p.key === k);
const shown = () => mine().filter(p => filter === 'all' || (filter === 'todo' && !markOf(p)) || (filter === 'flagged' && p.flag)
  || (filter === 'disliked' && REVIEWERS.some(w => /dislike/.test(markOf(p, w)))));

// ---------- saving ----------
const status = (msg, err) => { const s = A('status'); s.textContent = msg; s.classList.toggle('err', !!err); };
function failed(e, what) {
  if (e instanceof AuthError) {
    status('Signed out. Your marks are kept here', true);
    if (confirm('Your Google sign-in expired. Sign in again? Unsaved marks are kept and saved afterwards.')) connectGoogle();
  } else status(`${what}: ${e.message}`, true);
}
let timer = null;
const queue = (ms = 700) => { clearTimeout(timer); timer = setTimeout(flush, ms); };
async function flush() {
  if (saving || !pending.length) return;
  saving = true;
  const batch = pending.slice();
  status('Saving…');
  let ok = false;
  try {
    await appendRows('RENTALS_MARKS', batch);
    pending = pending.slice(batch.length); keep(); ok = true;
    if (!pending.length) await refresh();
  } catch (e) {
    failed(e, ok ? 'Saved, but the scores couldn’t be re-read' : 'Not saved yet');
    if (!ok && !(e instanceof AuthError)) queue(15000);
  } finally { saving = false; }
  if (ok && pending.length) queue(0);
}
async function refresh() { readScores(await batchGet(SCORE_RANGES)); status('Saved'); render(); }
function setMark(p, k) {
  const m = markOf(p) === k ? 'clear' : k, id = REVIEWER + '\n' + pk(p);
  if (m === 'clear') delete marks[id]; else marks[id] = m;
  pending.push([REVIEWER, pk(p), m, nowStamp()]); keep();
  status('Saving…'); render(); queue();
}
async function setPlan(p, plan) {
  const was = p.plan;
  p.plan = plan; render(); status('Saving…');
  try {   // the row may have moved if someone sorted the tab: check before writing to it
    const [[r = []]] = await batchGet([`RENTALS_PHOTOS!A${p.row}:B${p.row}`]);
    if (r[0] !== p.key || r[1] !== p.id) throw new Error('the photo tab changed. Press Reload, then try again');
    await batchUpdate([{range: `RENTALS_PHOTOS!M${p.row}`, values: [[plan]]}]);
    await refresh();
  } catch (e) { p.plan = was; render(); failed(e, 'Plan not saved'); }
}
async function addPhotos() {
  const ps = plansOf(cur), rows = found.filter(f => f.on).map(f =>
    [cur, f.id, photoUrl(f.id), thumbUrl(f.id), f.label, '', 'unknown', '', '', '', '', '', guessPlan(f.label, ps)]);
  if (!rows.length) return;
  A('add-go').disabled = true;
  try {
    await api(`/values/${encodeURIComponent('RENTALS_PHOTOS!A:M')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {method: 'POST', body: JSON.stringify({values: rows})});
    A('add').close(); A('paste').value = ''; found = [];
    await readAll(); render(); status(`${rows.length} photos added`);
  } catch (e) { A('add').close(); failed(e, 'Photos not added'); }
}

// ---------- screen ----------
document.head.insertAdjacentHTML('beforeend', `<style>
#apt{position:fixed;inset:0;overflow:auto;background:#141714;color:#e8ece9;font:16px/1.4 system-ui,sans-serif;z-index:5;-webkit-text-size-adjust:100%}
#apt *{box-sizing:border-box} #apt .w{max-width:1100px;margin:0 auto;padding:14px 14px 70px;display:grid;gap:14px;grid-template-columns:minmax(0,1fr)}
#apt h1{font-size:21px;margin:0} #apt p{margin:0} #apt a{color:#7cc7ff} #apt .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
#apt .dim{color:#a3aea7;font-size:14px} #apt .err{color:#ff9a8f}
#apt button,#apt select,#apt textarea,#apt .btn{font:inherit;color:inherit;background:#232823;border:1px solid #3b433d;border-radius:8px;min-height:42px;padding:6px 12px;text-decoration:none}
#apt button{cursor:pointer} #apt button:disabled{opacity:.45} #apt [aria-pressed=true]{background:#e8ece9;color:#141714;border-color:#e8ece9}
#apt select{width:100%} #apt textarea{width:100%;height:110px} #apt :focus-visible{outline:2px solid #7cc7ff;outline-offset:1px}
#apt .plans{display:grid;gap:6px} #apt .plan{display:grid;grid-template-columns:44px 1fr;gap:10px;padding:8px 10px;border:1px solid #333a35;border-radius:8px}
#apt .plan b{font-size:20px;font-variant-numeric:tabular-nums} #apt .plan.no{opacity:.6}
#apt .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr));gap:12px}
#apt .tile{border:1px solid #333a35;border-radius:10px;overflow:hidden;background:#1b1f1c;display:flex;flex-direction:column}
#apt .tile[data-m=like]{border-color:#5fca7e} #apt .tile[data-m="weak dislike"]{border-color:#f0a640} #apt .tile[data-m="strong dislike"]{border-color:#ff7a6c}
#apt .ph{border:0;border-radius:0;padding:0;background:#0b0d0c;min-height:120px} #apt .ph img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover}
#apt .body{padding:10px;display:grid;gap:8px;margin-top:auto} #apt .flag{color:#f5bd6b;font-size:14px}
#apt .mk{display:grid;grid-template-columns:repeat(4,1fr);gap:5px} #apt .mk button{padding:3px 2px;font-size:13px;line-height:1.15}
#apt .mk [data-k=like][aria-pressed=true]{background:#1e4a2b;color:#9ff0b6;border-color:#5fca7e}
#apt .mk [data-k="weak dislike"][aria-pressed=true]{background:#4a3410;color:#ffd08a;border-color:#f0a640}
#apt .mk [data-k="strong dislike"][aria-pressed=true]{background:#55201b;color:#ffb8b0;border-color:#ff7a6c}
#apt .btn{display:inline-flex;align-items:center} #apt dialog{margin:auto;padding:0;border:1px solid #3b433d;border-radius:12px;background:#1b1f1c;color:inherit;width:min(94vw,760px);max-height:92vh;overflow:auto}
#apt dialog::backdrop{background:#000c} #apt dialog .w{padding:14px} #apt .pick{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:6px}
#apt .pick button{padding:0;overflow:hidden;min-height:0} #apt .pick img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover} #apt .pick [aria-pressed=false]{opacity:.25}
#apt #apt-lb{width:100vw;height:100dvh;max-width:none;max-height:none;margin:0;border:0;border-radius:0;padding:0;background:#080a09}
#apt #apt-lb[open]{display:grid;grid-template-rows:minmax(0,1fr) auto} #apt #apt-big{width:100%;height:100%;object-fit:contain}
#apt #apt-lb .body{background:#1b1f1c;padding:12px 14px calc(12px + env(safe-area-inset-bottom,0px))}
</style>`);
document.body.insertAdjacentHTML('beforeend', `<div id="apt" hidden><div class="w">
  <div class="row"><h1>Apartment photos</h1><span class="dim" id="apt-status" role="status"></span></div>
  <div class="row"><button id="apt-who"></button><button id="apt-reload">Reload</button><button id="apt-open-add">Add photos</button><a class="btn" id="apt-link" target="_blank" rel="noopener">Listing</a></div>
  <label><span class="dim">Building, best transit score first</span><select id="apt-home"></select></label>
  <div id="apt-head"></div>
  <div class="row" id="apt-filters"></div><div class="grid" id="apt-grid"></div></div>
  <dialog id="apt-lb"><img id="apt-big" referrerpolicy="no-referrer" alt=""><div class="body" id="apt-lbbody"></div></dialog>
  <dialog id="apt-add"><div class="w"><h1 id="apt-add-title"></h1>
    <p>Open the listing’s gallery on Zillow, scroll to the end, then tap your saved bookmark. It copies the photo links. Paste them here.</p>
    <textarea id="apt-paste" aria-label="Photo links" placeholder="Paste photo links"></textarea>
    <p id="apt-found" class="dim"></p><div class="pick" id="apt-pick"></div>
    <div class="row"><button id="apt-add-go" disabled>Add photos</button><button id="apt-add-close">Close</button></div>
    <details><summary>Set up the bookmark</summary><p>Bookmark any page and name it “Copy photos”. Edit the bookmark and replace its address with this code.</p>
    <p><button id="apt-copy">Copy the code</button></p></details></div></dialog></div>`);
const A = id => document.getElementById('apt-' + id);
const actions = p => `<div class="mk">${MARKS_A.map(([k, t]) => `<button data-k="${k}" aria-pressed="${markOf(p) === k}">${t}</button>`).join('')}</div>`;
function planPicker(p) {
  const ps = plansOf(p.key);
  if (!ps.length && !p.plan) return '';
  const known = ['', '?', ...ps.map(x => x.id)].includes(p.plan);
  const opts = [['?', 'One plan, not sure which'], ['', 'Whole building'], ...ps.map(x => [x.id, x.name]), ...(known ? [] : [[p.plan, p.plan]])];
  const idle = p.plan === '?' && REVIEWERS.some(w => /dislike/.test(markOf(p, w)));
  return `<label><span class="dim">Marks count for</span><select data-plan>${opts.map(([v, t]) => `<option value="${esc(v)}" ${v === p.plan ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`
    + (idle ? '<p class="flag">This dislike doesn’t change a score yet. Choose a plan or the whole building.</p>' : '');
}
const others = p => REVIEWERS.filter(w => w !== REVIEWER && markOf(p, w)).map(w => `<p class="dim">${esc(w)} marked: ${esc(markOf(p, w))}</p>`).join('');
const controls = p => `<p>${esc(p.label || 'Photo')}</p>${p.flag ? `<p class="flag">${esc(p.flag)}</p>` : ''}${others(p)}${planPicker(p)}${actions(p)}`;
function render() {
  const picks = homes.filter(h => h.open || photos.some(p => p.key === h.key)).sort((a, b) => b.transit - a.transit);
  if (!picks.some(h => h.key === cur)) cur = picks[0]?.key ?? null;
  A('who').textContent = `Reviewing as ${REVIEWER}`;
  A('home').innerHTML = picks.map(h => { const n = photos.filter(p => p.key === h.key).length;
    return `<option value="${esc(h.key)}" ${h.key === cur ? 'selected' : ''}>${h.transit} · ${esc(h.name)} (${n ? n + ' photos' : 'no photos'})</option>`; }).join('');
  const h = homes.find(x => x.key === cur); if (!h) { A('head').textContent = 'No open listings in RENTALS.'; return; }
  A('link').href = safeUrl(h.url); A('link').textContent = /zillow\.com/.test(h.url) ? 'Open on Zillow' : 'Open listing';
  const all = mine(), done = all.filter(p => markOf(p)).length;
  A('head').innerHTML = `<p><b>Transit score ${h.transit}</b> · walking ${h.walking} · ${esc(h.decision)} · ${esc(h.area)}</p>
    <p class="dim">You marked ${done} of ${all.length} photos. Tap a mark again to clear it.</p>
    <div class="plans" style="margin-top:8px">${plansOf(cur).sort((a, b) => b.transit - a.transit).map(p => `<div class="plan ${p.decision === 'Rejected' ? 'no' : ''}"><b>${p.transit}</b>
      <div>${esc(p.name)} · ${esc(p.rent || 'rent unknown')}<p class="dim">${esc([p.decision, p.bedroom && p.bedroom !== 'Unknown' ? 'bedroom: ' + p.bedroom.toLowerCase() : '', p.units && 'units ' + p.units].filter(Boolean).join(' · '))}</p></div></div>`).join('')}</div>`;
  A('filters').innerHTML = FILTERS.map(([k, t]) => `<button data-f="${k}" aria-pressed="${filter === k}">${t}</button>`).join('');
  const s = shown();
  A('grid').innerHTML = s.map((p, i) => `<article class="tile" data-id="${esc(p.id)}" data-m="${esc(markOf(p))}"><button class="ph" data-open="${i}" aria-label="Enlarge photo">
    <img src="${img(p.thumb)}" alt="${esc(p.label || 'Listing photo')}" loading="lazy" referrerpolicy="no-referrer"></button><div class="body">${controls(p)}</div></article>`).join('')
    || `<p class="dim">${all.length ? 'No photos in this view.' : 'No photos yet. Tap Add photos.'}</p>`;
  if (A('lb').open) renderBig();
}
function renderBig() {
  const p = list[idx]; if (!p) return;
  if (A('big').getAttribute('src') !== p.url) A('big').src = img(p.url);
  A('big').alt = p.label || 'Listing photo';
  A('lbbody').innerHTML = controls(p) + `<div class="row"><button data-step="-1">Previous</button><button data-step="1">Next</button><span class="dim">${idx + 1} of ${list.length}</span><button data-close style="margin-left:auto">Close</button></div>`;
}
const step = d => { idx = (idx + d + list.length) % list.length; renderBig(); };
function renderFound() {
  const n = found.filter(f => f.on).length;
  A('pick').innerHTML = found.map((f, i) => `<button data-i="${i}" aria-pressed="${f.on}" aria-label="${esc(f.label || 'Photo ' + (i + 1))}"><img src="${thumbUrl(f.id)}" alt="" loading="lazy" referrerpolicy="no-referrer"></button>`).join('');
  A('add-go').disabled = !n; A('add-go').textContent = n ? `Add ${n} photos` : 'Add photos';
}

// ---------- events ----------
const photoAt = el => { const t = el.closest('.tile'); return t ? mine().find(p => p.id === t.dataset.id) : list[idx]; };
document.getElementById('apt').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (d.k) setMark(photoAt(b), d.k);
  else if (d.f) { filter = d.f; render(); }
  else if (d.open !== undefined) { list = shown(); idx = +d.open; renderBig(); A('lb').showModal(); }
  else if (d.step) step(+d.step);
  else if (d.close !== undefined) A('lb').close();
  else if (d.i !== undefined) { found[+d.i].on = !found[+d.i].on; renderFound(); }
});
document.getElementById('apt').addEventListener('change', e => {
  if (e.target.dataset.plan !== undefined) setPlan(photoAt(e.target), e.target.value);
  else if (e.target.id === 'apt-home') { cur = e.target.value; filter = 'all'; render(); A('home').blur(); }
});
A('who').onclick = pickOther;
function pickOther() {
  const next = REVIEWERS[(REVIEWERS.indexOf(REVIEWER) + 1) % REVIEWERS.length];
  REVIEWER = next; try { localStorage.setItem('pa_reviewer', next); } catch (e) {}
  render();
}
A('reload').onclick = async () => { status('Reading the sheet…'); try { await readAll(); render(); status(pending.length ? 'Saving…' : 'Up to date'); queue(0); } catch (e) { failed(e, 'Couldn’t reload'); } };
A('open-add').onclick = () => { A('add-title').textContent = `Add photos to ${homes.find(h => h.key === cur)?.name || ''}`; A('add').showModal(); };
A('add-close').onclick = () => A('add').close();
A('add-go').onclick = addPhotos;
A('copy').onclick = () => navigator.clipboard.writeText(BOOKMARK).then(() => { A('copy').textContent = 'Copied'; }, () => prompt('Copy this code:', BOOKMARK));
A('paste').oninput = () => {
  const got = parsePasted(A('paste').value), have = new Set(mine().map(p => p.id));
  found = got.filter(f => !have.has(f.id)).map(f => ({...f, on: true}));
  const old = got.length - found.length;
  A('found').textContent = !A('paste').value.trim() ? '' : !got.length ? 'No Zillow photo links in that text.'
    : `${found.length} new photos${old ? `, ${old} already added` : ''}. Tap any that belong to another listing to leave them out.`;
  renderFound();
};
document.addEventListener('keydown', e => {
  if (!A('lb').open || e.metaKey || e.ctrlKey || e.altKey || e.target.tagName === 'SELECT') return;
  if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1);
  else if (/^[1-4]$/.test(e.key)) setMark(list[idx], MARKS_A[e.key - 1][0]); else return;
  e.preventDefault();
});
let x0 = null;
A('big').addEventListener('touchstart', e => { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; }, {passive: true});
A('big').addEventListener('touchend', e => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
window.addEventListener('beforeunload', e => { if (pending.length) { e.preventDefault(); e.returnValue = ''; } });

(async () => {
  document.title = 'Apartment Photos';
  try { await readAll(); }
  catch (e) { if (e instanceof AuthError) return show('auth-screen'); return loading('Couldn’t read the sheet: ' + e.message); }
  show(''); document.getElementById('apt').hidden = false;
  render(); status(pending.length ? 'Saving…' : 'Marks save automatically'); queue(0);
})();
})();
