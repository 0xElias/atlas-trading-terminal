'use strict';

(() => {
  const CORE_SYMBOLS = new Set(['SPY', 'URTH', 'EURUSD=X']);
  const BERLIN_TZ = 'Europe/Berlin';
  const WATCH_KEY = 'atlas.watchlist';
  const MODE_KEY = 'atlas.pulse.mode';

  const fmt2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt4 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const fmtInt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

  const SVG_TRADE = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 17 9 11 13 15 21 7"/><polyline points="15 7 21 7 21 13"/></svg>';
  const SVG_TERMINAL = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/></svg>';
  const SVG_INSPECT = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>';
  const SVG_STAR_OFF = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  const SVG_STAR_ON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="rgba(245, 158, 11, 0.2)" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  const SVG_ALERT = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>';
  const SVG_CLOSE = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
  const SVG_ARROW_UP_RIGHT = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>';

  const state = {
    category: 'for-you',
    mode: localStorage.getItem(MODE_KEY) === 'reel' ? 'reel' : 'grid',
    watchlist: loadWatchlist(),
    feed: null,
    universe: [],
    liveMap: {},
    activeIndex: 0,
    cardTf: {},
    observerActive: null,
    observerLazy: null,
    sse: null,
    sheetOpen: false,
    sheetType: null,
    sheetSymbol: null,
    detailCache: null,
    detailPeriod: '1Y',
    detailMa: true,
    refreshing: false,
    feedRequestSeq: 0,
    feedInFlightKey: null,
    feedUpdatedTimer: null,
    bootTs: Date.now(),
  };

  const $ = id => document.getElementById(id);

  function loadWatchlist() {
    try {
      const parsed = JSON.parse(localStorage.getItem(WATCH_KEY));
      if (Array.isArray(parsed)) return [...new Set(parsed.filter(x => typeof x === 'string' && x.trim()))];
    } catch (_) {}
    return ['AAPL', 'MSFT', 'NVDA', 'SAP.DE', 'SPY', 'URTH', 'BTC-USD', 'SOL-USD'];
  }

  function saveWatchlist() {
    try { localStorage.setItem(WATCH_KEY, JSON.stringify(state.watchlist)); } catch (_) {}
  }

  function esc(val) {
    return String(val ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function safeHref(url) {
    if (typeof url !== 'string') return '#';
    return /^https?:\/\//i.test(url) ? url : '#';
  }

  function fmtPrice(val, ccy) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
    if (ccy === 'USD' && Math.abs(val) < 10) return fmt4.format(val);
    if (Math.abs(val) < 5) return fmt4.format(val);
    return fmt2.format(val);
  }

  function fmtPct(val, signed = true) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
    const prefix = signed && val > 0 ? '+' : '';
    return prefix + fmt2.format(val) + '%';
  }

  function fmtSigned(val, ccy) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
    const prefix = val > 0 ? '+' : '';
    return prefix + fmtPrice(val, ccy);
  }

  function fmtMoneyEur(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
    return '€' + fmt2.format(val);
  }

  function fmtCompact(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
    const abs = Math.abs(val);
    if (abs >= 1e12) return fmt2.format(val / 1e12) + 'T';
    if (abs >= 1e9) return fmt2.format(val / 1e9) + 'B';
    if (abs >= 1e6) return fmt2.format(val / 1e6) + 'M';
    if (abs >= 1e3) return fmt2.format(val / 1e3) + 'K';
    return fmt2.format(val);
  }

  function fmtDate(val) {
    if (!val) return '—';
    const dt = new Date(val);
    if (Number.isNaN(dt.getTime())) return String(val);
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: BERLIN_TZ,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(dt);
  }

  function fmtStamp(val) {
    if (!val) return '—';
    const dt = new Date(val);
    if (Number.isNaN(dt.getTime())) return String(val);
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: BERLIN_TZ,
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(dt);
  }

  function deltaTone(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'neu';
    if (val > 0) return 'pos';
    if (val < 0) return 'neg';
    return 'neu';
  }

  function toast(msg, tone = '') {
    if (window.AtlasShell && typeof window.AtlasShell.toast === 'function') {
      window.AtlasShell.toast(msg, tone || 'info');
      return;
    }
    const host = $('toasts');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'toast' + (tone ? ' ' + tone : '');
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  async function api(path, opts) {
    const res = await fetch(path, opts);
    if (!res.ok) {
      let detail = '';
      try { const j = await res.json(); detail = j.detail || j.error || ''; }
      catch (_) { detail = await res.text(); }
      throw new Error(detail || 'HTTP ' + res.status);
    }
    return res.json();
  }

  function setMarketOpen(isOpen) {
    if (window.AtlasShell && typeof window.AtlasShell.setMarketStatus === 'function') {
      window.AtlasShell.setMarketStatus(Boolean(isOpen));
    }
  }

  function setAlertsBadge(unread) {
    const badge = $('alerts-badge');
    if (!badge) return;
    const count = Number(unread) || 0;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = count <= 0;
  }

  function setLiveState(mode) {
    const pill = $('live-pill');
    if (!pill) return;
    pill.classList.remove('is-live', 'is-offline', 'is-connecting');
    const lbl = pill.querySelector('.live-label');
    if (mode === 'live') { pill.classList.add('is-live'); if (lbl) lbl.textContent = 'LIVE'; }
    else if (mode === 'offline') { pill.classList.add('is-offline'); if (lbl) lbl.textContent = 'RECONNECT'; }
    else { pill.classList.add('is-connecting'); if (lbl) lbl.textContent = 'CONNECTING'; }
  }

  function applyMode(mode) {
    state.mode = mode === 'reel' ? 'reel' : 'grid';
    localStorage.setItem(MODE_KEY, state.mode);
    document.body.classList.toggle('mode-reel', state.mode === 'reel');
    document.body.classList.toggle('mode-grid', state.mode === 'grid');
    $('mode-grid-btn')?.classList.toggle('is-active', state.mode === 'grid');
    $('mode-reel-btn')?.classList.toggle('is-active', state.mode === 'reel');
    if (state.feed) renderFeed();
  }

  function renderTickerTape(items) {
    const track = $('tape-track');
    if (!track) return;
    if (!items || !items.length) {
      track.innerHTML = '<span class="tape-skeleton">No instruments in universe</span>';
      return;
    }
    const buildChunk = () => items.map(item => {
      const tone = deltaTone(item.change_pct);
      return `<button type="button" class="tape-item" data-jump-symbol="${esc(item.symbol)}" data-live-symbol="${esc(item.symbol)}">`
        + `<span class="tape-sym">${esc(item.symbol)}</span>`
        + `<span class="tape-price" data-live-price>${esc(fmtPrice(item.price, item.currency))}</span>`
        + `<span class="tape-delta ${tone}" data-live-delta>${esc(fmtPct(item.change_pct))}</span>`
        + `</button>`;
    }).join('');
    const chunk = buildChunk();
    track.innerHTML = chunk + chunk;
  }

  function sentimentPill(sent) {
    if (!sent || !sent.label) {
      const err = sent?.error || 'Unrated';
      return `<span class="pill" title="${esc(err)}">FinBERT: —</span>`;
    }
    const map = { positive: ['pill-pos', 'BULLISH'], negative: ['pill-neg', 'BEARISH'], neutral: ['pill', 'NEUTRAL'] };
    const [cls, txt] = map[sent.label] || ['pill', sent.label.toUpperCase()];
    const conf = typeof sent.confidence === 'number' ? ' · ' + fmtInt.format(sent.confidence * 100) + '%' : '';
    return `<span class="pill ${cls}">${esc(txt + conf)}</span>`;
  }

  function renderCryptoPulseCard(card) {
    const g = card.global || {};
    const perps = card.perps || [];
    const xstocks = card.xstocks || [];
    const deribitBtc = card.deribit?.btc || null;
    const defi = card.defi || null;
    const exSummary = card.exchange_summary || null;
    const hasMultiExchange = Boolean(card.deribit || card.defi || card.exchange_summary);
    const venuesCount = Number.isFinite(Number(card.venues_active)) && Number(card.venues_active) > 0
      ? Number(card.venues_active)
      : 10;

    const btcDvol = typeof deribitBtc?.dvol === 'number' ? deribitBtc.dvol : null;
    const pcRatio = typeof deribitBtc?.put_call_oi_ratio === 'number' ? deribitBtc.put_call_oi_ratio : null;
    const stableSupply = typeof defi?.total_stablecoin_mcap_usd === 'number' ? defi.total_stablecoin_mcap_usd : null;
    const stableChg7d = typeof defi?.stablecoin_change_7d_pct === 'number' ? defi.stablecoin_change_7d_pct : null;
    const aggOi = typeof exSummary?.total_oi_usd === 'number' ? exSummary.total_oi_usd : null;
    const cbPrem = typeof exSummary?.btc_coinbase_premium_pct === 'number' ? exSummary.btc_coinbase_premium_pct : null;

    const multiExchangeStrip = hasMultiExchange
      ? `<div class="bento-3 crypto-intel-row">`
        + `<div class="mini-stat"><small>BTC DVOL</small><strong>${btcDvol != null ? esc(fmt2.format(btcDvol)) : '—'}</strong>`
        + `<span class="mini-stat-sub">${pcRatio != null ? `P/C ${esc(fmt2.format(pcRatio))}` : '—'}</span></div>`
        + `<div class="mini-stat"><small>Stablecoin Supply</small><strong>${stableSupply != null ? '$' + esc(fmtCompact(stableSupply)) : '—'}</strong>`
        + `<span class="mini-stat-sub ${stableChg7d != null ? deltaTone(stableChg7d) : ''}">${stableChg7d != null ? `7d ${esc(fmtPct(stableChg7d))}` : '—'}</span></div>`
        + `<div class="mini-stat"><small>Agg. Perp OI</small><strong>${aggOi != null ? '$' + esc(fmtCompact(aggOi)) : '—'}</strong>`
        + `<span class="mini-stat-sub ${cbPrem != null ? deltaTone(cbPrem) : ''}">${cbPrem != null ? `CB Prem ${esc(fmtPct(cbPrem))}` : '—'}</span></div>`
        + `</div>`
      : '';

    const listRows = state.category === 'xstocks'
      ? xstocks.map(x => `<a class="crypto-row" href="/charts?symbol=${encodeURIComponent(x.symbol)}">`
          + `<div><strong class="atlas-num">${esc(x.symbol)}</strong> <span class="muted" style="font-size:11px">${esc(x.name)}</span></div>`
          + `<div class="atlas-num" style="text-align:right"><strong>$${esc(fmtPrice(x.usd_price, 'USD'))}</strong> `
          + `<span class="${deltaTone(x.basis_pct)}" style="font-size:11px">${x.basis_pct != null ? 'Basis ' + fmtPct(x.basis_pct) : esc(fmtPct(x.change_24h))}</span></div>`
          + `</a>`).join('')
      : perps.map(p => `<a class="crypto-row" href="/charts?symbol=${encodeURIComponent(p.symbol)}">`
          + `<div><strong class="atlas-num">${esc(p.symbol)}</strong> <span class="muted atlas-num" style="font-size:11px">8h FR ${p.funding_8h_pct != null ? p.funding_8h_pct.toFixed(4) + '%' : '—'}</span></div>`
          + `<div class="atlas-num" style="text-align:right"><strong>$${esc(fmtPrice(p.price, 'USD'))}</strong> `
          + `<span class="${deltaTone(p.change_24h_pct)}" style="font-size:11px">${esc(fmtPct(p.change_24h_pct))}</span></div>`
          + `</a>`).join('');

    return `<article class="pulse-card" data-card-type="crypto_pulse">`
      + `<div class="card-head">`
      + `<div><div class="card-kicker"><span>MULTI-EXCHANGE</span><span>·</span><span>${esc(venuesCount)} VENUES LIVE</span></div>`
      + `<h2 class="card-title">${state.category === 'xstocks' ? 'Solana xStocks (24/7)' : 'Crypto &amp; Perps Pulse'}</h2></div>`
      + `<a href="/charts" class="pill pill-accent">Charts ${SVG_ARROW_UP_RIGHT}</a>`
      + `</div>`
      + `<div class="bento-3">`
      + `<div class="mini-stat"><small>Market Cap</small><strong>${g.total_market_cap_usd ? '$' + esc(fmtCompact(g.total_market_cap_usd)) : '—'}</strong></div>`
      + `<div class="mini-stat"><small>BTC Dom.</small><strong>${g.btc_dominance_pct != null ? esc(fmt2.format(g.btc_dominance_pct)) + '%' : '—'}</strong></div>`
      + `<div class="mini-stat"><small>Fear &amp; Greed</small><strong>${g.fear_greed_value != null ? esc(g.fear_greed_value + ' · ' + g.fear_greed_label) : '—'}</strong></div>`
      + `</div>`
      + multiExchangeStrip
      + `<div class="crypto-list">${listRows || '<p class="muted" style="font-size:12px">No live crypto feeds available.</p>'}</div>`
      + `</article>`;
  }

  function renderVibeCard(card) {
    const m = card.mood || {};
    const total = (m.advancers || 0) + (m.decliners || 0);
    const advPct = total > 0 ? (m.advancers / total) * 100 : 50;
    const decPct = total > 0 ? 100 - advPct : 50;
    const toneClass = m.tone === 'bull' ? 'pos' : m.tone === 'bear' ? 'neg' : '';
    const moverCard = (label, item, cls) => {
      if (!item) return `<div class="mini-stat"><small>${esc(label)}</small><strong>N/A</strong></div>`;
      return `<button type="button" class="mini-stat clickable" data-jump-symbol="${esc(item.symbol)}">`
        + `<small>${esc(label)}</small><strong class="mover-line"><span>${esc(item.symbol)}</span><span class="${cls} mover-pct">${esc(fmtPct(item.change_pct))}</span></strong>`
        + `<span class="muted" style="font-size:11px">${esc(item.name || '')}</span></button>`;
    };
    return `<article class="pulse-card" data-card-type="vibe">`
      + `<div class="card-head"><div><div class="card-kicker"><span>MARKET BREADTH</span><span>·</span><span>${card.market_open ? 'SESSION LIVE' : 'AFTER HOURS / 24/7'}</span></div>`
      + `<h2 class="card-title">Market Pulse</h2></div><span class="pill pill-info">${card.live_count || 0}/${card.total_symbols || 0} LIVE</span></div>`
      + `<div class="vibe-hero"><div><div class="vibe-score-num ${toneClass}">${m.score > 0 ? '+' : ''}${m.score ?? '—'}</div>`
      + `<div class="vibe-label">${esc(m.label || 'NEUTRAL')}</div></div>`
      + `<div class="chip-row" style="justify-content:flex-end">`
      + `<span class="metric-chip"><small>VIX</small><strong>${esc(fmtPrice(m.vix))}</strong></span>`
      + `<span class="metric-chip"><small>SPY</small><strong class="${deltaTone(m.spy_pct)}">${esc(fmtPct(m.spy_pct))}</strong></span>`
      + `<span class="metric-chip"><small>DAX</small><strong class="${deltaTone(m.dax_pct)}">${esc(fmtPct(m.dax_pct))}</strong></span>`
      + `<span class="metric-chip"><small>2s10s</small><strong class="${m.spread_2s10s < 0 ? 'neg' : 'pos'}">${m.spread_2s10s != null ? esc(fmtSigned(m.spread_2s10s)) : 'N/A'}</strong></span>`
      + `</div></div>`
      + `<div><div class="range-labels"><span class="pos">${m.advancers || 0} Advancers</span><span class="neg">${m.decliners || 0} Decliners</span></div>`
      + `<div class="adv-dec-bar" style="margin-top:5px"><div class="adv-fill" style="width:${advPct.toFixed(1)}%"></div><div class="dec-fill" style="width:${decPct.toFixed(1)}%"></div></div></div>`
      + `<div class="bento-2">${moverCard('Top Gainer', m.top_gainer, 'pos')}${moverCard('Top Loser', m.top_loser, 'neg')}</div>`
      + `</article>`;
  }

  function renderHeatmapCard(card) {
    const items = card.items || [];
    const tiles = items.map(it => {
      const pct = it.change_pct;
      const tone = deltaTone(pct);
      const strength = typeof pct === 'number' ? Math.min(0.24, 0.06 + Math.abs(pct) * 0.03) : 0.04;
      const bg = tone === 'pos' ? `rgba(34, 197, 94, ${strength.toFixed(2)})` : tone === 'neg' ? `rgba(239, 68, 68, ${strength.toFixed(2)})` : 'var(--bg-subtle)';
      return `<button type="button" class="heat-tile" style="background:${bg}" data-jump-symbol="${esc(it.symbol)}" data-live-symbol="${esc(it.symbol)}">`
        + `<span class="heat-sym">${esc(it.symbol)}</span><span class="heat-pct ${tone}" data-live-delta>${esc(fmtPct(pct))}</span>`
        + `<span class="heat-price" data-live-price>${esc(fmtPrice(it.price, it.currency))}</span></button>`;
    }).join('');
    const gainers = (card.gainers || []).slice(0, 2).map(g => `<span class="pill pill-pos">${esc(g.symbol)} ${esc(fmtPct(g.change_pct))}</span>`).join('');
    const losers = (card.losers || []).slice(0, 2).map(l => `<span class="pill pill-neg">${esc(l.symbol)} ${esc(fmtPct(l.change_pct))}</span>`).join('');
    return `<article class="pulse-card" data-card-type="heatmap">`
      + `<div class="card-head"><div><div class="card-kicker"><span>MOVERS HEATMAP</span><span>·</span><span>${items.length} ASSETS</span></div>`
      + `<h2 class="card-title">Universe Overview</h2></div><div class="chip-row heatmap-pills">${gainers}${losers}</div></div>`
      + `<div class="heatmap-grid">${tiles}</div></article>`;
  }

  function defaultTfForCard(card) {
    if (state.cardTf[card.symbol]) return state.cardTf[card.symbol];
    return (card.intraday && card.intraday.length >= 2) ? 'LIVE' : '1M';
  }

  const INSTRUMENT_TYPE_MAP = {
    aktie: 'EQUITY',
    krypto: 'CRYPTO',
    rohstoff: 'COMMODITY',
    wahrung: 'FX',
    devisen: 'FX',
    anleihe: 'BOND',
    index: 'INDEX',
  };

  function mapInstrumentType(raw) {
    const val = String(raw || '').trim();
    if (!val) return '';
    const key = val.toLowerCase().replace('ä', 'a');
    return INSTRUMENT_TYPE_MAP[key] || val;
  }

  function renderTickerCard(card) {
    const sym = card.symbol;
    const tone = deltaTone(card.change_pct);
    const tf = defaultTfForCard(card);
    const starred = state.watchlist.includes(sym);
    const tagsHtml = (card.tags || []).slice(0, 4).map(t => {
      const label = mapInstrumentType(t);
      const cls = label === 'LIVE' ? 'pill-pos' : label === 'BIG MOVE' ? 'pill-warn' : label === '52W HIGH' ? 'pill-info' : '';
      return `<span class="pill ${cls}">${esc(label)}</span>`;
    }).join('');

    const tfDefs = [
      { key: 'LIVE', label: 'LIVE' },
      { key: '1M', label: '1M' },
      { key: '3M', label: '3M' },
      { key: '1Y', label: '1Y' },
    ];
    const tfs = tfDefs.map(({ key, label }) => {
      const disabled = key === 'LIVE' && (!card.intraday || card.intraday.length < 2);
      return `<button type="button" class="tf-btn ${tf === key ? 'active' : ''}" data-tf="${key}" data-symbol="${esc(sym)}" ${disabled ? 'title="Intraday bars loading"' : ''}>${label}</button>`;
    }).join('');

    const rangeHtml = (card.low52 != null && card.high52 != null && card.high52_pos != null)
      ? `<div class="range-52w"><div class="range-labels"><span>52W Low ${esc(fmtPrice(card.low52, card.currency))}</span><span>${fmtInt.format(card.high52_pos)}%</span><span>52W High ${esc(fmtPrice(card.high52, card.currency))}</span></div><div class="range-track"><div class="range-fill" style="width:${card.high52_pos.toFixed(1)}%"></div><div class="range-dot" style="left:${card.high52_pos.toFixed(1)}%"></div></div></div>`
      : '';

    const chips = [];
    if (card.vs_world && typeof card.vs_world.diff === 'number') {
      chips.push(`<span class="metric-chip"><small>vs URTH (1Y)</small><strong class="${card.vs_world.beat ? 'pos' : 'neg'}">${esc(fmtPct(card.vs_world.diff))}</strong></span>`);
    }
    if (card.ma_signal) {
      chips.push(`<span class="metric-chip"><small>Trend</small><strong class="${card.ma_signal === 'GOLDEN CROSS' ? 'pos' : 'neg'}">${esc(card.ma_signal)}</strong></span>`);
    }
    if (card.risk?.volatility != null) chips.push(`<span class="metric-chip"><small>Vol</small><strong>${esc(fmtPct(card.risk.volatility * 100, false))}</strong></span>`);
    if (card.risk?.sharpe != null) chips.push(`<span class="metric-chip"><small>Sharpe</small><strong>${esc(fmt2.format(card.risk.sharpe))}</strong></span>`);
    if (card.risk?.max_drawdown != null) chips.push(`<span class="metric-chip"><small>Max DD</small><strong class="neg">${esc(fmtPct(card.risk.max_drawdown * 100))}</strong></span>`);

    const hl = card.latest_headline;
    const headlineHtml = hl
      ? `<div class="headline-teaser"><a href="${esc(safeHref(hl.url))}" target="_blank" rel="noopener noreferrer">${esc(hl.title)}</a><div class="headline-meta"><span>${esc(hl.publisher || hl.source || 'News')} · ${esc(fmtStamp(hl.date))}</span>${sentimentPill(hl.sentiment)}</div></div>`
      : '';

    const cardHtml = `<article class="pulse-card" data-card-type="ticker" data-live-symbol="${esc(sym)}">`
      + `<div class="card-head"><div><div class="card-kicker">${tagsHtml}</div><h2 class="card-title">${esc(sym)}</h2><div class="card-sub">${esc(card.name)}</div></div>`
      + `<span class="pill ${card.live ? 'pill-pos' : ''}" data-live-badge>${card.live ? 'LIVE' : esc(fmtDate(card.date))}</span></div>`
      + `<div class="price-hero"><div class="price-main-wrap"><span class="price-big" data-live-price>${esc(fmtPrice(card.price, card.currency))}</span><span class="price-ccy">${esc(card.currency || '')}</span></div>`
      + `<div class="delta-stack"><span class="delta-pill ${tone}" data-live-delta>${esc(fmtPct(card.change_pct))}</span><span class="delta-abs" data-live-abs>${esc(fmtSigned(card.change, card.currency))}</span></div></div>`
      + `<div class="tf-bar"><div class="tf-pills">${tfs}</div><span class="scrub-readout" data-scrub-for="${esc(sym)}">Hover chart</span></div>`
      + `<div class="chart-box"><canvas data-chart="ticker" data-symbol="${esc(sym)}"></canvas></div>`
      + rangeHtml + (chips.length ? `<div class="chip-row">${chips.join('')}</div>` : '') + headlineHtml
      + (card.error ? `<div class="muted" style="font-size:11px">Note: ${esc(card.error)}</div>` : '') + `</article>`;

    const chartTarget = card.trade_symbol || sym;
    const railHtml = `<div class="action-rail" aria-label="Actions for ${esc(sym)}">`
      + `<a class="rail-btn is-trade" href="/charts?symbol=${encodeURIComponent(chartTarget)}" title="Chart ${esc(chartTarget)}">${SVG_TRADE}<span class="rail-lbl">Chart</span></a>`
      + `<a class="rail-btn" href="/terminal?symbol=${encodeURIComponent(sym)}" title="Open in Terminal">${SVG_TERMINAL}<span class="rail-lbl">Terminal</span></a>`
      + `<button type="button" class="rail-btn" data-action="detail" data-symbol="${esc(sym)}" title="Inspect Deep-Dive (D)">${SVG_INSPECT}<span class="rail-lbl">Inspect</span></button>`
      + `<button type="button" class="rail-btn ${starred ? 'is-starred' : ''}" data-action="watch" data-symbol="${esc(sym)}" title="Watchlist (L)"><span class="watch-icon">${starred ? SVG_STAR_ON : SVG_STAR_OFF}</span><span class="rail-lbl">Watch</span></button>`
      + `<button type="button" class="rail-btn" data-action="alert" data-symbol="${esc(sym)}" title="Price Alert">${SVG_ALERT}<span class="rail-lbl">Alert</span></button>`
      + `</div>`;

    return cardHtml + railHtml;
  }

  function renderNewsCard(card) {
    const items = (card.items || []).map(x => `<div class="news-item"><div class="news-item-top"><button type="button" class="news-sym-btn" data-open-detail="${esc(x.symbol)}">${esc(x.symbol)} · ${esc(x.company || '')}</button>${sentimentPill(x.sentiment)}</div><a href="${esc(safeHref(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a><div class="news-foot"><span>${esc(x.publisher || x.source || 'News')}</span><span>${esc(fmtStamp(x.date))}</span></div></div>`).join('');
    const avg = card.avg_sentiment;
    const avgBadge = typeof avg === 'number' ? `<span class="pill ${avg > 0.15 ? 'pill-pos' : avg < -0.15 ? 'pill-neg' : 'pill-info'}">AVG ${avg > 0 ? '+' : ''}${fmt2.format(avg)}</span>` : `<span class="pill pill-info">NEWS WIRE</span>`;
    return `<article class="pulse-card" data-card-type="news"><div class="card-head"><div><div class="card-kicker"><span class="news-live-dot" aria-hidden="true"></span><span>BREAKING WIRE</span><span>·</span><span>FINBERT</span></div><h2 class="card-title">Top Headlines</h2></div>${avgBadge}</div><div class="news-list">${items || '<p class="muted" style="font-size:12px">No headlines loaded.</p>'}</div></article>`;
  }

  function renderMacroCard(card) {
    const rates = card.rates || {}, infl = card.inflation || {}, unemp = card.unemployment || {}, bund = card.bund || {};
    const invBadge = card.inverted ? '<span class="pill pill-neg">INVERTED</span>' : '<span class="pill pill-pos">NORMAL</span>';
    const maxRate = Math.max(1, rates.DFF?.value || 0, rates.ECBDFR?.value || 0, bund?.value || 0);
    const maxInfl = Math.max(1, infl.CPIAUCSL?.value || 0, infl.CP0000EZ19M086NEST?.value || 0);
    const tile = (label, obj, barMax = null, suffix = '%') => {
      const num = typeof obj?.value === 'number' ? obj.value : null;
      const val = num != null ? fmt2.format(num) + suffix : 'N/A';
      const barPct = barMax && num != null ? Math.max(0, Math.min(100, (num / barMax) * 100)) : null;
      return `<div class="mini-stat"><small>${esc(label)}</small><strong>${esc(val)}</strong>${barPct != null ? `<div class="macro-bar"><div class="macro-bar-fill" style="--bar-w:${barPct.toFixed(1)}%"></div></div>` : ''}<span class="muted atlas-num" style="font-size:10px">${esc(fmtDate(obj?.date))}</span></div>`;
    };
    return `<article class="pulse-card" data-card-type="macro"><div class="card-head"><div><div class="card-kicker"><span>MACRO &amp; YIELD CURVE</span><span>·</span><span>FRED</span></div><h2 class="card-title">US Yield Curve · 3M / 2Y / 10Y</h2></div>${invBadge}</div><div class="chart-box chart-macro"><canvas data-chart="yield" data-card-id="${esc(card.id)}"></canvas></div><div class="bento-3">${tile('Fed Funds', rates.DFF, maxRate)}${tile('ECB Deposit', rates.ECBDFR, maxRate)}${tile('Bund 10Y', bund, maxRate)}${tile('US CPI YoY', infl.CPIAUCSL, maxInfl)}${tile('EA HICP YoY', infl.CP0000EZ19M086NEST, maxInfl)}<div class="mini-stat"><small>2s10s Spread</small><strong class="${card.inverted ? 'neg' : 'pos'}">${card.spread_2s10s != null ? esc(fmtSigned(card.spread_2s10s) + ' pp') : 'N/A'}</strong><span class="muted atlas-num" style="font-size:10px">${esc(fmtDate(card.spread_date))}</span></div></div><div class="bento-2">${tile('US Unemployment', unemp.UNRATE)}${tile('DE Unemployment', unemp.LRHUTTTTDEM156S)}</div></article>`;
  }

  function renderPortfolioCard(card) {
    const holdings = card.holdings || [], gainTone = deltaTone(card.gain_eur);
    const rowsHtml = holdings.length
      ? holdings.map(h => `<div class="holding-row"><div class="holding-left"><button type="button" class="news-sym-btn" style="align-self:flex-start" data-open-detail="${esc(h.symbol)}">${esc(h.symbol)}</button><span class="muted atlas-num" style="font-size:11px">${esc(fmt2.format(h.quantity))} sh. · Cost ${esc(fmtMoneyEur(h.cost_eur))}</span></div><div class="holding-right"><div><div style="font-weight:700;font-size:12.5px">${esc(fmtMoneyEur(h.value_eur))}</div><div class="${deltaTone(h.gain_eur)}" style="font-size:11px;font-weight:600">${esc(fmtPct(h.gain_pct))}</div></div><button type="button" class="icon-del" data-del-holding="${h.id}" aria-label="Remove position">${SVG_CLOSE}</button></div></div>`).join('')
      : '<p class="muted" style="font-size:12.5px;margin:4px 0">No positions in portfolio yet.</p>';
    return `<article class="pulse-card" data-card-type="portfolio"><div class="card-head"><div><div class="card-kicker"><span>PORTFOLIO · EUR</span><span>·</span><span>SHARED LEDGER</span></div><h2 class="card-title">${holdings.length ? esc(fmtMoneyEur(card.value_eur)) : 'My Portfolio'}</h2></div><div class="chip-row">${holdings.length ? `<span class="pill ${gainTone === 'pos' ? 'pill-pos' : gainTone === 'neg' ? 'pill-neg' : 'pill-warn'}">${esc(fmtPct(card.gain_pct))}</span>` : ''}<button type="button" class="pill pill-accent pill-action" data-action="add-holding">+ Position</button></div></div>${holdings.length ? `<div class="port-top"><div class="chart-box chart-donut"><canvas data-chart="donut" data-card-id="${esc(card.id)}"></canvas></div><div class="bento-2" style="grid-template-columns:1fr"><div class="mini-stat"><small>Cost Basis</small><strong>${esc(fmtMoneyEur(card.cost_eur))}</strong></div><div class="mini-stat"><small>Unrealized P&amp;L</small><strong class="${gainTone}">${esc(card.gain_eur != null ? (card.gain_eur > 0 ? '+' : '') + fmtMoneyEur(card.gain_eur) : 'N/A')}</strong></div></div></div>` : ''}<div class="holding-list">${rowsHtml}</div></article>`;
  }

  function renderCalendarCard(card) {
    const events = (card.events || []).slice(0, 14);
    const rowsHtml = events.length
      ? events.map(ev => {
        const dUntil = ev.days_until;
        const badge = dUntil === 0 ? '<span class="pill pill-neg">TODAY</span>' : dUntil === 1 ? '<span class="pill pill-warn">TOMORROW</span>' : (typeof dUntil === 'number' && dUntil > 1) ? `<span class="pill pill-info">in ${dUntil}d</span>` : '';
        return `<div class="cal-row"><div><div class="cal-title">${esc(ev.title)}</div><div class="cal-meta">${esc(ev.source || '')} · ${esc(ev.time ? fmtStamp(ev.time) : fmtDate(ev.date))}</div></div>${badge}</div>`;
      }).join('')
      : '<p class="muted" style="font-size:12.5px">No scheduled releases in the 30-day window.</p>';
    const links = Object.entries(card.links || {}).map(([name, url]) => `<a class="ext-link-pill" href="${esc(safeHref(url))}" target="_blank" rel="noopener noreferrer">${esc(name)} ${SVG_ARROW_UP_RIGHT}</a>`).join('');
    return `<article class="pulse-card" data-card-type="calendar"><div class="card-head"><div><div class="card-kicker"><span>ECONOMIC CALENDAR</span><span>·</span><span>BLS / BEA</span></div><h2 class="card-title">Upcoming Releases</h2></div><span class="pill">${events.length} Events</span></div><div class="cal-list">${rowsHtml}</div>${links ? `<div class="ext-links">${links}</div>` : ''}</article>`;
  }

  function renderEndDropCard() {
    return `<article class="pulse-card end-drop" data-card-type="end"><div class="card-kicker"><span>END OF FEED</span></div><h2 class="card-title">All caught up — ready for fresh ticks?</h2><div class="btn-row"><button type="button" class="btn-primary" data-action="scroll-top">Back to Top</button><button type="button" class="btn-ghost" data-action="fresh-tick">Fresh Tick</button></div></article>`;
  }

  function renderCardHtml(card) {
    switch (card.type) {
      case 'crypto_pulse': return renderCryptoPulseCard(card);
      case 'vibe': return renderVibeCard(card);
      case 'heatmap': return renderHeatmapCard(card);
      case 'ticker': return renderTickerCard(card);
      case 'news': return renderNewsCard(card);
      case 'macro': return renderMacroCard(card);
      case 'portfolio': return renderPortfolioCard(card);
      case 'calendar': return renderCalendarCard(card);
      default: return '';
    }
  }

  function visibleCards() {
    const raw = state.feed?.cards || [];
    if (state.category === 'watchlist') return raw.filter(c => c.type === 'ticker' && state.watchlist.includes(c.symbol));
    return raw;
  }

  function findCardById(id) { return (state.feed?.cards || []).find(c => c.id === id); }
  function findTickerCard(sym) { return (state.feed?.cards || []).find(c => c.type === 'ticker' && c.symbol === sym); }

  function drawChartForCanvas(canvas, animate = true) {
    if (!canvas || !window.AtlasCharts) return;
    const kind = canvas.dataset.chart;
    if (kind === 'ticker') {
      const sym = canvas.dataset.symbol;
      const card = findTickerCard(sym);
      if (!card) return;
      const tf = defaultTfForCard(card);
      let pts = tf === 'LIVE' ? (card.intraday || []) : tf === '1M' ? (card.series_1m || []) : tf === '3M' ? (card.series_3m || []) : (card.series_1y || []);
      const prevClose = tf === 'LIVE' ? card.prev_close : null;
      const isUp = pts.length >= 2 ? (prevClose != null ? pts[pts.length - 1].p >= prevClose : pts[pts.length - 1].p >= pts[0].p) : (card.change_pct ?? 0) >= 0;
      const readout = document.querySelector(`[data-scrub-for="${CSS.escape(sym)}"]`);
      window.AtlasCharts.drawAreaChart(canvas, pts, {
        color: isUp ? '#22c55e' : '#ef4444', prevClose, animate,
        onScrub: pt => { if (readout) readout.textContent = pt ? `${pt.label} · ${fmtPrice(pt.price, card.currency)} ${card.currency || ''}` : 'Hover chart'; },
      });
    } else if (kind === 'yield') {
      const card = findCardById(canvas.dataset.cardId);
      if (card) window.AtlasCharts.drawYieldCurve(canvas, card.yield_curve, card.inverted, { animate });
    } else if (kind === 'donut') {
      const card = findCardById(canvas.dataset.cardId);
      if (card) {
        const slices = (card.holdings || []).filter(h => typeof h.value_eur === 'number' && h.value_eur > 0).map(h => ({ label: h.symbol, value: h.value_eur }));
        window.AtlasCharts.drawDonutChart(canvas, slices, { animate });
      }
    }
  }

  function teardownObservers() {
    if (state.observerActive) { state.observerActive.disconnect(); state.observerActive = null; }
    if (state.observerLazy) { state.observerLazy.disconnect(); state.observerLazy = null; }
  }

  function updateProgress(idx, total) {
    const countEl = $('progress-count'), thumb = $('progress-thumb');
    if (!countEl || !thumb) return;
    if (!total) { countEl.textContent = '0/0'; thumb.style.height = '0%'; return; }
    const clamped = Math.max(0, Math.min(total - 1, idx));
    countEl.textContent = `${clamped + 1}/${total}`;
    const pctHeight = Math.max(12, 100 / total);
    const travel = total > 1 ? (clamped / (total - 1)) * (100 - pctHeight) : 0;
    thumb.style.height = `${pctHeight}%`;
    thumb.style.transform = `translateY(${(travel / pctHeight) * 100}%)`;
  }

  function setupObservers() {
    teardownObservers();
    const feedEl = $('feed');
    if (!feedEl) return;
    const slides = [...feedEl.querySelectorAll('.reel-slide')];
    updateProgress(state.activeIndex, slides.length);

    state.observerLazy = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.querySelectorAll('canvas[data-chart]').forEach(c => {
          if (!c.dataset.drawnOnce) { c.dataset.drawnOnce = '1'; drawChartForCanvas(c, true); }
        });
        state.observerLazy.unobserve(entry.target);
      }
    }, { root: state.mode === 'reel' ? feedEl : null, rootMargin: '320px 0px', threshold: 0.01 });

    slides.forEach((sl, i) => { sl.classList.toggle('is-active', i === state.activeIndex); state.observerLazy.observe(sl); });

    if (state.mode === 'reel') {
      state.observerActive = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            const idx = Number(entry.target.dataset.index);
            if (Number.isFinite(idx)) {
              const changed = state.activeIndex !== idx;
              state.activeIndex = idx;
              slides.forEach((s, i) => s.classList.toggle('is-active', i === idx));
              updateProgress(idx, slides.length);
              if (changed) {
                entry.target.querySelectorAll('canvas[data-chart]').forEach(c => { c.dataset.drawnOnce = '1'; drawChartForCanvas(c, true); });
              }
            }
          }
        }
      }, { root: feedEl, threshold: [0.55] });
      slides.forEach(sl => state.observerActive.observe(sl));
    }
  }

  function renderFeed({ preserveIndex = false } = {}) {
    const feedEl = $('feed');
    if (!feedEl) return;
    const cards = visibleCards();
    if (!cards.length) {
      teardownObservers();
      feedEl.innerHTML = `<div class="reel-slide is-active" data-index="0"><div class="card-stage"><article class="pulse-card end-drop"><h2 class="card-title">No cards in this category.</h2><div class="btn-row"><button type="button" class="btn-primary" data-action="open-search">Manage Universe</button><button type="button" class="btn-ghost" data-cat-jump="for-you">Back to For You</button></div></article></div></div>`;
      updateProgress(0, 1);
      return;
    }

    const slidesHtml = cards.map((card, i) => {
      let html = renderCardHtml(card);
      if (i === 0 && state.mode === 'reel' && cards.length > 1) html = html.replace('</article>', '<div class="swipe-hint" aria-hidden="true">SCROLL / J-K</div></article>');
      return `<div class="reel-slide${i === 0 ? ' is-active' : ''}" data-index="${i}" data-card-id="${esc(card.id)}" ${card.symbol ? `data-slide-symbol="${esc(card.symbol)}"` : ''}><div class="card-stage">${html}</div></div>`;
    });
    if (state.mode === 'reel') slidesHtml.push(`<div class="reel-slide" data-index="${cards.length}" data-card-id="end-of-drop"><div class="card-stage">${renderEndDropCard()}</div></div>`);

    feedEl.innerHTML = slidesHtml.join('');
    if (!preserveIndex) {
      state.activeIndex = 0;
      if (typeof feedEl.scrollTo === 'function') feedEl.scrollTo({ top: 0, behavior: 'instant' });
      feedEl.scrollTop = 0;
      if (state.mode === 'grid') window.scrollTo({ top: 0, behavior: 'auto' });
    }
    setupObservers();
    requestAnimationFrame(() => {
      const initialCount = state.mode === 'reel' ? 2 : Math.min(8, cards.length);
      for (let i = 0; i < initialCount; i++) {
        const slide = feedEl.querySelector(`.reel-slide[data-index="${i}"]`);
        if (slide) slide.querySelectorAll('canvas[data-chart]').forEach(c => { if (!c.dataset.drawnOnce) { c.dataset.drawnOnce = '1'; drawChartForCanvas(c, true); } });
      }
    });
  }

  function scrollToSlide(index, smooth = true) {
    const feedEl = $('feed');
    const slides = [...(feedEl?.querySelectorAll('.reel-slide') || [])];
    if (!slides.length) return;
    const clamped = Math.max(0, Math.min(slides.length - 1, index));
    state.activeIndex = clamped;
    slides[clamped].scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    updateProgress(clamped, slides.length);
  }

  function jumpToSymbol(sym) {
    const targetSym = String(sym || '').toUpperCase();
    const slide = $('feed')?.querySelector(`.reel-slide[data-slide-symbol="${CSS.escape(targetSym)}"]`);
    if (slide) {
      const idx = Number(slide.dataset.index);
      if (state.mode === 'reel' && Number.isFinite(idx)) scrollToSlide(idx, true);
      else slide.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    openTickerSheet(targetSym);
  }

  function applyLiveQuoteToDom(q) {
    if (!q || !q.symbol) return;
    const sym = q.symbol;
    const prevPrice = state.liveMap[sym]?.price ?? findTickerCard(sym)?.price;
    state.liveMap[sym] = q;
    const card = findTickerCard(sym);
    if (card) {
      if (q.price != null) card.price = q.price;
      if (q.prev_close != null) card.prev_close = q.prev_close;
      if (q.change != null) card.change = q.change;
      if (q.change_pct != null) card.change_pct = q.change_pct;
      if (q.currency) card.currency = q.currency;
      if (q.date) card.date = q.date;
      if (q.updated) card.updated = q.updated;
      card.live = Boolean(q.live);
      if (Array.isArray(q.intraday) && q.intraday.length) card.intraday = q.intraday;
    }
    const tone = deltaTone(q.change_pct);
    const direction = (typeof prevPrice === 'number' && typeof q.price === 'number' && q.price !== prevPrice) ? (q.price > prevPrice ? 'up' : 'down') : null;
    document.querySelectorAll(`[data-live-symbol="${CSS.escape(sym)}"]`).forEach(root => {
      const pEl = root.querySelector('[data-live-price]');
      if (pEl && q.price != null) {
        pEl.textContent = fmtPrice(q.price, q.currency);
        if (direction && pEl.classList.contains('price-big')) {
          pEl.classList.remove('flash-up', 'flash-down'); void pEl.offsetWidth;
          pEl.classList.add(direction === 'up' ? 'flash-up' : 'flash-down');
        }
      }
      const dEl = root.querySelector('[data-live-delta]');
      if (dEl) { dEl.textContent = fmtPct(q.change_pct); dEl.classList.remove('pos', 'neg', 'neu'); dEl.classList.add(tone); }
      const aEl = root.querySelector('[data-live-abs]');
      if (aEl) aEl.textContent = fmtSigned(q.change, q.currency);
      const bEl = root.querySelector('[data-live-badge]');
      if (bEl) { bEl.textContent = q.live ? 'LIVE' : fmtDate(q.date); bEl.classList.toggle('pill-pos', Boolean(q.live)); }
    });
    if (card && defaultTfForCard(card) === 'LIVE' && q.intraday?.length >= 2) {
      const canvas = document.querySelector(`canvas[data-chart="ticker"][data-symbol="${CSS.escape(sym)}"]`);
      if (canvas) drawChartForCanvas(canvas, false);
    }
  }

  function connectSSE() {
    if (state.sse) { state.sse.close(); state.sse = null; }
    setLiveState('connecting');
    const es = new EventSource('/api/stream');
    state.sse = es;
    es.onopen = () => setLiveState('live');
    es.onerror = () => setLiveState('offline');
    es.addEventListener('hello', ev => {
      setLiveState('live');
      try {
        const d = JSON.parse(ev.data);
        if (typeof d.market_open === 'boolean') setMarketOpen(d.market_open);
        if (d.alerts_unread != null) setAlertsBadge(d.alerts_unread);
        if (d.live_map && typeof d.live_map === 'object') Object.values(d.live_map).forEach(applyLiveQuoteToDom);
      } catch (_) {}
    });
    es.addEventListener('tick', ev => {
      setLiveState('live');
      try {
        const d = JSON.parse(ev.data);
        if (typeof d.market_open === 'boolean') setMarketOpen(d.market_open);
        if (d.alerts_unread != null) setAlertsBadge(d.alerts_unread);
        if (Array.isArray(d.quotes)) d.quotes.forEach(applyLiveQuoteToDom);
      } catch (_) {}
    });
    es.addEventListener('heartbeat', () => setLiveState('live'));
    es.addEventListener('feed_updated', () => {
      if (Date.now() - state.bootTs < 1500 && !state.feed) return;
      clearTimeout(state.feedUpdatedTimer);
      state.feedUpdatedTimer = setTimeout(() => loadFeed({ preserveIndex: true, silent: true, force: true }), 450);
    });
  }

  async function loadFeed({ preserveIndex = false, silent = false, force = false } = {}) {
    const apiCategory = state.category === 'watchlist' ? 'movers' : state.category;
    if (!force && state.feedInFlightKey === apiCategory) return;
    const reqSeq = ++state.feedRequestSeq;
    state.feedInFlightKey = apiCategory;
    try {
      const data = await api('/api/feed?category=' + encodeURIComponent(apiCategory));
      if (reqSeq !== state.feedRequestSeq) return;
      state.feed = data;
      state.universe = data.universe || [];
      setMarketOpen(data.market_open);
      setAlertsBadge(data.alerts_unread);
      renderTickerTape(data.ticker_tape || []);
      renderFeed({ preserveIndex });
      Object.values(state.liveMap).forEach(applyLiveQuoteToDom);
    } catch (err) {
      if (reqSeq === state.feedRequestSeq && !silent) toast('Failed to load feed: ' + err.message, 'neg');
    } finally {
      if (reqSeq === state.feedRequestSeq) state.feedInFlightKey = null;
    }
  }

  function toggleWatchlist(sym) {
    const clean = String(sym || '').toUpperCase();
    if (!clean) return;
    const exists = state.watchlist.includes(clean);
    state.watchlist = exists ? state.watchlist.filter(s => s !== clean) : [...state.watchlist, clean];
    saveWatchlist();
    document.querySelectorAll(`[data-action="watch"][data-symbol="${CSS.escape(clean)}"]`).forEach(btn => {
      btn.classList.toggle('is-starred', !exists);
      const icon = btn.querySelector('.watch-icon');
      if (icon) icon.innerHTML = !exists ? SVG_STAR_ON : SVG_STAR_OFF;
    });
    toast(exists ? `${clean} removed from Watchlist` : `${clean} added to Watchlist`, exists ? 'info' : 'pos');
    if (state.category === 'watchlist') renderFeed();
  }

  function openSheet(type, kicker, title, html) {
    state.sheetOpen = true; state.sheetType = type;
    $('sheet-kicker').textContent = kicker;
    $('sheet-title').textContent = title;
    $('sheet-body').innerHTML = html;
    $('sheet-backdrop').hidden = false;
  }

  function closeSheet() {
    state.sheetOpen = false; state.sheetType = null;
    $('sheet-backdrop').hidden = true;
    $('sheet-body').innerHTML = '';
  }

  function filterDetailRows(rows, periodKey) {
    if (!Array.isArray(rows) || !rows.length) return [];
    const days = { '1M': 31, '6M': 184, '1Y': 366, '1J': 366, '5Y': 1830, '5J': 1830 }[periodKey] || 366;
    const lastDate = new Date(rows[rows.length - 1].date);
    if (Number.isNaN(lastDate.getTime())) return rows;
    const cutoff = new Date(lastDate.getTime() - days * 86400000).toISOString().slice(0, 10);
    return rows.filter(r => r.date >= cutoff);
  }

  function renderDetailBody(data) {
    const s = data.summary || {}, cur = s.currency || '', tone = deltaTone(s.change_pct);
    const periods = ['1M', '6M', '1Y', '5Y'].map(p => `<button type="button" class="tf-btn ${state.detailPeriod === p ? 'active' : ''}" data-detail-period="${p}">${p}</button>`).join('');
    const stats = data.stats || {}, comp = data.comparison || {}, risk = data.risk?.metrics;
    const newsRows = (data.news?.data || []).slice(0, 10);
    const newsHtml = newsRows.length
      ? `<div class="news-list">${newsRows.map(x => `<div class="news-item"><div class="news-item-top"><span class="muted" style="font-size:11px">${esc(x.publisher || x.source || '')} · ${esc(fmtStamp(x.date))}</span>${sentimentPill(x.sentiment)}</div><a href="${esc(safeHref(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a></div>`).join('')}</div>`
      : '<p class="muted" style="font-size:12.5px">No recent headlines.</p>';

    const chartTarget = s.trade_symbol || s.symbol || '';
    return `<div class="price-hero"><div class="price-main-wrap"><span class="price-big">${esc(fmtPrice(s.price, cur))}</span><span class="price-ccy">${esc(cur)}</span></div>`
      + `<div class="delta-stack"><span class="delta-pill ${tone}">${esc(fmtPct(s.change_pct))}</span></div></div>`
      + `<div class="sheet-action-bar">`
      + `<a href="/charts?symbol=${encodeURIComponent(chartTarget)}" class="btn-primary">${SVG_TRADE}<span>Chart</span></a>`
      + `<a href="/terminal?symbol=${encodeURIComponent(s.symbol || '')}" class="btn-ghost">${SVG_TERMINAL}<span>Open Terminal</span></a>`
      + `<button type="button" class="btn-ghost" data-action="alert" data-symbol="${esc(s.symbol || '')}">${SVG_ALERT}<span>Set Alert</span></button>`
      + `</div>`
      + `<div class="tf-bar"><div class="tf-pills">${periods}</div><button type="button" class="tf-btn ${state.detailMa ? 'active' : ''}" id="detail-ma-btn">MA50 / MA200</button><span class="scrub-readout" id="detail-scrub">Hover chart</span></div>`
      + `<div class="chart-box chart-tall"><canvas id="detail-price-chart"></canvas></div>`
      + `<div class="bento-3"><div class="mini-stat"><small>52W Low</small><strong>${esc(fmtPrice(stats.low52, cur))}</strong></div><div class="mini-stat"><small>52W High</small><strong>${esc(fmtPrice(stats.high52, cur))}</strong></div><div class="mini-stat"><small>1Y vs URTH</small><strong class="${comp.error ? '' : (comp.beat ? 'pos' : 'neg')}">${comp.error ? 'N/A' : esc(fmtPct(comp.diff))}</strong></div></div>`
      + (risk ? `<div class="sheet-section"><h3>Risk · 252d</h3><div class="bento-3"><div class="mini-stat"><small>Annual Return</small><strong>${esc(fmtPct(risk.annual_return * 100))}</strong></div><div class="mini-stat"><small>Volatility p.a.</small><strong>${esc(fmtPct(risk.volatility * 100, false))}</strong></div><div class="mini-stat"><small>Sharpe</small><strong>${esc(risk.sharpe != null ? fmt2.format(risk.sharpe) : 'N/A')}</strong></div></div></div>` : '')
      + `<div class="sheet-section"><h3>Headlines (${newsRows.length})</h3>${newsHtml}</div>`;
  }

  function drawDetailCharts(data) {
    if (!window.AtlasCharts) return;
    const priceCanvas = $('detail-price-chart');
    if (priceCanvas) {
      const rows = filterDetailRows(data.prices?.data || [], state.detailPeriod);
      const s = data.summary || {};
      const isUp = rows.length >= 2 ? rows[rows.length - 1].close >= rows[0].close : true;
      window.AtlasCharts.drawAreaChart(priceCanvas, rows, {
        color: isUp ? '#22c55e' : '#ef4444', showMa: state.detailMa,
        onScrub: pt => { const el = $('detail-scrub'); if (el) el.textContent = pt ? `${pt.label} · ${fmtPrice(pt.price, s.currency)} ${s.currency || ''}` : 'Hover chart'; },
      });
    }
  }

  async function openTickerSheet(sym) {
    const clean = String(sym || '').toUpperCase();
    if (!clean) return;
    state.sheetSymbol = clean;
    openSheet('detail', 'INSTRUMENT INSPECT', clean, '<p class="muted" style="font-size:12.5px">Loading instrument telemetry…</p>');
    try {
      const data = await api('/api/ticker/' + encodeURIComponent(clean));
      if (!state.sheetOpen || state.sheetType !== 'detail') return;
      state.detailCache = data;
      $('sheet-kicker').textContent = `${data.summary?.region || ''} · ${mapInstrumentType(data.summary?.type)} · ${data.summary?.live ? 'LIVE' : fmtDate(data.summary?.date)}`;
      $('sheet-title').textContent = `${clean} — ${data.summary?.name || clean}`;
      $('sheet-body').innerHTML = renderDetailBody(data);
      requestAnimationFrame(() => requestAnimationFrame(() => drawDetailCharts(data)));
    } catch (err) {
      $('sheet-body').innerHTML = `<p class="neg" style="font-size:12.5px">Error: ${esc(err.message)}</p>`;
    }
  }

  function renderUniverseList(query = '') {
    const q = query.trim().toLowerCase();
    const list = state.universe.filter(t => !q || t.symbol.toLowerCase().includes(q) || (t.name || '').toLowerCase().includes(q));
    if (!list.length) return '<p class="muted" style="font-size:12.5px">No matching instruments in universe.</p>';
    return list.map(t => `<div class="universe-row"><div><strong class="atlas-num">${esc(t.symbol)}</strong> <span class="muted" style="font-size:12px">${esc(t.name)}</span><div class="muted" style="font-size:10.5px">${esc(t.region)} · ${esc(mapInstrumentType(t.type))}</div></div><div class="chip-row"><button type="button" class="pill pill-info pill-action" data-jump-close="${esc(t.symbol)}">Show</button><button type="button" class="pill pill-action" data-open-detail="${esc(t.symbol)}">Inspect</button>${!CORE_SYMBOLS.has(t.symbol) ? `<button type="button" class="icon-del" data-remove-sym="${esc(t.symbol)}" aria-label="Remove ${esc(t.symbol)}">${SVG_CLOSE}</button>` : ''}</div></div>`).join('');
  }

  function openSearchSheet() {
    openSheet('search', 'UNIVERSE MANAGEMENT', 'Find or Add Ticker', `<div class="sheet-section"><input id="search-input" class="pulse-input" type="search" placeholder="Filter Pulse universe…" autocomplete="off"><div id="universe-list" class="universe-list">${renderUniverseList()}</div></div><div class="sheet-section"><h3>Add Custom Ticker (US / DE / Crypto)</h3><form id="add-ticker-form" class="pulse-form"><div class="pulse-field"><label for="add-symbol-input">Ticker Symbol</label><input id="add-symbol-input" class="pulse-input" placeholder="e.g. TSLA or BTC-USD" required autocomplete="off"></div><div class="pulse-field" style="justify-content:flex-end"><button type="submit" class="btn-primary" id="add-submit-btn">+ Add Ticker</button></div></form></div>`);
    setTimeout(() => $('search-input')?.focus(), 40);
  }

  function guessCurrency(sym) {
    const card = findTickerCard(sym);
    if (card?.currency === 'EUR' || card?.currency === 'USD') return card.currency;
    const inst = state.universe.find(t => t.symbol === sym);
    if (inst?.region === 'DE' || String(sym).endsWith('.DE')) return 'EUR';
    return 'USD';
  }

  async function openAlertsSheet(defaultSym) {
    const sym = defaultSym || state.universe[0]?.symbol || 'AAPL';
    openSheet('alerts', 'PRICE ALERTS', 'Manage Alerts', '<p class="muted" style="font-size:12.5px">Loading alerts…</p>');
    try {
      const data = await api('/api/alerts');
      if (!state.sheetOpen || state.sheetType !== 'alerts') return;
      setAlertsBadge(data.unread);
      const opts = state.universe.map(t => `<option value="${esc(t.symbol)}" ${t.symbol === sym ? 'selected' : ''}>${esc(t.symbol)} · ${esc(t.name)}</option>`).join('');
      const cur = guessCurrency(sym);
      const listHtml = (data.alerts || []).length
        ? data.alerts.map(a => `<div class="universe-row"><div><strong class="atlas-num">${esc(a.symbol)} ${a.direction === 'above' ? '≥' : '≤'} ${esc(fmtPrice(a.target, a.currency))} ${esc(a.currency)}</strong><div class="muted atlas-num" style="font-size:11px">Current: ${esc(fmtPrice(a.quote?.price, a.quote?.currency))} ${esc(a.quote?.currency || '')}</div></div><div class="chip-row">${a.triggered ? (a.acknowledged ? '<span class="pill">Acknowledged</span>' : '<span class="pill pill-neg">TRIGGERED</span>') : '<span class="pill pill-pos">Active</span>'}${a.triggered && !a.acknowledged ? `<button type="button" class="pill pill-info pill-action" data-ack-alert="${a.id}">Ack</button>` : ''}<button type="button" class="icon-del" data-del-alert="${a.id}" aria-label="Delete alert">${SVG_CLOSE}</button></div></div>`).join('')
        : '<p class="muted" style="font-size:12.5px">No alerts configured yet.</p>';
      $('sheet-body').innerHTML = `<div class="sheet-section"><h3>Create Price Alert</h3><form id="alert-form" class="pulse-form"><div class="pulse-field"><label>Instrument</label><select name="symbol" id="alert-sym-sel" class="pulse-select">${opts}</select></div><div class="pulse-field"><label>Condition</label><select name="direction" class="pulse-select"><option value="above">Price ≥ Target</option><option value="below">Price ≤ Target</option></select></div><div class="pulse-field"><label>Target Price</label><input name="target" class="pulse-input" inputmode="decimal" placeholder="e.g. 250.00" required></div><div class="pulse-field"><label>Currency</label><select name="currency" id="alert-ccy-sel" class="pulse-select"><option value="USD" ${cur === 'USD' ? 'selected' : ''}>USD</option><option value="EUR" ${cur === 'EUR' ? 'selected' : ''}>EUR</option></select></div><div class="pulse-field full"><button type="submit" class="btn-primary">Save Alert</button></div></form></div><div class="sheet-section"><h3>Configured Alerts (${data.alerts?.length || 0})</h3><div class="universe-list">${listHtml}</div></div>`;
    } catch (err) { $('sheet-body').innerHTML = `<p class="neg" style="font-size:12.5px">Error: ${esc(err.message)}</p>`; }
  }

  function openHoldingSheet() {
    const eligible = state.universe.filter(t => ['Aktie', 'ETF', 'Krypto', 'Rohstoff', 'Equity', 'Crypto', 'Commodity'].includes(t.type));
    const source = eligible.length ? eligible : state.universe;
    const opts = source.map(t => `<option value="${esc(t.symbol)}">${esc(t.symbol)} · ${esc(t.name)}</option>`).join('');
    openSheet('holding', 'PORTFOLIO · EUR', 'Add Position', `<form id="holding-form" class="pulse-form"><div class="pulse-field full"><label>Instrument</label><select name="symbol" class="pulse-select">${opts}</select></div><div class="pulse-field"><label>Quantity</label><input name="quantity" class="pulse-input" inputmode="decimal" required></div><div class="pulse-field"><label>Total Cost Basis (EUR)</label><input name="cost_eur" class="pulse-input" inputmode="decimal" required></div><div class="pulse-field full"><button type="submit" class="btn-primary">+ Save Position</button></div></form>`);
  }

  function parseDecimal(raw) {
    const num = Number(String(raw || '').trim().replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) throw new Error('Please enter a valid positive number.');
    return num;
  }

  async function triggerRefresh() {
    if (state.refreshing) return;
    state.refreshing = true;
    $('refresh-btn')?.classList.add('is-spinning');
    try {
      await api('/api/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'all' }) });
      toast('Background feed refresh started', 'pos');
      await loadFeed({ preserveIndex: true, silent: true });
    } catch (err) { toast('Refresh failed: ' + err.message, 'neg'); }
    finally { state.refreshing = false; $('refresh-btn')?.classList.remove('is-spinning'); }
  }

  function activeTickerSymbol() {
    const cards = visibleCards();
    return cards[state.activeIndex]?.symbol || cards.find(c => c.type === 'ticker')?.symbol || null;
  }

  function bindEvents() {
    $('search-btn')?.addEventListener('click', openSearchSheet);
    $('alerts-btn')?.addEventListener('click', () => openAlertsSheet(activeTickerSymbol()));
    $('refresh-btn')?.addEventListener('click', triggerRefresh);
    $('mode-grid-btn')?.addEventListener('click', () => applyMode('grid'));
    $('mode-reel-btn')?.addEventListener('click', () => applyMode('reel'));

    $('cat-bar')?.addEventListener('click', e => {
      const btn = e.target.closest('.cat-pill');
      if (!btn) return;
      const cat = btn.dataset.cat;
      if (!cat || cat === state.category) return;
      state.category = cat; state.activeIndex = 0;
      const feedEl = $('feed');
      if (feedEl) { feedEl.scrollTop = 0; }
      document.querySelectorAll('#cat-bar .cat-pill').forEach(p => p.classList.toggle('active', p === btn));
      if (cat === 'watchlist') { if (state.feed) renderFeed(); else loadFeed(); }
      else loadFeed();
    });

    $('ticker-tape')?.addEventListener('click', e => { const item = e.target.closest('[data-jump-symbol]'); if (item) jumpToSymbol(item.dataset.jumpSymbol); });

    $('feed')?.addEventListener('click', e => {
      const tfBtn = e.target.closest('[data-tf]');
      if (tfBtn) {
        const sym = tfBtn.dataset.symbol, mode = tfBtn.dataset.tf, card = findTickerCard(sym);
        if (mode === 'LIVE' && (!card?.intraday || card.intraday.length < 2)) { toast('Intraday bars not yet available', 'info'); return; }
        state.cardTf[sym] = mode;
        tfBtn.closest('.tf-pills')?.querySelectorAll('.tf-btn').forEach(b => b.classList.toggle('active', b === tfBtn));
        const canvas = document.querySelector(`canvas[data-chart="ticker"][data-symbol="${CSS.escape(sym)}"]`);
        if (canvas) drawChartForCanvas(canvas);
        return;
      }
      const jump = e.target.closest('[data-jump-symbol]');
      if (jump) { jumpToSymbol(jump.dataset.jumpSymbol); return; }
      const detailBtn = e.target.closest('[data-open-detail]');
      if (detailBtn) { openTickerSheet(detailBtn.dataset.openDetail); return; }
      const delH = e.target.closest('[data-del-holding]');
      if (delH) {
        api('/api/portfolio/' + encodeURIComponent(delH.dataset.delHolding), { method: 'DELETE' }).then(() => { toast('Position removed', 'info'); return loadFeed({ preserveIndex: true, silent: true }); }).catch(err => toast(err.message, 'neg'));
        return;
      }
      const catJump = e.target.closest('[data-cat-jump]');
      if (catJump) { document.querySelector(`#cat-bar [data-cat="${CSS.escape(catJump.dataset.catJump)}"]`)?.click(); return; }
      const actBtn = e.target.closest('[data-action]');
      if (!actBtn) return;
      const act = actBtn.dataset.action, sym = actBtn.dataset.symbol;
      if (act === 'watch') toggleWatchlist(sym);
      else if (act === 'detail') openTickerSheet(sym);
      else if (act === 'alert') openAlertsSheet(sym);
      else if (act === 'add-holding') openHoldingSheet();
      else if (act === 'open-search') openSearchSheet();
      else if (act === 'scroll-top') scrollToSlide(0, true);
      else if (act === 'fresh-tick') triggerRefresh();
    });

    $('sheet-close')?.addEventListener('click', closeSheet);
    $('sheet-backdrop')?.addEventListener('click', e => { if (e.target === $('sheet-backdrop')) closeSheet(); });
    $('sheet-body')?.addEventListener('click', e => {
      const pBtn = e.target.closest('[data-detail-period]');
      if (pBtn && state.detailCache) { state.detailPeriod = pBtn.dataset.detailPeriod; $('sheet-body').querySelectorAll('[data-detail-period]').forEach(b => b.classList.toggle('active', b === pBtn)); drawDetailCharts(state.detailCache); return; }
      if (e.target.closest('#detail-ma-btn') && state.detailCache) { state.detailMa = !state.detailMa; $('detail-ma-btn')?.classList.toggle('active', state.detailMa); drawDetailCharts(state.detailCache); return; }
      const alertBtn = e.target.closest('[data-action="alert"]');
      if (alertBtn) { openAlertsSheet(alertBtn.dataset.symbol); return; }
      const jumpClose = e.target.closest('[data-jump-close]');
      if (jumpClose) { closeSheet(); jumpToSymbol(jumpClose.dataset.jumpClose); return; }
      const openDet = e.target.closest('[data-open-detail]');
      if (openDet) { openTickerSheet(openDet.dataset.openDetail); return; }
      const remSym = e.target.closest('[data-remove-sym]');
      if (remSym) {
        const sym = remSym.dataset.removeSym;
        api('/api/universe/' + encodeURIComponent(sym), { method: 'DELETE' }).then(() => { toast(`${sym} removed`, 'info'); state.universe = state.universe.filter(t => t.symbol !== sym); $('universe-list').innerHTML = renderUniverseList($('search-input')?.value || ''); loadFeed({ preserveIndex: true, silent: true }); }).catch(err => toast(err.message, 'neg'));
        return;
      }
      const ackBtn = e.target.closest('[data-ack-alert]');
      if (ackBtn) { api('/api/alerts/' + encodeURIComponent(ackBtn.dataset.ackAlert) + '/ack', { method: 'POST' }).then(() => openAlertsSheet(state.sheetSymbol)).catch(err => toast(err.message, 'neg')); return; }
      const delAlert = e.target.closest('[data-del-alert]');
      if (delAlert) api('/api/alerts/' + encodeURIComponent(delAlert.dataset.delAlert), { method: 'DELETE' }).then(() => openAlertsSheet(state.sheetSymbol)).catch(err => toast(err.message, 'neg'));
    });

    $('sheet-body')?.addEventListener('input', e => { if (e.target.id === 'search-input') $('universe-list').innerHTML = renderUniverseList(e.target.value); });
    $('sheet-body')?.addEventListener('submit', async e => {
      e.preventDefault();
      const form = e.target;
      if (form.id === 'add-ticker-form') {
        const sym = ($('add-symbol-input')?.value || '').trim().toUpperCase();
        if (!sym) return;
        try {
          const res = await api('/api/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: sym }) });
          if (!res.ok) throw new Error(res.error);
          toast(`${res.symbol} added to universe`, 'pos');
          await loadFeed({ preserveIndex: true, silent: true });
          closeSheet();
        } catch (err) { toast(err.message, 'neg'); }
      } else if (form.id === 'alert-form') {
        try {
          const fd = new FormData(form);
          const payload = { symbol: String(fd.get('symbol')), direction: String(fd.get('direction')), target: parseDecimal(fd.get('target')), currency: String(fd.get('currency')) };
          await api('/api/alerts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          toast(`Alert created for ${payload.symbol}`, 'pos');
          openAlertsSheet(payload.symbol);
        } catch (err) { toast(err.message, 'neg'); }
      } else if (form.id === 'holding-form') {
        try {
          const fd = new FormData(form);
          const costEur = Number(String(fd.get('cost_eur') || '').trim().replace(',', '.'));
          const payload = { symbol: String(fd.get('symbol')), quantity: parseDecimal(fd.get('quantity')), cost_eur: costEur };
          await api('/api/portfolio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          toast(`${payload.symbol} saved to portfolio`, 'pos'); closeSheet(); await loadFeed({ preserveIndex: true, silent: true });
        } catch (err) { toast(err.message, 'neg'); }
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && state.sheetOpen) { closeSheet(); return; }
      const cmdOpen = $('atlas-cmd-backdrop') && !$('atlas-cmd-backdrop').hidden;
      const tag = document.activeElement?.tagName;
      if (cmdOpen || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); openSearchSheet(); return; }
      if (state.sheetOpen) return;
      if (e.key === 'd' || e.key === 'D') { const sym = activeTickerSymbol(); if (sym) openTickerSheet(sym); }
      else if (e.key === 'l' || e.key === 'L') { const sym = activeTickerSymbol(); if (sym) toggleWatchlist(sym); }
      else if (state.mode === 'reel') {
        if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J' || e.key === ' ') { e.preventDefault(); scrollToSlide(state.activeIndex + 1, true); }
        else if (e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K') { e.preventDefault(); scrollToSlide(state.activeIndex - 1, true); }
      }
    });
  }

  function boot() {
    if (window.AtlasShell && typeof window.AtlasShell.init === 'function') {
      window.AtlasShell.init({
        activePage: 'pulse',
        onSearchSelect: item => {
          if (!item || !item.symbol) return false;
          const inUniverse = state.universe.some(u => u.symbol === item.symbol) || Boolean(findTickerCard(item.symbol));
          if (item.category === 'tradfi' || inUniverse) {
            openTickerSheet(item.symbol);
            return true;
          }
          return false;
        },
      });
    }
    applyMode(state.mode);
    bindEvents();
    loadFeed();
    connectSSE();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
