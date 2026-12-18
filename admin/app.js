'use strict';
// Tapestry admin (2026-12-18).
//
// THIS PAGE HOLDS NO SECRET AND DECIDES NOTHING. The key below is the app's publishable key, the
// same one inside every copy of the iPhone app. Every button here calls a database function that
// checks v2.is_admin() against the signed-in account; someone who is not an admin can load this
// file and gets nothing back. Hiding the page would not be the protection, and is not.
//
// Rules this file keeps:
//  • Text that came from a user (names, notes, messages) is only ever put on the page with
//    textContent. Never innerHTML.
//  • A reported picture is fetched only when asked for, kept in memory, never cached to disk.
//  • For a report that involves someone under 18 the picture is NOT shown here at all.
//  • Sign-out ends THIS browser's session only (scope=local). A global sign-out would sign the
//    phone out too.
const API = 'https://jrdikjncaxdzxmxcddjv.supabase.co';
const KEY = 'sb_publishable_I0bLlOuMPBw81zWPyI5RuQ_zM7WC1LN';
const BUCKET = 'sticker-assets';
const NCMEC_FORM = 'https://report.cybertip.org/cybertip/login';
const IDLE_MS = 30 * 60 * 1000;
const STORE = 'tapestry-admin-session';

const REASONS = {
  nudity_sexual: 'Nudity or sexual content',
  intimate_image_without_consent: 'Intimate image shared without consent',
  involves_minor: 'Involves someone under 18',
  grooming: 'An adult pressuring or grooming someone under 18',
  harassment: 'Bullying or harassment',
  hate: 'Hate speech or symbols',
  violence_self_harm: 'Violence, threats or self-harm',
  impersonation_or_me_without_consent: 'Impersonation, or me without my consent',
  spam: 'Spam or scam',
  copyright: 'Copyright infringement',
  other: 'Something else',
};
const KIND_WORD = { user: 'profile', send: 'scrap', placement: 'scrap on a tile', canvas: 'tile', tapestry: 'tapestry', message: 'message' };

const $ = (id) => document.getElementById(id);
const state = { view: 'overview', list: 'open', range: 30, reports: [], selected: null, metrics: null, trends: null, blocks: null };
let session = null;
let idleTimer = null;

// ── small DOM helpers ──────────────────────────────────────────────────────────────────────
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}
function svg(tag, attrs, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
  for (const kid of kids.flat(Infinity)) if (kid != null) el.append(kid);
  return el;
}
const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };
const fmt = (n) => Number(n || 0).toLocaleString();
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) + '%' : '–');
const dayLabel = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const whenLocal = (ts) => (ts ? new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '–');
const whenUTC = (ts) => (ts ? new Date(ts).toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'medium' }) + ' UTC' : '–');
function ago(ts) {
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' d ago';
}
function showError(msg) { const el = $('app-error'); el.textContent = msg || ''; el.hidden = !msg; }

// ── tooltip ────────────────────────────────────────────────────────────────────────────────
function tipOn(el, text) {
  el.addEventListener('mousemove', (e) => {
    const t = $('tip'); t.textContent = text(); t.hidden = false;
    const x = Math.min(e.clientX + 12, window.innerWidth - t.offsetWidth - 8);
    t.style.left = x + 'px'; t.style.top = (e.clientY + 14) + 'px';
  });
  el.addEventListener('mouseleave', () => { $('tip').hidden = true; });
}

// ── session and calls ──────────────────────────────────────────────────────────────────────
function saveSession(j) {
  session = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000 };
  sessionStorage.setItem(STORE, JSON.stringify(session));
}
function dropSession() { session = null; sessionStorage.removeItem(STORE); }

