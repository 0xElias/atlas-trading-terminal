'use strict';

const $ = id => document.getElementById(id);
const tabs = ['MKTS', 'QUOTE', 'FA', 'RISK', 'NEWS', 'ECO', 'PORT', 'SCAN', 'ALERT', 'CAL'];
const fmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const zone = 'Europe/Berlin';

const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const n = x => typeof x === 'number' && Number.isFinite(x) ? fmt.format(x) : 'N/A';
const pct = x => typeof x === 'number' && Number.isFinite(x) ? n(x) + '%' : 'N/A';
const d = x => x ? new Intl.DateTimeFormat('en-GB', {
  timeZone: zone, day: '2-digit', month: 'short', year: 'numeric'
}).format(new Date(x)) : '—';
const stamp = x => x ? new Intl.DateTimeFormat('en-GB', {
  timeZone: zone, day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
}).format(new Date(x)) : 'Not updated yet';

function compactNum(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 'N/A';
  const abs = Math.abs(x);
  if (abs >= 1e9) return `<span title="${esc(n(x))}">${esc(fmt.format(x / 1e9))}B</span>`;
  if (abs >= 1e6) return `<span title="${esc(n(x))}">${esc(fmt.format(x / 1e6))}M</span>`;
  if (abs >= 1e3) return `<span title="${esc(n(x))}">${esc(fmt.format(x / 1e3))}K</span>`;
  return esc(n(x));
}

function compactUsd(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 'N/A';
  const sign = x < 0 ? '-' : '';
  const abs = Math.abs(x);
  if (abs >= 1e12) return `${sign}$${fmt.format(abs / 1e12)}T`;
  if (abs >= 1e9) return `${sign}$${fmt.format(abs / 1e9)}B`;
  if (abs >= 1e6) return `${sign}$${fmt.format(abs / 1e6)}M`;
  if (abs >= 1e3) return `${sign}$${fmt.format(abs / 1e3)}K`;
  return `${sign}$${fmt.format(abs)}`;
}

function typeLabel(type) {
  return {
    Aktie: 'Equity',
    Krypto: 'Crypto',
    Rohstoff: 'Commodity',
    ETF: 'ETF',
    Index: 'Index'
  }[type] || type || 'Asset';
}

const signed = (x, f = n) => `<span class="${x > 0 ? 'pos' : x < 0 ? 'neg' : ''}">${x > 0 ? '+' : ''}${f(x)}</span>`;
const fail = x => `<div class="error">Data unavailable${x ? ' · ' + esc(x) : ''}</div>`;
const meta = r => `<div class="meta">Source: ${esc(r?.source || 'unavailable')} · Updated: ${esc(stamp(r?.updated))} (Berlin)</div>`;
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
let period = '1Y';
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
    $('message').textContent = 'Watchlist saved for this session only: local storage is unavailable.';
  }
}

async function api(path, opts) {
  const r = await fetch('/api/' + path, opts);
  if (!r.ok) throw Error('HTTP ' + r.status + ' · ' + await r.text());
  return r.json();
}

function resolveTerminalSymbol(rawSym) {
  const s = String(rawSym || '').trim().toUpperCase();
  if (!s) return null;
  const direct = universe.find(t => t.symbol.toUpperCase() === s);
  if (direct) return direct.symbol;
  const aliasMap = {
    BTCUSDT: 'BTC-USD',
    ETHUSDT: 'ETH-USD',
    SOLUSDT: 'SOL-USD'
  };
  const aliased = aliasMap[s];
  if (aliased) {
    const match = universe.find(t => t.symbol.toUpperCase() === aliased);
    if (match) return match.symbol;
  }
  return null;
}

