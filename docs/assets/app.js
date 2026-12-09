// F&S Honeymoon — single-page app. No build step; the trip data arrives encrypted in data/bundle.json
// (see tools/build.mjs) and is decrypted in the browser with the shared passphrase.

const KEY_STORE = 'fs.key';
const PREFS = 'fs.prefs';
const SYNC = 'fs.lastSync';
const app = document.getElementById('app');

const state = {
  bundle: null,      // encrypted bundle as fetched
  key: null,         // CryptoKey
  raw: null,         // raw key bytes (used to sign live-location requests)
  trip: null,        // decrypted trip.json
  manifest: {},      // path -> { id, type, size }
  model: null,       // derived data
  urls: new Map(),   // path -> blob URL
  maps: [],
  filters: { leg: '', type: '', date: '' },
  photoLeg: 'all',
  docFilter: { traveller: 'all', leg: 'all' },
  auth: { googleClientId: '', keyEndpoint: '' }, // public settings from auth.json (Sign in with Google)
};

const prefs = Object.assign({ hideRefs: false }, JSON.parse(localStorage.getItem(PREFS) || '{}'));
const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify(prefs));

// ---------------------------------------------------------------- time
// Add ?now=2026-12-19T05:00:00Z to the URL to preview the site as it will look on that date.
// The preview clock keeps ticking from that moment, so countdowns can be checked.
const NOW_OVERRIDE = new URLSearchParams(location.search).get('now');
const NOW_SHIFT = NOW_OVERRIDE && !Number.isNaN(Date.parse(NOW_OVERRIDE)) ? Date.parse(NOW_OVERRIDE) - Date.now() : 0;
const now = () => new Date(Date.now() + NOW_SHIFT);
const pad = (n) => String(n).padStart(2, '0');
const localISO = (d = now()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const D = (iso) => new Date(iso + 'T00:00:00Z');
const fmt = (iso, o) => D(iso).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o });
const fmtDay = (iso) => fmt(iso, { weekday: 'short', day: 'numeric', month: 'short' });
const fmtShort = (iso) => fmt(iso, { day: 'numeric', month: 'short' });
const nightsBetween = (a, b) => Math.round((D(b) - D(a)) / 864e5);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const shiftTime = (t, mins) => {
  const [h, m] = t.split(':').map(Number);
  const v = Math.min(Math.max(h * 60 + m + mins, 0), 23 * 60 + 59);
  return `${pad(Math.floor(v / 60))}:${pad(v % 60)}`;
};
const toUTC = (date, time, tz) => {
  const off = state.trip.timezones[tz]?.offset ?? 0;
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return Date.UTC(y, mo - 1, d, h, mi) - off * 3600e3;
};
const dateRange = (a, b) => {
  const da = D(a), db = D(b);
  if (da.getUTCMonth() === db.getUTCMonth()) return `${da.getUTCDate()}–${fmtShort(b)}`;
  return `${fmtShort(a)} – ${fmtShort(b)}`;
};

