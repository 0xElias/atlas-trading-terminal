'use strict';

const $ = id => document.getElementById(id);
const tabs = ['MKTS', 'QUOTE', 'FA', 'RISK', 'NEWS', 'ECO', 'PORT', 'SCAN', 'ALERT', 'CAL'];
const fmt = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const zone = 'Europe/Berlin';

const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const n = x => typeof x === 'number' && Number.isFinite(x) ? fmt.format(x) : 'n. v.';
const pct = x => typeof x === 'number' && Number.isFinite(x) ? n(x) + ' %' : 'n. v.';
const d = x => x ? new Intl.DateTimeFormat('de-DE', {
  timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric'
}).format(new Date(x)) : '—';
const stamp = x => x ? new Intl.DateTimeFormat('de-DE', {
  timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit'
}).format(new Date(x)) : 'noch nicht aktualisiert';

function compactNum(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 'n. v.';
  const abs = Math.abs(x);
  if (abs >= 1e9) return `<span title="${esc(n(x))}">${esc(fmt.format(x / 1e9))} Mrd.</span>`;
  if (abs >= 1e6) return `<span title="${esc(n(x))}">${esc(fmt.format(x / 1e6))} Mio.</span>`;
  if (abs >= 1e3) return `<span title="${esc(n(x))}">${esc(fmt.format(x / 1e3))} Tsd.</span>`;
  return esc(n(x));
}

const signed = (x, f = n) => `<span class="${x > 0 ? 'pos' : x < 0 ? 'neg' : ''}">${x > 0 ? '+' : ''}${f(x)}</span>`;
const fail = x => `<div class="error">Daten nicht verfügbar${x ? ' · ' + esc(x) : ''}</div>`;
const meta = r => `<div class="meta">Quelle: ${esc(r?.source || 'nicht verfügbar')} · Aktualisiert: ${esc(stamp(r?.updated))} (Berlin)</div>`;
const panel = (title, body, r) => `<section class="panel"><h2>${esc(title)}</h2>${body}${r ? meta(r) : ''}</section>`;

function table(headers, rows) {
  const ths = headers.map(h => {
    if (h && typeof h === 'object') {
      const cls = ['sortable', h.sorted ? 'sorted' : ''].filter(Boolean).join(' ');
      const arrow = h.sorted ? (h.dir === 'asc' ? ' ▲' : ' ▼') : '';
      return `<th class="${cls}" data-sort-table="${esc(h.table)}" data-sort-key="${esc(h.key)}">${esc(h.label)}${arrow}</th>`;
    }
    return `<th>${esc(h)}</th>`;
  }).join('');
  const body = rows.map(row => `<tr>${row.map(x => `<td>${x}</td>`).join('')}</tr>`).join('');
  return `<div class="scroll"><table><thead><tr>${ths}</tr></thead><tbody>${body}</tbody></table></div>`;
}

let tab = 'MKTS';
let symbol = 'AAPL';
let period = '1J';
let lang = 'EN';
let universe = [];
let charts = [];
let version = 0;
let watch = ['AAPL', 'MSFT', 'NVDA', 'SAP.DE', 'SPY', 'URTH', 'GC=F', 'BTC-USD', 'SOL-USD'];
let bootCache = null;
let lastMarkets = null;
let lastDraw = null;
let mktSort = { key: null, dir: 'asc' };
let watchQuery = '';
let newsQuery = '';
let cmdHistory = [];
let cmdHistIdx = -1;
let cmdDraft = '';
let statusTimer = null;
let statusDelay = 3000;
let lastProgressSig = '';
let initialActive = false;

try {
  const saved = JSON.parse(localStorage.getItem('atlas.watchlist'));
  if (Array.isArray(saved)) watch = saved.filter(x => typeof x === 'string');
} catch (e) {}

function saveWatch() {
  try {
    localStorage.setItem('atlas.watchlist', JSON.stringify(watch));
  } catch (e) {
    $('message').textContent = 'Watchlist nur für diese Sitzung gespeichert: lokaler Speicher gesperrt.';
  }
}

async function api(path, opts) {
  const r = await fetch('/api/' + path, opts);
  if (!r.ok) throw Error('HTTP ' + r.status + ' · ' + await r.text());
  return r.json();
}