async function raw(path, { method = 'POST', body, headers = {}, auth = true } = {}) {
  if (auth) await fresh();
  const res = await fetch(API + path, {
    method,
    cache: 'no-store',
    headers: Object.assign({ apikey: KEY, 'Content-Type': 'application/json' },
      auth && session ? { Authorization: 'Bearer ' + session.access_token } : {}, headers),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
  if (!res.ok) {
    const msg = (json && (json.message || json.msg || json.error_description || json.error)) || ('Request failed (' + res.status + ')');
    const err = new Error(msg); err.status = res.status; throw err;
  }
  return json;
}
async function fresh() {
  if (!session) throw new Error('Signed out');
  if (session.expires_at - Date.now() > 60000) return;
  try {
    const j = await raw('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: session.refresh_token }, auth: false });
    saveSession(j);
  } catch (e) {
    dropSession(); showSignIn('Your session ended. Sign in again.'); throw e;
  }
}
const rpc = (fn, params) => raw('/rest/v1/rpc/' + fn, { body: params || {}, headers: { 'Content-Profile': 'v2' } });

// ── sign in ────────────────────────────────────────────────────────────────────────────────
let pendingPhone = '';
function normalisePhone(v) {
  const t = v.trim();
  const digits = t.replace(/\D/g, '');
  if (t.startsWith('+')) return '+' + digits;
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits;
  return null;
}
function showSignIn(msg) {
  $('app').hidden = true; $('signin').hidden = false;
  $('phone-form').hidden = false; $('code-form').hidden = true;
  $('signin-error').textContent = msg || '';
  clearTimeout(idleTimer);
}
$('phone-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const phone = normalisePhone($('phone').value);
  if (!phone) { $('signin-error').textContent = 'Enter the full number, with area code.'; return; }
  $('signin-error').textContent = '';
  const btn = e.submitter; btn.disabled = true;
  try {
    await raw('/auth/v1/otp', { body: { phone, create_user: false }, auth: false });
    pendingPhone = phone;
    $('phone-form').hidden = true; $('code-form').hidden = false; $('code').value = ''; $('code').focus();
  } catch (err) {
    $('signin-error').textContent = "Couldn't send a code to that number. " + err.message;
  } finally { btn.disabled = false; }
});
$('code-back').addEventListener('click', () => showSignIn(''));
$('code-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.submitter; btn.disabled = true;
  $('signin-error').textContent = '';
  try {
    const j = await raw('/auth/v1/verify', { body: { type: 'sms', phone: pendingPhone, token: $('code').value.trim() }, auth: false });
    saveSession(j);
    await enter();
  } catch (err) {
    $('signin-error').textContent = "That code didn't work. " + err.message;
  } finally { btn.disabled = false; }
});
async function signOut(msg) {
  try { if (session) await raw('/auth/v1/logout?scope=local', { body: {} }); } catch (_) { /* gone either way */ }
  dropSession(); showSignIn(msg || '');
}
function armIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => signOut('Signed out after 30 minutes without activity.'), IDLE_MS);
}
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => { if (session) armIdle(); }));

async function enter() {
  let ok = false;
  try { ok = (await rpc('is_admin')) === true; } catch (_) { ok = false; }
  if (!ok) { await signOut("That account isn't an admin."); return; }
  $('signin').hidden = true; $('app').hidden = false;
  armIdle();
  show(state.view);
  await loadAll();
}

// ── loading ────────────────────────────────────────────────────────────────────────────────
async function loadAll() {
  showError('');
  const tz = -new Date().getTimezoneOffset();
  try {
    const [reports, metrics, trends] = await Promise.all([
      rpc('admin_reports', { p_status: 'all' }),
      rpc('admin_metrics', { p_tz_offset_minutes: tz }),
      rpc('admin_trends', { p_tz_offset_minutes: tz, p_days: 60 }),
    ]);
    state.reports = reports || []; state.metrics = metrics; state.trends = trends;
    if (state.view === 'blocks') state.blocks = await rpc('admin_block_counts');
  } catch (err) {
    if (session) showError("Couldn't load: " + err.message);
    return;
  }
  render();
}
const minorReason = (r) => r.reason === 'involves_minor' || r.reason === 'grooming';
const urgent = (r) => minorReason(r) || r.reason === 'intimate_image_without_consent';
const lists = () => ({
  open: state.reports.filter((r) => r.status === 'open'),
  ncmec: state.reports.filter((r) => r.status === 'actioned' && (r.evidence_held || minorReason(r)) && !r.ncmec_report_id),
  resolved: state.reports.filter((r) => r.status !== 'open'),
});