// ---------------------------------------------------------------- html helpers
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const md = (s) => h(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');
const tbc = (label = 'TBC') => `<span class="tbc">${h(label)}</span>`;
const val = (v, label) => (v === null || v === undefined || v === '' ? tbc(label) : h(v));
const dot = (s) => `<span class="dot ${h(s)}" aria-hidden="true"></span>`;
const STATUS_TEXT = { ok: 'Confirmed', warn: 'Needs checking', missing: 'Not booked' };
const statusBadge = (s, text) => `<span class="badge">${dot(s)}${h(text || STATUS_TEXT[s] || s)}</span>`;
const refPill = (ref, label) => (ref
  ? `<span class="ref">${label ? `<span class="ref-label">${h(label)}</span>` : ''}<code>${h(ref)}</code><button type="button" data-copy="${h(ref)}" aria-label="Copy ${h(ref)}" title="Copy">⧉</button></span>`
  : tbc());
const telLink = (p) => `<a href="tel:${h(p.replace(/[^\d+]/g, ''))}">${h(p)}</a>`;
const fileImg = (path, alt, cls = '') => `<img data-file="${h(path)}" alt="${h(alt || '')}" class="${cls}" loading="lazy">`;

// ---------------------------------------------------------------- illustrations
// Placeholder landscapes in each leg's tint, used until real photos are added in trip.json.
function rng(seed) { let s = seed; return () => ((s = (s * 9301 + 49297) % 233280) / 233280); }
function ridge(base, amp, seed, fill, freq = 1, opacity = 1) {
  const r = rng(seed); const p1 = r() * 6, p2 = r() * 6, p3 = r() * 6;
  let d = 'M0 900 L0 ' + base;
  for (let x = 0; x <= 1600; x += 16) {
    const y = base - amp * (Math.sin(x / 260 * freq + p1) * 0.6 + Math.sin(x / 110 * freq + p2) * 0.3 + Math.sin(x / 41 * freq + p3) * 0.1);
    d += ` L${x} ${y.toFixed(1)}`;
  }
  return `<path d="${d} L1600 900 Z" fill="${fill}" opacity="${opacity}"/>`;
}
function trees(base, seed, fill, n = 70, size = 26) {
  const r = rng(seed); let out = '';
  for (let i = 0; i < n; i++) {
    const x = (i / n) * 1640 - 20 + r() * 20, s = size * (0.6 + r() * 0.8), y = base + r() * 30;
    out += `<ellipse cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" rx="${(s * 0.9).toFixed(0)}" ry="${s.toFixed(0)}" fill="${fill}"/>`;
  }
  return out + `<rect x="0" y="${base + 10}" width="1600" height="${900 - base}" fill="${fill}"/>`;
}
const acacia = (x, y, s, fill) => `<g transform="translate(${x} ${y}) scale(${s})" fill="${fill}"><path d="M-3 0 L3 0 L4 -55 L26 -82 L22 -85 L3 -64 L1 -92 L-2 -92 L-3 -64 L-24 -86 L-28 -83 L-5 -55 Z"/><ellipse cx="2" cy="-96" rx="78" ry="11"/><ellipse cx="-30" cy="-88" rx="40" ry="8"/><ellipse cx="34" cy="-89" rx="38" ry="7"/></g>`;
const palm = (x, y, s, fill) => `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke="${fill}" stroke-linecap="round"><path d="M0 0 C 6 -60 18 -120 30 -170" stroke-width="9"/><g stroke-width="5"><path d="M30 -170 C 60 -190 90 -180 110 -150"/><path d="M30 -170 C 0 -195 -35 -190 -55 -160"/><path d="M30 -170 C 45 -215 75 -225 100 -215"/><path d="M30 -170 C 15 -215 -15 -225 -40 -210"/><path d="M30 -170 C 60 -170 80 -150 85 -120"/></g></g>`;

function scene(kind = 'hero', id = 's') {
  const g = (stops) => `<linearGradient id="${id}-sky" x1="0" y1="0" x2="0" y2="1">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  const open = (defs) => `<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><defs>${defs}</defs><rect width="1600" height="900" fill="url(#${id}-sky)"/>`;
  switch (kind) {
    case 'forest':
      return open(g([[0, '#AFC2A6'], [0.55, '#DCE3D2'], [1, '#EEF0E6']]))
        + ridge(420, 70, 3, '#93AD8B', 0.8, 0.9) + trees(470, 4, '#6F9268', 60, 24)
        + ridge(560, 50, 5, '#557D4E', 1.2) + trees(600, 6, '#3F6B3A', 70, 30)
        + trees(730, 7, '#2B4A28', 50, 44) + '</svg>';
    case 'city': {
      const r = rng(9); let b = '';
      for (let x = 0; x < 1600; x += 46 + r() * 30) { const w = 36 + r() * 50, hgt = 90 + r() * 240; b += `<rect x="${x.toFixed(0)}" y="${(700 - hgt).toFixed(0)}" width="${w.toFixed(0)}" height="${(hgt + 10).toFixed(0)}" fill="#59606E"/>`; }
      return open(g([[0, '#8E97AA'], [0.6, '#D9C3AE'], [1, '#F0D9BC']]))
        + `<circle cx="1180" cy="560" r="70" fill="#F6E2C4" opacity=".9"/>` + ridge(600, 40, 2, '#9AA0AE', 0.7, 0.8)
        + b + `<rect x="760" y="250" width="16" height="460" fill="#4B5260"/><ellipse cx="768" cy="300" rx="34" ry="22" fill="#4B5260"/><rect x="764" y="190" width="8" height="70" fill="#4B5260"/>`
        + `<rect y="700" width="1600" height="200" fill="#3E4450"/>` + acacia(260, 760, 0.9, '#2E333C') + acacia(1380, 770, 1.1, '#2E333C') + '</svg>';
    }
    case 'sea':
      return open(g([[0, '#9FD2DD'], [0.6, '#E8EBDD'], [1, '#F6E4C6']]) + `<linearGradient id="${id}-sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4FA3B1"/><stop offset="1" stop-color="#1E7A8C"/></linearGradient>`)
        + `<circle cx="1220" cy="420" r="60" fill="#FFF3DA" opacity=".9"/>` + ridge(470, 12, 4, '#C9D9C9', 0.5, 0.9)
        + `<rect y="480" width="1600" height="420" fill="url(#${id}-sea)"/>`
        + `<g fill="#F7F1E4"><path d="M760 470 L760 380 L705 465 Z"/><path d="M690 472 Q735 490 785 472 Z" fill="#5B4632"/></g>`
        + ridge(720, 26, 8, '#EAD9B8', 0.6) + palm(170, 760, 1.6, '#24574F') + palm(1420, 790, 1.2, '#24574F') + '</svg>';
    case 'savanna':
      return open(g([[0, '#EBC489'], [0.55, '#F2D7A6'], [1, '#F6E6C2']]))
        + `<circle cx="1080" cy="470" r="90" fill="#FFF1D2" opacity=".95"/>` + ridge(480, 30, 2, '#D3A86A', 0.5, 0.8)
        + ridge(560, 18, 3, '#C08C44', 0.6) + ridge(680, 14, 6, '#B07A2A', 0.8) + ridge(790, 10, 7, '#8A5C1E', 1.1)
        + acacia(330, 640, 1.5, '#5E3F14') + acacia(1290, 700, 2.1, '#4C3210') + acacia(820, 590, 0.7, '#7A5420') + '</svg>';
    default: // hero: golden hour over hills
      return open(g([[0, '#7FA4BC'], [0.45, '#E9C79A'], [0.7, '#F1B877'], [1, '#D98C4E']]))
        + `<circle cx="1110" cy="560" r="96" fill="#FFE7BE" opacity=".95"/>`
        + ridge(560, 70, 11, '#B98962', 0.6, 0.65) + ridge(620, 55, 12, '#8F6A47', 0.8, 0.85)
        + ridge(700, 40, 13, '#5F4730', 1) + ridge(800, 24, 14, '#3A2B1D', 1.3)
        + acacia(260, 790, 1.9, '#2A1E13') + acacia(1360, 820, 2.6, '#22180F') + acacia(760, 735, 0.8, '#3A2B1D') + '</svg>';
  }
}
const LEG_SCENE = { uganda: 'forest', johannesburg: 'city', mozambique: 'sea', tanzania: 'savanna' };
const legScene = (leg, id) => scene(LEG_SCENE[leg?.id] || 'hero', id);
let sceneId = 0;
const legVisual = (leg) => (leg.image ? fileImg(leg.image, `${leg.name}`) : legScene(leg, `sc${sceneId++}`));

// ---------------------------------------------------------------- crypto
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toB64 = (buf) => { let s = ''; new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); };

async function deriveRaw(pass, kdf) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: kdf.hash || 'SHA-256', salt: b64(kdf.salt), iterations: kdf.iter }, base, 256);
}
const importKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
async function openBundle(bundle, key) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(bundle.iv) }, key, b64(bundle.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

async function fileURL(path) {
  if (state.urls.has(path)) return state.urls.get(path);
  const entry = state.manifest[path];
  if (!entry) return null;
  const p = (async () => {
    const res = await fetch(`data/f/${entry.id}.bin`);
    if (!res.ok) throw new Error('fetch failed');
    const buf = new Uint8Array(await res.arrayBuffer());
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, state.key, buf.slice(12));
    return URL.createObjectURL(new Blob([pt], { type: entry.type }));
  })();
  state.urls.set(path, p);
  try { return await p; } catch (e) { state.urls.delete(path); throw e; }
}

function hydrateFiles(root = document) {
  root.querySelectorAll('img[data-file]:not([src])').forEach(async (img) => {
    try { const u = await fileURL(img.dataset.file); if (u) img.src = u; } catch { img.alt = (img.alt || 'Photo') + ' (offline)'; }
  });
}

// ---------------------------------------------------------------- model
function buildModel(trip) {
  const legs = trip.legs;
  const legById = Object.fromEntries(legs.map((l) => [l.id, l]));
  const placeById = Object.fromEntries(trip.places.map((p) => [p.id, p]));
  const airport = (c) => trip.airports[c]?.name || c;
  const ev = [];

  trip.flights.forEach((f) => ev.push({
    kind: 'flight', icon: '✈️', leg: f.leg, date: f.date, time: f.dep, tz: f.depTz, sort: f.dep || '12:00',
    arrSort: f.arr && !f.arrDays ? f.arr : null,
    title: [f.from, f.via, f.to].filter(Boolean).join(' → '),
    sub: `${f.airline} ${f.number}${f.arr ? ` · arrives ${f.arr}${f.arrDays ? ' (+1)' : ''} ${f.arrTz}` : ''}`,
    ref: f.ref, status: f.status, short: `${f.number} to ${airport(f.to).split(' ')[0]}`,
  }));
  trip.stays.forEach((s) => {
    const n = nightsBetween(s.checkIn, s.checkOut);
    ev.push({ kind: 'stay', icon: '🏨', leg: s.leg, date: s.checkIn, time: /^\d\d:\d\d$/.test(s.checkInTime || '') ? s.checkInTime : null, tz: s.tz, sort: '23:00',
      title: `Check in · ${s.name}`, sub: [plural(n, 'night'), s.room, s.board].filter(Boolean).join(' · '), ref: s.ref, refLabel: s.refLabel, status: s.status, short: `Check in at ${s.name}` });
    ev.push({ kind: 'stay', icon: '🧳', leg: s.leg, date: s.checkOut, time: /^\d\d:\d\d$/.test(s.checkOutTime || '') ? s.checkOutTime : null, tz: s.tz, sort: '06:00',
      title: `Check out · ${s.name}`, sub: s.checkOutTime && !/^\d\d:\d\d$/.test(s.checkOutTime) ? s.checkOutTime : '', status: 'ok', short: `Check out of ${s.name}` });
  });
  trip.transfers.forEach((t) => ev.push({
    kind: 'transfer', icon: '🚗', leg: t.leg, date: t.date, time: t.time, tz: t.tz, sort: t.time,
    title: `${t.from} → ${t.to}`, sub: [t.provider, t.type].filter(Boolean).join(' · ') + (t.notes ? ` — ${t.notes}` : ''),
    status: t.status, short: `Transfer to ${t.to}`, from: t.from, to: t.to,
  }));
  trip.activities.filter((a) => a.date).forEach((a) => ev.push({
    kind: 'activity', icon: /gorilla/i.test(a.title) ? '🦍' : /birthday/i.test(a.title) ? '🎂' : '✨', leg: a.leg, date: a.date, time: a.time, tz: legById[a.leg] ? (trip.stays.find((s) => s.leg === a.leg)?.tz || 'EAT') : 'EAT',
    sort: a.time || '09:00', title: a.title, sub: a.notes || '', status: a.status, short: a.title,
  }));

  // Untimed transfers are placed just before/after that day's flight so each day reads in order.
  ev.filter((e) => e.kind === 'transfer' && !e.sort).forEach((e) => {
    const flights = ev.filter((f) => f.kind === 'flight' && f.date === e.date).sort((a, b) => a.sort.localeCompare(b.sort));
    if (flights.length && /airport|airstrip/i.test(e.to)) e.sort = shiftTime(flights[0].sort, -1);
    else if (flights.length && /airport|airstrip/i.test(e.from)) { const f = flights[flights.length - 1]; e.sort = shiftTime(f.arrSort || f.sort, 1); }
    else e.sort = '12:30';
  });
  const order = { stay: 0, transfer: 1, flight: 2, activity: 3 };
  ev.sort((a, b) => a.date.localeCompare(b.date) || a.sort.localeCompare(b.sort) || order[a.kind] - order[b.kind]);
  ev.forEach((e) => { e.utc = e.time ? toUTC(e.date, e.time, e.tz) : null; });

  const legItems = (id) => [...trip.flights, ...trip.stays, ...trip.transfers, ...trip.activities].filter((x) => x.leg === id);
  legs.forEach((l) => {
    l.nights = trip.stays.filter((s) => s.leg === l.id).reduce((n, s) => n + nightsBetween(s.checkIn, s.checkOut), 0);
    l.status = legItems(l.id).some((x) => x.status === 'missing') ? 'missing' : (l.todo?.length ? 'warn' : 'ok');
    l.badge = l.todo?.length ? plural(l.todo.length, 'open item') : 'All booked';
  });
  const totalNights = trip.stays.reduce((n, s) => n + nightsBetween(s.checkIn, s.checkOut), 0);
  const days = [...new Set(ev.map((e) => e.date))];

  // One entry per night in a bed, numbered from 1, for the trip log on the homepage.
  const nights = [];
  [...trip.stays].sort((a, b) => a.checkIn.localeCompare(b.checkIn)).forEach((s) => {
    for (let d = D(s.checkIn); d < D(s.checkOut); d = new Date(+d + 864e5)) {
      const date = d.toISOString().slice(0, 10);
      nights.push({ date, stay: s, leg: legById[s.leg], area: s.area || placeById[s.place]?.name || s.name });
    }
  });
  nights.forEach((n, i) => { n.n = i + 1; });

  // Days with nothing booked (e.g. the week at Sussurro) still get an entry in the day-by-day,
  // with that leg's undated activities as ideas, so no day of the trip is blank.
  const DAY_ICON = { uganda: '🌿', johannesburg: '🏙', mozambique: '🏝', tanzania: '🦁' };
  nights.forEach((n) => {
    if (ev.some((e) => e.date === n.date)) return;
    const ideas = trip.activities.filter((a) => a.leg === n.leg.id && !a.date).map((a) => a.title);
    ev.push({ kind: 'activity', icon: DAY_ICON[n.leg.id] || '☀️', leg: n.leg.id, date: n.date, time: null, tz: n.stay.tz, sort: '12:00', utc: null,
      filler: true, title: `Day at ${n.area}`, sub: ideas.length ? `Ideas: ${ideas.join(' · ')}` : n.stay.name, status: 'ok', short: `Day at ${n.area}` });
  });
  ev.sort((a, b) => a.date.localeCompare(b.date) || a.sort.localeCompare(b.sort) || order[a.kind] - order[b.kind]);
  days.splice(0, days.length, ...new Set(ev.map((e) => e.date)));
  const flightsOut = ev.filter((e) => e.kind === 'flight' && e.utc);
  return { legs, legById, placeById, events: ev, totalNights, days, airport, nights, departure: flightsOut[0] || null, homeFlight: flightsOut[flightsOut.length - 1] || null };
}

function currentLeg() {
  const t = localISO();
  const m = state.model;
  // Legs can overlap (the Johannesburg stopovers wrap around Mozambique), so tonight's stay decides.
  const tonight = m.nights.find((n) => n.date === t);
  if (tonight) return tonight.leg;
  return m.legs.find((l) => l.start <= t && t < l.end) || m.legs.find((l) => l.start > t) || null;
}
function nextEvent() {
  const n = now().getTime();
  return state.model.events.find((e) => e.utc && e.utc > n) || null;
}
function nextUp() {
  const t = now(); const start = D(state.trip.trip.start); const end = D(state.trip.trip.end);
  const today = D(localISO(t));
  if (today < start) {
    const days = Math.round((start - today) / 864e5);
    return days === 1 ? 'Tomorrow!' : `${days} days to go`;
  }
  if (today > end) return 'Welcome home';
  const e = nextEvent();
  return e ? `${e.short} · ${e.date === localISO(t) ? '' : fmtDay(e.date) + ' '}${e.time}` : 'Enjoy today';
}

// ---------------------------------------------------------------- shared layout
// Menu order: Home · Itinerary · The Legs (one entry per leg) · Documents · Contacts · Photos.
const NAV_BEFORE = [['', 'Home'], ['today', 'Itinerary']];
const NAV_AFTER = [['documents', 'Documents'], ['contacts', 'Contacts'], ['photos', 'Photos']];
const TABS = [['', '🏠', 'Home'], ['today', '📅', 'Itinerary'], ['map', '🗺️', 'Map'], ['documents', '📄', 'Docs'], ['photos', '📷', 'Photos']];

function nav(route, over) {
  const legs = state.model.legs;
  const cur = (r) => (route === r ? 'aria-current="page"' : '');
  const link = ([r, l]) => `<a href="#/${r}" ${cur(r)}>${l}</a>`;
  const legLink = (l) => `<a href="#/${l.id}" ${cur(l.id)}><span aria-hidden="true">${h(l.flag)}</span> ${h(l.name)}<small>${h(l.dateLabel)}</small></a>`;
  const onLeg = legs.some((l) => l.id === route);
  return `<header class="nav ${over ? 'over' : ''}" id="nav"><div class="wrap nav-inner">
    <a class="logo" href="#/" aria-label="F&S home">F&amp;S</a>
    <nav class="nav-links" aria-label="Main">${NAV_BEFORE.map(link).join('')}
      <div class="nav-dd"><button type="button" class="nav-dd-btn ${onLeg ? 'on' : ''}" data-action="legs-dd" aria-expanded="false" aria-haspopup="true">The Legs <span aria-hidden="true">▾</span></button>
        <div class="nav-dd-menu" hidden>${legs.map(legLink).join('')}</div></div>
      ${NAV_AFTER.map(link).join('')}</nav>
    <div class="nav-tools">
      <button type="button" data-action="hide-refs" aria-pressed="${prefs.hideRefs}" title="${prefs.hideRefs ? 'Show' : 'Hide'} booking refs">${prefs.hideRefs ? '🙈' : '👁'}</button>
      <button type="button" class="menu-btn" data-action="menu" aria-label="Open menu">☰</button>
    </div>
  </div></header>
  <div class="menu" id="menu" role="dialog" aria-label="Menu"><div class="menu-head"><a class="logo" href="#/">F&amp;S</a><button type="button" class="icon-btn" data-action="menu-close" aria-label="Close menu">✕</button></div>
    <nav>${NAV_BEFORE.map(link).join('')}
      <details class="menu-legs" ${onLeg ? 'open' : ''}><summary>The Legs</summary><div>${legs.map(legLink).join('')}</div></details>
      ${NAV_AFTER.map(link).join('')}</nav>
    <div style="margin-top:auto;display:flex;gap:8px"><button class="btn secondary" data-action="lock">🔒 Lock this device</button></div>
  </div>
  <nav class="tabbar" aria-label="Quick">${TABS.map(([r, i, l]) => `<a href="#/${r}" ${route === r ? 'aria-current="page"' : ''}><span>${i}</span>${l}</a>`).join('')}</nav>`;
}

function footer() {
  const t = state.trip; const c = t.contacts;
  const pick = (name) => c.find((x) => x.name === name);
  const agentLine = (x) => {
    if (!x) return '';
    const l = state.model.legById[x.leg];
    return `<li>${h(x.name)} · ${h(x.org)}<br><span style="opacity:.65">${l ? `${h(l.flag)} ${h(l.name)}` : ''}</span>${x.phone?.[0] ? `<br>${telLink(x.phone[0])}` : ''}</li>`;
  };
  const line = (x) => (x ? `<li>${h(x.name)}${x.phone?.[0] ? `<br>${telLink(x.phone[0])}` : ''}</li>` : '');
  return `<footer class="footer"><div class="wrap">
    <div class="footer-grid">
      <div><div class="big">F&amp;S</div><p style="opacity:.7;max-width:300px">${h(t.trip.dateLabel)}. ${h(t.trip.countries.join(' · '))}.</p></div>
      <div><h4>Emergency</h4><ul>${line(pick('Generali (Fredi)'))}${line(pick('Würzburger (Sophie)'))}<li><a href="#/contacts">German embassies →</a></li></ul></div>
      <div><h4>Agents</h4><ul>${['Bridget Cohen', 'Vanessa', 'Jacqueline FitzGerald'].map((n) => agentLine(pick(n))).join('')}</ul></div>
      <div><h4>More</h4><ul><li><a href="#/contacts">All contacts →</a></li><li><a href="#/print">Print the itinerary →</a></li></ul></div>
    </div>
    ${photoCredits()}
    <div class="footer-bottom"><span>Last updated ${h(fmt(t.meta.updated, { day: 'numeric', month: 'long', year: 'numeric' }))}</span><span><button data-action="lock">Lock this device</button></span></div>
  </div></footer>`;
}

function photoCredits() {
  const t = state.trip; const seen = new Map();
  [...t.legs, ...t.stays].forEach((x) => { if (x.image && x.credit && !seen.has(x.image)) seen.set(x.image, x); });
  if (!seen.size) return '';
  const item = (x) => `<li>${x.creditUrl ? `<a href="${h(x.creditUrl)}" target="_blank" rel="noopener">${h(x.creditTitle || 'Photo')}</a>` : h(x.creditTitle || 'Photo')}: ${h(x.credit)}</li>`;
  return `<details class="credits"><summary>Photo credits</summary><ul>${[...seen.values()].map(item).join('')}</ul></details>`;
}

function sectionChip(n, label) { return `<span class="section-chip"><b>${h(n)}</b>${h(label)}</span>`; }

// ---------------------------------------------------------------- components
function factsStrip(items, button) {
  return `<div class="facts">${items.map(([k, v]) => `<div class="fact"><small>${h(k)}</small><strong>${v}</strong></div>`).join('')}${button}</div>`;
}

function legCard(l) {
  return `<a class="leg-card" href="#/${l.id}" style="--tint:${l.tint}">
    <div class="img">${legVisual(l)}${statusBadge(l.status, l.badge)}<div class="chips">${l.chips.map((c) => `<span class="chip">${h(c)}</span>`).join('')}</div></div>
    <div class="body"><h3>${h(l.flag)} ${h(l.name)}</h3><p>${h(l.title)}</p>
      <div class="info-row">${Object.entries(l.infoRow).map(([k, v]) => `<div><small>${h(k)}</small>${h(v)}</div>`).join('')}</div>
      <div class="foot"><span class="small muted">${h(l.dateLabel)}</span><span class="arrow" aria-hidden="true">↗</span></div></div>
  </a>`;
}

function filterBar(id, { leg = true } = {}) {
  const f = state.filters; const m = state.model;
  return `<form class="filters" data-filter="${id}">
    ${leg ? `<label><small>Leg</small><select name="leg"><option value="">All legs</option>${m.legs.map((l) => `<option value="${l.id}" ${f.leg === l.id ? 'selected' : ''}>${h(l.flag)} ${h(l.name)}</option>`).join('')}</select></label>` : ''}
    <label><small>Type</small><select name="type"><option value="">Everything</option>${[['flight', 'Flights'], ['stay', 'Stays'], ['transfer', 'Transfers'], ['activity', 'Activities']].map(([v, t]) => `<option value="${v}" ${f.type === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label><small>Date</small><select name="date"><option value="">Any day</option>${m.days.map((d) => `<option value="${d}" ${f.date === d ? 'selected' : ''}>${fmtDay(d)}</option>`).join('')}</select></label>
    <button class="btn" type="submit">Show</button>
  </form>`;
}

function timeline(events, { scrollToday = false } = {}) {
  if (!events.length) return `<div class="empty">Nothing matches these filters.</div>`;
  const today = localISO(); const nx = nextEvent();
  const byDay = new Map();
  events.forEach((e) => { if (!byDay.has(e.date)) byDay.set(e.date, []); byDay.get(e.date).push(e); });
  const m = state.model;
  return `<div class="timeline" ${scrollToday ? 'data-scroll-today' : ''}>${[...byDay].map(([date, list]) => {
    const legs = [...new Set(list.map((e) => e.leg))].map((id) => m.legById[id]);
    return `<section class="tl-day ${date === today ? 'today' : ''} ${date < today ? 'past' : ''}" data-date="${date}">
      <h3 class="tl-date">${fmtDay(date)} <span class="leg-tag">${legs.map((l) => `${h(l.flag)} ${h(l.name)}`).join(' · ')}</span></h3>
      <div class="tl-items">${list.map((e) => {
        const l = m.legById[e.leg];
        return `<div class="tl-item ${nx === e ? 'next' : ''}" style="--tint:${l.tint}">
          <span class="tl-icon" aria-hidden="true">${e.icon}</span>
          <span class="tl-time">${e.time ? `${h(e.time)}<small>${h(e.tz)}</small>` : '<span class="muted">—</span>'}</span>
          <span class="tl-title">${h(e.title)}${e.sub ? `<small>${h(e.sub)}</small>` : ''}</span>
          <span class="tl-meta">${e.ref ? refPill(e.ref) : ''}${dot(e.status)}<span class="sr-only">${STATUS_TEXT[e.status]}</span></span>
        </div>`;
      }).join('')}</div></section>`;
  }).join('')}</div>`;
}
function filteredEvents(extra = {}) {
  const f = { ...state.filters, ...extra };
  return state.model.events.filter((e) => (!f.leg || e.leg === f.leg) && (!f.type || e.kind === f.type) && (!f.date || e.date === f.date));
}

function flightCard(f) {
  const ap = state.trip.airports;
  return `<article class="card">
    ${statusBadge(f.status)}
    <div class="small muted">${fmtDay(f.date)} · ${h(f.airline)} · ${h(f.number)}</div>
    <div class="flight-route"><span>${h(f.from)}</span><span class="line"><span>✈︎</span></span>${f.via ? `<span class="via">via ${h(f.via)}</span><span class="line"></span>` : ''}<span>${h(f.to)}</span></div>
    <div class="flight-times">
      <div><b>${val(f.dep)}</b><small>${h(ap[f.from]?.name)} · ${h(f.depTz)}</small></div>
      <div><b>${val(f.arr)}${f.arrDays ? ' <small>+1</small>' : ''}</b><small>${h(ap[f.to]?.name)} · ${h(f.arrTz)}</small></div>
    </div>
    <dl class="kv">
      <dt>Ref</dt><dd>${f.ref ? refPill(f.ref) : '<span class="muted">Via agent</span>'}</dd>
      <dt>Class</dt><dd>${val(f.class)}</dd>
      ${f.seats ? `<dt>Seats</dt><dd>${h(f.seats)}</dd>` : ''}
      <dt>Baggage</dt><dd>${val(f.baggage)}</dd>
      ${f.checkin ? `<dt>Check-in</dt><dd>${h(f.checkin)}</dd>` : ''}
    </dl>
    ${f.notes ? `<p class="note">${md(f.notes)}</p>` : ''}
  </article>`;
}

function stayCard(s, l) {
  const n = nightsBetween(s.checkIn, s.checkOut);
  const p = state.model.placeById[s.place];
  const dir = p ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.name + ', ' + (s.location || ''))}` : null;
  return `<article class="card stay" style="--tint:${l.tint}">
    <div class="img">${s.image ? fileImg(s.image, s.name) : legScene(l, `st${sceneId++}`)}
      ${s.image && s.credit ? `<span class="credit">Photo: ${h(s.credit)}</span>` : ''}
      <div class="chips"><span class="chip">🌙 ${plural(n, 'night')}</span><span class="chip">📅 ${dateRange(s.checkIn, s.checkOut)}</span>${s.board ? `<span class="chip">🍽 ${h(s.board)}</span>` : ''}</div></div>
    <div class="info">
      ${statusBadge(s.status)}
      <h3>${h(s.name)}</h3>
      <p class="muted">${h(s.location)}</p>
      <dl class="kv">
        <dt>Dates</dt><dd>${fmtDay(s.checkIn)} → ${fmtDay(s.checkOut)}</dd>
        <dt>Room</dt><dd>${val(s.room)}</dd>
        <dt>Board</dt><dd>${val(s.board)}</dd>
        <dt>Ref</dt><dd>${s.ref ? refPill(s.ref, s.refLabel) : '<span class="muted">Via agent</span>'}</dd>
        <dt>Check-in</dt><dd>${val(s.checkInTime)}</dd>
        <dt>Check-out</dt><dd>${val(s.checkOutTime)}</dd>
      </dl>
      ${s.includes?.length ? `<div class="includes">${s.includes.map((i) => `<span class="pill">${h(i)}</span>`).join('')}</div>` : ''}
      ${s.notes ? `<p class="note">${md(s.notes)}</p>` : ''}
      <div class="actions">
        ${s.website ? `<a class="btn small secondary" href="${h(s.website)}" target="_blank" rel="noopener">Website</a>` : ''}
        ${dir ? `<a class="btn small secondary" href="${dir}" target="_blank" rel="noopener">Directions</a>` : ''}
        ${s.phone ? `<a class="btn small" href="tel:${h(s.phone.replace(/[^\d+]/g, ''))}">Call</a>` : ''}
        ${s.email ? `<a class="btn small secondary" href="mailto:${h(s.email)}">Email</a>` : ''}
      </div>
    </div>
  </article>`;
}

function transfersTable(list) {
  if (!list.length) return `<div class="empty">No transfers on this leg.</div>`;
  return `<div class="table-wrap stack-table"><table><thead><tr><th>Date</th><th>From → To</th><th>Provider</th><th>Type</th><th>Time</th><th>Driver</th><th></th></tr></thead><tbody>
    ${list.map((t) => `<tr>
      <td class="nowrap" data-l="Date">${fmtDay(t.date)}</td>
      <td data-l="Route"><b style="font-weight:500">${h(t.from)} → ${h(t.to)}</b>${t.notes ? `<div class="small muted">${md(t.notes)}</div>` : ''}</td>
      <td data-l="Provider">${val(t.provider)}</td><td data-l="Type">${val(t.type)}</td>
      <td class="nowrap" data-l="Time">${t.time ? `${h(t.time)} ${h(t.tz)}` : tbc()}</td><td data-l="Driver">${val(t.driver)}</td>
      <td>${dot(t.status)}<span class="sr-only">${STATUS_TEXT[t.status]}</span></td></tr>`).join('')}
  </tbody></table></div>`;
}

function contactCard(c) {
  return `<div class="contact">
    <span class="small muted">${h(c.org)}${c.role ? ` · ${h(c.role)}` : ''}</span>
    <b>${h(c.name)}</b>
    ${(c.phone || []).map(telLink).join('<br>')}
    ${c.email ? `<a href="mailto:${h(c.email)}">${h(c.email)}</a>` : ''}
    ${c.url ? `<a href="${h(c.url)}" target="_blank" rel="noopener">${h(c.url.replace(/^https?:\/\//, ''))} ↗</a>` : ''}
    ${!c.phone?.length && !c.email && !c.url ? tbc('Contact TBC') : ''}
    ${c.notes ? `<span class="small muted">${h(c.notes)}</span>` : ''}
  </div>`;
}

const DOC_STATUS = { ok: 'Ready', warn: 'Needs printing or checking', missing: 'Missing' };
function docCard(d) {
  const m = state.model;
  const files = (d.files || (d.file ? [{ file: d.file, label: '' }] : [])).filter((x) => state.manifest[x.file]);
  const entry = files[0] && state.manifest[files[0].file];
  const kind = entry ? (entry.type === 'application/pdf' ? 'PDF' : 'IMG') : '—';
  const inApp = files.length > 0;
  // Green "Ready" only when the file is actually in the app; otherwise say plainly that it isn't yet.
  const status = inApp ? d.status : d.id ? (d.status === 'missing' ? 'missing' : 'warn') : d.status;
  const statusText = inApp ? (DOC_STATUS[d.status] || d.status) : d.id ? (d.status === 'missing' ? 'Missing' : 'Not in the app yet') : (DOC_STATUS[d.status] || d.status);
  const btns = files.map((x, i) => {
    const label = files.length > 1 ? (x.label ? x.label[0].toUpperCase() + x.label.slice(1) : `File ${i + 1}`) : '';
    return `<button class="btn small" data-open="${h(x.file)}">Open${label ? ` · ${h(label)}` : ''}</button><button class="btn small secondary" data-download="${h(x.file)}" data-name="${h(d.title + (label ? ' ' + label : ''))}" aria-label="Download ${h(label || d.title)}">⬇︎</button>`;
  }).join('');
  const who = { both: 'Fredi & Sophie', fredi: 'Fredi', sophie: 'Sophie' }[d.traveller] || d.traveller;
  const leg = d.leg === 'all' ? 'Whole trip' : `${m.legById[d.leg]?.flag || ''} ${m.legById[d.leg]?.name || d.leg}`;
  return `<article class="doc">
    <div class="doc-head"><span class="doc-icon">${kind}</span><div><b>${h(d.title)}</b><span class="small muted">${h(who)} · ${h(leg)}</span></div></div>
    <div class="small">${dot(status)} ${h(statusText)}${d.where ? ` <span class="muted">· ${h(d.where)}</span>` : ''}</div>
    <div class="actions">${inApp
      ? btns
      : d.link ? `<a class="btn small secondary" href="${h(d.link)}" target="_blank" rel="noopener">Open private folder ↗</a>`
        : '<span class="small muted">Not on the site yet</span>'}</div>
  </article>`;
}

function photoStrip(list) {
  if (!list.length) return '';
  return `<div class="strip">${list.map((p) => `<figure data-photo="${h(p.file)}">${fileImg(p.file, p.alt || p.caption)}</figure>`).join('')}</div>`;
}

function mapBlock(id, { legId = null, compact = false } = {}) {
  return `<div class="map-shell ${compact ? 'compact' : ''}">
    <div class="map" id="${id}" data-map data-leg="${legId || ''}" role="region" aria-label="Map of ${legId ? state.model.legById[legId].name : 'the trip'}"></div>
    <div class="map-tools"><button type="button" class="btn small secondary" data-action="loc-zoom" data-target="${id}" data-loc-btn hidden>📍 Where are they?</button><button type="button" class="btn small secondary" data-action="list-view" data-target="${id}">List view</button></div>
    <div class="place-list" id="${id}-list" hidden>${placeList(legId)}</div>
  </div>`;
}
function placeList(legId) {
  const m = state.model;
  return m.legs.filter((l) => !legId || l.id === legId).map((l) => `<div><h4><span class="dot" style="background:${l.tint}"></span>${h(l.flag)} ${h(l.name)} · ${h(l.dateLabel)}</h4><ul>
    ${state.trip.places.filter((p) => p.leg === l.id).map((p) => `<li><span>${h(p.name)}<br><span class="small muted">${h(p.sub)}</span></span><a href="#/${l.id}" class="small">Open leg →</a></li>`).join('')}</ul></div>`).join('');
}

// ---------------------------------------------------------------- map (Leaflet)
function greatCircle(a, b, n = 48) {
  const rad = Math.PI / 180;
  const [la1, lo1, la2, lo2] = [a[0] * rad, a[1] * rad, b[0] * rad, b[1] * rad];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2));
  if (d === 0) return [a, b];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n; const A = Math.sin((1 - f) * d) / Math.sin(d); const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
    const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
    const z = A * Math.sin(la1) + B * Math.sin(la2);
    pts.push([Math.atan2(z, Math.sqrt(x * x + y * y)) / rad, Math.atan2(y, x) / rad]);
  }
  return pts;
}

function placePopup(p) {
  const m = state.model; const l = m.legById[p.leg];
  const stays = state.trip.stays.filter((s) => s.place === p.id);
  const img = stays.find((s) => s.image)?.image || l.image;
  return `<div class="popup" style="--tint:${l.tint}">
    <div class="ph">${img ? fileImg(img, p.name) : legScene(l, `pp${sceneId++}`)}</div>
    <span class="small muted">${h(l.flag)} ${h(l.name)}${p.approx ? ' · approximate location' : ''}</span>
    <h4>${h(p.name)}</h4>
    <span class="small">${h(p.sub)}</span>
    ${stays.length ? `<span class="small">${stays.map((s) => `${dot(s.status)} ${dateRange(s.checkIn, s.checkOut)} · ${plural(nightsBetween(s.checkIn, s.checkOut), 'night')}`).join('<br>')}</span>` : ''}
    <a class="btn small" href="#/${l.id}">Open leg →</a>
  </div>`;
}

function mountMaps() {
  state.maps.forEach((mp) => mp.remove());
  state.maps = [];
  document.querySelectorAll('[data-map]').forEach((el) => {
    if (!window.L) { el.hidden = true; document.getElementById(el.id + '-list').hidden = false; return; }
    const L = window.L; const m = state.model; const trip = state.trip;
    const legId = el.dataset.leg || null;
    const map = L.map(el, { scrollWheelZoom: false, worldCopyJump: false, zoomSnap: 0.25 });
    state.maps.push(map);
    map._fsLeg = legId;
    const tiles = trip.map || {};
    L.tileLayer(tiles.tiles || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: tiles.attribution || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      subdomains: tiles.subdomains || 'abc', maxZoom: 18, referrerPolicy: 'origin',
      className: tiles.soften === false ? '' : 'tiles-soft',
    }).addTo(map);
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#1F5BD6';
    const active = currentLeg();

    // flights
    trip.flights.filter((f) => !legId || f.leg === legId).forEach((f) => {
      const codes = [f.from, f.via, f.to].filter(Boolean);
      for (let i = 0; i < codes.length - 1; i++) {
        const a = trip.airports[codes[i]], b = trip.airports[codes[i + 1]];
        const pts = greatCircle([a.lat, a.lng], [b.lat, b.lng]);
        const tip = `${h(f.number)} · ${fmtShort(f.date)}${f.dep ? ` · ${h(f.dep)} ${h(f.depTz)}` : ''}<br>${h(codes[i])} → ${h(codes[i + 1])}`;
        L.polyline(pts, { color: accent, weight: 1.5, dashArray: '4 6', opacity: 0.9 }).bindTooltip(tip, { sticky: true }).addTo(map);
        L.marker(pts[Math.floor(pts.length / 2)], { icon: L.divIcon({ className: '', html: '<span class="plane">✈️</span>', iconSize: [14, 14], iconAnchor: [7, 7] }), keyboard: false })
          .bindTooltip(tip).addTo(map);
      }
    });
    // roads
    (trip.roads || []).filter((r) => !legId || r.leg === legId).forEach((r) => {
      const a = m.placeById[r.from], b = m.placeById[r.to];
      L.polyline([[a.lat, a.lng], [b.lat, b.lng]], { color: m.legById[r.leg].tint, weight: 2, opacity: 0.85 }).addTo(map);
    });
    // pins
    const places = trip.places.filter((p) => !legId || p.leg === legId);
    places.forEach((p) => {
      const l = m.legById[p.leg];
      const icon = L.divIcon({ className: '', html: `<div class="pin ${active && active.id === l.id ? 'active' : ''}" style="--tint:${l.tint}"></div>`, iconSize: [22, 22], iconAnchor: [11, 11], popupAnchor: [0, -10] });
      L.marker([p.lat, p.lng], { icon, title: p.name, alt: p.name, riseOnHover: true }).bindTooltip(h(p.name), { direction: 'top', offset: [0, -10] })
        .bindPopup(placePopup(p), { maxWidth: 260, minWidth: 240 }).addTo(map);
    });
    // leg labels (home map): click to zoom in on that leg
    if (!legId) {
      m.legs.forEach((l) => {
        const ps = trip.places.filter((p) => p.leg === l.id);
        const lat = Math.min(...ps.map((p) => p.lat)) - 1.2; const lng = ps.reduce((s, p) => s + p.lng, 0) / ps.length;
        L.marker([lat, lng], { icon: L.divIcon({ className: '', html: `<span class="map-label">${h(l.flag)} ${h(l.name)}</span>`, iconSize: null, iconAnchor: [40, 0] }), title: `Zoom to ${l.name}` })
          .on('click', () => map.flyToBounds(L.latLngBounds(ps.map((p) => [p.lat, p.lng])).pad(0.6), { maxZoom: 9, duration: 0.8 })).addTo(map);
      });
      const ctl = L.control({ position: 'topright' });
      ctl.onAdd = () => { const d = L.DomUtil.create('div', 'map-label'); d.innerHTML = '↑ Berlin · Doha · Amsterdam'; return d; };
      ctl.addTo(map);
    }
    map.fitBounds(L.latLngBounds(places.map((p) => [p.lat, p.lng])).pad(legId ? 0.35 : 0.12), { maxZoom: 9 });
    map.on('popupopen', (e) => hydrateFiles(e.popup.getElement()));
    drawLoc(map);
  });
}

// ---------------------------------------------------------------- trip log & countdown
// Before the trip: a live countdown to take-off. During: "Night 7 · Sussurro" plus a countdown to
// the next item. Underneath, a strip with every night of the trip, ticked off as they pass.
const MS = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 };
function countdownText(ms, { seconds = true } = {}) {
  if (ms <= 0) return 'now';
  const d = Math.floor(ms / MS.d); const hh = Math.floor((ms % MS.d) / MS.h); const mm = Math.floor((ms % MS.h) / MS.m); const ss = Math.floor((ms % MS.m) / MS.s);
  const parts = d ? [`${d}d`, `${pad(hh)}h`, `${pad(mm)}m`] : hh ? [`${hh}h`, `${pad(mm)}m`] : [`${mm}m`];
  if (seconds) parts.push(`${pad(ss)}s`);
  return parts.join(' ');
}
const until = (utc, opts = {}) => `<span class="until" data-until="${utc}" data-sec="${opts.seconds === false ? 0 : 1}">${countdownText(utc - now().getTime(), opts)}</span>`;

function homeArrival() {
  const f = state.trip.flights[state.trip.flights.length - 1];
  if (!f?.arr) return D(state.trip.trip.end).getTime() + MS.d;
  const date = new Date(D(f.date).getTime() + (f.arrDays || 0) * MS.d).toISOString().slice(0, 10);
  return toUTC(date, f.arr, f.arrTz);
}

function tripPhase() {
  const t = now().getTime(); const m = state.model;
  if (m.departure && t < m.departure.utc) return 'before';
  if (t >= homeArrival()) return 'after';
  return 'during';
}

function logItems() {
  const m = state.model; const t = state.trip;
  const lastNight = m.nights[m.nights.length - 1];
  const homeDate = lastNight ? new Date(D(lastNight.date).getTime() + MS.d).toISOString().slice(0, 10) : t.trip.end;
  return [
    { date: t.trip.start, label: 'Departure', area: 'Berlin → Doha', flag: '✈️', tint: 'var(--accent)' },
    ...m.nights.map((n) => ({ date: n.date, label: `Night ${n.n}`, area: n.area, flag: n.leg.flag, tint: n.leg.tint, leg: n.leg.id })),
    { date: homeDate, label: 'Night flight', area: 'Home to Berlin', flag: '✈️', tint: 'var(--accent)' },
  ];
}

function tripLog() {
  const m = state.model; const t = state.trip; const phase = tripPhase();
  const today = localISO(); const nightsTotal = m.nights.length;
  const totalDays = nightsBetween(t.trip.start, t.trip.end) + 1;
  let card;
  if (phase === 'before') {
    const d = m.departure;
    card = `<small class="log-k">Countdown to take-off</small>
      <div class="log-big">${until(d.utc)}</div>
      <p class="log-sub">${h(d.sub.split(' · ')[0])} · ${h(d.title)} · ${h(fmtDay(d.date))}, ${h(d.time)} ${h(d.tz)}</p>`;
  } else if (phase === 'after') {
    card = `<small class="log-k">Back home</small><div class="log-big">Welcome home</div>
      <p class="log-sub">${plural(nightsTotal, 'night')} · ${h(t.trip.countries.length)} countries · ${h(t.trip.dateLabel)}</p>`;
  } else {
    const day = Math.min(totalDays, nightsBetween(t.trip.start, today) + 1);
    const night = m.nights.find((n) => n.date === today);
    // The next timed item, unless something without a time yet (e.g. a TBC flight) comes on an earlier day.
    const timed = nextEvent();
    const untimed = m.events.find((x) => !x.utc && !x.filler && x.date > today && x.kind !== 'stay' && (!timed || x.date < timed.date));
    const e = untimed || timed;
    const where = night
      ? `Night ${night.n} <span class="log-of">of ${nightsTotal}</span> · ${h(night.area)}`
      : today < (m.nights[0]?.date || '') ? 'On the way' : 'Heading home';
    const stayLine = night ? `${h(night.leg.flag)} ${h(night.stay.name)}` : today < (m.nights[0]?.date || '') ? '✈️ Overnight via Doha' : '✈️ Overnight flight to Amsterdam, then Berlin';
    card = `<small class="log-k">Day ${day} of ${totalDays}</small>
      <div class="log-big">${where}</div>
      <p class="log-sub">${stayLine}</p>
      ${e ? `<p class="log-next"><span>Next</span> ${h(e.short)} · ${e.date === today ? '' : h(fmtDay(e.date)) + ', '}${e.utc ? `${h(e.time)} ${h(e.tz)} · in ${until(e.utc, { seconds: false })}` : 'time TBC'}</p>` : ''}`;
  }
  const items = logItems().map((it) => {
    const st = it.date < today ? 'past' : it.date === today && phase === 'during' ? 'now' : 'future';
    return `<li class="log-item ${st}" style="--tint:${it.tint}">${it.leg ? `<a href="#/${it.leg}">` : '<div>'}
      <small>${h(it.label)} · ${h(fmtShort(it.date))}</small><b>${h(it.area)}</b><span class="log-flag">${st === 'past' ? '✓' : h(it.flag)}</span>
    ${it.leg ? '</a>' : '</div>'}</li>`;
  }).join('');
  return `<section class="section triplog" id="triplog"><div class="wrap">
    <div class="log-card">${card}${locAvailable() ? '<p class="log-live" data-live></p>' : ''}</div>
    <ol class="log-strip" aria-label="Every night of the trip">${items}</ol>
  </div></section>`;
}

function tick() {
  const n = now().getTime(); let crossed = false;
  document.querySelectorAll('[data-until]').forEach((el) => {
    const ms = Number(el.dataset.until) - n;
    if (ms <= 0) crossed = true;
    el.textContent = countdownText(ms, { seconds: el.dataset.sec !== '0' });
  });
  const log = document.getElementById('triplog');
  // Redraw the log when a countdown runs out or the date changes, so it moves on by itself.
  if (log && (crossed || tick.day !== localISO())) { tick.day = localISO(); log.outerHTML = tripLog(); centreLog(); updateLiveUI(); }
}
function centreLog() {
  const strip = document.querySelector('.log-strip'); const cur = strip?.querySelector('.now') || strip?.querySelector('.future');
  if (strip && cur) strip.scrollLeft = cur.offsetLeft - strip.offsetLeft - (strip.clientWidth - cur.offsetWidth) / 2;
}

// ---------------------------------------------------------------- live location
// A phone with "Share our location" switched on sends its position (only while the site is open)
// to the Apps Script, which keeps the latest point and a daily trail. Every unlocked device can read it.
// Requests are authorised with an HMAC of the site key, so only people with the key can read or write.
const LOC_CACHE = 'fs.loc';
const LOC_QUEUE = 'fs.locQueue';
const loc = { data: JSON.parse(localStorage.getItem(LOC_CACHE) || 'null'), watch: null, token: null, timer: null };
const locAvailable = () => Boolean(state.auth.keyEndpoint && state.raw);
const toRad = (x) => (x * Math.PI) / 180;
const km = (a, b) => 6371 * 2 * Math.asin(Math.sqrt(Math.sin(toRad(b.lat - a.lat) / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(toRad(b.lng - a.lng) / 2) ** 2));
function ago(ts) {
  const ms = now().getTime() - ts;
  if (ms < 2 * MS.m) return 'just now';
  if (ms < MS.h) return `${Math.round(ms / MS.m)} min ago`;
  if (ms < MS.d) return `${Math.round(ms / MS.h)} h ago`;
  return new Date(ts).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function nearName(p) {
  const near = state.trip.places.map((x) => [x, km(p, x)]).sort((a, b) => a[1] - b[1])[0];
  if (near && near[1] < 40) return `near ${near[0].name}`;
  const ap = Object.values(state.trip.airports).map((x) => [x, km(p, x)]).sort((a, b) => a[1] - b[1])[0];
  if (ap && ap[1] < 30) return `near ${ap[0].name}`;
  return `at ${p.lat.toFixed(2)}, ${p.lng.toFixed(2)}`;
}

async function locToken() {
  if (loc.token) return loc.token;
  const k = await crypto.subtle.importKey('raw', state.raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  loc.token = toB64(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode('fs-location-v1')));
  return loc.token;
}
async function locCall(body) {
  const res = await fetch(state.auth.keyEndpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, token: await locToken() }) });
  return res.json();
}

async function fetchLoc() {
  if (!locAvailable() || !navigator.onLine) return;
  try {
    const out = await locCall({ action: 'loc-get' });
    if (!out?.ok) return;
    loc.data = { last: out.last || null, trail: out.trail || [] };
    localStorage.setItem(LOC_CACHE, JSON.stringify(loc.data));
    updateLiveUI();
  } catch { /* offline: keep the cached position */ }
}

function onPosition(p) {
  const pt = { lat: +p.coords.latitude.toFixed(5), lng: +p.coords.longitude.toFixed(5), acc: Math.round(p.coords.accuracy || 0), ts: Math.round(p.timestamp || Date.now()) };
  const q = JSON.parse(localStorage.getItem(LOC_QUEUE) || '[]');
  const prev = q[q.length - 1] || loc.data?.last;
  // Only keep a point when they've moved 300 m or 15 minutes have passed: saves battery and data.
  if (prev && km(prev, pt) < 0.3 && pt.ts - prev.ts < 15 * MS.m) return;
  q.push(pt);
  localStorage.setItem(LOC_QUEUE, JSON.stringify(q.slice(-300)));
  loc.data = { trail: [], ...(loc.data || {}), last: pt };
  localStorage.setItem(LOC_CACHE, JSON.stringify(loc.data));
  updateLiveUI();
  flushLoc();
}

async function flushLoc() {
  if (flushLoc.busy || !navigator.onLine || !locAvailable()) return;
  const q = JSON.parse(localStorage.getItem(LOC_QUEUE) || '[]');
  if (!q.length) return;
  flushLoc.busy = true;
  try {
    const batch = q.slice(0, 100);
    const out = await locCall({ action: 'loc-put', points: batch });
    if (out?.ok) {
      const rest = JSON.parse(localStorage.getItem(LOC_QUEUE) || '[]').slice(batch.length);
      localStorage.setItem(LOC_QUEUE, JSON.stringify(rest));
      await fetchLoc();
    }
  } catch { /* no signal: the queue is sent next time */ } finally { flushLoc.busy = false; }
  updateLiveUI();
}

function startWatch() {
  if (loc.watch !== null || !prefs.shareLoc || !locAvailable() || !('geolocation' in navigator)) return;
  loc.watch = navigator.geolocation.watchPosition(onPosition, (err) => {
    if (err.code === 1) { prefs.shareLoc = false; savePrefs(); stopWatch(); toast('Location permission was turned off for this site'); updateLiveUI(); }
  }, { enableHighAccuracy: false, maximumAge: 2 * MS.m, timeout: MS.m });
}
function stopWatch() { if (loc.watch !== null) navigator.geolocation.clearWatch(loc.watch); loc.watch = null; }
function toggleSharing() {
  if (prefs.shareLoc) { prefs.shareLoc = false; savePrefs(); stopWatch(); toast('This phone has stopped sharing its location'); updateLiveUI(); return; }
  if (!('geolocation' in navigator)) { toast('This browser can\'t share its location'); return; }
  prefs.shareLoc = true; savePrefs(); startWatch(); updateLiveUI();
  toast('Sharing location while the site is open');
}

function liveBar() {
  if (!locAvailable()) return '';
  return `<div class="live-bar"><span class="live-dot" aria-hidden="true"></span><span class="live-text" data-live></span>
    <button type="button" class="btn small" data-action="share-loc" data-share-btn></button></div>`;
}

function updateLiveUI() {
  const last = loc.data?.last;
  const queued = JSON.parse(localStorage.getItem(LOC_QUEUE) || '[]').length;
  document.querySelectorAll('[data-live]').forEach((el) => {
    el.innerHTML = last ? `📍 Last seen ${h(nearName(last))} · ${h(ago(last.ts))}${queued ? ` <span class="small muted">· ${queued} waiting to send</span>` : ''}` : '📍 No live location yet';
  });
  document.querySelectorAll('[data-share-btn]').forEach((b) => {
    b.textContent = prefs.shareLoc ? 'Sharing from this phone · Stop' : 'Share our location';
    b.classList.toggle('secondary', prefs.shareLoc);
  });
  document.querySelectorAll('[data-loc-btn]').forEach((b) => { b.hidden = !last; });
  state.maps.forEach(drawLoc);
}

function drawLoc(map) {
  const L = window.L; if (!L) return;
  map._fsLoc?.remove(); map._fsLoc = null;
  const last = loc.data?.last; if (!last) return;
  const g = L.layerGroup();
  const trail = (loc.data.trail || []).map(([lat, lng]) => [lat, lng]);
  if (!map._fsLeg && trail.length > 1) L.polyline([...trail, [last.lat, last.lng]], { color: '#1F5BD6', weight: 2.5, opacity: 0.55 }).addTo(g);
  L.marker([last.lat, last.lng], { icon: L.divIcon({ className: '', html: '<div class="you"><span></span></div>', iconSize: [22, 22], iconAnchor: [11, 11] }), zIndexOffset: 1000, keyboard: false })
    .bindTooltip(`Fredi &amp; Sophie · ${h(ago(last.ts))}`, { direction: 'top', offset: [0, -10] }).addTo(g);
  g.addTo(map); map._fsLoc = g;
}

// ---------------------------------------------------------------- pages
function pageHome() {
  const t = state.trip; const m = state.model;
  const couple = t.photos.filter((p) => p.leg === 'couple');
  const nextLeg = currentLeg() || m.legs[0];
  const flags = m.legs.map((l) => l.flag).join(' ');
  const heroImgs = m.legs.filter((l) => l.image);
  return nav('', true) + `
  <section class="hero">
    <div class="hero-bg">${heroImgs.length ? heroImgs.map((l, i) => `<div class="fade ${i === 0 ? 'on' : ''}">${fileImg(l.image, l.imageAlt || l.name)}</div>`).join('') : scene('hero', 'hero')}</div>
    <div class="wrap hero-content">
      <h1 class="hero-word">${h(t.trip.title)}</h1>
      <p class="hero-sub">${h(t.trip.travellers.join(' & '))} · ${m.legs.filter((l) => l.id !== 'johannesburg').map((l) => h(l.name)).join(' · ')} · ${h(t.trip.dateLabel)}</p>
      ${factsStrip([
        ['Countries', `${flags}`],
        ['Dates', `${fmtShort(t.trip.start)} – ${fmtShort(t.trip.end)}`],
        ['Nights', `${m.totalNights}`],
        ['Next up', h(nextUp())],
      ], '<a class="btn white facts-btn" href="#/today">Open itinerary</a>')}
    </div>
  </section>

  ${tripLog()}

  <section class="section"><div class="wrap">
    <div class="headline-wrap">
      <h2 class="headline">${h(t.trip.travellers.join(' & '))} means <span class="l2">Going Places</span></h2>
      ${flightPathSVG()}
    </div>
    <div class="couple">
      <div class="couple-text">${sectionChip('01', 'Their Story')}<p>${h(t.trip.story)}</p><div><a class="btn" href="#/map">See the map</a></div></div>
      <div class="stagger">
        <div class="col">${couple[0] ? `<figure class="photo-card tall reveal-up" data-photo="${h(couple[0].file)}" style="margin:0">${fileImg(couple[0].file, couple[0].alt)}<span class="chip cap">${h(couple[0].caption)}</span></figure>` : ''}</div>
        <div class="col">
          ${couple[1] ? `<figure class="photo-card short reveal-up" data-photo="${h(couple[1].file)}" style="margin:0">${fileImg(couple[1].file, couple[1].alt)}<span class="chip cap">${h(couple[1].caption)}</span></figure>` : ''}
          <a class="photo-card wide reveal-up" href="#/${nextLeg.id}" style="--tint:${nextLeg.tint}">${legVisual(nextLeg)}<span class="chip cap">Next: ${h(nextLeg.heroWord)} →</span></a>
        </div>
      </div>
    </div>
  </div></section>

  <section class="section" id="map"><div class="wrap">
    ${sectionChip('02', 'The Map')}
    <div class="sec-head"><h2 class="headline">Where <span class="l2">we're going</span></h2><p>Tap a pin for the stay and dates, or a country label to zoom in. Dashed lines are flights. The blue dot is where Fredi &amp; Sophie were last seen.</p></div>
    ${liveBar()}
    ${mapBlock('map-home')}
  </div></section>

  <section class="section" id="legs"><div class="wrap">
    ${sectionChip('03', 'The Legs')}
    <div class="sec-head"><h2 class="headline">Pick the Leg</h2><p>Tap a leg for flights, stays, transfers and what to pack.</p></div>
    <div class="leg-cards" style="margin-top:20px">${m.legs.map(legCard).join('')}</div>
  </div></section>


  <section class="section"><div class="wrap teasers">
    <a class="teaser" href="#/documents"><span class="big">📄</span>${sectionChip('04', 'Documents')}<h3>Key documents</h3><p class="muted">${t.documents.length} items · visas, tickets, insurance</p></a>
    <a class="teaser dark" href="#/photos"><span class="big">📷</span><span class="section-chip" style="background:#222;border-color:#333"><b style="background:#fff;color:#111">05</b>Photos</span><h3>Your photos</h3><p class="muted">The wedding and the trip</p></a>
  </div></section>
  ` + footer();
}

function flightPathSVG() {
  const pts = [[10, 50, 'Berlin'], [190, 22, 'Entebbe'], [380, 48, 'Joburg'], [560, 26, 'Vilanculos'], [740, 40, 'Arusha']];
  const d = 'M10 50 Q100 10 190 22 Q285 34 380 48 Q470 62 560 26 Q650 -4 740 40';
  return `<svg class="flightpath" viewBox="0 -10 760 80" aria-hidden="true">
    <defs><mask id="fp-mask"><path d="${d}" pathLength="1000" class="reveal"/></mask></defs>
    <path d="${d}" class="route" mask="url(#fp-mask)"/>
    ${pts.slice(0, -1).map(([x, y, n], i) => `<circle cx="${x}" cy="${y}" r="3.5" class="stop"/><text x="${x}" y="${i % 2 ? y - 9 : y + 17}" text-anchor="middle">${n}</text>`).join('')}
    <circle cx="740" cy="40" r="11" class="end-ring"/><circle cx="740" cy="40" r="5.5" class="end"/><text x="740" y="64" text-anchor="middle">Arusha</text>
  </svg>`;
}

function pageToday() {
  return nav('today') + `<main class="wrap">
    <div class="page-head"><h1 class="hero-word">Itinerary</h1><p>Every flight, check-in, transfer and activity in order. Times are local. During the trip this page opens at today.</p>
      <div class="actions"><a class="btn secondary" href="#/print">🖨 Print</a></div></div>
    ${filterBar('today')}
    <div style="margin-top:24px" data-timeline="today">${timeline(filteredEvents(), { scrollToday: true })}</div>
  </main>` + footer();
}

function pageMap() {
  return nav('map') + `<main class="wrap">
    <div class="page-head"><h1 class="hero-word">Map</h1><p>Tap a pin for the stay, or a country label to zoom in. Dashed lines are flights, solid lines are road transfers. The blue dot and line show where Fredi &amp; Sophie have actually been. Locations of camps are approximate.</p></div>
    ${liveBar()}
    ${mapBlock('map-full')}
    <div class="leg-cards" style="margin-top:24px">${state.model.legs.map(legCard).join('')}</div>
  </main>` + footer();
}

function pageLeg(id) {
  const t = state.trip; const m = state.model; const l = m.legById[id];
  const idx = m.legs.indexOf(l); const prev = m.legs[idx - 1]; const next = m.legs[idx + 1];
  const flights = t.flights.filter((f) => f.leg === id);
  const stays = t.stays.filter((s) => s.leg === id);
  const transfers = t.transfers.filter((x) => x.leg === id);
  const acts = t.activities.filter((a) => a.leg === id);
  const contacts = t.contacts.filter((c) => c.leg === id);
  const docs = t.documents.filter((d) => d.leg === id);
  const photos = t.photos.filter((p) => p.leg === id);
  const sec = (sid, title, body, small = '') => `<section class="leg-sec" id="${sid}"><div class="tint-line"></div><h2 class="h2">${title}${small ? `<small>${small}</small>` : ''}</h2>${body}</section>`;
  const uniqueStays = new Set(stays.map((s) => s.name)).size;
  return nav(id, true) + `<div style="--tint:${l.tint}">
  <section class="hero leg">
    <div class="hero-bg">${l.image ? fileImg(l.image, l.imageAlt || l.name) : legScene(l, 'legHero')}</div>
    ${l.image && l.credit ? `<span class="hero-credit">Photo: ${h(l.credit)}</span>` : ''}
    <div class="wrap hero-content">
      <p class="hero-sub" style="margin:0 0 10px">${h(l.flag)} ${h(l.name)} · ${h(l.dateLabel)}</p>
      <h1 class="hero-word">${h(l.heroWord)}</h1>
      ${factsStrip([
        ['Nights', String(l.nights)],
        ['Stays', String(uniqueStays)],
        ['Flights', String(flights.length)],
        ['Status', `${dot(l.status)} ${h(l.badge)}`],
      ], '<button class="btn white facts-btn" data-scroll="days">Day by day</button>')}
    </div>
  </section>
  <main class="wrap">
    <section class="leg-sec glance">
      <div class="stack"><div class="tint-line"></div><div class="pills">${l.pills.map((p) => `<span class="pill">${h(p)}</span>`).join('')}</div><p>${h(l.intro)}</p></div>
      <div class="stack">
        ${l.warnings?.length ? `<div class="box danger"><h4>⚠️ Watch out</h4><ul>${l.warnings.map((w) => `<li>${md(w)}</li>`).join('')}</ul></div>` : ''}
        ${l.todo?.length ? `<div class="box warn"><h4>Still being sorted</h4><ul>${l.todo.map((w) => `<li>${md(w)}</li>`).join('')}</ul></div>` : `<div class="box" style="background:#EEF6F0;border:1px solid #CFE6D7"><h4>${dot('ok')} Everything on this leg is booked</h4></div>`}
      </div>
    </section>
    ${sec('leg-map', 'Map', mapBlock('map-leg', { legId: id, compact: true }))}
    ${sec('days', 'Day by day', timeline(m.events.filter((e) => e.leg === id), { scrollToday: false }))}
    ${flights.length ? sec('flights', 'Flights', `<div class="cards">${flights.map(flightCard).join('')}</div>`, plural(flights.length, 'flight')) : ''}
    ${sec('stays', 'Stays', `<div class="stays">${stays.map((s) => stayCard(s, l)).join('')}</div>`, `${plural(l.nights, 'night')}`)}
    ${sec('transfers', 'Transfers', transfersTable(transfers))}
    ${acts.length ? sec('activities', 'Activities', `<div class="cards">${acts.map((a) => `<article class="card">${statusBadge(a.status)}<span class="small muted">${a.date ? fmtDay(a.date) : 'During the stay'}</span><h3 style="font-size:22px;letter-spacing:-.02em;padding-right:100px">${h(a.title)}</h3>${a.notes ? `<p class="muted">${md(a.notes)}</p>` : ''}${a.bring?.length ? `<div><span class="small muted">Bring</span><div class="includes" style="margin-top:6px">${a.bring.map((b) => `<span class="pill">${h(b)}</span>`).join('')}</div></div>` : ''}</article>`).join('')}</div>`) : ''}
    ${sec('pack', 'Pack &amp; know', `<ul class="list">${l.pack.map((p) => `<li><span>${md(p)}</span></li>`).join('')}</ul>`)}
    ${sec('contacts', 'Contacts', `<div class="contact-grid">${contacts.map(contactCard).join('')}</div>`)}
    ${sec('docs', 'Documents', docs.length ? `<div class="doc-grid">${docs.map(docCard).join('')}</div>` : '<div class="empty">No documents specific to this leg. See <a href="#/documents">all documents</a>.</div>')}
    ${photos.length ? sec('photos', 'Photos', photoStrip(photos)) : ''}
    <div class="leg-nav">${prev ? `<a class="btn secondary" href="#/${prev.id}">← ${h(prev.name)}</a>` : ''}<span style="flex:1"></span>${next ? `<a class="btn secondary" href="#/${next.id}">${h(next.name)} →</a>` : ''}</div>
  </main></div>` + footer();
}

function pageDocuments() {
  const t = state.trip; const m = state.model; const f = state.docFilter;
  const list = t.documents.filter((d) => (f.traveller === 'all' || d.traveller === f.traveller) && (f.leg === 'all' || d.leg === f.leg));
  const btn = (group, v, label) => `<button type="button" data-docfilter="${group}" data-value="${v}" aria-pressed="${f[group] === v}">${label}</button>`;
  return nav('documents') + `<main class="wrap">
    <div class="page-head"><h1 class="hero-word">Key Documents</h1>
      <p>Visas, tickets, vouchers and insurance in one place. Passport scans are deliberately kept off this site.</p>
      ${(() => { const ds = t.documents.filter((d) => d.id); const n = ds.filter((d) => (d.files || (d.file ? [d] : [])).some((x) => state.manifest[x.file])).length; return `<p class="small"><b>${n} of ${ds.length}</b> documents are saved in the app${n < ds.length ? '. The rest are still being added.' : '.'}</p>`; })()}
      <div class="actions"><a class="btn" href="#/print">🖨 Print pack</a><button class="btn secondary" data-action="save-offline">⬇︎ Save all to this phone</button></div></div>
    <div class="chipbar">${btn('traveller', 'all', 'Everyone')}${btn('traveller', 'fredi', 'Fredi')}${btn('traveller', 'sophie', 'Sophie')}${btn('traveller', 'both', 'Both')}</div>
    <div class="chipbar">${btn('leg', 'all', 'All legs')}${m.legs.map((l) => btn('leg', l.id, `${l.flag} ${l.name}`)).join('')}</div>
    <div class="doc-grid" style="margin-top:16px">${list.length ? list.map(docCard).join('') : '<div class="empty">Nothing matches.</div>'}</div>
  </main>` + footer();
}

function pagePhotos() {
  const t = state.trip; const m = state.model; const sel = state.photoLeg;
  const list = t.photos.filter((p) => sel === 'all' || p.leg === sel);
  const btn = (v, label) => `<button type="button" data-photoleg="${v}" aria-pressed="${sel === v}">${label}</button>`;
  return nav('photos') + `<main class="wrap">
    <div class="page-head"><h1 class="hero-word">Your Photos</h1>
      <p>The wedding and the best moments of the trip. Tap a photo to see it full screen. They're saved on your phone, so they open offline.</p></div>
    <div class="chipbar">${btn('all', 'All')}${btn('couple', '💍 Wedding')}${m.legs.map((l) => btn(l.id, `${l.flag} ${l.name}`)).join('')}</div>
    ${list.length ? `<div class="masonry" style="margin-top:16px">${list.map((p) => `<figure data-photo="${h(p.file)}">${fileImg(p.file, p.alt || p.caption)}${p.caption ? `<figcaption class="chip">${h(p.caption)}</figcaption>` : ''}</figure>`).join('')}</div>` : '<div class="empty" style="margin-top:16px">No photos here yet.</div>'}
  </main>` + footer();
}

function pageContacts() {
  const t = state.trip; const m = state.model;
  const group = (title, list) => (list.length ? `<section class="leg-sec"><h2 class="h2" style="margin-bottom:18px">${title}</h2><div class="contact-grid">${list.map(contactCard).join('')}</div></section>` : '');
  return nav('contacts') + `<main class="wrap">
    <div class="page-head"><h1 class="hero-word">Contacts</h1><p>Agents, hotels and embassies for each leg, in trip order, then insurance and emergency. Tap a number to call.</p></div>
    ${m.legs.map((l) => group(`${h(l.flag)} ${h(l.name)} <span class="muted" style="font-size:.55em">${h(l.dateLabel)}</span>`, t.contacts.filter((c) => c.leg === l.id))).join('')}
    ${group('Whole trip · insurance &amp; emergency', t.contacts.filter((c) => c.leg === 'all'))}
  </main>` + footer();
}

function pagePrint() {
  const t = state.trip; const m = state.model;
  const leg = (id) => { const l = m.legById[id]; return l ? `${h(l.flag)} ${h(l.name)}` : 'Whole trip'; };
  const r = (v) => (v ? `<code>${h(v)}</code>` : '<span class="muted">—</span>');
  const who = { both: 'Both', fredi: 'Fredi', sophie: 'Sophie' };
  const inApp = (d) => (d.files || (d.file ? [{ file: d.file }] : [])).some((x) => state.manifest[x.file]);
  const table = (cols, rows) => `<table><colgroup>${cols.map(([, w]) => `<col${w ? ` style="width:${w}"` : ''}>`).join('')}</colgroup>
    <thead><tr>${cols.map(([c]) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
  return nav('print') + `<main class="wrap">
    <div class="no-print print-tools"><button class="btn" data-action="print">🖨 Print or save as PDF</button><a class="btn secondary" href="#/documents">← Documents</a></div>
    <article class="print-page">
      <header class="print-head">
        <div><span class="small muted">Itinerary</span><h1>${h(t.trip.travellers.join(' & '))} · ${h(t.trip.title)}</h1><p>${h(t.trip.dateLabel)} · ${h(t.trip.countries.join(' · '))}</p></div>
        <p class="print-meta">Printed ${h(fmt(localISO(), { day: 'numeric', month: 'short', year: 'numeric' }))}<br>Data updated ${h(fmt(t.meta.updated, { day: 'numeric', month: 'short', year: 'numeric' }))}<br>All times are local</p>
      </header>

      <section><h2>✈️ Flights</h2>${table([['Date', '13%'], ['Route', '14%'], ['Flight', '20%'], ['Departs', '11%'], ['Arrives', '11%'], ['Ref', '11%'], ['Baggage', '']],
        t.flights.map((f) => `<tr><td class="nowrap">${fmtDay(f.date)}</td><td>${[f.from, f.via, f.to].filter(Boolean).join(' → ')}</td><td>${h(f.airline)}<br><span class="muted">${h(f.number)}${f.class ? ` · ${h(f.class)}` : ''}</span></td><td class="nowrap">${f.dep ? `${h(f.dep)} <span class="muted">${h(f.depTz)}</span>` : 'TBC'}</td><td class="nowrap">${f.arr ? `${h(f.arr)}${f.arrDays ? '<sup>+1</sup>' : ''} <span class="muted">${h(f.arrTz)}</span>` : 'TBC'}</td><td>${r(f.ref)}</td><td>${h(f.baggage || '')}</td></tr>`))}</section>

      <section><h2>🏨 Stays</h2>${table([['Dates', '15%'], ['Where', '13%'], ['Property', '27%'], ['Room · board', '22%'], ['Ref', '11%'], ['Phone', '']],
        t.stays.map((s) => `<tr><td class="nowrap">${fmtShort(s.checkIn)} → ${fmtShort(s.checkOut)}<br><span class="muted">${plural(nightsBetween(s.checkIn, s.checkOut), 'night')}</span></td><td>${leg(s.leg)}</td><td>${h(s.name)}</td><td>${h([s.room, s.board].filter(Boolean).join(' · '))}</td><td>${r(s.ref)}</td><td class="nowrap">${h(s.phone || '')}</td></tr>`))}</section>

      <section><h2>🚗 Transfers</h2>${table([['Date', '13%'], ['From → to', '45%'], ['Provider', '20%'], ['Time', '']],
        t.transfers.map((x) => `<tr><td class="nowrap">${fmtDay(x.date)}</td><td>${h(x.from)} → ${h(x.to)}${x.type ? `<br><span class="muted">${h(x.type)}</span>` : ''}</td><td>${h(x.provider || 'TBC')}</td><td>${h(x.time || 'TBC')}</td></tr>`))}</section>

      <section><h2>📞 Contacts</h2>${table([['Leg', '13%'], ['Name', '30%'], ['Phone', '27%'], ['Email', '']],
        t.contacts.filter((c) => c.phone?.length || c.email).map((c) => `<tr><td>${leg(c.leg)}</td><td>${h(c.name)}<br><span class="muted">${h(c.org)}</span></td><td>${(c.phone || []).map(h).join('<br>')}</td><td class="break">${h(c.email || '')}</td></tr>`))}</section>

      <section><h2>📄 Documents to carry</h2>${table([['', '5%'], ['Document', '45%'], ['For', '13%'], ['Leg', '17%'], ['In the app', '']],
        t.documents.filter((d) => d.id).map((d) => `<tr><td class="box-cell">☐</td><td>${h(d.title)}</td><td>${h(who[d.traveller] || d.traveller)}</td><td>${leg(d.leg)}</td><td>${inApp(d) ? '✓' : '<span class="muted">Not yet</span>'}</td></tr>`))}</section>
    </article>
  </main>`;
}

// ---------------------------------------------------------------- lock / errors
const googleOn = () => Boolean(state.auth.googleClientId && state.auth.keyEndpoint);

function lockScreen(msg = '') {
  const g = googleOn();
  app.innerHTML = `<main class="lock"><div class="scene">${scene('hero', 'lock')}</div><div class="lock-card">
    <h1>F&amp;S</h1><p>${g ? 'Private trip site. Sign in with your Google account, or use the passphrase Jadon gave you.' : 'Private trip site. Enter the passphrase Jadon gave you.'}</p>
    ${g ? '<div class="gsi" id="gsi"></div><div class="lock-or"><span>or use the passphrase</span></div>' : ''}
    <form class="lock-form" id="unlock">
      <label class="sr-only" for="pass">Passphrase</label>
      <input id="pass" type="password" autocomplete="current-password" placeholder="Passphrase" required autofocus>
      <button class="btn white" type="submit">Open</button>
      <label><input type="checkbox" id="remember" checked> Remember on this device (works offline)</label>
    </form>
    <p class="lock-error" role="alert">${h(msg)}</p>
  </div></main>`;
  document.getElementById('unlock').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.disabled = true; btn.textContent = 'Opening…';
    try {
      const raw = await deriveRaw(document.getElementById('pass').value, state.bundle.kdf);
      const key = await importKey(raw);
      const data = await openBundle(state.bundle, key);
      if (document.getElementById('remember').checked) localStorage.setItem(KEY_STORE, JSON.stringify({ salt: state.bundle.kdf.salt, k: toB64(raw) }));
      start(key, data, raw);
    } catch {
      lockScreen('That passphrase didn\'t work. Check spelling and capitals.');
    }
  });
  if (g) setupGoogle();
}

// ---------------------------------------------------------------- Sign in with Google
// Google gives the browser a signed ID token. The Apps Script key server (apps-script/Code.gs)
// checks it and, if the email is on its allowlist, returns the decryption key.
let gsiLoading = null;
function loadGsi() {
  if (window.google?.accounts?.id) return Promise.resolve();
  gsiLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = resolve; s.onerror = () => { gsiLoading = null; s.remove(); reject(new Error('gsi')); };
    document.head.append(s);
  });
  return gsiLoading;
}