function updateDatalist() {
  const dl = $('command-list');
  if (!dl) return;
  const cmds = [
    ['MKTS', 'Marktübersicht & Watchlist'],
    ['QUOTE', 'Kursverlauf & 52W-Spanne'],
    ['FA', 'Fundamentaldaten & SEC-Meldungen'],
    ['RISK', 'Risikokennzahlen & Korrelation'],
    ['NEWS', 'Nachrichten & Sentiment'],
    ['ECO', 'Makrodaten & Zinskurve'],
    ['PORT', 'Depotverwaltung (EUR) & Jupiter Paper'],
    ['SCAN', 'Multi-Asset Screener'],
    ['ALERT', 'Kursalarme'],
    ['CAL', 'Wirtschaftskalender'],
    ['REFRESH', 'Alle Daten neu abrufen'],
    ['HELP', 'Befehlsreferenz anzeigen']
  ];
  const items = cmds.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`);
  for (const t of universe) {
    items.push(`<option value="${esc(t.symbol)}">${esc(t.name)} (${esc(t.type)})</option>`);
    items.push(`<option value="${esc(t.symbol)} FA">${esc(t.name)} · Fundamentaldaten</option>`);
    items.push(`<option value="${esc(t.symbol)} NEWS">${esc(t.name)} · Nachrichten</option>`);
  }
  dl.innerHTML = items.join('');
}

function nav() {
  $('tabs').innerHTML = tabs.map((t, i) => (
    `<button data-tab="${t}" class="${t === tab ? 'active' : ''}" aria-current="${t === tab ? 'page' : 'false'}"><small>F${i + 1}</small>${t}</button>`
  )).join('');
}

function switchTab(t, s) {
  if (t !== tab) {
    extensionDirty = false;
    holdingEdit = null;
  }
  tab = t;
  if (s) symbol = s;
  nav();
  render();
}

function selector(extra = '') {
  return `<div class="toolbar"><label for="symbol">Wertpapier</label><select id="symbol">${
    universe.map(t => `<option value="${esc(t.symbol)}" ${t.symbol === symbol ? 'selected' : ''}>${esc(t.symbol)} · ${esc(t.name)}</option>`).join('')
  }</select>${extra}</div>`;
}

function sparklineSvg(vals) {
  if (!Array.isArray(vals) || vals.length < 2) return '<span class="muted">—</span>';
  const nums = vals.filter(v => typeof v === 'number' && Number.isFinite(v));
  if (nums.length < 2) return '<span class="muted">—</span>';
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const pts = nums.map((v, i) => {
    const x = (2 + (80 * i) / (nums.length - 1)).toFixed(1);
    const y = (20 - (18 * (v - min)) / span).toFixed(1);
    return `${x},${y}`;
  }).join(' ');
  const up = nums[nums.length - 1] >= nums[0];
  const stroke = up ? '#3dd68c' : '#ff5c6c';
  return `<svg class="spark" viewBox="0 0 84 22" role="img" aria-label="30-Tage-Verlauf"><polyline fill="none" stroke="${stroke}" stroke-width="1.6" points="${pts}"/></svg>`;
}

function sortMarketRows(rows) {
  if (!mktSort.key) return rows;
  const key = mktSort.key;
  const dir = mktSort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = a[key];
    const vb = b[key];
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
    return String(va).localeCompare(String(vb), 'de') * dir;
  });
}

function marketTable(rows) {
  if (!rows.length) return fail('Keine Titel ausgewählt');
  const sorted = sortMarketRows(rows);
  const col = (key, label) => ({
    table: 'mkt',
    key,
    label,
    sorted: mktSort.key === key,
    dir: mktSort.dir
  });
  const headers = [
    col('symbol', 'Symbol'),
    col('name', 'Name'),
    col('price', 'Kurs · verzögert'),
    '30T',
    col('change', 'Δ absolut'),
    col('change_pct', 'Δ %'),
    col('currency', 'Währung'),
    col('date', 'Handelstag'),
    'Jupiter',
    'Quelle / Stand'
  ];
  return table(headers, sorted.map(r => [
    `<button data-quote="${esc(r.symbol)}">${esc(r.symbol)}</button>`,
    esc(r.name),
    r.error ? fail(r.error) : n(r.price),
    sparklineSvg(r.spark),
    signed(r.change),
    signed(r.change_pct, pct),
    esc(r.currency || 'n. v.') + (r.currency_error && !r.currency ? `<small title="${esc(r.currency_error)}"> · Fehler</small>` : ''),
    d(r.date),
    r.trade_symbol ? `<a class="trade-jump" href="/trade?symbol=${encodeURIComponent(r.trade_symbol)}">TRADE ${esc(r.trade_symbol)} ↗</a>` : '<span class="muted">—</span>',
    esc(r.source) + ' · ' + esc(stamp(r.updated))
  ]));
}

function tiles(data) {
  return `<div class="tiles">${data.map(([title, value, detail]) => (
    `<div class="tile"><small>${esc(title)}</small><div class="value">${value}</div><div class="meta">${detail || ''}</div></div>`
  )).join('')}</div>`;
}

function macroTile(r, key, yoy = false) {
  const z = r.series[key];
  const a = yoy ? z.yoy : z.data;
  const v = a?.at(-1);
  return [
    z.name + (yoy ? ' (J/J)' : ''),
    v ? pct(v.value) : 'n. v.',
    v ? `${d(v.date)} · ${esc(z.source)} · ${esc(stamp(z.updated))}` : fail(z.error || 'Keine Vorjahreswerte') + meta(z)
  ];
}

function clearCharts() {
  charts.forEach(c => c.destroy());
  charts = [];
}

const colors = ['#ffb02e', '#4cc9f0', '#3dd68c', '#b983ff'];

function chart(id, sets, { bars = false } = {}) {
  const el = $(id);
  if (!el) return;
  const cleaned = sets.filter(s => s.points?.some(p => typeof p.value === 'number' && Number.isFinite(p.value)));
  if (!cleaned.length) {
    el.innerHTML = fail('Keine Zeitreihe verfügbar');
    return;
  }
  const labels = [...new Set(cleaned.flatMap(s => s.points.map(p => p.date)))].sort();
  if (typeof Chart === 'undefined') {
    const vals = cleaned.flatMap(s => s.points.map(p => p.value).filter(v => typeof v === 'number' && Number.isFinite(v)));
    const min = bars ? Math.min(0, ...vals) : Math.min(...vals);
    const max = Math.max(...vals);
    const range = max - min || 1;
    const xx = i => 40 + 720 * i / Math.max(1, labels.length - 1);
    const yy = v => 190 - 165 * (v - min) / range;
    const svg = cleaned.map((s, j) => {
      const map = new Map(s.points.map(p => [p.date, p.value]));
      let path = '';
      let pen = false;
      labels.forEach((l, i) => {
        const v = map.get(l);
        if (typeof v !== 'number' || !Number.isFinite(v)) { pen = false; return; }
        if (bars) { path += `M${xx(i)},190 L${xx(i)},${yy(v)} `; }
        else { path += `${pen ? 'L' : 'M'}${xx(i)},${yy(v)} `; pen = true; }
      });
      return `<path d="${path}" fill="none" stroke="${colors[j % colors.length]}" stroke-width="${bars ? 2 : 1.6}"/>`;
    }).join('');
    el.innerHTML = `<small>Chart.js wird geladen / Offline-Ansicht</small><svg viewBox="0 0 800 220" role="img" aria-label="Zeitreihe"><path d="M40 15 V190 H760" fill="none" stroke="#5e441d"/>${svg}<text x="4" y="18" fill="#9b9384" font-size="11">${esc(n(max))}</text><text x="4" y="190" fill="#9b9384" font-size="11">${esc(n(min))}</text><text x="40" y="210" fill="#9b9384" font-size="11">${esc(/^\d{4}-\d\d-\d\d$/.test(labels[0]) ? d(labels[0]) : labels[0])}</text><text x="685" y="210" fill="#9b9384" font-size="11">${esc(/^\d{4}-\d\d-\d\d$/.test(labels.at(-1)) ? d(labels.at(-1)) : labels.at(-1))}</text></svg><small>${cleaned.map((s, i) => `<span style="color:${colors[i % colors.length]}">${esc(s.label)}</span>`).join(' · ')}</small>`;
    return;
  }
  const canvas = document.createElement('canvas');
  el.replaceChildren(canvas);
  const datasets = cleaned.map((s, i) => {
    const map = new Map(s.points.map(p => [p.date, p.value]));
    return {
      label: s.label,
      data: labels.map(l => map.get(l) ?? null),
      borderColor: colors[i % colors.length],
      backgroundColor: colors[i % colors.length] + '99',
      pointRadius: labels.length < 10 ? 3 : 0,
      borderWidth: 1.6,
      spanGaps: true
    };
  });
  charts.push(new Chart(canvas, {
    type: bars ? 'bar' : 'line',
    data: { labels: labels.map(l => /^\d{4}-\d\d-\d\d$/.test(l) ? d(l) : l), datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: '#f2ece1' } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${n(c.parsed.y)}` } } },
      scales: {
        x: { ticks: { color: '#9b9384', maxTicksLimit: 7 }, grid: { color: '#1b202b' } },
        y: { ticks: { color: '#9b9384', callback: v => n(v) }, grid: { color: '#262b36' } }
      }
    }
  }));
}