function updateDatalist() {
  const dl = $('command-list');
  if (!dl) return;
  const cmds = [
    ['MKTS', 'Markets overview & watchlist'],
    ['QUOTE', 'Price chart & 52-week range'],
    ['FA', 'Fundamentals & SEC filings'],
    ['RISK', 'Risk metrics & correlation matrix'],
    ['NEWS', 'News & FinBERT sentiment'],
    ['ECO', 'Macroeconomic data & yield curve'],
    ['PORT', 'EUR portfolio holdings & valuation'],
    ['SCAN', 'Multi-asset screener'],
    ['ALERT', 'Price alerts'],
    ['CAL', 'Economic calendar'],
    ['REFRESH', 'Refresh all data feeds'],
    ['HELP', 'Show command reference']
  ];
  const items = cmds.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`);
  for (const t of universe) {
    items.push(`<option value="${esc(t.symbol)}">${esc(t.name)} (${esc(typeLabel(t.type))})</option>`);
    items.push(`<option value="${esc(t.symbol)} FA">${esc(t.name)} · Fundamentals</option>`);
    items.push(`<option value="${esc(t.symbol)} NEWS">${esc(t.name)} · News</option>`);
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
  return `<div class="toolbar"><label for="symbol">Instrument</label><select id="symbol">${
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
  const stroke = up ? '#22c55e' : '#ef4444';
  return `<svg class="spark" viewBox="0 0 84 22" role="img" aria-label="30-day trend"><polyline fill="none" stroke="${stroke}" stroke-width="1.6" points="${pts}"/></svg>`;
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
    return String(va).localeCompare(String(vb), 'en') * dir;
  });
}

