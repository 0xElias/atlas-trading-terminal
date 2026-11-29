'use strict';

let screenState = { region: 'ALL', type: 'ALL', scope: 'ALL', metric: 'year', min: '', max: '', order: 'desc' };
let scanSort = null;
let calendarDays = 30;
let holdingEdit = null;
let extensionDirty = false;
let calQuery = '';

const newTabs = ['PORT', 'SCAN', 'ALERT', 'CAL'];
const opt = (items, selected) => items.map(([v, l]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(l)}</option>`).join('');
const instrumentOptions = (selected, holdings = false) => opt(universe.filter(t => !holdings || ['Aktie', 'ETF', 'Krypto', 'Rohstoff'].includes(t.type)).map(t => [t.symbol, t.symbol + ' · ' + t.name]), selected);
const money = x => x == null ? 'N/A' : '€' + n(x);
const moneyUsd = x => {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 'N/A';
  const abs = Math.abs(x);
  if (abs > 0 && abs < 0.01) return '$' + x.toFixed(6);
  if (abs > 0 && abs < 1) return '$' + x.toFixed(4);
  return '$' + n(x);
};
const numberText = x => x == null ? '' : String(x);

function parseInput(v) {
  const raw = String(v).trim();
  if (!/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(raw)) throw Error('Enter a valid number without thousand separators.');
  const x = Number(raw.replace(',', '.'));
  if (!Number.isFinite(x)) throw Error('Invalid number');
  return x;
}

function quoteMeta(q) {
  return esc(q.source) + ' · ' + esc(stamp(q.updated)) + ' · ' + d(q.date) + (q.error ? fail(q.error) : '');
}

const req = (path, method, body) => api(path, {
  method,
  headers: { 'Content-Type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) })
});

function field(label, html) { return `<label class="xfield"><span>${esc(label)}</span>${html}</label>`; }
function selectField(label, name, options) { return field(label, `<select name="${name}">${options}</select>`); }
function inputField(label, name, value = '', required = true) { return field(label, `<input name="${name}" inputmode="decimal" value="${esc(value)}" ${required ? 'required' : ''} autocomplete="off">`); }

const extensionRefresh = '<div class="toolbar"><button data-x="refresh">Refresh View</button><small class="muted">Displays the latest persisted SQLite data.</small></div>';

function guessCurrency(sym) {
  const fromMarkets = lastMarkets?.universe?.find(r => r.symbol === sym)?.currency;
  if (fromMarkets === 'EUR' || fromMarkets === 'USD') return fromMarkets;
  const inst = universe.find(t => t.symbol === sym);
  if (inst?.region === 'DE' || String(sym).endsWith('.DE')) return 'EUR';
  return 'USD';
}

function berlinIsoDate(offsetDays = 0) {
  const nowDt = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(nowDt);
}

function calendarRowsHtml(events) {
  const q = calQuery.trim().toLowerCase();
  const filtered = events.filter(r => !q || (r.title || '').toLowerCase().includes(q) || (r.source || '').toLowerCase().includes(q));
  if (!filtered.length) return '<p class="muted">No matching events in the selected window.</p>';
  const todayIso = berlinIsoDate(0);
  const weekIso = berlinIsoDate(7);
  return table(['Date', 'Berlin Time', 'Release', 'Source'], filtered.map(r => {
    const isToday = r.date === todayIso;
    const isWeek = !isToday && r.date > todayIso && r.date <= weekIso;
    const badge = isToday ? ' <span class="badge badge-warn">TODAY</span>' : (isWeek ? ' <span class="badge badge-info">THIS WEEK</span>' : '');
    const rowCls = isToday ? 'cal-today' : (isWeek ? 'cal-week' : '');
    const timeStr = r.time ? new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(r.time)) : 'Time TBD';
    return [`<span data-row-cls="${rowCls}">${d(r.date)}</span>${badge}`, timeStr, esc(r.title), `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.source)} ↗</a>`];
  }));
}

function applyRowClasses() {
  document.querySelectorAll('#main tr').forEach(tr => {
    const marker = tr.querySelector('[data-row-cls]');
    if (marker && marker.dataset.rowCls) tr.classList.add(marker.dataset.rowCls);
  });
}

function perfCell(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return signed(val, pct);
  const cls = val > 0 ? 'cell-pos' : val < 0 ? 'cell-neg' : '';
  return `<span class="badge ${val > 0 ? 'badge-pos' : val < 0 ? 'badge-neg' : 'badge-neu'} ${cls}">${val > 0 ? '+' : ''}${pct(val)}</span>`;
}

function programLabel(prog) {
  if (prog === 'native') return '<span class="badge badge-info">Native SOL</span>';
  if (prog === 'token-2022') return '<span class="badge badge-warn">Token-2022</span>';
  return '<span class="badge badge-neu">SPL</span>';
}

function renderSolanaWalletBody() {
  const w = window.AtlasWallet?.getState?.() || { connected: false, mode: 'disconnected', balances: [] };
  if (!w.connected || !w.address) {
    return `
      <div class="port-wallet-empty">
        <p>Connect Phantom, Solflare, Backpack, or Jupiter via Wallet Standard, or track any Base58 Solana public address in Watch-Only mode to inspect live SOL, SPL, and Token-2022 holdings.</p>
        <div class="port-wallet-actions">
          <button type="button" class="atlas-btn atlas-btn-primary" data-x="connect-wallet">Connect Solana Wallet</button>
          <a class="trade-jump" href="/trade">Open Trade Desk ↗</a>
        </div>
      </div>
    `;
  }

  const isWatch = w.mode === 'watch';
  const shortAddr = window.AtlasWallet?.shortAddress?.(w.address) || w.address;
  const modeBadge = isWatch
    ? '<span class="badge badge-info">Watch-Only</span>'
    : `<span class="badge badge-pos">${esc(w.walletName || 'Connected')}</span>`;
  const totalStr = w.loadingBalances
    ? 'Loading…'
    : (typeof w.totalUsd === 'number' ? moneyUsd(w.totalUsd) : 'N/A');
  const balances = Array.isArray(w.balances) ? w.balances : [];
  const rowsHtml = balances.length
    ? table(
      ['Token', 'Program', 'Balance', 'Price (USD)', 'Value (USD)', '24h', 'Action'],
      balances.map(b => {
        const sym = b.symbol || (b.mint ? b.mint.slice(0, 6) : 'TOKEN');
        const tradeHref = sym === 'USDC' ? '/trade' : `/trade?symbol=${encodeURIComponent(sym)}`;
        const tradeText = sym === 'USDC' ? 'Trade Desk ↗' : `Trade ${esc(sym)} ↗`;
        return [
          `<strong>${esc(sym)}</strong>${b.name ? ` <small class="muted">${esc(b.name)}</small>` : ''}`,
          programLabel(b.program),
          esc(new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(Number(b.ui_amount || 0))),
          moneyUsd(b.usd_price),
          moneyUsd(b.usd_value),
          typeof b.change_24h === 'number' ? signed(b.change_24h, pct) : '<span class="muted">—</span>',
          `<a class="trade-jump" href="${tradeHref}">${tradeText}</a>`
        ];
      })
    )
    : `<p class="muted">${w.loadingBalances ? 'Fetching on-chain SOL, SPL & Token-2022 balances…' : 'No non-zero SPL or Token-2022 balances detected.'}</p>`;

  return `
    <div class="port-wallet-head-meta">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span class="atlas-num" title="${esc(w.address)}" style="font-weight:600;">${esc(shortAddr)}</span>
        ${modeBadge}
        <small class="muted">${w.balanceSource ? `Source: ${esc(w.balanceSource)}` : 'Solana Mainnet'}</small>
      </div>
      <div class="port-wallet-actions">
        <button type="button" data-x="wallet-refresh"${w.loadingBalances ? ' disabled' : ''}>${w.loadingBalances ? 'Syncing…' : 'Refresh Balances'}</button>
        <button type="button" data-x="connect-wallet">Switch / Manage</button>
        <a class="trade-jump" href="/trade">Trade Desk ↗</a>
      </div>
    </div>
    ${tiles([
      ['Solana Equity (USD)', totalStr, isWatch ? 'Watch-Only address' : 'Live Jupiter Price v3'],
      ['Detected Assets', String(balances.length), 'SOL / SPL / Token-2022'],
      ['Execution Mode', isWatch ? 'Read-Only' : 'Signing Ready', isWatch ? 'Connect extension to sign' : 'Local browser signing']
    ])}
    ${w.error ? fail(w.error) : ''}
    <div style="margin-top:12px;">${rowsHtml}</div>
  `;
}

function updateSolanaWalletPanel() {
  const host = $('port-solana-wallet-body');
  if (host) host.innerHTML = renderSolanaWalletBody();
}

async function renderExtension(current) {
  if (current === 'PORT') {
    const a = await api('portfolio');
    const edit = a.holdings.find(h => h.id === holdingEdit);
    const selected = edit?.symbol || symbol;
    const form = `<form id="holding-form" class="xform">${selectField('Instrument', 'symbol', instrumentOptions(selected, true))}${inputField('Quantity', 'quantity', numberText(edit?.quantity))}${inputField('Total Cost Basis (EUR)', 'cost_eur', numberText(edit?.cost_eur))}<button type="submit">${edit ? 'Save Changes' : 'Add Position'}</button>${edit ? '<button type="button" data-x="cancel-edit">Cancel</button>' : ''}</form>`;
    let allocPanel = '';
    if (a.complete && a.holdings.length && a.value_eur > 0) {
      const byWeight = [...a.holdings].sort((x, y) => (y.weight_pct || 0) - (x.weight_pct || 0));
      allocPanel = panel('EUR PORTFOLIO ALLOCATION', '<div class="alloc-list">' + byWeight.map(h => {
        const w = Math.max(0, Math.min(100, h.weight_pct || 0));
        return `<div class="alloc-row"><div class="alloc-head"><span><strong>${esc(h.symbol)}</strong> · ${money(h.value_eur)}</span><span>${pct(h.weight_pct)}</span></div><div class="bar"><span style="width:${w.toFixed(1)}%"></span></div></div>`;
      }).join('') + '</div>');
    }

    const solanaPanel = `<section class="panel" id="port-solana-wallet-panel"><h2>CONNECTED SOLANA WALLET · ON-CHAIN BALANCES</h2><div id="port-solana-wallet-body">${renderSolanaWalletBody()}</div></section>`;

    return extensionRefresh
      + `<div class="port-grid">`
      + panel('EUR PORTFOLIO TRACKER', a.holdings.length ? tiles([
        ['Total Cost Basis', money(a.cost_eur), 'Manual entries'],
        ['Market Value · Delayed', money(a.value_eur), a.complete ? 'All holdings valued' : 'At least one quote missing'],
        ['Unrealized P&L', signed(a.gain_eur, money), signed(a.gain_pct, pct)]
      ]) : '<p class="muted">No EUR positions recorded yet. Add your holdings below.</p>')
      + solanaPanel
      + `</div>`
      + allocPanel
      + panel(edit ? 'EDIT EUR POSITION' : 'ADD EUR POSITION', form + '<p class="muted">Supports Equities, ETFs, Crypto, and Commodities.</p>')
      + panel('HOLDINGS · DELAYED QUOTES', a.holdings.length ? table(
        ['Ticker', 'Qty', 'Cost (EUR)', 'Avg Cost', 'Price / CCY', 'Value (EUR)', 'P&L (EUR)', 'P&L %', 'Weight', 'Source / Updated', 'Action'],
        a.holdings.map(h => [
          `<button data-quote="${esc(h.symbol)}">${esc(h.symbol)}</button>`,
          esc(new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 }).format(h.quantity)),
          money(h.cost_eur),
          h.quantity > 0 ? money(h.cost_eur / h.quantity) : 'N/A',
          n(h.price) + ' ' + esc(h.currency || 'N/A'),
          money(h.value_eur),
          signed(h.gain_eur, money),
          signed(h.gain_pct, pct),
          pct(h.weight_pct),
          quoteMeta(h) + (h.valuation_error && !h.error ? fail(h.valuation_error) : ''),
          `<button data-x="edit-holding" data-id="${h.id}">Edit</button> <button data-x="delete-holding" data-id="${h.id}">Delete</button>`
        ])
      ) : '<p class="muted">No holdings recorded.</p>')
      + panel('FX CONVERSION · EUR/USD', a.fx.price ? `<p>1 EUR = ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 }).format(a.fx.price)} USD · ${d(a.fx.date)}</p>` : fail(a.fx.error || 'Exchange rate unavailable'), a.fx);
  }

  if (current === 'SCAN') {
    const a = await api('screener');
    const metrics = [
      ['day', 'Daily Change (%)'],
      ['month', '21 Trading Days (%)'],
      ['year', '252 Trading Days (%)'],
      ['volatility', 'Volatility p.a. (%)'],
      ['ma200_pct', 'Dist. to MA200 (%)'],
      ['net_margin', 'Net Margin (%)'],
      ['gross_margin', 'Gross Margin (%)']
    ];
    const f = `<form id="screen-form" class="xform">${selectField('Region', 'region', opt([['ALL', 'All'], ['US', 'United States'], ['DE', 'Germany'], ['CRYPTO', 'Crypto 24/7']], screenState.region))}${selectField('Asset Type', 'type', opt([['ALL', 'All'], ['Aktie', 'Equities'], ['ETF', 'ETFs'], ['Krypto', 'Crypto'], ['Rohstoff', 'Commodities'], ['Index', 'Indices']], screenState.type))}${selectField('Universe', 'scope', opt([['ALL', 'All Tickers'], ['WATCH', 'Watchlist']], screenState.scope))}${selectField('Metric', 'metric', opt(metrics, screenState.metric))}${inputField('Min', 'min', screenState.min, false)}${inputField('Max', 'max', screenState.max, false)}${selectField('Order', 'order', opt([['desc', 'Descending'], ['asc', 'Ascending']], screenState.order))}<button type="submit">Apply Filters</button><button type="button" data-x="reset-screen">Reset</button></form>`;
    const toBound = v => v === '' ? null : Number(v.replace(',', '.'));
    const lo = toBound(screenState.min);
    const hi = toBound(screenState.max);
    const k = screenState.metric;
    const base = a.rows.filter(r => (screenState.region === 'ALL' || r.region === screenState.region) && (screenState.type === 'ALL' || r.type === screenState.type) && (screenState.scope === 'ALL' || watch.includes(r.symbol)));
    const sortKey = scanSort ? scanSort.key : k;
    const sortDir = scanSort ? scanSort.dir : screenState.order;
    const filtered = base.filter(r => (lo === null || (r[k] != null && r[k] >= lo)) && (hi === null || (r[k] != null && r[k] <= hi))).sort((x, y) => {
      const vx = x[sortKey], vy = y[sortKey];
      if (vx == null && vy == null) return 0;
      if (vx == null) return 1;
      if (vy == null) return -1;
      if (typeof vx === 'number' && typeof vy === 'number') return (vx - vy) * (sortDir === 'asc' ? 1 : -1);
      return String(vx).localeCompare(String(vy), 'en') * (sortDir === 'asc' ? 1 : -1);
    });
    const scol = (key, label) => ({ table: 'scan', key, label, sorted: sortKey === key, dir: sortDir });
    return extensionRefresh
      + panel('MULTI-ASSET SCREENER', f + `<p class="muted">${filtered.length} of ${base.length} instruments · ${base.filter(r => r[k] == null).length} missing selected metric.</p>`)
      + panel('RESULTS · DELAYED', filtered.length ? table(
        [scol('symbol', 'Ticker'), scol('name', 'Name'), scol('price', 'Price'), 'CCY', scol('day', '1D'), scol('month', '21D'), scol('year', '252D'), scol('volatility', 'Vol p.a.'), scol('ma200_pct', 'vs MA200'), scol('net_margin', 'Net M.'), scol('gross_margin', 'Gross M.'), 'Price Source / Updated', 'FA Source / Updated'],
        filtered.map(r => [
          `<button data-quote="${esc(r.symbol)}">${esc(r.symbol)}</button>`,
          esc(r.name), n(r.price), esc(r.currency || 'N/A'),
          ...['day', 'month', 'year', 'volatility', 'ma200_pct', 'net_margin', 'gross_margin'].map(m => perfCell(r[m])),
          quoteMeta(r),
          esc(r.fund_source || 'N/A') + ' · ' + esc(stamp(r.fund_updated)) + ' · ' + d(r.fund_date) + (r.fund_error && r.type === 'Aktie' ? fail(r.fund_error) : '')
        ])
      ) : '<p class="muted">No instruments match these filters.</p>');
  }

  if (current === 'ALERT') {
    const a = await api('alerts');
    const defaultCur = guessCurrency(symbol);
    const f = `<form id="alert-form" class="xform">${selectField('Ticker', 'symbol', instrumentOptions(symbol))}${selectField('Condition', 'direction', opt([['above', 'Price ≥ Target'], ['below', 'Price ≤ Target']], 'above'))}${inputField('Target Price', 'target')}${selectField('Currency', 'currency', opt([['USD', 'USD'], ['EUR', 'EUR']], defaultCur))}<button type="submit">Create Alert</button></form>`;
    return extensionRefresh
      + panel('CREATE PRICE ALERT', f)
      + panel(`PRICE ALERTS · ${a.unread} UNREAD`, a.alerts.length ? table(
        ['Ticker', 'Condition', 'Target', 'Last Price', 'Distance', 'Status', 'Triggered', 'Source / Updated', 'Action'],
        a.alerts.map(r => {
          const p = r.quote?.price;
          const sameCur = !r.quote?.currency || r.quote.currency === r.currency;
          const dist = (typeof p === 'number' && p > 0 && typeof r.target === 'number' && sameCur) ? ((r.target / p) - 1) * 100 : null;
          return [
            esc(r.symbol), r.direction === 'above' ? '≥' : '≤', n(r.target) + ' ' + esc(r.currency), n(p) + ' ' + esc(r.quote.currency || ''),
            dist == null ? 'N/A' : signed(dist, pct),
            r.triggered ? `<span class="${r.acknowledged ? 'muted' : 'pos'}">${r.acknowledged ? 'Acknowledged' : 'TRIGGERED'}</span>` : 'Active',
            r.triggered ? `${stamp(r.triggered)} · ${n(r.trigger_price)} · Quote ${d(r.trigger_date)}` : '—',
            quoteMeta(r.quote) + (r.error && !r.quote.error ? fail(r.error) : ''),
            `${r.triggered && !r.acknowledged ? `<button data-x="ack-alert" data-id="${r.id}">Acknowledge</button> ` : ''}<button data-x="delete-alert" data-id="${r.id}">Delete</button>`
          ];
        })
      ) : '<p class="muted">No price alerts configured.</p>');
  }

  if (current === 'CAL') {
    const a = await api('calendar?days=' + calendarDays);
    window._lastCalEvents = a.events || [];
    const links = Object.entries(a.links).map(([name, url]) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(name)} ↗</a>`).join(' · ');
    setTimeout(applyRowClasses, 0);
    return extensionRefresh
      + panel('ECONOMIC CALENDAR · EUROPE/BERLIN', `<div class="toolbar">${[7, 14, 30, 90].map(v => `<button data-x="calendar-days" data-id="${v}" class="${v === calendarDays ? 'active' : ''}">${v} Days</button>`).join('')}<input id="cal-filter" class="search-input" type="search" placeholder="Filter events…" value="${esc(calQuery)}"></div><p class="muted">${d(a.start)} – ${d(a.end)} · ${a.events.length} scheduled releases</p>` + Object.values(a.sources).map(r => (r.error ? fail(r.error) : '') + meta(r)).join(''))
      + panel('SCHEDULED RELEASES · US MACRO', `<div id="cal-list">${a.events.length ? calendarRowsHtml(a.events) : '<p class="muted">No releases in the selected window.</p>'}</div>`)
      + panel('OFFICIAL CALENDAR REFERENCES', `<p>${links}</p>`);
  }

  throw Error('Unknown view');
}