function restrict(rows, months) {
  if (!rows?.length) return [];
  if (!months) return rows;
  const end = new Date(rows.at(-1).date);
  const cut = new Date(end);
  cut.setUTCMonth(cut.getUTCMonth() - months);
  return rows.filter(r => new Date(r.date) >= cut);
}

function filterPeriod(rows, p) {
  if (!rows?.length) return [];
  if (p === 'MAX') return rows;
  if (p === 'YTD') {
    const yr = String(rows.at(-1).date).slice(0, 4);
    return rows.filter(r => String(r.date) >= `${yr}-01-01`);
  }
  const months = { '1M': 1, '3M': 3, '6M': 6, '1J': 12, '5J': 60 }[p];
  return restrict(rows, months);
}

function setFrom(rows, label, key = 'value') {
  return { label, points: (rows || []).map(r => ({ date: r.date, value: r[key] })) };
}

function display(html, draw) {
  const editing = !!document.querySelector('#main details[open]');
  const focusId = document.activeElement?.id;
  const selStart = document.activeElement?.selectionStart;
  $('main').innerHTML = html;
  if (editing && tab === 'MKTS') {
    const details = $('main').querySelector('details');
    if (details) details.open = true;
  }
  if (focusId && ['watch-filter', 'news-filter', 'cal-filter'].includes(focusId)) {
    const el = $(focusId);
    if (el) { el.focus(); if (typeof selStart === 'number') el.setSelectionRange(selStart, selStart); }
  }
  lastDraw = draw || null;
  if (typeof applyRowClasses === 'function') applyRowClasses();
  if (draw) draw();
}

function watchCheckboxesHtml() {
  const q = watchQuery.trim().toLowerCase();
  const matching = universe.filter(t => !q || t.symbol.toLowerCase().includes(q) || (t.name || '').toLowerCase().includes(q));
  if (!matching.length) return '<small class="muted">Keine Treffer im Universum.</small>';
  return matching.map(t => (
    `<label title="${esc(t.name)}"><input type="checkbox" data-watch="${esc(t.symbol)}" ${watch.includes(t.symbol) ? 'checked' : ''}>${esc(t.symbol)}</label>`
  )).join('');
}