const lockMsg = (m) => { const el = document.querySelector('.lock-error'); if (el) el.textContent = m; };

async function setupGoogle() {
  const el = document.getElementById('gsi');
  try { await loadGsi(); } catch {
    if (el) el.innerHTML = '<p class="gsi-note">Google sign-in needs a connection. Use the passphrase instead.</p>';
    return;
  }
  if (!el?.isConnected) return;
  google.accounts.id.initialize({ client_id: state.auth.googleClientId, callback: onGoogleCredential, auto_select: false, cancel_on_tap_outside: true });
  google.accounts.id.renderButton(el, { theme: 'filled_black', shape: 'pill', size: 'large', text: 'signin_with', logo_alignment: 'center', width: Math.max(200, Math.min(400, el.clientWidth || 300)) });
}

async function onGoogleCredential({ credential }) {
  lockMsg('Checking your account…');
  let out;
  try {
    // text/plain keeps this a "simple" request, which Apps Script accepts without a CORS preflight.
    const res = await fetch(state.auth.keyEndpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ credential }) });
    out = await res.json();
  } catch {
    lockMsg('Couldn\'t reach the sign-in service. Check your connection, or use the passphrase.');
    return;
  }
  if (!out?.ok) {
    const why = {
      'not-allowed': `${out.email || 'That account'} doesn't have access. Sign in with the account Jadon added, or use the passphrase.`,
      'not-configured': 'Google sign-in isn\'t set up yet. Use the passphrase for now.',
      expired: 'The sign-in took too long. Please try again.',
    };
    lockMsg(why[out?.error] || 'Google sign-in didn\'t work. Try again, or use the passphrase.');
    return;
  }
  try {
    const raw = b64(out.key);
    const key = await importKey(raw);
    const data = await openBundle(state.bundle, key);
    if (document.getElementById('remember')?.checked !== false) localStorage.setItem(KEY_STORE, JSON.stringify({ salt: state.bundle.kdf.salt, k: toB64(raw) }));
    start(key, data, raw);
  } catch {
    lockMsg('You\'re signed in, but the site was updated and the Google key wasn\'t. Use the passphrase, and tell Jadon.');
  }
}