function show(view) {
  state.view = view;
  for (const v of ['overview', 'reports', 'blocks']) $('view-' + v).hidden = v !== view;
  document.querySelectorAll('#nav .tab').forEach((b) => {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}
function render() {
  const open = lists().open.length;
  $('nav-open').hidden = open === 0; $('nav-open').textContent = open;
  if (state.view === 'overview') renderOverview();
  if (state.view === 'reports') renderReports();
  if (state.view === 'blocks') renderBlocks();
}
$('nav').addEventListener('click', async (e) => {
  const b = e.target.closest('.tab'); if (!b) return;
  show(b.dataset.view);
  if (b.dataset.view === 'blocks' && !state.blocks) {
    try { state.blocks = await rpc('admin_block_counts'); } catch (err) { showError("Couldn't load blocks: " + err.message); }
  }
  render();
});
$('refresh').addEventListener('click', () => { state.blocks = null; loadAll(); });
$('signout').addEventListener('click', () => signOut(''));

// ── overview ───────────────────────────────────────────────────────────────────────────────
function tile(label, num, sub, alert) {
  return h('div', { class: 'tile' + (alert ? ' alert' : '') },
    h('h3', { text: label }), h('div', { class: 'num', text: fmt(num) }), h('div', { class: 'sub', text: sub }));
}
function niceMax(v) {
  if (v <= 4) return 4;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}
// A column with a 4px rounded data end, anchored to the baseline.
function column(x, y, w, hgt, cls) {
  const r = Math.min(4, w / 2, hgt);
  const d = hgt <= 0 ? '' : `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
  return svg('path', { d, class: 'mark ' + cls });
}
function tableToggle(card, columns, rows) {
  const wrap = h('div', { class: 'table-wrap', hidden: true },
    h('table', { class: 'data' },
      h('thead', null, h('tr', null, columns.map((c) => h('th', { text: c })))),
      h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', { text: String(c) })))))));
  const btn = h('button', { class: 'plain table-toggle', text: 'Table', 'aria-expanded': 'false' });
  btn.addEventListener('click', () => {
    wrap.hidden = !wrap.hidden; btn.setAttribute('aria-expanded', String(!wrap.hidden));
    card.querySelector('svg').toggleAttribute('hidden', !wrap.hidden);
  });
  return { btn, wrap };
}
function barCard(title, unit, days, key) {
  const W = 360, H = 132, L = 28, R = 4, T = 8, B = 18;
  const vals = days.map((d) => Number(d[key] || 0));
  const total = vals.reduce((a, b) => a + b, 0);
  const max = niceMax(Math.max(1, ...vals));
  const step = (W - L - R) / days.length;
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${title}: ${fmt(total)} in the last ${days.length} days` });
  for (const v of [0, max / 2, max]) {
    g.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'gridline' }));
    const t = svg('text', { x: L - 5, y: y(v) + 4, 'text-anchor': 'end' }); t.textContent = fmt(v); g.append(t);
  }
  days.forEach((d, i) => {
    const x = L + i * step + 1, w = Math.max(1, step - 2);
    const grp = svg('g', null,
      svg('rect', { x: L + i * step, y: T, width: step, height: H - T - B, class: 'hit' }),
      column(x, y(vals[i]), w, y(0) - y(vals[i]), 's1'));
    tipOn(grp, () => `${dayLabel(d.day)}\n${fmt(vals[i])} ${unit}`);
    g.append(grp);
  });
  [0, Math.floor((days.length - 1) / 2), days.length - 1].forEach((i, n) => {
    const t = svg('text', { x: L + i * step + step / 2, y: H - 4, 'text-anchor': n === 0 ? 'start' : n === 2 ? 'end' : 'middle' });
    t.textContent = dayLabel(days[i].day); g.append(t);
  });
  const card = h('div', { class: 'card' });
  const tt = tableToggle(card, ['Day', title], days.slice().reverse().map((d) => [dayLabel(d.day), fmt(d[key])]));
  card.append(h('div', { class: 'head' }, h('h3', { text: title }), h('span', { class: 'big', text: fmt(total) }), tt.btn), g, tt.wrap);
  return card;
}
function cohortCard(weeks) {
  const W = 1120, H = 210, L = 30, R = 4, T = 10, B = 20;
  const series = [['joined', 'Joined', 's1'], ['made_scrap', 'Made a scrap', 's2'], ['came_back', 'Made scraps on 2+ days', 's3']];
  const max = niceMax(Math.max(1, ...weeks.map((w) => Number(w.joined))));
  const step = (W - L - R) / weeks.length;
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'People who joined each week, and how far they got' });
  for (const v of [0, max / 2, max]) {
    g.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'gridline' }));
    const t = svg('text', { x: L - 5, y: y(v) + 4, 'text-anchor': 'end' }); t.textContent = fmt(v); g.append(t);
  }
  weeks.forEach((w, i) => {
    const gx = L + i * step, bw = Math.min(22, Math.max(2, (step - 12) / 3 - 2));
    const grp = svg('g', null, svg('rect', { x: gx, y: T, width: step, height: H - T - B, class: 'hit' }));
    series.forEach(([k, , cls], s) => {
      const v = Number(w[k] || 0);
      grp.append(column(gx + (step - 3 * bw - 4) / 2 + s * (bw + 2), y(v), bw, y(0) - y(v), cls));
    });
    tipOn(grp, () => `Week of ${dayLabel(w.week)}\nJoined ${fmt(w.joined)}\nMade a scrap ${fmt(w.made_scrap)} (${pct(w.made_scrap, w.joined)})\nOn 2+ days ${fmt(w.came_back)} (${pct(w.came_back, w.joined)})`);
    g.append(grp);
    const t = svg('text', { x: gx + step / 2, y: H - 5, 'text-anchor': 'middle' }); t.textContent = dayLabel(w.week); g.append(t);
  });
  const card = h('div', { class: 'card' });
  const tt = tableToggle(card, ['Week of', 'Joined', 'Made a scrap', 'On 2+ days'],
    weeks.slice().reverse().map((w) => [dayLabel(w.week), fmt(w.joined), `${fmt(w.made_scrap)} (${pct(w.made_scrap, w.joined)})`, `${fmt(w.came_back)} (${pct(w.came_back, w.joined)})`]));
  card.append(
    h('div', { class: 'head' }, h('h3', { text: 'By the week people joined' }), tt.btn),
    h('div', { class: 'legend' }, series.map(([, label, cls]) => h('span', null, h('i', { class: cls }), label))),
    g, tt.wrap);
  return card;
}
function funnelCard(f) {
  const rows = [['Joined', f.joined], ['Finished sign-up', f.finished], ['Made a scrap', f.made_scrap],
    ['Has a friend', f.has_friend], ['Made scraps on 2+ days', f.came_back], ['Put a scrap on a tile', f.placed]];
  const W = 1120, RH = 28, L = 190, R = 110, H = rows.length * RH + 4;
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'How far people get' });
  rows.forEach(([label, v], i) => {
    const yy = i * RH + 4, w = Math.max(2, (W - L - R) * (f.joined ? v / f.joined : 0));
    const r = Math.min(4, w / 2);
    const lab = svg('text', { x: L - 10, y: yy + 15, 'text-anchor': 'end', class: 'value' }); lab.textContent = label;
    const bar = svg('path', { class: 'mark s1', d: `M${L},${yy}H${L + w - r}Q${L + w},${yy} ${L + w},${yy + r}V${yy + 20 - r}Q${L + w},${yy + 20} ${L + w - r},${yy + 20}H${L}Z` });
    const val = svg('text', { x: L + w + 8, y: yy + 15, class: 'value' }); val.textContent = `${fmt(v)}  ·  ${pct(v, f.joined)}`;
    g.append(lab, bar, val);
  });
  return h('div', { class: 'card' }, h('div', { class: 'head' }, h('h3', { text: 'How far people get (everyone who has joined)' })), g);
}
function renderOverview() {
  const el = clear($('view-overview'));
  const m = state.metrics, t = state.trends; if (!m || !t) return;
  const L = lists();
  const urgentOpen = L.open.filter(urgent).length;
  el.append(h('div', { class: 'tiles' },
    tile('Open reports', L.open.length, urgentOpen ? `${urgentOpen} urgent` : 'none urgent', L.open.length > 0),
    tile('To report to NCMEC', L.ncmec.length, 'removed, no report number yet', L.ncmec.length > 0),
    tile('Accounts', m.accounts_total, `+${fmt(m.accounts_new_7d)} in 7 days`),
    tile('Opened the app, 7 days', m.opened_7d, `${fmt(m.opened_today)} today`),
    tile('Scraps saved, 7 days', m.scraps_7d, `by ${fmt(m.savers_7d)} people`),
    tile('Sent, last 24 hours', m.sent_24h, `by ${fmt(m.senders_24h)} people`)));
  const days = t.days.slice(-state.range);
  el.append(h('div', { class: 'filters' }, h('span', { class: 'muted small', text: 'Show the last' }),
    [14, 30, 60].map((n) => h('button', { class: 'chip', 'aria-pressed': String(state.range === n), text: n + ' days',
      onclick: () => { state.range = n; renderOverview(); } }))));
  el.append(h('div', { class: 'grid' },
    barCard('New accounts', 'new accounts', days, 'accounts'),
    barCard('Scraps saved', 'scraps saved', days, 'scraps'),
    barCard('People saving a scrap', 'people', days, 'savers'),
    barCard('New friendships', 'friendships', days, 'friendships'),
    barCard('Tiles published', 'tiles', days, 'tiles'),
    barCard('Reports received', 'reports', days, 'reports')));
  el.append(h('div', { class: 'grid' }, cohortCard(t.weeks)), h('div', { class: 'grid' }, funnelCard(t.funnel)));
  el.append(h('p', { class: 'note', text:
    `The charts leave out ${fmt(t.excluded_accounts)} accounts (yours and the test accounts); the six numbers at the top include them. ` +
    'Days are your computer\'s days. Sent scraps and messages are deleted a day after they are opened, so sending cannot be charted over time: ' +
    '"made scraps on 2+ days" is the nearest thing here to people coming back.' }));
}