function attachExtensions() {
  if (window.AtlasWallet?.subscribe) {
    window.AtlasWallet.subscribe(updateSolanaWalletPanel);
  } else {
    window.addEventListener('atlas:wallet-changed', updateSolanaWalletPanel);
    window.addEventListener('atlas:balances-updated', updateSolanaWalletPanel);
  }

  for (const event of ['input', 'change']) {
    $('main').addEventListener(event, e => { if (e.target.closest('.xform')) extensionDirty = true; });
  }
  $('main').addEventListener('change', e => {
    const f = e.target.closest('#alert-form');
    if (f && e.target.name === 'symbol') {
      const curSel = f.querySelector('[name="currency"]');
      if (curSel) curSel.value = guessCurrency(e.target.value);
    }
  });
  $('main').addEventListener('input', e => {
    if (e.target.id === 'cal-filter') {
      calQuery = e.target.value;
      const box = $('cal-list');
      if (box && window._lastCalEvents) { box.innerHTML = calendarRowsHtml(window._lastCalEvents); applyRowClasses(); }
    }
  });
  $('main').addEventListener('submit', async e => {
    const f = e.target;
    if (!['holding-form', 'screen-form', 'alert-form'].includes(f.id)) return;
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const submit = f.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      if (f.id === 'holding-form') {
        const body = { symbol: v.symbol, quantity: parseInput(v.quantity), cost_eur: parseInput(v.cost_eur) };
        await req('portfolio' + (holdingEdit ? '/' + holdingEdit : ''), holdingEdit ? 'PUT' : 'POST', body);
        holdingEdit = null;
      }
      if (f.id === 'alert-form') {
        await req('alerts', 'POST', { symbol: v.symbol, direction: v.direction, target: parseInput(v.target), currency: v.currency });
      }
      if (f.id === 'screen-form') {
        for (const k of ['min', 'max']) {
          v[k] = v[k].trim();
          if (v[k] && !/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(v[k])) throw Error('Invalid filter bound');
        }
        if (v.min && v.max && Number(v.min.replace(',', '.')) > Number(v.max.replace(',', '.'))) throw Error('Min cannot exceed Max');
        screenState = v; scanSort = null;
      }
      extensionDirty = false;
      $('message').textContent = f.id === 'screen-form' ? 'Filters applied.' : 'Saved.';
      render();
      await alertStatus();
    } catch (err) {
      $('message').textContent = 'Error: ' + err.message;
    } finally {
      submit.disabled = false;
    }
  });

  $('main').addEventListener('click', async e => {
    const th = e.target.closest('th[data-sort-table="scan"]');
    if (th) {
      const key = th.dataset.sortKey;
      const curKey = scanSort ? scanSort.key : screenState.metric;
      const curDir = scanSort ? scanSort.dir : screenState.order;
      scanSort = { key, dir: curKey === key && curDir === 'desc' ? 'asc' : 'desc' };
      extensionDirty = false; render(); return;
    }
    const b = e.target.closest('button[data-x]');
    if (!b) return;
    const id = Number(b.dataset.id);
    try {
      switch (b.dataset.x) {
        case 'connect-wallet':
          window.AtlasWallet?.openModal?.();
          return;
        case 'wallet-refresh':
          await window.AtlasWallet?.refreshBalances?.();
          return;
        case 'refresh': extensionDirty = false; break;
        case 'edit-holding': holdingEdit = id; break;
        case 'cancel-edit': holdingEdit = null; extensionDirty = false; break;
        case 'delete-holding':
          if (!confirm('Delete this portfolio holding?')) return;
          await req('portfolio/' + id, 'DELETE');
          if (holdingEdit === id) holdingEdit = null;
          break;
        case 'delete-alert':
          if (!confirm('Delete this price alert?')) return;
          await req('alerts/' + id, 'DELETE');
          break;
        case 'ack-alert': await req('alerts/' + id + '/ack', 'POST'); break;
        case 'calendar-days': calendarDays = id; break;
        case 'reset-screen':
          extensionDirty = false; scanSort = null;
          screenState = { region: 'ALL', type: 'ALL', scope: 'ALL', metric: 'year', min: '', max: '', order: 'desc' };
          break;
        default: return;
      }
      render();
      await alertStatus();
    } catch (err) {
      $('message').textContent = 'Error: ' + err.message;
    }
  });

  $('alert-banner').addEventListener('click', () => switchTab('ALERT'));
  setInterval(alertStatus, 15000);
  alertStatus();
}

async function alertStatus() {
  try {
    const a = await api('alerts');
    const banner = $('alert-banner');
    banner.hidden = !a.unread;
    banner.textContent = a.unread ? `${a.unread} NEW PRICE ALERT${a.unread === 1 ? '' : 'S'} · VIEW ALERTS` : '';
  } catch (e) {
    const banner = $('alert-banner');
    banner.hidden = false;
    banner.textContent = 'Alert status unavailable · ' + e.message;
  }
}