function notBuilt() {
  app.innerHTML = `<main class="wrap page-head"><h1 class="hero-word">Not built yet</h1><p>There's no <code>data/bundle.json</code>. Run <code>node tools/build.mjs</code>, then push <code>docs/</code>. See the README.</p></main>`;
}

// ---------------------------------------------------------------- router & events
const ROUTES = { '': pageHome, today: pageToday, map: pageMap, documents: pageDocuments, photos: pagePhotos, contacts: pageContacts, print: pagePrint };

function render() {
  const route = location.hash.replace(/^#\/?/, '').split('?')[0];
  const legIds = state.model.legs.map((l) => l.id);
  const page = ROUTES[route] || (legIds.includes(route) ? () => pageLeg(route) : pageHome);
  state.maps.forEach((mp) => mp.remove()); state.maps = [];
  sceneId = 0;
  app.innerHTML = page() + `<span class="badge offline" id="offline">${dot('warn')} <span></span></span><div class="toast" id="toast" role="status"></div>`;
  document.body.classList.toggle('hide-refs', prefs.hideRefs);
  document.title = `F&S · ${route ? (state.model.legById[route]?.name || route[0].toUpperCase() + route.slice(1)) : 'Honeymoon'}`;
  hydrateFiles();
  clearInterval(render.fade);
  const fades = document.querySelectorAll('.hero-bg .fade');
  if (fades.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    let i = 0;
    render.fade = setInterval(() => { fades[i].classList.remove('on'); i = (i + 1) % fades.length; fades[i].classList.add('on'); }, 6000);
  }
  mountMaps();
  centreLog();
  tick.day = localISO();
  updateLiveUI();
  onScrollNav();
  observeReveal();
  updateOffline();
  const tl = document.querySelector('[data-scroll-today]');
  const today = localISO();
  if (tl && today >= state.trip.trip.start && today <= state.trip.trip.end) {
    const day = [...tl.querySelectorAll('.tl-day')].find((d) => d.dataset.date >= today);
    if (day) { day.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); return; }
  }
  window.scrollTo(0, 0);
}