function marketTable(rows) {
  if (!rows.length) return fail('No instruments selected');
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
    col('price', 'Price · Delayed'),
    '30D',
    col('change', 'Chg Abs'),
    col('change_pct', 'Chg %'),
    col('currency', 'CCY'),
    col('date', 'Date'),
    'Charts',
    'Source / Updated'
  ];
  return table(headers, sorted.map(r => [
    `<button data-quote="${esc(r.symbol)}">${esc(r.symbol)}</button>`,
    esc(r.name),
    r.error ? fail(r.error) : n(r.price),
    sparklineSvg(r.spark),
    signed(r.change),
    signed(r.change_pct, pct),
    esc(r.currency || 'N/A') + (r.currency_error && !r.currency ? `<small title="${esc(r.currency_error)}"> · Error</small>` : ''),
    d(r.date),
    `<a class="trade-jump" href="/charts?symbol=${encodeURIComponent(r.trade_symbol || r.symbol)}">Chart ${esc(r.trade_symbol || r.symbol)} ↗</a>`,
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
    z.name + (yoy ? ' (YoY)' : ''),
    v ? pct(v.value) : 'N/A',
    v ? `${d(v.date)} · ${esc(z.source)} · ${esc(stamp(z.updated))}` : fail(z.error || 'No prior-year observations') + meta(z)
  ];
}

function clearCharts() {
  charts.forEach(c => c.destroy());
  charts = [];
}

const colors = ['#f4f4f5', '#3b82f6', '#22c55e', '#f59e0b'];

function chart(id, sets, { bars = false } = {}) {
  const el = $(id);
  if (!el) return;
  const cleaned = sets.filter(s => s.points?.some(p => typeof p.value === 'number' && Number.isFinite(p.value)));
  if (!cleaned.length) {
    el.innerHTML = fail('No time series available');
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
    el.innerHTML = `<small class="muted">Loading Chart.js / SVG fallback</small><svg viewBox="0 0 800 220" role="img" aria-label="Time series"><path d="M40 15 V190 H760" fill="none" stroke="rgba(255,255,255,0.16)"/>${svg}<text x="4" y="18" fill="#a1a1aa" font-size="11">${esc(n(max))}</text><text x="4" y="190" fill="#a1a1aa" font-size="11">${esc(n(min))}</text><text x="40" y="210" fill="#a1a1aa" font-size="11">${esc(/^\d{4}-\d\d-\d\d$/.test(labels[0]) ? d(labels[0]) : labels[0])}</text><text x="685" y="210" fill="#a1a1aa" font-size="11">${esc(/^\d{4}-\d\d-\d\d$/.test(labels.at(-1)) ? d(labels.at(-1)) : labels.at(-1))}</text></svg><small>${cleaned.map((s, i) => `<span style="color:${colors[i % colors.length]}">${esc(s.label)}</span>`).join(' · ')}</small>`;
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
      plugins: {
        legend: { labels: { color: '#f4f4f5' } },
        tooltip: {
          backgroundColor: '#121216',
          borderColor: 'rgba(255, 255, 255, 0.16)',
          borderWidth: 1,
          titleColor: '#f4f4f5',
          bodyColor: '#a1a1aa',
          callbacks: { label: c => `${c.dataset.label}: ${n(c.parsed.y)}` }
        }
      },
      scales: {
        x: { ticks: { color: '#a1a1aa', maxTicksLimit: 7 }, grid: { color: 'rgba(255, 255, 255, 0.06)' } },
        y: { ticks: { color: '#a1a1aa', callback: v => n(v) }, grid: { color: 'rgba(255, 255, 255, 0.08)' } }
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
  const months = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '1J': 12, '5Y': 60, '5J': 60 }[p];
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
  if (!matching.length) return '<small class="muted">No matching instruments in universe.</small>';
  return matching.map(t => (
    `<label title="${esc(t.name)}"><input type="checkbox" data-watch="${esc(t.symbol)}" ${watch.includes(t.symbol) ? 'checked' : ''}>${esc(t.symbol)}</label>`
  )).join('');
}

function newsListHtml(rows) {
  const q = newsQuery.trim().toLowerCase();
  const filtered = rows.filter(x => !q || (x.title || '').toLowerCase().includes(q) || (x.publisher || '').toLowerCase().includes(q));
  const labels = { positive: 'POSITIVE', negative: 'NEGATIVE', neutral: 'NEUTRAL' };
  const badgeCls = { positive: 'badge-pos', negative: 'badge-neg', neutral: 'badge-neu' };
  if (!filtered.length) return fail('No headlines match this filter');
  return filtered.map(x => {
    const lbl = x.sentiment?.label;
    const badge = lbl
      ? `<span class="badge ${badgeCls[lbl] || 'badge-neu'}">${labels[lbl] || esc(lbl)} · Confidence ${pct(x.sentiment.confidence * 100)}</span>`
      : `<span class="badge badge-warn">${esc(x.sentiment?.error || 'Sentiment unavailable')}</span>`;
    return `<article class="headline"><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a><p class="muted">${esc(x.publisher || 'Publisher unavailable')} · ${stamp(x.date)} · ${esc(x.source)}${x.lang === 'unknown' ? ' · Language unverified' : ''}</p><p>${badge}</p></article>`;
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
  return `<div class="sent-bar" role="img" aria-label="Sentiment distribution"><div class="sent-seg-pos" style="width:${pPos}%"></div><div class="sent-seg-neu" style="width:${pNeu}%"></div><div class="sent-seg-neg" style="width:${pNeg}%"></div></div><div class="sent-legend"><span class="pos">Positive: ${pos} (${pPos}%)</span><span class="muted">Neutral: ${neu} (${pNeu}%)</span><span class="neg">Negative: ${neg} (${pNeg}%)</span></div>`;
}

function venueStatusPanel(exStatus) {
  if (!exStatus || !Array.isArray(exStatus.venues) || !exStatus.venues.length) {
    return panel('CONNECTED DATA SOURCES & EXCHANGES', fail('Venue telemetry unavailable'));
  }
  const badgeMap = {
    ok: ['badge-pos', 'LIVE'],
    degraded: ['badge-warn', 'DEGRADED'],
    error: ['badge-neg', 'ERROR'],
    idle: ['badge-neu', 'IDLE']
  };
  const cards = exStatus.venues.map(v => {
    const [cls, lbl] = badgeMap[v.status] || ['badge-neu', String(v.status || 'UNKNOWN').toUpperCase()];
    const lat = typeof v.latency_ms === 'number' && Number.isFinite(v.latency_ms) ? `${intFmt.format(v.latency_ms)} ms` : '—';
    const mkts = typeof v.markets_count === 'number' && Number.isFinite(v.markets_count) ? `${intFmt.format(v.markets_count)} mkts` : '—';
    const errAttr = v.error ? ` title="${esc(v.error)}"` : '';
    return `<div class="venue-card"${errAttr}><div class="venue-card-head"><strong>${esc(v.name || v.id)}</strong><span class="badge ${cls}">${esc(lbl)}</span></div><div class="venue-card-meta"><span>${esc(v.category || 'Feed')}</span><span class="atlas-num">${esc(lat)} · ${esc(mkts)}</span></div></div>`;
  }).join('');
  const summaryMeta = `<div class="meta">${intFmt.format(exStatus.active_count ?? 0)} / ${intFmt.format(exStatus.total_count ?? exStatus.venues.length)} sources active · Updated: ${esc(stamp(exStatus.updated))} (Berlin)</div>`;
  return panel('CONNECTED DATA SOURCES & EXCHANGES', `<div class="venue-grid">${cards}</div>${summaryMeta}`);
}

function cryptoMacroPanel(defi, opt) {
  const btc = opt?.btc || null;
  const eth = opt?.eth || null;
  const flowUsd = defi?.stablecoin_change_7d_usd;
  const flowPct = defi?.stablecoin_change_7d_pct;
  const stableSub = (typeof flowUsd === 'number' && typeof flowPct === 'number')
    ? `${signed(flowUsd, compactUsd)} (${signed(flowPct, pct)}) 7d · DeFiLlama`
    : (defi ? 'DeFiLlama Aggregate' : 'DeFiLlama unavailable');
  const tvlSub = defi?.top_chains?.length ? `${defi.top_chains.length} tracked chains · DeFiLlama` : 'DeFiLlama TVL';
  const btcSub = btc
    ? [
        typeof btc.put_call_oi_ratio === 'number' ? `P/C OI ${n(btc.put_call_oi_ratio)}` : null,
        typeof btc.dvol_change_24h === 'number' ? `24h ${signed(btc.dvol_change_24h)}` : null
      ].filter(Boolean).join(' · ') || 'Deribit Implied Vol'
    : 'Deribit unavailable';
  const ethSub = eth
    ? [
        typeof opt?.total_options_oi_usd === 'number' ? `Options OI ${compactUsd(opt.total_options_oi_usd)}` : null,
        typeof eth.put_call_oi_ratio === 'number' ? `P/C OI ${n(eth.put_call_oi_ratio)}` : null
      ].filter(Boolean).join(' · ') || 'Deribit Implied Vol'
    : 'Deribit unavailable';

  const summaryTiles = tiles([
    ['Global Stablecoin Supply', defi?.total_stablecoin_mcap_usd != null ? compactUsd(defi.total_stablecoin_mcap_usd) : 'N/A', stableSub],
    ['Total DeFi TVL', defi?.total_defi_tvl_usd != null ? compactUsd(defi.total_defi_tvl_usd) : 'N/A', tvlSub],
    ['Deribit BTC DVOL', btc?.dvol != null ? n(btc.dvol) : 'N/A', btcSub],
    ['Deribit ETH DVOL', eth?.dvol != null ? n(eth.dvol) : 'N/A', ethSub]
  ]);

  const stableRows = (defi?.stablecoins || []).slice(0, 8);
  const chainRows = (defi?.top_chains || []).slice(0, 8);

  const stableBlock = `<div class="eco-subblock"><h3>Top Stablecoins</h3>${
    stableRows.length
      ? table(
          ['Symbol', 'Market Cap', 'Share %', '7d Δ'],
          stableRows.map(s => [
            `<strong>${esc(s.symbol)}</strong>${s.name ? ` <small class="muted">${esc(s.name)}</small>` : ''}`,
            compactUsd(s.mcap_usd),
            pct(s.share_pct),
            typeof s.change_7d_pct === 'number' ? signed(s.change_7d_pct, pct) : 'N/A'
          ])
        )
      : fail('Stablecoin breakdown unavailable')
  }</div>`;

  const chainBlock = `<div class="eco-subblock"><h3>Top DeFi Chains TVL</h3>${
    chainRows.length
      ? table(
          ['Chain', 'TVL (USD)', 'Share %'],
          chainRows.map(c => [
            `<strong>${esc(c.name)}</strong>`,
            compactUsd(c.tvl_usd),
            pct(c.share_pct)
          ])
        )
      : fail('Chain TVL breakdown unavailable')
  }</div>`;

  const metaParts = [];
  if (defi?.updated) metaParts.push(`DeFiLlama: ${esc(stamp(defi.updated))}`);
  if (opt?.updated) metaParts.push(`Deribit: ${esc(stamp(opt.updated))}`);
  const footerMeta = metaParts.length ? `<div class="meta">${metaParts.join(' · ')} (Berlin)</div>` : '';

  return panel('CRYPTO MACRO & ON-CHAIN LIQUIDITY', `${summaryTiles}<div class="eco-crypto-grid">${stableBlock}${chainBlock}</div>${footerMeta}`);
}

async function render() {
  const token = ++version;
  const current = tab;
  const s = symbol;
  try {
    let html = '';
    let draw = null;
    if (current === 'MKTS') {
      let a, m, exStatus;
      if (bootCache && (Date.now() - bootCache.ts) < 5000) {
        a = bootCache.markets; m = bootCache.macroSummary; bootCache = null;
        exStatus = await api('exchanges/status').catch(() => null);
      } else {
        [a, m, exStatus] = await Promise.all([
          api('markets'),
          api('macro?mode=summary'),
          api('exchanges/status').catch(() => null)
        ]);
      }
      lastMarkets = a;
      const rows = a.universe.filter(r => watch.includes(r.symbol));
      const invBadge = m.spread && m.spread.value < 0 ? ' <span class="badge badge-neg">INVERTED</span>' : '';
      html = panel('MARKETS OVERVIEW · DELAYED EQUITIES / 24/7 CRYPTO & COMMODITIES', marketTable(a.markets))
        + panel(
          'WATCHLIST',
          marketTable(rows)
          + `<details><summary>Edit Watchlist</summary>`
          + `<div class="toolbar"><input id="watch-filter" class="search-input" type="search" placeholder="Filter watchlist (symbol / name)…" value="${esc(watchQuery)}"></div>`
          + `<div id="watch-boxes" class="watch">${watchCheckboxesHtml()}</div></details>`
        )
        + panel('MACRO SNAPSHOT', tiles([
          macroTile(m, 'ECBDFR'),
          macroTile(m, 'DFF'),
          macroTile(m, 'DGS10'),
          macroTile(m, 'IRLTLT01DEM156N'),
          ['US 2s10s Spread (pp)', (m.spread ? signed(m.spread.value) : 'N/A') + invBadge, m.spread ? `${d(m.spread.date)} · FRED` : `${fail('DGS2 / DGS10 missing')}${meta(m.series.DGS2)}${meta(m.series.DGS10)}`],
          macroTile(m, 'CPIAUCSL', true),
          macroTile(m, 'CP0000EZ19M086NEST', true)
        ]))
        + venueStatusPanel(exStatus);
    } else if (current === 'QUOTE') {
      const a = await api('quote/' + encodeURIComponent(s));
      const q = a.summary;
      const rows = filterPeriod(a.prices.data, period);
      const inWatch = watch.includes(s);
      const quickBtns = ['1M', '3M', '6M', 'YTD', '1Y', '5Y', 'MAX'].map(p => (
        `<button data-period="${p}" class="${period === p ? 'active' : ''}">${p}</button>`
      )).join('')
        + `<button type="button" data-toggle-watch="${esc(s)}" class="${inWatch ? 'active' : ''}">${inWatch ? '✓ Watchlist' : '+ Watchlist'}</button>`
        + `<button type="button" data-jump-tab="FA">FA</button>`
        + `<button type="button" data-jump-tab="NEWS">NEWS</button>`
        + `<button type="button" data-jump-tab="ALERT">ALERT</button>`
        + `<a class="trade-jump" href="/charts?symbol=${encodeURIComponent(s)}">Open in Charts ↗</a>`;
      let pos52 = a.stats.high52_pos;
      if (pos52 == null && a.stats.high52 != null && a.stats.low52 != null && q.price != null && a.stats.high52 > a.stats.low52) {
        pos52 = Math.max(0, Math.min(100, ((q.price - a.stats.low52) / (a.stats.high52 - a.stats.low52)) * 100));
      }
      const rangeBar = (a.stats.low52 != null && a.stats.high52 != null && pos52 != null)
        ? `<div class="range52"><div class="range52-head"><span>52W Low: ${esc(n(a.stats.low52))}</span><span>Position: ${esc(pct(pos52))}</span><span>52W High: ${esc(n(a.stats.high52))}</span></div><div class="range52-track"><div class="range52-fill" style="width:${pos52.toFixed(1)}%"></div><div class="range52-marker" style="left:${pos52.toFixed(1)}%"></div></div></div>`
        : '';
      html = panel(
        'QUOTE · ' + s,
        selector(quickBtns)
        + tiles([
          ['Last Close', n(q.price), `${esc(q.currency || 'CCY N/A')} · ${d(q.date)}`],
          ['Daily Change', signed(q.change_pct, pct), signed(q.change)],
          ['52-Week High', n(a.stats.high52), 'Adjusted daily high'],
          ['52-Week Low', n(a.stats.low52), 'Adjusted daily low']
        ])
        + rangeBar
        + (q.error ? fail(q.error) : ''),
        q
      )
        + panel('PRICE HISTORY · MA50 / MA200', rows.length ? '<div id="pricechart" class="chart"></div>' : fail(a.prices.error), a.prices)
        + panel('VOLUME', rows.some(r => typeof r.volume === 'number') ? '<div id="volumechart" class="chart"></div>' : fail(a.prices.error || 'No volume data available'), a.prices)
        + panel('PERFORMANCE VS. MSCI WORLD (1Y)', a.comparison.error ? fail(a.comparison.error) : tiles([
          ['Instrument', signed(a.comparison.title, pct), ''],
          ['URTH', signed(a.comparison.world, pct), 'MSCI World ETF'],
          ['Beat Benchmark?', `<span class="${a.comparison.beat ? 'pos' : 'neg'}">${a.comparison.beat ? 'YES' : 'NO'}</span>`, `${d(a.comparison.start)} – ${d(a.comparison.end)}`]
        ]), a.benchmark);
      draw = () => {
        chart('pricechart', [setFrom(rows, 'Close', 'close'), setFrom(rows, 'MA50', 'ma50'), setFrom(rows, 'MA200', 'ma200')]);
        chart('volumechart', [setFrom(rows, 'Volume', 'volume')], { bars: true });
      };
    } else if (current === 'FA') {
      const a = await api('fundamentals/' + encodeURIComponent(s));
      const r = a.data;
      const fields = ['revenue', 'net', 'eps', 'gross_margin', 'net_margin'];
      const vals = x => fields.map(k => {
        const calc = x.calculated?.includes(k) || (k === 'gross_margin' && x.calculated?.includes('gross')) ? ' <small>(derived)</small>' : '';
        if (k.endsWith('margin')) return `${pct(x[k] == null ? null : x[k] * 100)}${calc}`;
        if (k === 'revenue' || k === 'net') return `${compactNum(x[k])}${calc}`;
        return `${n(x[k])}${calc}`;
      });
      const qRows = r?.quarters || [];
      const qChrono = [...qRows].sort((x, y) => String(x.date).localeCompare(String(y.date)));
      html = panel(
        'FUNDAMENTALS · ' + s,
        selector() + (r?.applicable === false ? '<p class="muted">Not applicable for this asset class.</p>' : (a.error ? fail(a.error) : '')
        + (qRows.length ? table(['Quarter End', 'Revenue', 'Net Income', 'Diluted EPS', 'Gross Margin', 'Net Margin'], qRows.map(x => [d(x.date), ...vals(x)])) : fail(a.error || 'No quarterly financials available'))),
        a
      );
      if (qChrono.length) {
        html += panel('QUARTERLY REVENUE & NET INCOME', '<div id="fachart" class="chart"></div>', a);
        draw = () => {
          chart('fachart', [setFrom(qChrono, 'Revenue', 'revenue'), setFrom(qChrono, 'Net Income', 'net')], { bars: true });
        };
      }
      const inst = universe.find(t => t.symbol === s);
      if (inst?.type === 'Aktie' && inst?.region === 'US') {
        html += panel('SEC FILINGS · 10-K / 10-Q / 8-K', r?.filings?.length ? table(['Form', 'Filed Date', 'Document'], r.filings.map(f => [esc(f.form), d(f.date), `<a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">SEC EDGAR ↗</a>`])) : fail(a.error), a);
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
        ['Highest Sharpe Ratio', bestSharpe ? n(bestSharpe.metrics.sharpe) : 'N/A', bestSharpe ? esc(bestSharpe.symbol) : 'No data'],
        ['Lowest Volatility p.a.', lowVola ? pct(lowVola.metrics.volatility * 100) : 'N/A', lowVola ? esc(lowVola.symbol) : 'No data'],
        ['Largest Max Drawdown', worstDd ? `<span class="neg">${pct(worstDd.metrics.max_drawdown * 100)}</span>` : 'N/A', worstDd ? esc(worstDd.symbol) : 'No data']
      ]) : '';
      html = panel(
        'RISK ANALYTICS · 252 TRADING DAYS',
        kpis + (a.rows.length ? table(
          ['Ticker', 'Return p.a. (Log)', 'Vol p.a.', 'Sharpe', 'Beta SPY', 'Beta URTH', 'Max Drawdown', 'VaR 95% (Log)', 'Source / Updated'],
          a.rows.map(r => [
            `<button data-quote="${esc(r.symbol)}">${esc(r.symbol)}</button>`,
            ...keys.map(k => r.metrics ? (['annual_return', 'volatility', 'max_drawdown', 'var95'].includes(k) ? pct(r.metrics[k] == null ? null : r.metrics[k] * 100) : n(r.metrics[k])) : 'N/A'),
            esc(r.source) + ' · ' + esc(stamp(r.updated)) + (r.error ? fail(r.error) : '') + ((r.warnings || []).length ? fail(r.warnings.join(' · ')) : '')
          ])
        ) : fail('Watchlist is empty'))
      )
        + panel('CORRELATION MATRIX · COMMON TRADING DAYS', mat.observations > 1 ? `<p class="muted">${mat.observations} overlapping return observations · Yahoo Finance · Per-asset timestamps above</p><div class="scroll"><table><thead><tr><th></th>${mat.symbols.map(x => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${mat.values.map((row, i) => `<tr><th>${esc(mat.symbols[i])}</th>${row.map(v => `<td style="background:${v == null ? 'transparent' : v >= 0 ? `rgba(34,197,94,${Math.abs(v) * 0.45})` : `rgba(239,68,68,${Math.abs(v) * 0.45})`}">${n(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : fail('No overlapping return observations available'))
        + panel('RISK-FREE RATES & BENCHMARKS', `<p class="muted">Sharpe reference rates: DGS3MO (USD) · ECBDFR (EUR). Other currencies: N/A.</p><p class="meta">${Object.entries({ ...a.benchmark_updates, ...a.rate_updates }).map(([k, v]) => `${esc(k)}: ${esc(stamp(v))}`).join(' · ')}</p>`);
    } else if (current === 'NEWS') {
      const a = await api('news/' + encodeURIComponent(s));
      const rows = (a.data || []).filter(x => lang === 'DE' ? x.lang === 'de' : x.lang === 'en' || x.lang === 'unknown');
      html = panel(
        'NEWS & SENTIMENT · ' + s,
        selector(['EN', 'DE'].map(l => `<button data-lang="${l}" class="${lang === l ? 'active' : ''}">${l}</button>`).join('') + `<input id="news-filter" class="search-input" type="search" placeholder="Filter headlines…" value="${esc(newsQuery)}">`)
        + tiles([['Avg Sentiment (−1 to +1)', a.average != null ? signed(a.average) : 'N/A', a.scored ? `${a.scored} scored headlines · FinBERT` : 'Sentiment unavailable · no scored headlines']])
        + sentimentBarHtml(rows)
        + (a.error ? fail(a.error) : '')
        + `<div id="news-list">${newsListHtml(rows)}</div>`,
        a
      );
      window._lastNewsRows = rows;
    } else if (current === 'ECO') {
      const [m, defi, opt] = await Promise.all([
        api('macro?years=11'),
        api('exchanges/defi').catch(() => null),
        api('exchanges/options').catch(() => null)
      ]);
      const r = m.series;
      const defs = [
        ['rates', 'POLICY RATES · FED / ECB', ['DFF', 'ECBDFR']],
        ['infl', 'INFLATION · YOY', ['CPIAUCSL', 'CP0000EZ19M086NEST']],
        ['unemp', 'UNEMPLOYMENT RATE', ['UNRATE', 'LRHUTTTTDEM156S']],
        ['bund', 'GERMAN BUND 10Y', ['IRLTLT01DEM156N']]
      ];
      const inverted = m.spread && m.spread.value < 0;
      const spreadTile = [
        'US 2s10s Spread (pp)',
        (m.spread ? signed(m.spread.value) : 'N/A') + (inverted ? ' <span class="badge badge-neg">INVERTED</span>' : ''),
        m.spread ? `${d(m.spread.date)} · FRED` : fail('DGS2 / DGS10 missing')
      ];
      html = panel('MACRO · LATEST OBSERVATIONS', tiles([...Object.keys(r).map(k => macroTile(m, k, k === 'CPIAUCSL' || k === 'CP0000EZ19M086NEST')), spreadTile]));
      html += '<div class="grid">' + defs.map(([id, title, keys]) => (
        panel(title, `<div id="${id}" class="chart"></div>` + keys.map(k => (r[k].error ? fail(r[k].error) : '') + meta(r[k])).join(''))
      )).join('') + panel(
        'US TREASURY YIELD CURVE · 3M / 2Y / 10Y',
        (inverted ? '<p><span class="badge badge-neg">INVERTED · 2s10s &lt; 0</span></p>' : '')
        + '<div id="curve" class="chart"></div>'
        + ['DGS3MO', 'DGS2', 'DGS10'].map(k => (r[k].error ? fail(r[k].error) : `<small class="muted">${esc(r[k].name)}: ${d(r[k].data?.at(-1)?.date)}</small>`) + meta(r[k])).join('')
      ) + '</div>'
        + cryptoMacroPanel(defi, opt);
      draw = () => {
        defs.forEach(([id, title, keys]) => chart(id, keys.map(k => setFrom(restrict(id === 'infl' ? r[k].yoy : r[k].data, 120), r[k].name))));
        const points = ['DGS3MO', 'DGS2', 'DGS10'].map((k, i) => ({ date: ['1 · 3M', '2 · 2Y', '3 · 10Y'][i], value: r[k].data?.at(-1)?.value }));
        chart('curve', [{ label: 'Yield (%)', points }]);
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
  $('message').textContent = 'Refreshing all data sources…';
  try {
    await api('refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'all' }) });
    $('message').textContent = 'Background data sync started.';
    window.AtlasShell?.toast?.('Background data sync started', 'info');
    scheduleStatus(250);
  } catch (e) {
    $('message').textContent = 'Refresh failed: ' + e.message;
    window.AtlasShell?.toast?.('Refresh failed: ' + e.message, 'neg');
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
  const modalOpen = Boolean(document.querySelector('.atlas-modal-backdrop:not([hidden])'));
  if (e.key === '/' && !typing && !$('help').open && !modalOpen) {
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
      if (!confirm(`Remove ticker ${target} from the Terminal universe?`)) return;
      await api('universe/' + encodeURIComponent(target), { method: 'DELETE' });
      universe = await api('universe');
      updateDatalist();
      watch = watch.filter(x => x !== target);
      saveWatch();
      if (symbol === target) symbol = universe[0]?.symbol || '';
      $('message').textContent = `${target} removed from universe.`;
      switchTab('MKTS');
    } else if (args[0] === 'ADD' && args.length === 2) {
      $('message').textContent = `Validating ticker ${args[1]}…`;
      const a = await api('add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: args[1] }) });
      if (!a.ok) throw Error(a.error);
      universe = await api('universe');
      updateDatalist();
      watch = [...new Set([...watch, a.symbol])];
      saveWatch();
      $('message').textContent = `${a.symbol} added to universe · fetching data.`;
      switchTab('QUOTE', a.symbol);
    } else if (args.length === 1 && tabs.includes(args[0])) switchTab(args[0]);
    else if (universe.some(t => t.symbol === args[0]) && (args.length === 1 || (args.length === 2 && ['QUOTE', 'FA', 'NEWS'].includes(args[1])))) {
      switchTab(args[1] || 'QUOTE', args[0]);
    } else {
      throw Error('Unknown command or ticker. Try HELP, ADD <TICKER>, or REMOVE <TICKER>.');
    }
  } catch (err) {
    $('message').textContent = 'Command failed: ' + err.message;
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
  window.AtlasShell?.setMarketStatus?.(Boolean(a.market_open));

  const names = { prices: 'Prices', news: 'News / Sentiment', fundamentals: 'Fundamentals', macro: 'Macro' };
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
    $('progress').textContent = 'Status unavailable: ' + e.message;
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

async function init() {
  window.AtlasShell?.init?.({
    activePage: 'terminal',
    onSearchSelect: item => {
      if (!item) return false;
      const targetSym = resolveTerminalSymbol(item.symbol);
      if (targetSym) {
        switchTab('QUOTE', targetSym);
        return true;
      }
      return false;
    }
  });

  nav();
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
        banner.textContent = boot.alerts_unread ? `${boot.alerts_unread} NEW PRICE ALERT${boot.alerts_unread === 1 ? '' : 'S'} · VIEW ALERTS` : '';
      }
      usedBootstrap = true;
    } catch (bootErr) {
      if (!String(bootErr.message).includes('HTTP 404')) throw bootErr;
      universe = await api('universe');
    }
    updateDatalist();
    watch = watch.filter(s => universe.some(t => t.symbol === s));
    if (!universe.some(t => t.symbol === symbol)) symbol = universe[0]?.symbol || '';

    const params = new URLSearchParams(window.location.search);
    const qTab = (params.get('tab') || '').trim().toUpperCase();
    const qSym = (params.get('symbol') || '').trim();
    if (qTab && tabs.includes(qTab)) {
      tab = qTab;
    }
    if (qSym) {
      const matched = resolveTerminalSymbol(qSym);
      if (matched) {
        symbol = matched;
        if (!qTab || !tabs.includes(qTab)) tab = 'QUOTE';
      } else {
        $('message').textContent = `Ticker "${qSym.toUpperCase()}" is not in the Terminal universe — run ADD ${qSym.toUpperCase()} or open Charts.`;
      }
    }
    nav();

    await render();
    if (usedBootstrap) scheduleStatus(statusDelay);
    else await status();
  } catch (e) {
    display(panel('ATLAS TERMINAL', fail(e.message)));
  }
  setInterval(() => {
    if (!document.hidden && canAutoRefresh()) render();
  }, 30000);
}

init();
attachExtensions();