function newsListHtml(rows) {
  const q = newsQuery.trim().toLowerCase();
  const filtered = rows.filter(x => !q || (x.title || '').toLowerCase().includes(q) || (x.publisher || '').toLowerCase().includes(q));
  const labels = { positive: 'POSITIV', negative: 'NEGATIV', neutral: 'NEUTRAL' };
  const badgeCls = { positive: 'badge-pos', negative: 'badge-neg', neutral: 'badge-neu' };
  if (!filtered.length) return fail('Keine Schlagzeilen für diese Auswahl');
  return filtered.map(x => {
    const lbl = x.sentiment?.label;
    const badge = lbl
      ? `<span class="badge ${badgeCls[lbl] || 'badge-neu'}">${labels[lbl] || esc(lbl)} · Konfidenz ${pct(x.sentiment.confidence * 100)}</span>`
      : `<span class="badge badge-warn">${esc(x.sentiment?.error || 'Sentiment nicht verfügbar')}</span>`;
    return `<article class="headline"><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a><p class="muted">${esc(x.publisher || 'Verlag nicht verfügbar')} · ${stamp(x.date)} · ${esc(x.source)}${x.lang === 'unknown' ? ' · Sprache nicht bestätigt' : ''}</p><p>${badge}</p></article>`;
  }).join('');
}

function sentimentBarHtml(rows) {
  const scored = rows.filter(x => x.sentiment?.label);
  if (!scored.length) return '';
  const total = scored.length;
  const pos = scored.filter(x => x.sentiment.label === 'positive').length;
  const neu = scored.filter(x => x.sentiment.label === 'neutral').length;
  const neg = scored.filter(x => x.sentiment.label === 'negative').length;
  const pPos = (pos / total * 100).toFixed(1);
  const pNeu = (neu / total * 100).toFixed(1);
  const pNeg = (neg / total * 100).toFixed(1);
  return `<div class="sent-bar" role="img" aria-label="Sentiment-Verteilung"><div class="sent-seg-pos" style="width:${pPos}%"></div><div class="sent-seg-neu" style="width:${pNeu}%"></div><div class="sent-seg-neg" style="width:${pNeg}%"></div></div><div class="sent-legend"><span class="pos">Positiv: ${pos} (${pPos} %)</span><span class="muted">Neutral: ${neu} (${pNeu} %)</span><span class="neg">Negativ: ${neg} (${pNeg} %)</span></div>`;
}