// ── reports ────────────────────────────────────────────────────────────────────────────────
$('report-filters').addEventListener('click', (e) => {
  const b = e.target.closest('.chip'); if (!b) return;
  state.list = b.dataset.list; state.selected = null; renderReports();
});
function renderReports() {
  const L = lists(), rows = L[state.list];
  document.querySelectorAll('#report-filters .chip').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.list === state.list));
    const n = L[b.dataset.list].length;
    b.textContent = b.textContent.replace(/ \(\d+\)$/, '') + (b.dataset.list !== 'resolved' ? ` (${n})` : '');
  });
  const ul = clear($('report-list'));
  if (!rows.length) {
    ul.append(h('li', { class: 'empty', text: state.list === 'open' ? 'No open reports.' : state.list === 'ncmec' ? 'Nothing is waiting to be reported.' : 'Nothing resolved yet.' }));
  }
  if (!rows.some((r) => r.id === state.selected)) state.selected = rows.length ? rows[0].id : null;
  for (const r of rows) {
    const li = h('li', { tabindex: '0', 'aria-selected': String(r.id === state.selected) },
      h('div', { class: 'title', text: REASONS[r.reason] || r.reason }),
      r.status === 'open' && urgent(r) ? h('div', { class: 'flag', text: deadlineText(r) || 'Urgent' }) : null,
      h('div', { class: 'small muted', text: `${KIND_WORD[r.target_kind] || r.target_kind} · @${r.reported_username || 'unknown'} · ${ago(r.created_at)}` }));
    const pick = () => { state.selected = r.id; renderReports(); };
    li.addEventListener('click', pick);
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    ul.append(li);
  }
  renderDetail(rows.find((r) => r.id === state.selected));
}
function deadlineText(r) {
  if (r.reason !== 'intimate_image_without_consent') return null;
  const hrs = Math.round((new Date(r.created_at).getTime() + 48 * 3600e3 - Date.now()) / 3600e3);
  return hrs >= 0 ? `Remove within ${hrs} h (legal deadline)` : `Legal deadline passed ${-hrs} h ago`;
}
function dl(pairs) {
  return h('dl', null, pairs.filter(Boolean).map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v == null || v === '' ? '–' : String(v) })]));
}
function removeWords(r) {
  switch (r.target_kind) {
    case 'user': return ['Clear profile (name, bio, photo)', 'Resets their name to their username and removes their bio, pronouns and photo.'];
    case 'tapestry': return ['Clear tapestry title', 'Renames the tapestry "Untitled" and clears its description.'];
    case 'canvas': return ['Delete tile', 'Deletes the tile and every scrap on it, for everyone. A photo background is also removed everywhere and blocked from being uploaded again.'];
    case 'message': return ['Delete message', 'Deletes this message from the chat, for everyone. The words stay on the report.'];
    default: return ['Remove scrap everywhere', 'Removes this picture and every edited copy from every tile, chat and collection, and blocks the same picture from being uploaded again.'];
  }
}
function confirmBox(title, body, okLabel) {
  return new Promise((resolve) => {
    const d = $('confirm');
    $('confirm-title').textContent = title; $('confirm-body').textContent = body; $('confirm-ok').textContent = okLabel;
    let answer = false;
    $('confirm-ok').onclick = () => { answer = true; d.close(); };
    $('confirm-cancel').onclick = () => d.close();
    d.onclose = () => resolve(answer);
    d.showModal();
  });
}
async function act(box, fn) {
  const err = box.querySelector('.error'); err.textContent = '';
  box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try { await fn(); await loadAll(); }
  catch (e) { err.textContent = "That didn't go through: " + e.message; box.querySelectorAll('button').forEach((b) => { b.disabled = false; }); }
}
async function fetchBlobURL(path) {
  const j = await raw(`/storage/v1/object/sign/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`, { body: { expiresIn: 60 } });
  const res = await fetch(API + '/storage/v1' + j.signedURL, { cache: 'no-store' });
  if (!res.ok) throw new Error('The file could not be read (' + res.status + ').');
  return URL.createObjectURL(await res.blob());
}
function mediaSection(r) {
  const isAudio = r.asset_kind === 'audio';
  const path = isAudio ? r.storage_path : (r.asset_kind === 'video' ? (r.poster_path || r.storage_path) : r.storage_path);
  if (!path) return null;
  const sec = h('section', null, h('h3', { text: isAudio ? 'Voice message' : 'Reported picture' }));
  if (minorReason(r)) {
    sec.append(h('p', { class: 'warn', text: 'Not shown on a computer. A report that involves someone under 18 is reviewed in the app, on your phone, so the picture never lands in a browser. You can still decide here.' }));
    return sec;
  }
  const btn = h('button', { text: isAudio ? 'Load the voice message' : (r.asset_kind === 'video' ? 'Show the video\'s first frame' : 'Show the picture') });
  const err = h('p', { class: 'error small' });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const url = await fetchBlobURL(path);
      btn.replaceWith(isAudio ? h('audio', { controls: true, src: url }) : h('img', { class: 'media', src: url, alt: 'The reported picture' }));
    } catch (e) { err.textContent = e.message; btn.disabled = false; }
  });
  sec.append(btn, err, h('p', { class: 'small muted', text: 'Loaded only when you ask, and not kept on this computer. Do not save or screenshot it.' }));
  return sec;
}
function renderDetail(r) {
  const el = clear($('report-detail'));
  if (!r) { el.append(h('p', { class: 'muted', text: 'Choose a report.' })); return; }
  const snap = r.snapshot || {};
  el.append(h('h2', { text: REASONS[r.reason] || r.reason }));
  el.append(h('section', null, dl([
    ['What', KIND_WORD[r.target_kind] || r.target_kind],
    ['Received', `${whenLocal(r.created_at)} (${ago(r.created_at)})`],
    r.status === 'open' && deadlineText(r) ? ['Legal deadline', deadlineText(r)] : null,
    ['Reported by', '@' + (r.reporter_username || 'deleted account')],
    r.note ? ['Their note', r.note] : null,
  ])));
  const media = mediaSection(r); if (media) el.append(media);
  const said = [snap.title && ['Title', snap.title], snap.description && ['Description', snap.description],
    snap.display_name && ['Name', snap.display_name], snap.bio && ['Bio', snap.bio]].filter(Boolean);
  if (said.length || snap.message) {
    el.append(h('section', null, h('h3', { text: 'As reported' }), said.length ? dl(said) : null,
      snap.message ? h('blockquote', { text: snap.message }) : null));
  }
  el.append(h('section', null, h('h3', { text: 'Reported account' }), dl([
    ['Account', '@' + (r.reported_username || 'unknown')],
    r.reported_display_name ? ['Name', r.reported_display_name] : null,
    ['Open reports', fmt(r.reported_open_reports)],
    ['Blocked by', fmt(r.reported_blocked_by) + ' people'],
    ['Banned', r.reported_banned ? 'Yes' : 'No'],
  ])));

  const actions = h('section', { class: 'stack' }, h('h3', { text: r.status === 'open' ? 'Decide' : 'Outcome' }));
  const err = h('p', { class: 'error small' });
  if (r.status === 'open') {
    const [removeLabel, removeBody] = removeWords(r);
    const note = h('textarea', { rows: '2', placeholder: 'Note for the record (optional)', 'aria-label': 'Note for the record' });
    const resolve = (action) => rpc('admin_resolve', { p_report: r.id, p_action: action, p_note: note.value.trim() || null });
    const row = h('div', { class: 'row' },
      h('button', { class: 'danger', text: removeLabel, onclick: async () => {
        const extra = minorReason(r) ? ' Because of the reason, everything about it is kept privately as evidence first. Afterwards, report it to NCMEC and enter the number they give you.' : '';
        if (await confirmBox(removeLabel + '?', removeBody + extra, 'Remove')) act(actions, () => resolve('remove_content'));
      } }),
      !minorReason(r) ? h('button', { class: 'danger', text: 'Keep as evidence, then remove', onclick: async () => {
        if (await confirmBox('Keep as evidence, then remove?', 'Everything about it is kept privately for a year: who sent it, to whom and when. Then it is removed as usual. Use this when it may involve someone under 18, and report it to NCMEC afterwards.', 'Keep and remove')) act(actions, () => resolve('preserve_remove'));
      } }) : null,
      h('button', { text: 'Dismiss: no violation', onclick: async () => {
        if (await confirmBox('Dismiss this report?', 'Nothing is removed. The report is closed.', 'Dismiss')) act(actions, () => resolve('dismiss'));
      } }));
    actions.append(note, row);
  } else {
    actions.append(dl([['Status', r.status], r.action ? ['Action', r.action] : null,
      r.resolved_at ? ['Resolved', whenLocal(r.resolved_at)] : null, r.admin_note ? ['Note', r.admin_note] : null]));
  }
  if (r.reported_user_id) {
    const name = '@' + (r.reported_username || 'this account');
    actions.append(h('div', { class: 'row' }, r.reported_banned
      ? h('button', { text: 'Unban ' + name, onclick: async () => {
        if (await confirmBox('Unban ' + name + '?', 'They can sign in and send again. Nothing was deleted by the ban.', 'Unban')) act(actions, () => ban(r.reported_user_id, false, null, r.id));
      } })
      : h('button', { class: 'danger', text: 'Ban ' + name, onclick: async () => {
        if (await confirmBox('Ban ' + name + '?', "They can't sign in, send anything or be added, and they disappear from search. Their friendships, chats and content stay until you remove them. Unban undoes it.", 'Ban')) act(actions, () => ban(r.reported_user_id, true, r.reason, r.id));
      } })));
  }
  actions.append(err);
  el.append(actions);
  if (r.status !== 'open' && (r.evidence_held || minorReason(r) || r.ncmec_report_id)) el.append(ncmecSection(r));
}
const ban = (userID, banned, reason, reportID) =>
  raw('/functions/v1/admin-ban-user', { body: { user_id: userID, action: banned ? 'ban' : 'unban', reason, report_id: reportID } });

