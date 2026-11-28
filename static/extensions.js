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
const money = x => x == null ? 'n. v.' : n(x) + ' €';
const moneyUsd = x => x == null ? 'n. v.' : '$' + n(x);
const numberText = x => x == null ? '' : String(x).replace('.', ',');

function parseInput(v) {
  const raw = String(v).trim();
  if (!/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(raw)) throw Error('Bitte eine gültige Zahl ohne Tausendertrennzeichen eingeben.');
  const x = Number(raw.replace(',', '.'));
  if (!Number.isFinite(x)) throw Error('Ungültige Zahl');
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

const extensionRefresh = '<div class="toolbar"><button data-x="refresh">AKTUALISIEREN</button><small>Zeigt die zuletzt in SQLite gespeicherten Daten.</small></div>';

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
  if (!filtered.length) return '<p>Keine passenden Termine im gewählten Zeitraum.</p>';
  const todayIso = berlinIsoDate(0);
  const weekIso = berlinIsoDate(7);
  return table(['Datum', 'Uhrzeit Berlin', 'Veröffentlichung (Originaltitel)', 'Quelle'], filtered.map(r => {
    const isToday = r.date === todayIso;
    const isWeek = !isToday && r.date > todayIso && r.date <= weekIso;
    const badge = isToday ? ' <span class="badge badge-warn">HEUTE</span>' : (isWeek ? ' <span class="badge badge-info">DIESE WOCHE</span>' : '');
    const rowCls = isToday ? 'cal-today' : (isWeek ? 'cal-week' : '');
    const timeStr = r.time ? new Intl.DateTimeFormat('de-DE', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(new Date(r.time)) : 'Keine Uhrzeit angegeben';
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

async function renderExtension(current) {
  if (current === 'PORT') {
    const [a, paper] = await Promise.all([
      api('portfolio'),
      api('trading/paper/account').catch(() => null),
    ]);
    const edit = a.holdings.find(h => h.id === holdingEdit);
    const selected = edit?.symbol || symbol;
    const form = `<form id="holding-form" class="xform">${selectField('Wertpapier', 'symbol', instrumentOptions(selected, true))}${inputField('Stückzahl', 'quantity', numberText(edit?.quantity))}${inputField('Gesamter Einstand in EUR', 'cost_eur', numberText(edit?.cost_eur))}<button type="submit">${edit ? 'ÄNDERUNGEN SPEICHERN' : 'POSITION HINZUFÜGEN'}</button>${edit ? '<button type="button" data-x="cancel-edit">ABBRECHEN</button>' : ''}</form>`;
    let allocPanel = '';
    if (a.complete && a.holdings.length && a.value_eur > 0) {
      const byWeight = [...a.holdings].sort((x, y) => (y.weight_pct || 0) - (x.weight_pct || 0));
      allocPanel = panel('DEPOT-ALLOKATION', '<div class="alloc-list">' + byWeight.map(h => {
        const w = Math.max(0, Math.min(100, h.weight_pct || 0));
        return `<div class="alloc-row"><div class="alloc-head"><span><strong>${esc(h.symbol)}</strong> · ${money(h.value_eur)}</span><span>${pct(h.weight_pct)}</span></div><div class="bar"><span style="width:${w.toFixed(1)}%"></span></div></div>`;
      }).join('') + '</div>');
    }
    const jupPanel = paper ? panel(
      'JUPITER PAPER-KONTO · SOLANA & xSTOCKS (USD)',
      tiles([
        ['Gesamtwert USD', moneyUsd(paper.equity_usd), 'Live Jupiter Price v3'],
        ['Cash USDC', moneyUsd(paper.cash_usdc), 'Verfügbar für Swaps'],
        ['Paper G/V', signed(paper.total_pnl_usd, moneyUsd), signed(paper.total_pnl_pct, pct)],
      ])
      + (paper.positions?.length ? table(
        ['Token', 'Menge', 'Ø Einstand', 'Live USD', 'Marktwert', 'G/V', 'Aktion'],
        paper.positions.map(p => [
          esc(p.symbol),
          esc(new Intl.NumberFormat('de-DE', { maximumFractionDigits: 6 }).format(p.amount)),
          moneyUsd(p.avg_cost_usd),
          moneyUsd(p.live_price_usd),
          moneyUsd(p.usd_value),
          signed(p.pnl_usd, moneyUsd),
          p.symbol === 'USDC' ? '<a class="trade-jump" href="/trade">TRADING DESK ↗</a>' : `<a class="trade-jump" href="/trade?symbol=${encodeURIComponent(p.symbol)}">TRADE ${esc(p.symbol)} ↗</a>`,
        ])
      ) : '')
    ) : '';

    return extensionRefresh
      + panel('DEPOT · EUR', a.holdings.length ? tiles([
        ['Einstand gesamt', money(a.cost_eur), 'Eigene Eingaben'],
        ['Marktwert · verzögert', money(a.value_eur), a.complete ? 'Alle Positionen bewertet' : 'Mindestens eine Bewertung fehlt'],
        ['Unrealisierter Gewinn / Verlust', signed(a.gain_eur, money), signed(a.gain_pct, pct)]
      ]) : '<p>Noch keine Positionen erfasst. Füge deine tatsächlichen Bestände hinzu.</p>')
      + jupPanel
      + allocPanel
      + panel(edit ? 'POSITION BEARBEITEN' : 'POSITION ERFASSEN', form + '<p class="muted">Unterstützt Aktien, ETFs, Krypto und Rohstoffe.</p>')
      + panel('BESTÄNDE · VERZÖGERTE KURSE', a.holdings.length ? table(
        ['Ticker', 'Stück', 'Einstand EUR', 'Ø Einstand/Stk.', 'Kurs / Währung', 'Marktwert EUR', 'G/V EUR', 'G/V %', 'Gewicht', 'Quelle / Stand', 'Aktion'],
        a.holdings.map(h => [
          `<button data-quote="${esc(h.symbol)}">${esc(h.symbol)}</button>`,
          esc(new Intl.NumberFormat('de-DE', { maximumFractionDigits: 8 }).format(h.quantity)),
          money(h.cost_eur),
          h.quantity > 0 ? money(h.cost_eur / h.quantity) : 'n. v.',
          n(h.price) + ' ' + esc(h.currency || 'n. v.'),
          money(h.value_eur),
          signed(h.gain_eur, money),
          signed(h.gain_pct, pct),
          pct(h.weight_pct),
          quoteMeta(h) + (h.valuation_error && !h.error ? fail(h.valuation_error) : ''),
          `<button data-x="edit-holding" data-id="${h.id}">BEARBEITEN</button> <button data-x="delete-holding" data-id="${h.id}">LÖSCHEN</button>`
        ])
      ) : '<p>Keine Bestände.</p>')
      + panel('WÄHRUNGSUMRECHNUNG · EUR/USD', a.fx.price ? `<p>1 EUR = ${new Intl.NumberFormat('de-DE', { minimumFractionDigits: 4, maximumFractionDigits: 6 }).format(a.fx.price)} USD · ${d(a.fx.date)}</p>` : fail(a.fx.error || 'Kein Wechselkurs'), a.fx);
  }

  if (current === 'SCAN') {
    const a = await api('screener');
    const metrics = [
      ['day', 'Tagesänderung (%)'],
      ['month', '21 Handelstage (%)'],
      ['year', '252 Handelstage (%)'],
      ['volatility', 'Volatilität p.a. (%)'],
      ['ma200_pct', 'Abstand GD200 (%)'],
      ['net_margin', 'Nettomarge (%)'],
      ['gross_margin', 'Bruttomarge (%)']
    ];
    const f = `<form id="screen-form" class="xform">${selectField('Region', 'region', opt([['ALL', 'Alle'], ['US', 'USA'], ['DE', 'Deutschland'], ['CRYPTO', 'Krypto 24/7']], screenState.region))}${selectField('Typ', 'type', opt([['ALL', 'Alle'], ['Aktie', 'Aktien'], ['ETF', 'ETFs'], ['Krypto', 'Krypto'], ['Rohstoff', 'Rohstoffe'], ['Index', 'Indizes']], screenState.type))}${selectField('Universum', 'scope', opt([['ALL', 'Alle Ticker'], ['WATCH', 'Watchlist']], screenState.scope))}${selectField('Kennzahl', 'metric', opt(metrics, screenState.metric))}${inputField('Minimum', 'min', screenState.min, false)}${inputField('Maximum', 'max', screenState.max, false)}${selectField('Sortierung', 'order', opt([['desc', 'Absteigend'], ['asc', 'Aufsteigend']], screenState.order))}<button type="submit">FILTER ANWENDEN</button><button type="button" data-x="reset-screen">ZURÜCKSETZEN</button></form>`;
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
      return String(vx).localeCompare(String(vy), 'de') * (sortDir === 'asc' ? 1 : -1);
    });
    const scol = (key, label) => ({ table: 'scan', key, label, sorted: sortKey === key, dir: sortDir });
    return extensionRefresh
      + panel('MULTI-ASSET SCREENER', f + `<p class="muted">${filtered.length} von ${base.length} Titeln · ${base.filter(r => r[k] == null).length} ohne gewählte Kennzahl.</p>`)
      + panel('ERGEBNISSE · VERZÖGERT', filtered.length ? table(
        [scol('symbol', 'Ticker'), scol('name', 'Name'), scol('price', 'Kurs'), 'Währung', scol('day', 'Tag'), scol('month', '21 HT'), scol('year', '252 HT'), scol('volatility', 'Vola p.a.'), scol('ma200_pct', 'Abstand GD200'), scol('net_margin', 'Netto-M.'), scol('gross_margin', 'Brutto-M.'), 'Kursquelle / Stand', 'FA-Quelle / Stand'],
        filtered.map(r => [
          `<button data-quote="${esc(r.symbol)}">${esc(r.symbol)}</button>`,
          esc(r.name), n(r.price), esc(r.currency || 'n. v.'),
          ...['day', 'month', 'year', 'volatility', 'ma200_pct', 'net_margin', 'gross_margin'].map(m => perfCell(r[m])),
          quoteMeta(r),
          esc(r.fund_source || 'n. v.') + ' · ' + esc(stamp(r.fund_updated)) + ' · ' + d(r.fund_date) + (r.fund_error && r.type === 'Aktie' ? fail(r.fund_error) : '')
        ])
      ) : '<p>Keine Treffer für diese Filter.</p>');
  }

  if (current === 'ALERT') {
    const a = await api('alerts');
    const defaultCur = guessCurrency(symbol);
    const f = `<form id="alert-form" class="xform">${selectField('Ticker', 'symbol', instrumentOptions(symbol))}${selectField('Bedingung', 'direction', opt([['above', 'Kurs ≥ Schwelle'], ['below', 'Kurs ≤ Schwelle']], 'above'))}${inputField('Kursschwelle', 'target')}${selectField('Kurswährung', 'currency', opt([['USD', 'USD'], ['EUR', 'EUR']], defaultCur))}<button type="submit">ALARM ANLEGEN</button></form>`;
    return extensionRefresh
      + panel('KURSALARM · ANLEGEN', f)
      + panel(`KURSALARME · ${a.unread} NEU`, a.alerts.length ? table(
        ['Ticker', 'Bedingung', 'Schwelle', 'Letzter Kurs', 'Abstand', 'Status', 'Auslösung', 'Quelle / Stand', 'Aktion'],
        a.alerts.map(r => {
          const p = r.quote?.price;
          const sameCur = !r.quote?.currency || r.quote.currency === r.currency;
          const dist = (typeof p === 'number' && p > 0 && typeof r.target === 'number' && sameCur) ? ((r.target / p) - 1) * 100 : null;
          return [
            esc(r.symbol), r.direction === 'above' ? '≥' : '≤', n(r.target) + ' ' + esc(r.currency), n(p) + ' ' + esc(r.quote.currency || ''),
            dist == null ? 'n. v.' : signed(dist, pct),
            r.triggered ? `<span class="${r.acknowledged ? 'muted' : 'pos'}">${r.acknowledged ? 'Bestätigt' : 'AUSGELÖST'}</span>` : 'Aktiv',
            r.triggered ? `${stamp(r.triggered)} · ${n(r.trigger_price)} · Kursdatum ${d(r.trigger_date)}` : '—',
            quoteMeta(r.quote) + (r.error && !r.quote.error ? fail(r.error) : ''),
            `${r.triggered && !r.acknowledged ? `<button data-x="ack-alert" data-id="${r.id}">BESTÄTIGEN</button> ` : ''}<button data-x="delete-alert" data-id="${r.id}">LÖSCHEN</button>`
          ];
        })
      ) : '<p>Noch keine Kursalarme angelegt.</p>');
  }

  if (current === 'CAL') {
    const a = await api('calendar?days=' + calendarDays);
    window._lastCalEvents = a.events || [];
    const links = Object.entries(a.links).map(([name, url]) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(name)} ↗</a>`).join(' · ');
    setTimeout(applyRowClasses, 0);
    return extensionRefresh
      + panel('WIRTSCHAFTSKALENDER · EUROPE/BERLIN', `<div class="toolbar">${[7, 14, 30, 90].map(v => `<button data-x="calendar-days" data-id="${v}" class="${v === calendarDays ? 'active' : ''}">${v} TAGE</button>`).join('')}<input id="cal-filter" class="search-input" type="search" placeholder="Termine filtern…" value="${esc(calQuery)}"></div><p>${d(a.start)} – ${d(a.end)} · ${a.events.length} veröffentlichte Termine</p>` + Object.values(a.sources).map(r => (r.error ? fail(r.error) : '') + meta(r)).join(''))
      + panel('GEPLANTE VERÖFFENTLICHUNGEN · USA', `<div id="cal-list">${a.events.length ? calendarRowsHtml(a.events) : '<p>Keine Termine im gewählten Zeitraum.</p>'}</div>`)
      + panel('WEITERE AMTLICHE KALENDER', `<p>${links}</p>`);
  }

  throw Error('Unbekannte Ansicht');
}

function attachExtensions() {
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
          if (v[k] && !/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(v[k])) throw Error('Filtergrenze ungültig');
        }
        if (v.min && v.max && Number(v.min.replace(',', '.')) > Number(v.max.replace(',', '.'))) throw Error('Minimum ist größer als Maximum');
        screenState = v; scanSort = null;
      }
      extensionDirty = false;
      $('message').textContent = f.id === 'screen-form' ? 'Filter angewendet.' : 'Gespeichert.';
      render();
      await alertStatus();
    } catch (err) {
      $('message').textContent = 'Fehler: ' + err.message;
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
        case 'refresh': extensionDirty = false; break;
        case 'edit-holding': holdingEdit = id; break;
        case 'cancel-edit': holdingEdit = null; extensionDirty = false; break;
        case 'delete-holding':
          if (!confirm('Depotposition wirklich löschen?')) return;
          await req('portfolio/' + id, 'DELETE');
          if (holdingEdit === id) holdingEdit = null;
          break;
        case 'delete-alert':
          if (!confirm('Kursalarm löschen?')) return;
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
      $('message').textContent = 'Fehler: ' + err.message;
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
    banner.textContent = a.unread ? `${a.unread} NEUE KURSALARME · ANZEIGEN` : '';
  } catch (e) {
    const banner = $('alert-banner');
    banner.hidden = false;
    banner.textContent = 'Alarmstatus nicht verfügbar · ' + e.message;
  }
}