async function render() {
  const token = ++version;
  const current = tab;
  const s = symbol;
  try {
    let html = '';
    let draw = null;
    if (current === 'MKTS') {
      let a, m;
      if (bootCache && (Date.now() - bootCache.ts) < 5000) {
        a = bootCache.markets; m = bootCache.macroSummary; bootCache = null;
      } else {
        [a, m] = await Promise.all([api('markets'), api('macro?mode=summary')]);
      }
      lastMarkets = a;
      const rows = a.universe.filter(r => watch.includes(r.symbol));
      const invBadge = m.spread && m.spread.value < 0 ? ' <span class="badge badge-neg">INVERS</span>' : '';
      html = panel('MARKTÜBERSICHT · VERZÖGERT / KRYPTO &amp; ROHSTOFFE', marketTable(a.markets))
        + panel(
          'WATCHLIST',
          marketTable(rows)
          + `<details><summary>Watchlist bearbeiten</summary>`
          + `<div class="toolbar"><input id="watch-filter" class="search-input" type="search" placeholder="Watchlist durchsuchen (Symbol / Name)…" value="${esc(watchQuery)}"></div>`
          + `<div id="watch-boxes" class="watch">${watchCheckboxesHtml()}</div></details>`
        )
        + panel('MAKRO-STREIFEN', tiles([
          macroTile(m, 'ECBDFR'),
          macroTile(m, 'DFF'),
          macroTile(m, 'DGS10'),
          macroTile(m, 'IRLTLT01DEM156N'),
          ['2s10s USA (Prozentpunkte)', (m.spread ? signed(m.spread.value) : 'n. v.') + invBadge, m.spread ? `${d(m.spread.date)} · FRED` : `${fail('DGS2 / DGS10 fehlen')}${meta(m.series.DGS2)}${meta(m.series.DGS10)}`],
          macroTile(m, 'CPIAUCSL', true),
          macroTile(m, 'CP0000EZ19M086NEST', true)
        ]));
    } else if (current === 'QUOTE') {
      const a = await api('quote/' + encodeURIComponent(s));
      const q = a.summary;
      const rows = filterPeriod(a.prices.data, period);
      const inWatch = watch.includes(s);
      const quickBtns = ['1M', '3M', '6M', 'YTD', '1J', '5J', 'MAX'].map(p => (
        `<button data-period="${p}" class="${period === p ? 'active' : ''}">${p}</button>`
      )).join('')
        + `<button type="button" data-toggle-watch="${esc(s)}" class="${inWatch ? 'active' : ''}">${inWatch ? '✓ Watchlist' : '+ Watchlist'}</button>`
        + `<button type="button" data-jump-tab="FA">FA</button>`
        + `<button type="button" data-jump-tab="NEWS">NEWS</button>`
        + `<button type="button" data-jump-tab="ALERT">ALERT</button>`
        + `<a class="trade-jump" href="/trade?symbol=${encodeURIComponent(s)}">IN PRO TRADE ÖFFNEN ↗</a>`;
      let pos52 = a.stats.high52_pos;
      if (pos52 == null && a.stats.high52 != null && a.stats.low52 != null && q.price != null && a.stats.high52 > a.stats.low52) {
        pos52 = Math.max(0, Math.min(100, ((q.price - a.stats.low52) / (a.stats.high52 - a.stats.low52)) * 100));
      }
      const rangeBar = (a.stats.low52 != null && a.stats.high52 != null && pos52 != null)
        ? `<div class="range52"><div class="range52-head"><span>52W-Tief: ${esc(n(a.stats.low52))}</span><span>Position: ${esc(pct(pos52))}</span><span>52W-Hoch: ${esc(n(a.stats.high52))}</span></div><div class="range52-track"><div class="range52-fill" style="width:${pos52.toFixed(1)}%"></div><div class="range52-marker" style="left:${pos52.toFixed(1)}%"></div></div></div>`
        : '';
      html = panel(
        'QUOTE · ' + s,
        selector(quickBtns)
        + tiles([
          ['Schlusskurs', n(q.price), `${esc(q.currency || 'Währung n. v.')} · ${d(q.date)}`],
          ['Tagesänderung', signed(q.change_pct, pct), signed(q.change)],
          ['52-Wochen-Hoch', n(a.stats.high52), 'Adjustiertes Tageshoch'],
          ['52-Wochen-Tief', n(a.stats.low52), 'Adjustiertes Tagestief']
        ])
        + rangeBar
        + (q.error ? fail(q.error) : ''),
        q
      )
        + panel('KURSVERLAUF · GD50 / GD200', rows.length ? '<div id="pricechart" class="chart"></div>' : fail(a.prices.error), a.prices)
        + panel('VOLUMEN', rows.some(r => typeof r.volume === 'number') ? '<div id="volumechart" class="chart"></div>' : fail(a.prices.error || 'Kein Volumen geliefert'), a.prices)
        + panel('PERFORMANCE VS. MSCI WORLD (1J)', a.comparison.error ? fail(a.comparison.error) : tiles([
          ['Titel', signed(a.comparison.title, pct), ''],
          ['URTH', signed(a.comparison.world, pct), 'MSCI-World-ETF'],
          ['Benchmark geschlagen?', `<span class="${a.comparison.beat ? 'pos' : 'neg'}">${a.comparison.beat ? 'JA' : 'NEIN'}</span>`, `${d(a.comparison.start)} – ${d(a.comparison.end)}`]
        ]), a.benchmark);
      draw = () => {
        chart('pricechart', [setFrom(rows, 'Kurs', 'close'), setFrom(rows, 'GD50', 'ma50'), setFrom(rows, 'GD200', 'ma200')]);
        chart('volumechart', [setFrom(rows, 'Volumen', 'volume')], { bars: true });
      };
    } else if (current === 'FA') {
      const a = await api('fundamentals/' + encodeURIComponent(s));
      const r = a.data;
      const fields = ['revenue', 'net', 'eps', 'gross_margin', 'net_margin'];
      const vals = x => fields.map(k => {
        const calc = x.calculated?.includes(k) || (k === 'gross_margin' && x.calculated?.includes('gross')) ? ' <small>(berechnet)</small>' : '';
        if (k.endsWith('margin')) return `${pct(x[k] == null ? null : x[k] * 100)}${calc}`;
        if (k === 'revenue' || k === 'net') return `${compactNum(x[k])}${calc}`;
        return `${n(x[k])}${calc}`;
      });
      const qRows = r?.quarters || [];
      const qChrono = [...qRows].sort((x, y) => String(x.date).localeCompare(String(y.date)));
      html = panel(
        'FUNDAMENTALDATEN · ' + s,
        selector() + (r?.applicable === false ? '<p>Nicht anwendbar.</p>' : (a.error ? fail(a.error) : '')
        + (qRows.length ? table(['Quartalsende', 'Umsatz', 'Nettogewinn', 'EPS verwässert', 'Bruttomarge', 'Nettomarge'], qRows.map(x => [d(x.date), ...vals(x)])) : fail(a.error || 'Keine Quartalswerte'))),
        a
      );
      if (qChrono.length) {
        html += panel('UMSATZ & NETTOGEWINN · QUARTALE', '<div id="fachart" class="chart"></div>', a);
        draw = () => {
          chart('fachart', [setFrom(qChrono, 'Umsatz', 'revenue'), setFrom(qChrono, 'Nettogewinn', 'net')], { bars: true });
        };
      }
      const inst = universe.find(t => t.symbol === s);
      if (inst?.type === 'Aktie' && inst?.region === 'US') {
        html += panel('SEC-MELDUNGEN · 10-K / 10-Q / 8-K', r?.filings?.length ? table(['Formular', 'Datum', 'Dokument'], r.filings.map(f => [esc(f.form), d(f.date), `<a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">SEC EDGAR ↗</a>`])) : fail(a.error), a);
      }
    } else if (current === 'RISK') {
      const a = await api('risk?symbols=' + encodeURIComponent(watch.join(',')));
      const keys = ['annual_return', 'volatility', 'sharpe', 'beta_spy', 'beta_world', 'max_drawdown', 'var95'];
      const mat = a.correlation;
      const validRows = a.rows.filter(r => r.metrics);
      const bestSharpe = validRows.filter(r => r.metrics.sharpe != null).sort((x, y) => y.metrics.sharpe - x.metrics.sharpe)[0];
      const lowVola = validRows.filter(r => r.metrics.volatility != null).sort((x, y) => x.metrics.volatility - y.metrics.volatility)[0];
      const worstDd = validRows.filter(r => r.metrics.max_drawdown != null).sort((x, y) => x.metrics.max_drawdown - y.metrics.max_drawdown)[0];
      const kpis = validRows.length ? tiles([
        ['Bester Sharpe Ratio', bestSharpe ? n(bestSharpe.metrics.sharpe) : 'n. v.', bestSharpe ? esc(bestSharpe.symbol) : 'Keine Daten'],
        ['Niedrigste Volatilität p.a.', lowVola ? pct(lowVola.metrics.volatility * 100) : 'n. v.', lowVola ? esc(lowVola.symbol) : 'Keine Daten'],
        ['Größter Max Drawdown', worstDd ? `<span class="neg">${pct(worstDd.metrics.max_drawdown * 100)}</span>` : 'n. v.', worstDd ? esc(worstDd.symbol) : 'Keine Daten']
      ]) : '';
      html = panel(
        'RISIKO · 252 HANDELSTAGE',
        kpis + (a.rows.length ? table(
          ['Ticker', 'Rendite p.a. (Log)', 'Vola p.a.', 'Sharpe', 'Beta SPY', 'Beta URTH', 'Max Drawdown', 'VaR 95 % (Log)', 'Quelle / Stand'],
          a.rows.map(r => [
            `<button data-quote="${esc(r.symbol)}">${esc(r.symbol)}</button>`,
            ...keys.map(k => r.metrics ? (['annual_return', 'volatility', 'max_drawdown', 'var95'].includes(k) ? pct(r.metrics[k] == null ? null : r.metrics[k] * 100) : n(r.metrics[k])) : 'n. v.'),
            esc(r.source) + ' · ' + esc(stamp(r.updated)) + (r.error ? fail(r.error) : '') + ((r.warnings || []).length ? fail(r.warnings.join(' · ')) : '')
          ])
        ) : fail('Watchlist ist leer'))
      )
        + panel('KORRELATION · GEMEINSAME HANDELSTAGE', mat.observations > 1 ? `<small>${mat.observations} gemeinsame Renditen · Yahoo Finance · Stand je Titel oben</small><div class="scroll"><table><thead><tr><th></th>${mat.symbols.map(x => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${mat.values.map((row, i) => `<tr><th>${esc(mat.symbols[i])}</th>${row.map(v => `<td style="background:${v == null ? 'transparent' : v >= 0 ? `rgba(61,214,140,${Math.abs(v) * 0.55})` : `rgba(255,92,108,${Math.abs(v) * 0.55})`}">${n(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : fail('Keine gemeinsamen Renditen verfügbar'))
        + panel('REFERENZZINSEN UND BENCHMARKS', `<p>Sharpe: DGS3MO (USD) · ECBDFR (EUR). Andere Währungen: nicht verfügbar.</p><p class="meta">${Object.entries({ ...a.benchmark_updates, ...a.rate_updates }).map(([k, v]) => `${esc(k)}: ${esc(stamp(v))}`).join(' · ')}</p>`);
    } else if (current === 'NEWS') {
      const a = await api('news/' + encodeURIComponent(s));
      const rows = (a.data || []).filter(x => lang === 'DE' ? x.lang === 'de' : x.lang === 'en' || x.lang === 'unknown');
      html = panel(
        'NEWS · ' + s,
        selector(['EN', 'DE'].map(l => `<button data-lang="${l}" class="${lang === l ? 'active' : ''}">${l}</button>`).join('') + `<input id="news-filter" class="search-input" type="search" placeholder="Schlagzeilen filtern…" value="${esc(newsQuery)}">`)
        + tiles([['Ø Sentiment (−1 bis +1)', a.average != null ? signed(a.average) : 'n. v.', a.scored ? `${a.scored} bewertete Schlagzeilen · FinBERT` : 'Sentiment nicht verfügbar · keine bewerteten Schlagzeilen']])
        + sentimentBarHtml(rows)
        + (a.error ? fail(a.error) : '')
        + `<div id="news-list">${newsListHtml(rows)}</div>`,
        a
      );
      window._lastNewsRows = rows;
    } else if (current === 'ECO') {
      const m = await api('macro?years=11');
      const r = m.series;
      const defs = [
        ['rates', 'LEITZINSEN · FED / EZB', ['DFF', 'ECBDFR']],
        ['infl', 'INFLATION · J/J', ['CPIAUCSL', 'CP0000EZ19M086NEST']],
        ['unemp', 'ARBEITSLOSIGKEIT', ['UNRATE', 'LRHUTTTTDEM156S']],
        ['bund', 'BUND 10J', ['IRLTLT01DEM156N']]
      ];
      const inverted = m.spread && m.spread.value < 0;
      const spreadTile = [
        '2s10s USA (Prozentpunkte)',
        (m.spread ? signed(m.spread.value) : 'n. v.') + (inverted ? ' <span class="badge badge-neg">INVERS</span>' : ''),
        m.spread ? `${d(m.spread.date)} · FRED` : fail('DGS2 / DGS10 fehlen')
      ];
      html = panel('MAKRO · LETZTE BEOBACHTUNGEN', tiles([...Object.keys(r).map(k => macroTile(m, k, k === 'CPIAUCSL' || k === 'CP0000EZ19M086NEST')), spreadTile]));
      html += '<div class="grid">' + defs.map(([id, title, keys]) => (
        panel(title, `<div id="${id}" class="chart"></div>` + keys.map(k => (r[k].error ? fail(r[k].error) : '') + meta(r[k])).join(''))
      )).join('') + panel(
        'US-ZINSKURVE · 3M / 2J / 10J',
        (inverted ? '<p><span class="badge badge-neg">INVERS · 2s10s &lt; 0</span></p>' : '')
        + '<div id="curve" class="chart"></div>'
        + ['DGS3MO', 'DGS2', 'DGS10'].map(k => (r[k].error ? fail(r[k].error) : `<small>${esc(r[k].name)}: ${d(r[k].data?.at(-1)?.date)}</small>`) + meta(r[k])).join('')
      ) + '</div>';
      draw = () => {
        defs.forEach(([id, title, keys]) => chart(id, keys.map(k => setFrom(restrict(id === 'infl' ? r[k].yoy : r[k].data, 120), r[k].name))));
        const points = ['DGS3MO', 'DGS2', 'DGS10'].map((k, i) => ({ date: ['1 · 3M', '2 · 2J', '3 · 10J'][i], value: r[k].data?.at(-1)?.value }));
        chart('curve', [{ label: 'Rendite (%)', points }]);
      };
    } else if (newTabs.includes(current)) {
      html = await renderExtension(current);
    }
    if (token !== version) return;
    clearCharts();
    display(html, draw);
  } catch (e) {
    if (token === version) {
      clearCharts();
      display(panel(current, fail(e.message)));
    }
  }
}

async function triggerRefresh() {
  const btn = $('refresh-btn');
  if (btn) btn.disabled = true;
  $('message').textContent = 'Aktualisierung aller Datenquellen gestartet …';
  try {
    await api('refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'all' }) });
    $('message').textContent = 'Datenabruf im Hintergrund gestartet.';
    scheduleStatus(250);
  } catch (e) {
    $('message').textContent = 'Aktualisierung fehlgeschlagen: ' + e.message;
  } finally {
    if (btn) btn.disabled = false;
  }
}

$('tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]');
  if (b) switchTab(b.dataset.tab);
});

$('main').addEventListener('click', e => {
  const th = e.target.closest('th[data-sort-table]');
  if (th && th.dataset.sortTable === 'mkt') {
    const key = th.dataset.sortKey;
    mktSort = { key, dir: mktSort.key === key && mktSort.dir === 'asc' ? 'desc' : 'asc' };
    render();
    return;
  }
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.quote) switchTab('QUOTE', b.dataset.quote);
  if (b.dataset.period) { period = b.dataset.period; render(); }
  if (b.dataset.lang) { lang = b.dataset.lang; render(); }
  if (b.dataset.jumpTab) switchTab(b.dataset.jumpTab, symbol);
  if (b.dataset.toggleWatch) {
    const sym = b.dataset.toggleWatch;
    watch = watch.includes(sym) ? watch.filter(x => x !== sym) : [...new Set([...watch, sym])];
    saveWatch();
    render();
  }
});

$('main').addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'symbol') { symbol = el.value; render(); }
  if (el.dataset.watch) {
    watch = el.checked ? [...new Set([...watch, el.dataset.watch])] : watch.filter(s => s !== el.dataset.watch);
    saveWatch();
    render();
  }
});

$('main').addEventListener('input', e => {
  const el = e.target;
  if (el.id === 'watch-filter') {
    watchQuery = el.value;
    const boxes = $('watch-boxes');
    if (boxes) boxes.innerHTML = watchCheckboxesHtml();
  } else if (el.id === 'news-filter') {
    newsQuery = el.value;
    const list = $('news-list');
    if (list && window._lastNewsRows) list.innerHTML = newsListHtml(window._lastNewsRows);
  }
});

if ($('refresh-btn')) $('refresh-btn').addEventListener('click', triggerRefresh);
if ($('help-btn')) $('help-btn').addEventListener('click', () => $('help').showModal());
$('closehelp').onclick = () => $('help').close();

window.addEventListener('keydown', e => {
  const i = tabs.map((_, idx) => 'F' + (idx + 1)).indexOf(e.key);
  if (i >= 0) { e.preventDefault(); switchTab(tabs[i]); return; }
  const activeTag = document.activeElement?.tagName;
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag);
  if (e.key === '/' && !typing && !$('help').open) {
    e.preventDefault(); $('command').focus(); $('command').select();
  }
});

$('command').addEventListener('keydown', e => {
  if (e.key === 'ArrowUp') {
    if (!cmdHistory.length) return;
    e.preventDefault();
    if (cmdHistIdx === -1) { cmdDraft = $('command').value; cmdHistIdx = cmdHistory.length - 1; }
    else if (cmdHistIdx > 0) cmdHistIdx -= 1;
    $('command').value = cmdHistory[cmdHistIdx];
  } else if (e.key === 'ArrowDown') {
    if (cmdHistIdx === -1) return;
    e.preventDefault();
    if (cmdHistIdx < cmdHistory.length - 1) { cmdHistIdx += 1; $('command').value = cmdHistory[cmdHistIdx]; }
    else { cmdHistIdx = -1; $('command').value = cmdDraft; }
  }
});

$('commandform').addEventListener('submit', async e => {
  e.preventDefault();
  const raw = $('command').value.trim();
  if (raw && cmdHistory[cmdHistory.length - 1] !== raw) cmdHistory.push(raw);
  if (cmdHistory.length > 50) cmdHistory.shift();
  cmdHistIdx = -1; cmdDraft = '';
  const args = raw.toUpperCase().split(/\s+/).filter(Boolean);
  $('message').textContent = '';
  try {
    if (!args.length) return;
    if (args[0] === 'HELP') $('help').showModal();
    else if (args[0] === 'REFRESH' && args.length === 1) await triggerRefresh();
    else if (args[0] === 'REMOVE' && args.length === 2) {
      const target = args[1];
      if (!confirm('Ticker ' + target + ' wirklich aus dem Universum entfernen?')) return;
      await api('universe/' + encodeURIComponent(target), { method: 'DELETE' });
      universe = await api('universe');
      updateDatalist();
      watch = watch.filter(x => x !== target);
      saveWatch();
      if (symbol === target) symbol = universe[0]?.symbol || '';
      $('message').textContent = target + ' aus dem Universum entfernt.';
      switchTab('MKTS');
    } else if (args[0] === 'ADD' && args.length === 2) {
      $('message').textContent = 'Prüfe Ticker ' + args[1] + ' …';
      const a = await api('add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: args[1] }) });
      if (!a.ok) throw Error(a.error);
      universe = await api('universe');
      updateDatalist();
      watch = [...new Set([...watch, a.symbol])];
      saveWatch();
      $('message').textContent = a.symbol + ' im Universum · Datenabruf angestoßen.';
      switchTab('QUOTE', a.symbol);
    } else if (args.length === 1 && tabs.includes(args[0])) switchTab(args[0]);
    else if (universe.some(t => t.symbol === args[0]) && (args.length === 1 || (args.length === 2 && ['QUOTE', 'FA', 'NEWS'].includes(args[1])))) {
      switchTab(args[1] || 'QUOTE', args[0]);
    } else {
      throw Error('Unbekannter Befehl oder Ticker. HELP, ADD oder REMOVE verwenden.');
    }
  } catch (err) {
    $('message').textContent = 'Daten nicht verfügbar / Befehl fehlgeschlagen: ' + err.message;
  } finally {
    $('command').value = '';
  }
});

function canAutoRefresh() {
  return (!newTabs.includes(tab) || (!extensionDirty && !holdingEdit))
    && !document.querySelector('details[open]')
    && !$('help').open
    && !['INPUT', 'SELECT'].includes(document.activeElement?.tagName);
}

function applyStatus(a) {
  const pill = $('marketstate');
  pill.textContent = a.market_open ? 'BÖRSENZEIT · VERZÖGERT' : 'AUSSERHALB BÖRSENZEIT';
  pill.classList.toggle('open', !!a.market_open);
  pill.classList.toggle('closed', !a.market_open);

  const names = { prices: 'Kurse', news: 'News / Sentiment', fundamentals: 'Fundamentaldaten', macro: 'Makro' };
  const progHtml = a.initial ? '<div class="progress-grid">' + Object.entries(a.progress || {}).map(([k, v]) => {
    const done = v?.data?.done ?? 0;
    const total = v?.data?.total ?? 0;
    const pctDone = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    const err = v?.error ? ` <span class="error">${esc(v.error)}</span>` : '';
    return `<div class="progress-item"><div class="progress-label"><span>${esc(names[k] || k)}</span><span>${v?.data ? `${done}/${total}` : '…'}</span></div><div class="bar"><span style="width:${pctDone}%"></span></div>${err}</div>`;
  }).join('') + '</div>' : '';
  const schedErr = a.scheduler?.error ? ` <span class="error">Scheduler: ${esc(a.scheduler.error)}</span>` : '';
  $('progress').innerHTML = progHtml + schedErr;

  const sig = JSON.stringify(Object.fromEntries(Object.entries(a.progress || {}).map(([k, v]) => [k, [v?.updated, v?.data?.done]])));
  const advanced = lastProgressSig && sig !== lastProgressSig;
  const finishedInitial = initialActive && !a.initial;
  lastProgressSig = sig;
  initialActive = !!a.initial;
  statusDelay = a.initial ? 1500 : 30000;
  if ((advanced || finishedInitial) && canAutoRefresh()) render();
}

function scheduleStatus(delay = statusDelay) {
  if (statusTimer) clearTimeout(statusTimer);
  if (document.hidden) return;
  statusTimer = setTimeout(status, delay);
}

async function status() {
  if (document.hidden) return;
  try {
    applyStatus(await api('status'));
  } catch (e) {
    $('progress').textContent = 'Daten nicht verfügbar: ' + e.message;
  } finally {
    scheduleStatus(statusDelay);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = null;
  } else {
    status();
  }
});

const chartScript = $('chartjs-script');
if (chartScript) {
  chartScript.addEventListener('load', () => {
    if (typeof Chart !== 'undefined' && lastDraw) { clearCharts(); lastDraw(); }
  });
}

function clock() {
  $('clock').textContent = stamp(new Date().toISOString()) + ' · Europe/Berlin';
}

async function init() {
  nav();
  clock();
  setInterval(clock, 1000);
  try {
    let usedBootstrap = false;
    try {
      const boot = await api('bootstrap');
      universe = boot.universe || [];
      bootCache = { markets: boot.markets, macroSummary: boot.macro_summary, ts: Date.now() };
      lastMarkets = boot.markets;
      applyStatus(boot.status);
      const banner = $('alert-banner');
      if (banner) {
        banner.hidden = !boot.alerts_unread;
        banner.textContent = boot.alerts_unread ? `${boot.alerts_unread} NEUE KURSALARME · ANZEIGEN` : '';
      }
      usedBootstrap = true;
    } catch (bootErr) {
      if (!String(bootErr.message).includes('HTTP 404')) throw bootErr;
      universe = await api('universe');
    }
    updateDatalist();
    watch = watch.filter(s => universe.some(t => t.symbol === s));
    if (!universe.some(t => t.symbol === symbol)) symbol = universe[0]?.symbol || '';
    await render();
    if (usedBootstrap) scheduleStatus(statusDelay);
    else await status();
  } catch (e) {
    display(panel('ATLAS', fail(e.message)));
  }
  setInterval(() => {
    if (!document.hidden && canAutoRefresh()) render();
  }, 30000);
}

init();
attachExtensions();