function ncmecSection(r) {
  const sec = h('section', { class: 'stack' }, h('h3', { text: 'NCMEC' }));
  sec.append(h('p', { class: 'small', text: r.evidence_held
    ? `Evidence is kept${r.evidence_until ? ' until ' + new Date(r.evidence_until).toLocaleDateString(undefined, { dateStyle: 'medium' }) : ''}.`
    : 'Nothing was kept when this was removed. Saving a report number keeps what is left.' }));
  const err = h('p', { class: 'error small' });
  if (r.ncmec_report_id) {
    sec.append(dl([['NCMEC report', r.ncmec_report_id]]));
  } else {
    const input = h('input', { type: 'text', placeholder: 'NCMEC report number', 'aria-label': 'NCMEC report number', autocomplete: 'off' });
    sec.append(h('div', { class: 'row' }, input, h('button', { class: 'primary', text: 'Save report number', onclick: () => {
      const v = input.value.trim(); if (!v) { err.textContent = 'Enter the number NCMEC gave you.'; return; }
      act(sec, () => rpc('note_ncmec_report', { p_report: r.id, p_ncmec_id: v }));
    } })));
  }
  sec.append(h('div', { class: 'row' },
    h('a', { href: NCMEC_FORM, target: '_blank', rel: 'noopener noreferrer', text: "Open NCMEC's reporting form" })));
  if (r.evidence_held) {
    const out = h('div', { class: 'stack' });
    const btn = h('button', { text: "Show the details for NCMEC's form" });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const e = await rpc('admin_evidence', { p_report: r.id });
        btn.remove();
        if (!e) { out.append(h('p', { class: 'muted small', text: 'Nothing is on record for this report.' })); return; }
        const account = (title, a) => [h('h3', { text: title }), dl([
          ['Account', '@' + (a.username || 'unknown')], a.display_name ? ['Name', a.display_name] : null,
          a.email ? ['E-mail', a.email] : null, a.phone ? ['Phone', a.phone] : null,
          ['Joined', whenUTC(a.created_at)], a.last_sign_in_at ? ['Last sign-in', whenUTC(a.last_sign_in_at)] : null,
          ['Account ID', a.user_id]])];
        if (e.reported_account) out.append(...account('Reported account', e.reported_account));
        (e.uploaders || []).forEach((a) => out.append(...account('Uploaded by', a)));
        (e.files || []).forEach((f) => out.append(h('h3', { text: 'File' }), dl([['Type', f.mime], ['Uploaded', whenUTC(f.uploaded_at)]]), h('div', { class: 'mono', text: f.hash || '' })));
        if ((e.sent_at || []).length) out.append(h('h3', { text: 'Sent' }), dl(e.sent_at.map((t, i) => [String(i + 1), whenUTC(t)])));
        if ((e.recipients || []).length) out.append(h('h3', { text: 'People in the chats it was sent to' }),
          h('p', { text: e.recipients.map((a) => '@' + (a.username || 'deleted account')).join(', ') }));
        if (e.chat_messages_kept) out.append(h('p', { class: 'small muted', text: `${fmt(e.chat_messages_kept)} messages from the chat are kept with the evidence.` }));
      } catch (ex) { err.textContent = "Couldn't load that: " + ex.message; btn.disabled = false; }
    });
    sec.append(btn, out);
  }
  sec.append(err, h('p', { class: 'small muted', text: 'File the report on NCMEC\'s site, then enter the number they give you. The evidence is kept for a year from that day and then released. Each time the details are shown, it is logged.' }));
  return sec;
}