function onScrollNav() {
  const n = document.getElementById('nav');
  if (!n || !n.classList.contains('over')) return;
  n.style.position = 'fixed';
  const set = () => {
    const solid = window.scrollY > window.innerHeight * 0.5;
    n.style.background = solid ? 'rgba(250,250,247,.9)' : '';
    n.style.color = solid ? 'var(--ink)' : '';
    n.style.backdropFilter = n.style.webkitBackdropFilter = solid ? 'blur(12px)' : '';
    n.style.borderBottom = solid ? '1px solid var(--line)' : '';
  };
  set();
  window.onscroll = set;
}

let revealObs;
function observeReveal() {
  revealObs?.disconnect();
  revealObs = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); revealObs.unobserve(e.target); } }), { threshold: 0.1 });
  document.querySelectorAll('.reveal-up').forEach((el) => revealObs.observe(el));
}

function toast(msg) {
  const t = document.getElementById('toast'); if (!t) return;
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 1800);
}

function updateOffline() {
  const el = document.getElementById('offline'); if (!el) return;
  const last = localStorage.getItem(SYNC);
  el.querySelector('span:last-child').textContent = `Offline${last ? ` · last synced ${new Date(last).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}`;
  el.classList.toggle('show', !navigator.onLine);
}

async function openFile(path, download, name) {
  try {
    const u = await fileURL(path);
    const a = document.createElement('a'); a.href = u;
    if (download) { const ext = (state.manifest[path].type.split('/')[1] || 'bin').replace('jpeg', 'jpg'); a.download = `${name || 'document'}.${ext}`; } else a.target = '_blank';
    document.body.appendChild(a); a.click(); a.remove();
  } catch { toast('Couldn\'t load that file. Are you offline?'); }
}

function lightbox(path) {
  const t = state.trip; const sel = state.photoLeg;
  let list = t.photos;
  const route = location.hash.replace(/^#\/?/, '');
  if (route === 'photos' && sel !== 'all') list = list.filter((p) => p.leg === sel);
  else if (state.model.legById[route]) list = list.filter((p) => p.leg === route);
  else if (!route) list = list.filter((p) => p.leg === 'couple');
  let i = Math.max(0, list.findIndex((p) => p.file === path));
  const box = document.createElement('div'); box.className = 'lightbox'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Photo');
  const draw = async () => {
    const p = list[i];
    box.innerHTML = `<div class="bar"><span class="small">${h(p.caption || '')} <span style="opacity:.6">${i + 1} / ${list.length}</span></span><span style="display:flex;gap:8px"><a data-lb="dl" href="#" download="${h((p.caption || 'photo').replace(/\W+/g, '-'))}.jpg">Download</a><button data-lb="close" aria-label="Close">✕</button></span></div>
      <div class="stage"><img alt="${h(p.alt || p.caption || '')}"></div>
      <div class="bar"><button data-lb="prev" ${list.length < 2 ? 'hidden' : ''}>← Prev</button><button data-lb="next" ${list.length < 2 ? 'hidden' : ''}>Next →</button></div>`;
    const u = await fileURL(p.file); box.querySelector('img').src = u; box.querySelector('[data-lb=dl]').href = u;
  };
  const go = (d) => { i = (i + d + list.length) % list.length; draw(); };
  const close = () => { box.remove(); document.removeEventListener('keydown', key); };
  const key = (e) => { if (e.key === 'Escape') close(); if (e.key === 'ArrowRight') go(1); if (e.key === 'ArrowLeft') go(-1); };
  box.addEventListener('click', (e) => { const a = e.target.closest('[data-lb]')?.dataset.lb; if (a === 'close') close(); if (a === 'prev') go(-1); if (a === 'next') go(1); });
  let x0 = null;
  box.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  box.addEventListener('touchend', (e) => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); x0 = null; });
  document.addEventListener('keydown', key);
  document.body.appendChild(box); draw();
}

document.addEventListener('click', async (e) => {
  const c = e.target.closest('[data-copy]');
  if (c) { e.preventDefault(); try { await navigator.clipboard.writeText(c.dataset.copy); toast(`Copied ${c.dataset.copy}`); } catch { toast(c.dataset.copy); } return; }
  const a = e.target.closest('[data-action]')?.dataset.action;
  if (a === 'hide-refs') { prefs.hideRefs = !prefs.hideRefs; savePrefs(); document.body.classList.toggle('hide-refs', prefs.hideRefs); const b = e.target.closest('button'); b.textContent = prefs.hideRefs ? '🙈' : '👁'; b.setAttribute('aria-pressed', prefs.hideRefs); toast(prefs.hideRefs ? 'Booking refs hidden' : 'Booking refs shown'); return; }
  const dd = document.querySelector('.nav-dd-menu:not([hidden])');
  if (dd && !e.target.closest('.nav-dd')) { dd.hidden = true; dd.previousElementSibling.setAttribute('aria-expanded', 'false'); }
  if (a === 'legs-dd') { const b = e.target.closest('button'); const m = b.nextElementSibling; m.hidden = !m.hidden; b.setAttribute('aria-expanded', String(!m.hidden)); return; }
  if (e.target.closest('.nav-dd-menu a')) { e.target.closest('.nav-dd-menu').hidden = true; }
  if (a === 'share-loc') { toggleSharing(); return; }
  if (a === 'loc-zoom') { const id = e.target.closest('[data-target]').dataset.target; const mp = state.maps.find((x) => x.getContainer().id === id); const last = loc.data?.last; if (mp && last) mp.flyTo([last.lat, last.lng], 10, { duration: 0.8 }); return; }
  if (a === 'menu') { document.getElementById('menu').classList.add('open'); return; }
  if (a === 'menu-close') { document.getElementById('menu').classList.remove('open'); return; }
  if (a === 'lock') { localStorage.removeItem(KEY_STORE); stopWatch(); state.raw = null; loc.token = null; window.google?.accounts?.id?.disableAutoSelect(); state.urls.forEach(async (p) => { try { URL.revokeObjectURL(await p); } catch {} }); state.urls.clear(); location.hash = ''; lockScreen(); return; }
  if (a === 'print') { window.print(); return; }
  if (a === 'list-view') {
    const id = e.target.closest('[data-target]').dataset.target; const map = document.getElementById(id); const list = document.getElementById(id + '-list');
    const showList = list.hidden;
    list.hidden = !showList;
    map.hidden = showList || !window.L;
    e.target.textContent = showList ? 'Map view' : 'List view';
    if (!showList) state.maps.forEach((m) => m.invalidateSize());
    return;
  }
  if (a === 'save-offline') {
    const paths = Object.keys(state.manifest); let done = 0; const b = e.target.closest('button');
    for (const p of paths) { try { await fileURL(p); done++; b.textContent = `Saving ${done}/${paths.length}…`; } catch {} }
    b.textContent = `✓ ${done} files saved on this phone`; return;
  }
  const sc = e.target.closest('[data-scroll]');
  if (sc) { document.getElementById(sc.dataset.scroll)?.scrollIntoView({ behavior: 'smooth' }); return; }
  const op = e.target.closest('[data-open]'); if (op) { openFile(op.dataset.open, false); return; }
  const dl = e.target.closest('[data-download]'); if (dl) { openFile(dl.dataset.download, true, dl.dataset.name); return; }
  const ph = e.target.closest('[data-photo]'); if (ph) { lightbox(ph.dataset.photo); return; }
  const df = e.target.closest('[data-docfilter]'); if (df) { state.docFilter[df.dataset.docfilter] = df.dataset.value; const y = window.scrollY; render(); window.scrollTo(0, y); return; }
  const pl = e.target.closest('[data-photoleg]'); if (pl) { state.photoLeg = pl.dataset.photoleg; const y = window.scrollY; render(); window.scrollTo(0, y); return; }
  if (e.target.closest('.menu nav a')) document.getElementById('menu')?.classList.remove('open');
});

document.addEventListener('submit', (e) => {
  const f = e.target.closest('[data-filter]'); if (!f) return;
  e.preventDefault();
  const fd = new FormData(f);
  state.filters = { leg: fd.get('leg') ?? state.filters.leg, type: fd.get('type') || '', date: fd.get('date') || '' };
  const box = document.querySelector(`[data-timeline="${f.dataset.filter}"]`);
  box.innerHTML = timeline(filteredEvents());
});

window.addEventListener('hashchange', () => state.model && render());
window.addEventListener('online', () => { updateOffline(); refresh(); flushLoc(); fetchLoc(); });
window.addEventListener('offline', updateOffline);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.model) { refresh(); tick(); startWatch(); flushLoc(); fetchLoc(); } });

// ---------------------------------------------------------------- boot
function start(key, data, raw) {
  state.key = key; state.trip = data.trip; state.manifest = data.manifest || {};
  if (raw) { state.raw = new Uint8Array(raw); loc.token = null; }
  state.model = buildModel(data.trip);
  if (navigator.onLine) localStorage.setItem(SYNC, new Date().toISOString());
  render();
  if (!start.ticking) { start.ticking = setInterval(tick, 1000); setInterval(() => { if (document.visibilityState === 'visible') fetchLoc(); }, 5 * MS.m); }
  startWatch(); flushLoc(); fetchLoc();
}

async function fetchBundle() {
  const res = await fetch('data/bundle.json', { cache: 'no-cache' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('bundle ' + res.status);
  return res.json();
}

async function refresh() {
  try {
    const b = await fetchBundle();
    if (!b || !state.key || b.ct === state.bundle?.ct) return;
    const data = await openBundle(b, state.key);
    state.bundle = b;
    const y = window.scrollY; start(state.key, data); window.scrollTo(0, y);
    toast('Updated with the latest trip details');
  } catch { /* offline or passphrase changed: keep what we have */ }
}

async function boot() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!window.crypto?.subtle) { app.innerHTML = '<main class="wrap page-head"><h1 class="hero-word">Use https</h1><p>This site must be opened over https (or on localhost) so it can decrypt.</p></main>'; return; }
  const authReq = fetch('auth.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  try { state.bundle = await fetchBundle(); } catch { state.bundle = null; }
  Object.assign(state.auth, await authReq);
  if (!state.bundle) { notBuilt(); return; }
  const saved = JSON.parse(localStorage.getItem(KEY_STORE) || 'null');
  if (saved && saved.salt === state.bundle.kdf.salt) {
    try {
      const raw = b64(saved.k);
      const key = await importKey(raw);
      start(key, await openBundle(state.bundle, key), raw);
      return;
    } catch { localStorage.removeItem(KEY_STORE); }
  }
  lockScreen(saved ? (googleOn() ? 'The site\'s key has changed. Please sign in again.' : 'The passphrase has changed. Please enter the new one.') : '');
}

boot();