// ── blocks ─────────────────────────────────────────────────────────────────────────────────
function renderBlocks() {
  const el = clear($('view-blocks'));
  const rows = state.blocks || [];
  const card = h('div', { class: 'card stack' }, h('h3', { text: 'People blocked in the last 30 days' }));
  if (!rows.length) card.append(h('p', { class: 'muted', text: 'Nobody has been blocked in the last 30 days.' }));
  else {
    card.append(h('table', { class: 'data' },
      h('thead', null, h('tr', null, ['Account', 'Blocked by', 'Open reports', 'Banned', ''].map((c) => h('th', { text: c })))),
      h('tbody', null, rows.map((b) => {
        const name = '@' + (b.username || 'unknown');
        return h('tr', null, h('td', { text: name + (b.display_name ? ' · ' + b.display_name : '') }),
          h('td', { text: fmt(b.blocked_by) }), h('td', { text: fmt(b.open_reports) }), h('td', { text: b.banned ? 'Yes' : 'No' }),
          h('td', null, h('button', { class: b.banned ? '' : 'danger', text: b.banned ? 'Unban' : 'Ban', onclick: async () => {
            const ok = b.banned
              ? await confirmBox('Unban ' + name + '?', 'They can sign in and send again. Nothing was deleted by the ban.', 'Unban')
              : await confirmBox('Ban ' + name + '?', "They can't sign in, send anything or be added, and they disappear from search. Unban undoes it.", 'Ban');
            if (ok) { state.blocks = null; act(card, async () => { await ban(b.user_id, !b.banned, null, null); state.blocks = await rpc('admin_block_counts'); }); }
          } })));
      }))));
  }
  card.append(h('p', { class: 'error small' }), h('p', { class: 'small muted', text: 'Someone blocked by several people may need a look even without a report.' }));
  el.append(card);
}

// ── start ──────────────────────────────────────────────────────────────────────────────────
(function start() {
  try { session = JSON.parse(sessionStorage.getItem(STORE) || 'null'); } catch (_) { session = null; }
  if (session && session.access_token) enter(); else showSignIn('');
})();
