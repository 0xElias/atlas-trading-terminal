'use strict';

(() => {
  const CORE_SYMBOLS = new Set(['SPY', 'URTH', 'EURUSD=X']);
  const BERLIN_TZ = 'Europe/Berlin';
  const WATCH_KEY = 'atlas.watchlist';
  const MODE_KEY = 'atlas.pulse.mode';

  const fmt2 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt4 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const fmtInt = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });

  const state = {
    category: 'for-you',
    mode: localStorage.getItem(MODE_KEY) === 'grid' ? 'grid' : 'reel',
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
    detailPeriod: '1J',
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
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'n. v.';
    if (ccy === 'USD' && Math.abs(val) < 10) return fmt4.format(val);
    if (Math.abs(val) < 5) return fmt4.format(val);
    return fmt2.format(val);
  }

  function fmtPct(val, signed = true) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'n. v.';
    const prefix = signed && val > 0 ? '+' : '';
    return prefix + fmt2.format(val) + ' %';
  }

  function fmtSigned(val, ccy) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'n. v.';
    const prefix = val > 0 ? '+' : '';
    return prefix + fmtPrice(val, ccy);
  }

  function fmtMoneyEur(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'n. v.';
    return fmt2.format(val) + ' €';
  }

  function fmtCompact(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'n. v.';
    const abs = Math.abs(val);
    if (abs >= 1e9) return fmt2.format(val / 1e9) + ' Mrd.';
    if (abs >= 1e6) return fmt2.format(val / 1e6) + ' Mio.';
    if (abs >= 1e3) return fmt2.format(val / 1e3) + ' Tsd.';
    return fmt2.format(val);
  }

  function fmtDate(val) {
    if (!val) return '—';
    const dt = new Date(val);
    if (Number.isNaN(dt.getTime())) return String(val);
    return new Intl.DateTimeFormat('de-DE', { timeZone: BERLIN_TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).format(dt);
  }

  function fmtStamp(val) {
    if (!val) return '—';
    const dt = new Date(val);
    if (Number.isNaN(dt.getTime())) return String(val);
    return new Intl.DateTimeFormat('de-DE', { timeZone: BERLIN_TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(dt);
  }

  function deltaTone(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return 'neu';
    if (val > 0) return 'pos';
    if (val < 0) return 'neg';
    return 'neu';
  }

  function toast(msg, tone = '') {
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

  function startClock() {
    const el = $('berlin-clock');
    if (!el) return;
    const fmt = new Intl.DateTimeFormat('de-DE', { timeZone: BERLIN_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const tick = () => { el.textContent = fmt.format(new Date()) + ' BER'; };
    tick();
    setInterval(tick, 1000);
  }

  function setMarketOpen(isOpen) {
    const badge = $('market-badge');
    if (!badge) return;
    badge.textContent = isOpen ? 'OPEN' : 'CLOSED';
    badge.classList.toggle('is-open', Boolean(isOpen));
    badge.classList.toggle('is-closed', !isOpen);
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
    state.mode = mode === 'grid' ? 'grid' : 'reel';
    localStorage.setItem(MODE_KEY, state.mode);
    document.body.classList.toggle('mode-reel', state.mode === 'reel');
    document.body.classList.toggle('mode-grid', state.mode === 'grid');
    const lbl = $('mode-label');
    if (lbl) lbl.textContent = state.mode === 'reel' ? 'REEL' : 'GRID';
    if (state.feed) renderFeed();
  }

  function renderTickerTape(items) {
    const track = $('tape-track');
    if (!track) return;
    if (!items || !items.length) {
      track.innerHTML = '<span class="tape-skeleton">Keine Ticker im Universum</span>';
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
      const err = sent?.error || 'Unbewertet';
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
    const listRows = state.category === 'xstocks'
      ? xstocks.map(x => `<a class="crypto-row" href="/trade?symbol=${encodeURIComponent(x.symbol)}">`
          + `<div><strong>${esc(x.symbol)}</strong> <span class="muted" style="font-size:11px">${esc(x.name)}</span></div>`
          + `<div style="text-align:right"><strong>$${esc(fmtPrice(x.usd_price, 'USD'))}</strong> `
          + `<span class="${deltaTone(x.basis_pct)}" style="font-size:11px">${x.basis_pct != null ? 'Basis ' + fmtPct(x.basis_pct) : esc(fmtPct(x.change_24h))}</span></div>`
          + `</a>`).join('')
      : perps.map(p => `<a class="crypto-row" href="/trade?symbol=${encodeURIComponent(p.symbol)}">`
          + `<div><strong>${esc(p.symbol)}</strong> <span class="muted" style="font-size:11px">8h FR ${p.funding_8h_pct != null ? p.funding_8h_pct.toFixed(4) + '%' : '—'}</span></div>`
          + `<div style="text-align:right"><strong>$${esc(fmtPrice(p.price, 'USD'))}</strong> `
          + `<span class="${deltaTone(p.change_24h_pct)}" style="font-size:11px">${esc(fmtPct(p.change_24h_pct))}</span></div>`
          + `</a>`).join('');

    return `<article class="glass-card" data-accent="cyan" data-card-type="crypto_pulse">`
      + `<div class="card-head">`
      + `<div><div class="card-kicker"><span>JUPITER &amp; DERIVATIVES</span><span>·</span><span>24/7 LIVE</span></div>`
      + `<h2 class="card-title">${state.category === 'xstocks' ? 'Solana xStocks (24/7)' : 'Crypto &amp; Perps Pulse'}</h2></div>`
      + `<a href="/trade" class="pill pill-cyan">Trade Terminal ↗</a>`
      + `</div>`
      + `<div class="bento-3">`
      + `<div class="mini-stat"><small>Market Cap</small><strong>${g.total_market_cap_usd ? '$' + esc(fmtCompact(g.total_market_cap_usd)) : '—'}</strong></div>`
      + `<div class="mini-stat"><small>BTC Dom.</small><strong>${g.btc_dominance_pct != null ? esc(fmt2.format(g.btc_dominance_pct)) + '%' : '—'}</strong></div>`
      + `<div class="mini-stat"><small>Fear &amp; Greed</small><strong>${g.fear_greed_value != null ? esc(g.fear_greed_value + ' · ' + g.fear_greed_label) : '—'}</strong></div>`
      + `</div>`
      + `<div class="crypto-list">${listRows || '<p class="muted">Keine Live-Crypto-Daten.</p>'}</div>`
      + `</article>`;
  }

  function renderVibeCard(card) {
    const m = card.mood || {};
    const total = (m.advancers || 0) + (m.decliners || 0);
    const advPct = total > 0 ? (m.advancers / total) * 100 : 50;
    const decPct = total > 0 ? 100 - advPct : 50;
    const toneClass = m.tone === 'bull' ? 'pos' : m.tone === 'bear' ? 'neg' : '';
    const moverCard = (label, item, cls, idx) => {
      if (!item) return `<div class="mini-stat vibe-spotlight" style="--i:${idx}"><small>${esc(label)}</small><strong>n. v.</strong></div>`;
      return `<button type="button" class="mini-stat clickable vibe-spotlight" style="--i:${idx}" data-jump-symbol="${esc(item.symbol)}">`
        + `<small>${esc(label)}</small><strong class="mover-line"><span>${esc(item.symbol)}</span><span class="${cls} mover-pct">${esc(fmtPct(item.change_pct))}</span></strong>`
        + `<span class="muted" style="font-size:11px">${esc(item.name || '')}</span></button>`;
    };
    return `<article class="glass-card" data-accent="${esc(card.accent || 'violet')}" data-card-type="vibe">`
      + `<div class="card-head"><div><div class="card-kicker"><span>MARKET VIBE</span><span>·</span><span>${card.market_open ? 'SESSION LIVE' : 'AFTER HOURS / 24/7'}</span></div>`
      + `<h2 class="card-title">Puls der Märkte</h2></div><span class="pill pill-cyan">${card.live_count || 0}/${card.total_symbols || 0} Live</span></div>`
      + `<div class="vibe-hero"><div><div class="vibe-score-num ${toneClass}">${m.score > 0 ? '+' : ''}${m.score ?? '—'}</div>`
      + `<div class="vibe-label">${esc(m.emoji || '⚡')} ${esc(m.label || 'NEUTRAL')}</div></div>`
      + `<div class="chip-row" style="justify-content:flex-end">`
      + `<span class="metric-chip"><small>VIX</small><strong>${esc(fmtPrice(m.vix))}</strong></span>`
      + `<span class="metric-chip"><small>SPY</small><strong class="${deltaTone(m.spy_pct)}">${esc(fmtPct(m.spy_pct))}</strong></span>`
      + `<span class="metric-chip"><small>DAX</small><strong class="${deltaTone(m.dax_pct)}">${esc(fmtPct(m.dax_pct))}</strong></span>`
      + `<span class="metric-chip"><small>2s10s</small><strong class="${m.spread_2s10s < 0 ? 'neg' : 'pos'}">${m.spread_2s10s != null ? esc(fmtSigned(m.spread_2s10s)) : 'n. v.'}</strong></span>`
      + `</div></div>`
      + `<div><div class="range-labels"><span class="pos">▲ ${m.advancers || 0} Gewinner</span><span class="neg">${m.decliners || 0} Verlierer ▼</span></div>`
      + `<div class="adv-dec-bar" style="margin-top:5px"><div class="adv-fill" style="width:${advPct.toFixed(1)}%"></div><div class="dec-fill" style="width:${decPct.toFixed(1)}%"></div></div></div>`
      + `<div class="bento-2">${moverCard('Top Gainer', m.top_gainer, 'pos', 0)}${moverCard('Top Loser', m.top_loser, 'neg', 1)}</div>`
      + `</article>`;
  }

  function renderHeatmapCard(card) {
    const items = card.items || [];
    const tiles = items.map((it, idx) => {
      const pct = it.change_pct;
      const tone = deltaTone(pct);
      const strength = typeof pct === 'number' ? Math.min(0.42, 0.08 + Math.abs(pct) * 0.06) : 0.04;
      const bg = tone === 'pos' ? `rgba(0, 245, 155, ${strength.toFixed(2)})` : tone === 'neg' ? `rgba(255, 59, 107, ${strength.toFixed(2)})` : 'rgba(255, 255, 255, 0.04)';
      return `<button type="button" class="heat-tile" style="--i:${idx};background:${bg}" data-jump-symbol="${esc(it.symbol)}" data-live-symbol="${esc(it.symbol)}">`
        + `<span class="heat-sym">${esc(it.symbol)}</span><span class="heat-pct ${tone}" data-live-delta>${esc(fmtPct(pct))}</span>`
        + `<span class="heat-price" data-live-price>${esc(fmtPrice(it.price, it.currency))}</span></button>`;
    }).join('');
    const gainers = (card.gainers || []).slice(0, 2).map((g, i) => `<span class="pill pill-pos" style="--i:${i}">${esc(g.symbol)} ${esc(fmtPct(g.change_pct))}</span>`).join('');
    const losers = (card.losers || []).slice(0, 2).map((l, i) => `<span class="pill pill-neg" style="--i:${i + 2}">${esc(l.symbol)} ${esc(fmtPct(l.change_pct))}</span>`).join('');
    return `<article class="glass-card" data-accent="${esc(card.accent || 'emerald')}" data-card-type="heatmap">`
      + `<div class="card-head"><div><div class="card-kicker"><span>MOVERS HEATMAP</span><span>·</span><span>${items.length} TITEL</span></div>`
      + `<h2 class="card-title">Universum im Überblick</h2></div><div class="chip-row heatmap-pills">${gainers}${losers}</div></div>`
      + `<div class="heatmap-grid">${tiles}</div></article>`;
  }

  function defaultTfForCard(card) {
    if (state.cardTf[card.symbol]) return state.cardTf[card.symbol];
    return (card.intraday && card.intraday.length >= 2) ? 'LIVE' : '1M';
  }

  function renderTickerCard(card) {
    const sym = card.symbol;
    const tone = deltaTone(card.change_pct);
    const tf = defaultTfForCard(card);
    const starred = state.watchlist.includes(sym);
    const tagsHtml = (card.tags || []).slice(0, 4).map(t => {
      const cls = t === 'LIVE' ? 'pill-pos' : t === 'BIG MOVE' ? 'pill-gold' : t === '52W HIGH' ? 'pill-cyan' : '';
      return `<span class="pill ${cls}">${esc(t)}</span>`;
    }).join('');

    const tfs = ['LIVE', '1M', '3M', '1J'].map(mode => {
      const disabled = mode === 'LIVE' && (!card.intraday || card.intraday.length < 2);
      return `<button type="button" class="tf-btn ${tf === mode ? 'active' : ''}" data-tf="${mode}" data-symbol="${esc(sym)}" ${disabled ? 'title="Intraday-Bars noch nicht geladen"' : ''}>${mode}</button>`;
    }).join('');

    const rangeHtml = (card.low52 != null && card.high52 != null && card.high52_pos != null)
      ? `<div class="range-52w"><div class="range-labels"><span>52W Low: ${esc(fmtPrice(card.low52, card.currency))}</span><span>${fmtInt.format(card.high52_pos)}%</span><span>52W High: ${esc(fmtPrice(card.high52, card.currency))}</span></div><div class="range-track"><div class="range-fill" style="width:${card.high52_pos.toFixed(1)}%"></div><div class="range-dot" style="left:${card.high52_pos.toFixed(1)}%"></div></div></div>`
      : '';

    const chips = [];
    if (card.vs_world && typeof card.vs_world.diff === 'number') {
      chips.push(`<span class="metric-chip"><small>vs URTH (1J)</small><strong class="${card.vs_world.beat ? 'pos' : 'neg'}">${esc(fmtPct(card.vs_world.diff))}</strong></span>`);
    }
    if (card.ma_signal) {
      chips.push(`<span class="metric-chip"><small>Trend</small><strong class="${card.ma_signal === 'GOLDEN CROSS' ? 'pos' : 'neg'}">${esc(card.ma_signal)}</strong></span>`);
    }
    if (card.risk?.volatility != null) chips.push(`<span class="metric-chip"><small>Vola</small><strong>${esc(fmtPct(card.risk.volatility * 100, false))}</strong></span>`);
    if (card.risk?.sharpe != null) chips.push(`<span class="metric-chip"><small>Sharpe</small><strong>${esc(fmt2.format(card.risk.sharpe))}</strong></span>`);
    if (card.risk?.max_drawdown != null) chips.push(`<span class="metric-chip"><small>Max DD</small><strong class="neg">${esc(fmtPct(card.risk.max_drawdown * 100))}</strong></span>`);

    const hl = card.latest_headline;
    const headlineHtml = hl
      ? `<div class="headline-teaser"><a href="${esc(safeHref(hl.url))}" target="_blank" rel="noopener noreferrer">${esc(hl.title)}</a><div class="headline-meta"><span>${esc(hl.publisher || hl.source || 'News')} · ${esc(fmtStamp(hl.date))}</span>${sentimentPill(hl.sentiment)}</div></div>`
      : '';

    const cardHtml = `<article class="glass-card" data-accent="${esc(card.accent || 'emerald')}" data-card-type="ticker" data-live-symbol="${esc(sym)}">`
      + `<div class="card-head"><div><div class="card-kicker">${tagsHtml}</div><h2 class="card-title">${esc(sym)}</h2><div class="card-sub">${esc(card.name)}</div></div>`
      + `<span class="pill ${card.live ? 'pill-pos' : ''}" data-live-badge>${card.live ? '● LIVE' : esc(fmtDate(card.date))}</span></div>`
      + `<div class="price-hero"><div class="price-main-wrap"><span class="price-big" data-live-price>${esc(fmtPrice(card.price, card.currency))}</span><span class="price-ccy">${esc(card.currency || '')}</span></div>`
      + `<div class="delta-stack"><span class="delta-pill ${tone}" data-live-delta>${esc(fmtPct(card.change_pct))}</span><span class="delta-abs" data-live-abs>${esc(fmtSigned(card.change, card.currency))}</span></div></div>`
      + `<div class="tf-bar"><div class="tf-pills">${tfs}</div><span class="scrub-readout" data-scrub-for="${esc(sym)}">Hover/Touch Chart</span></div>`
      + `<div class="chart-box"><canvas data-chart="ticker" data-symbol="${esc(sym)}"></canvas></div>`
      + rangeHtml + (chips.length ? `<div class="chip-row">${chips.join('')}</div>` : '') + headlineHtml
      + (card.error ? `<div class="muted" style="font-size:11px">Hinweis: ${esc(card.error)}</div>` : '') + `</article>`;

    const tradeTarget = card.trade_symbol || sym;
    const railHtml = `<div class="action-rail" aria-label="Aktionen für ${esc(sym)}">`
      + `<a class="rail-btn is-trade" href="/trade?symbol=${encodeURIComponent(tradeTarget)}" title="Auf Jupiter handeln"><span>⚡</span><span class="rail-lbl">Trade</span></a>`
      + `<button type="button" class="rail-btn ${starred ? 'is-starred' : ''}" data-action="watch" data-symbol="${esc(sym)}" title="Watchlist (L)"><span>${starred ? '★' : '☆'}</span><span class="rail-lbl">Watch</span></button>`
      + `<button type="button" class="rail-btn" data-action="detail" data-symbol="${esc(sym)}" title="Deep-Dive (D)"><span>📊</span><span class="rail-lbl">Deep</span></button>`
      + `<button type="button" class="rail-btn" data-action="alert" data-symbol="${esc(sym)}" title="Kursalarm"><span>🔔</span><span class="rail-lbl">Alert</span></button>`
      + `</div>`;

    return cardHtml + railHtml;
  }

  function renderNewsCard(card) {
    const items = (card.items || []).map((x, idx) => `<div class="news-item" style="--i:${idx}"><div class="news-item-top"><button type="button" class="news-sym-btn" data-open-detail="${esc(x.symbol)}">${esc(x.symbol)} · ${esc(x.company || '')}</button>${sentimentPill(x.sentiment)}</div><a href="${esc(safeHref(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a><div class="news-foot"><span>${esc(x.publisher || x.source || 'News')}</span><span>${esc(fmtStamp(x.date))}</span></div></div>`).join('');
    const avg = card.avg_sentiment;
    const avgBadge = typeof avg === 'number' ? `<span class="pill ${avg > 0.15 ? 'pill-pos' : avg < -0.15 ? 'pill-neg' : 'pill-cyan'}">Ø ${avg > 0 ? '+' : ''}${fmt2.format(avg)}</span>` : `<span class="pill pill-cyan">NEWS WIRE</span>`;
    return `<article class="glass-card" data-accent="${esc(card.accent || 'cyan')}" data-card-type="news"><div class="card-head"><div><div class="card-kicker"><span class="news-live-dot" aria-hidden="true"></span><span>BREAKING WIRE</span><span>·</span><span>FINBERT</span></div><h2 class="card-title">Top Headlines</h2></div>${avgBadge}</div><div class="news-list">${items || '<p class="muted">Keine Schlagzeilen geladen.</p>'}</div></article>`;
  }

  function renderMacroCard(card) {
    const rates = card.rates || {}, infl = card.inflation || {}, unemp = card.unemployment || {}, bund = card.bund || {};
    const invBadge = card.inverted ? '<span class="pill pill-neg">INVERTIERT</span>' : '<span class="pill pill-pos">NORMAL</span>';
    const maxRate = Math.max(1, rates.DFF?.value || 0, rates.ECBDFR?.value || 0, bund?.value || 0);
    const maxInfl = Math.max(1, infl.CPIAUCSL?.value || 0, infl.CP0000EZ19M086NEST?.value || 0);
    const tile = (label, obj, barMax = null, suffix = '%') => {
      const num = typeof obj?.value === 'number' ? obj.value : null;
      const val = num != null ? fmt2.format(num) + suffix : 'n. v.';
      const barPct = barMax && num != null ? Math.max(0, Math.min(100, (num / barMax) * 100)) : null;
      return `<div class="mini-stat"><small>${esc(label)}</small><strong>${esc(val)}</strong>${barPct != null ? `<div class="macro-bar"><div class="macro-bar-fill" style="--bar-w:${barPct.toFixed(1)}%"></div></div>` : ''}<span class="muted" style="font-size:10px">${esc(fmtDate(obj?.date))}</span></div>`;
    };
    return `<article class="glass-card" data-accent="${esc(card.accent || 'violet')}" data-card-type="macro"><div class="card-head"><div><div class="card-kicker"><span>MAKRO &amp; ZINSKURVE</span><span>·</span><span>FRED</span></div><h2 class="card-title">US Yield Curve · 3M / 2J / 10J</h2></div>${invBadge}</div><div class="chart-box chart-macro"><canvas data-chart="yield" data-card-id="${esc(card.id)}"></canvas></div><div class="bento-3">${tile('Fed Funds', rates.DFF, maxRate)}${tile('EZB Einlage', rates.ECBDFR, maxRate)}${tile('Bund 10J', bund, maxRate)}${tile('US CPI YoY', infl.CPIAUCSL, maxInfl)}${tile('EZ HVPI YoY', infl.CP0000EZ19M086NEST, maxInfl)}<div class="mini-stat"><small>2s10s Spread</small><strong class="${card.inverted ? 'neg' : 'pos'}">${card.spread_2s10s != null ? esc(fmtSigned(card.spread_2s10s) + ' Pp.') : 'n. v.'}</strong><span class="muted" style="font-size:10px">${esc(fmtDate(card.spread_date))}</span></div></div><div class="bento-2">${tile('Arbeitslos USA', unemp.UNRATE)}${tile('Arbeitslos DE', unemp.LRHUTTTTDEM156S)}</div></article>`;
  }

  function renderPortfolioCard(card) {
    const holdings = card.holdings || [], gainTone = deltaTone(card.gain_eur);
    const rowsHtml = holdings.length
      ? holdings.map((h, idx) => `<div class="holding-row" style="--i:${idx}"><div class="holding-left"><button type="button" class="news-sym-btn" style="align-self:flex-start" data-open-detail="${esc(h.symbol)}">${esc(h.symbol)}</button><span class="muted" style="font-size:11px">${esc(fmt2.format(h.quantity))} Stk. · Einstand ${esc(fmtMoneyEur(h.cost_eur))}</span></div><div class="holding-right"><div><div style="font-weight:800;font-size:13px">${esc(fmtMoneyEur(h.value_eur))}</div><div class="${deltaTone(h.gain_eur)}" style="font-size:11px;font-weight:700">${esc(fmtPct(h.gain_pct))}</div></div><button type="button" class="icon-del" data-del-holding="${h.id}">✕</button></div></div>`).join('')
      : '<p class="muted" style="font-size:13px;margin:6px 0">Noch keine Positionen im Depot.</p>';
    return `<article class="glass-card" data-accent="${esc(card.accent || 'gold')}" data-card-type="portfolio"><div class="card-head"><div><div class="card-kicker"><span>DEPOT · EUR</span><span>·</span><span>SHARED SQLITE</span></div><h2 class="card-title">${holdings.length ? esc(fmtMoneyEur(card.value_eur)) : 'Mein Depot'}</h2></div><div class="chip-row">${holdings.length ? `<span class="pill ${gainTone === 'pos' ? 'pill-pos' : gainTone === 'neg' ? 'pill-neg' : 'pill-gold'}">${esc(fmtPct(card.gain_pct))}</span>` : ''}<button type="button" class="pill pill-gold" data-action="add-holding">+ Position</button></div></div>${holdings.length ? `<div class="port-top"><div class="chart-box chart-donut"><canvas data-chart="donut" data-card-id="${esc(card.id)}"></canvas></div><div class="bento-2" style="grid-template-columns:1fr"><div class="mini-stat"><small>Einstand</small><strong>${esc(fmtMoneyEur(card.cost_eur))}</strong></div><div class="mini-stat"><small>Unrealisiert G/V</small><strong class="${gainTone}">${esc(card.gain_eur != null ? (card.gain_eur > 0 ? '+' : '') + fmtMoneyEur(card.gain_eur) : 'n. v.')}</strong></div></div></div>` : ''}<div class="holding-list">${rowsHtml}</div></article>`;
  }

  function renderCalendarCard(card) {
    const events = (card.events || []).slice(0, 14);
    const rowsHtml = events.length
      ? events.map((ev, idx) => {
        const dUntil = ev.days_until;
        const badge = dUntil === 0 ? '<span class="pill pill-neg cal-pulse">HEUTE</span>' : dUntil === 1 ? '<span class="pill pill-gold cal-pulse">MORGEN</span>' : (typeof dUntil === 'number' && dUntil > 1) ? `<span class="pill pill-violet">in ${dUntil} Tagen</span>` : '';
        return `<div class="cal-row" style="--i:${idx}"><div><div class="cal-title">${esc(ev.title)}</div><div class="cal-meta">${esc(ev.source || '')} · ${esc(ev.time ? fmtStamp(ev.time) : fmtDate(ev.date))}</div></div>${badge}</div>`;
      }).join('')
      : '<p class="muted" style="font-size:13px">Keine Termine im 30-Tage-Fenster.</p>';
    const links = Object.entries(card.links || {}).map(([name, url]) => `<a class="ext-link-pill" href="${esc(safeHref(url))}" target="_blank" rel="noopener noreferrer">${esc(name)} ↗</a>`).join('');
    return `<article class="glass-card" data-accent="${esc(card.accent || 'violet')}" data-card-type="calendar"><div class="card-head"><div><div class="card-kicker"><span>WIRTSCHAFTSKALENDER</span><span>·</span><span>BLS / BEA</span></div><h2 class="card-title">Nächste Releases</h2></div><span class="pill pill-violet">${events.length} Termine</span></div><div class="cal-list">${rowsHtml}</div>${links ? `<div class="ext-links">${links}</div>` : ''}</article>`;
  }

  function renderEndDropCard() {
    return `<article class="glass-card end-drop" data-accent="cyan" data-card-type="end"><div class="card-kicker"><span>END OF DROP</span></div><h2 class="card-title">Alles gesehen — bereit für frische Ticks?</h2><div class="btn-row"><button type="button" class="btn-primary" data-action="scroll-top">↑ Back to Top</button><button type="button" class="btn-ghost" data-action="fresh-tick">↻ Fresh Tick</button></div></article>`;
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
        color: isUp ? '#00f59b' : '#ff3b6b', prevClose, animate,
        onScrub: pt => { if (readout) readout.textContent = pt ? `${pt.label} · ${fmtPrice(pt.price, card.currency)} ${card.currency || ''}` : 'Hover/Touch Chart'; },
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
      feedEl.innerHTML = `<div class="reel-slide is-active" data-index="0"><div class="card-stage"><article class="glass-card end-drop" data-accent="gold"><h2 class="card-title">Keine Karten für diese Kategorie.</h2><div class="btn-row"><button type="button" class="btn-primary" data-action="open-search">🔍 Ticker suchen</button><button type="button" class="btn-ghost" data-cat-jump="for-you">Zurück zu For You</button></div></article></div></div>`;
      updateProgress(0, 1);
      return;
    }

    const slidesHtml = cards.map((card, i) => {
      let html = renderCardHtml(card);
      if (i === 0 && state.mode === 'reel' && cards.length > 1) html = html.replace('</article>', '<div class="swipe-hint" aria-hidden="true">↓ SWIPE</div></article>');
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
      if (bEl) { bEl.textContent = q.live ? '● LIVE' : fmtDate(q.date); bEl.classList.toggle('pill-pos', Boolean(q.live)); }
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
      if (reqSeq === state.feedRequestSeq && !silent) toast('Feed konnte nicht geladen werden: ' + err.message, 'neg');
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
      const icon = btn.querySelector('span');
      if (icon) icon.textContent = !exists ? '★' : '☆';
    });
    toast(exists ? `${clean} von Watchlist entfernt` : `${clean} zur Watchlist hinzugefügt`, exists ? '' : 'pos');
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
    const days = { '1M': 31, '6M': 184, '1J': 366, '5J': 1830 }[periodKey] || 366;
    const lastDate = new Date(rows[rows.length - 1].date);
    if (Number.isNaN(lastDate.getTime())) return rows;
    const cutoff = new Date(lastDate.getTime() - days * 86400000).toISOString().slice(0, 10);
    return rows.filter(r => r.date >= cutoff);
  }

  function renderDetailBody(data) {
    const s = data.summary || {}, cur = s.currency || '', tone = deltaTone(s.change_pct);
    const periods = ['1M', '6M', '1J', '5J'].map(p => `<button type="button" class="tf-btn ${state.detailPeriod === p ? 'active' : ''}" data-detail-period="${p}">${p}</button>`).join('');
    const stats = data.stats || {}, comp = data.comparison || {}, risk = data.risk?.metrics;
    const newsRows = (data.news?.data || []).slice(0, 10);
    const newsHtml = newsRows.length
      ? `<div class="news-list">${newsRows.map(x => `<div class="news-item"><div class="news-item-top"><span class="muted" style="font-size:11px">${esc(x.publisher || x.source || '')} · ${esc(fmtStamp(x.date))}</span>${sentimentPill(x.sentiment)}</div><a href="${esc(safeHref(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a></div>`).join('')}</div>`
      : '<p class="muted" style="font-size:12.5px">Keine aktuellen Schlagzeilen.</p>';

    return `<div class="price-hero"><div class="price-main-wrap"><span class="price-big">${esc(fmtPrice(s.price, cur))}</span><span class="price-ccy">${esc(cur)}</span></div>`
      + `<div class="delta-stack"><span class="delta-pill ${tone}">${esc(fmtPct(s.change_pct))}</span><a href="/trade?symbol=${encodeURIComponent(s.trade_symbol || s.symbol)}" class="pill pill-cyan">Trade ⚡</a></div></div>`
      + `<div class="tf-bar"><div class="tf-pills">${periods}</div><button type="button" class="tf-btn ${state.detailMa ? 'active' : ''}" id="detail-ma-btn">GD50 / GD200</button><span class="scrub-readout" id="detail-scrub">Hover/Touch Chart</span></div>`
      + `<div class="chart-box chart-tall"><canvas id="detail-price-chart"></canvas></div>`
      + `<div class="bento-3"><div class="mini-stat"><small>52W Tief</small><strong>${esc(fmtPrice(stats.low52, cur))}</strong></div><div class="mini-stat"><small>52W Hoch</small><strong>${esc(fmtPrice(stats.high52, cur))}</strong></div><div class="mini-stat"><small>1J vs URTH</small><strong class="${comp.error ? '' : (comp.beat ? 'pos' : 'neg')}">${comp.error ? 'n. v.' : esc(fmtPct(comp.diff))}</strong></div></div>`
      + (risk ? `<div class="sheet-section"><h3>Risiko · 252d</h3><div class="bento-3"><div class="mini-stat"><small>Rendite p.a.</small><strong>${esc(fmtPct(risk.annual_return * 100))}</strong></div><div class="mini-stat"><small>Vola p.a.</small><strong>${esc(fmtPct(risk.volatility * 100, false))}</strong></div><div class="mini-stat"><small>Sharpe</small><strong>${esc(risk.sharpe != null ? fmt2.format(risk.sharpe) : 'n. v.')}</strong></div></div></div>` : '')
      + `<div class="sheet-section"><h3>Schlagzeilen (${newsRows.length})</h3>${newsHtml}</div>`;
  }

  function drawDetailCharts(data) {
    if (!window.AtlasCharts) return;
    const priceCanvas = $('detail-price-chart');
    if (priceCanvas) {
      const rows = filterDetailRows(data.prices?.data || [], state.detailPeriod);
      const s = data.summary || {};
      const isUp = rows.length >= 2 ? rows[rows.length - 1].close >= rows[0].close : true;
      window.AtlasCharts.drawAreaChart(priceCanvas, rows, {
        color: isUp ? '#00f59b' : '#ff3b6b', showMa: state.detailMa,
        onScrub: pt => { const el = $('detail-scrub'); if (el) el.textContent = pt ? `${pt.label} · ${fmtPrice(pt.price, s.currency)} ${s.currency || ''}` : 'Hover/Touch Chart'; },
      });
    }
  }

  async function openTickerSheet(sym) {
    const clean = String(sym || '').toUpperCase();
    state.sheetSymbol = clean;
    openSheet('detail', 'DEEP-DIVE', clean, '<p class="muted">Lade Deep-Dive Daten …</p>');
    try {
      const data = await api('/api/ticker/' + encodeURIComponent(clean));
      if (!state.sheetOpen || state.sheetType !== 'detail') return;
      state.detailCache = data;
      $('sheet-kicker').textContent = `${data.summary?.region || ''} · ${data.summary?.type || ''} · ${data.summary?.live ? 'LIVE' : fmtDate(data.summary?.date)}`;
      $('sheet-title').textContent = `${clean} — ${data.summary?.name || clean}`;
      $('sheet-body').innerHTML = renderDetailBody(data);
      requestAnimationFrame(() => requestAnimationFrame(() => drawDetailCharts(data)));
    } catch (err) {
      $('sheet-body').innerHTML = `<p class="neg">Fehler: ${esc(err.message)}</p>`;
    }
  }

  function renderUniverseList(query = '') {
    const q = query.trim().toLowerCase();
    const list = state.universe.filter(t => !q || t.symbol.toLowerCase().includes(q) || (t.name || '').toLowerCase().includes(q));
    if (!list.length) return '<p class="muted" style="font-size:12.5px">Keine Treffer im Universum.</p>';
    return list.map(t => `<div class="universe-row"><div><strong>${esc(t.symbol)}</strong> <span class="muted" style="font-size:12px">${esc(t.name)}</span><div class="muted" style="font-size:10.5px">${esc(t.region)} · ${esc(t.type)}</div></div><div class="chip-row"><button type="button" class="pill pill-cyan" data-jump-close="${esc(t.symbol)}">Anzeigen</button><button type="button" class="pill" data-open-detail="${esc(t.symbol)}">Deep</button>${!CORE_SYMBOLS.has(t.symbol) ? `<button type="button" class="icon-del" data-remove-sym="${esc(t.symbol)}">✕</button>` : ''}</div></div>`).join('');
  }

  function openSearchSheet() {
    openSheet('search', 'SUCHE & UNIVERSUM', 'Ticker finden oder hinzufügen', `<div class="sheet-section"><input id="search-input" class="pulse-input" type="search" placeholder="Universum filtern…" autocomplete="off"><div id="universe-list" class="universe-list">${renderUniverseList()}</div></div><div class="sheet-section"><h3>Neuen Ticker hinzufügen (US / DE / Crypto)</h3><form id="add-ticker-form" class="pulse-form"><div class="pulse-field"><label for="add-symbol-input">Ticker-Symbol</label><input id="add-symbol-input" class="pulse-input" placeholder="z.B. TSLA oder BTC-USD" required autocomplete="off"></div><div class="pulse-field" style="justify-content:flex-end"><button type="submit" class="btn-primary" id="add-submit-btn">+ ADD TICKER</button></div></form></div>`);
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
    openSheet('alerts', 'KURSALARME', 'Alerts verwalten', '<p class="muted">Lade Alarme …</p>');
    try {
      const data = await api('/api/alerts');
      if (!state.sheetOpen || state.sheetType !== 'alerts') return;
      setAlertsBadge(data.unread);
      const opts = state.universe.map(t => `<option value="${esc(t.symbol)}" ${t.symbol === sym ? 'selected' : ''}>${esc(t.symbol)} · ${esc(t.name)}</option>`).join('');
      const cur = guessCurrency(sym);
      const listHtml = (data.alerts || []).length
        ? data.alerts.map(a => `<div class="universe-row"><div><strong>${esc(a.symbol)} ${a.direction === 'above' ? '≥' : '≤'} ${esc(fmtPrice(a.target, a.currency))} ${esc(a.currency)}</strong><div class="muted" style="font-size:11px">Aktuell: ${esc(fmtPrice(a.quote?.price, a.quote?.currency))} ${esc(a.quote?.currency || '')}</div></div><div class="chip-row">${a.triggered ? (a.acknowledged ? '<span class="pill">Bestätigt</span>' : '<span class="pill pill-neg">AUSGELÖST</span>') : '<span class="pill pill-pos">Aktiv</span>'}${a.triggered && !a.acknowledged ? `<button type="button" class="pill pill-cyan" data-ack-alert="${a.id}">✓ Ack</button>` : ''}<button type="button" class="icon-del" data-del-alert="${a.id}">✕</button></div></div>`).join('')
        : '<p class="muted" style="font-size:12.5px">Noch keine Alarme angelegt.</p>';
      $('sheet-body').innerHTML = `<div class="sheet-section"><h3>Neuen Kursalarm anlegen</h3><form id="alert-form" class="pulse-form"><div class="pulse-field"><label>Wertpapier</label><select name="symbol" id="alert-sym-sel" class="pulse-select">${opts}</select></div><div class="pulse-field"><label>Bedingung</label><select name="direction" class="pulse-select"><option value="above">Kurs ≥ Schwelle</option><option value="below">Kurs ≤ Schwelle</option></select></div><div class="pulse-field"><label>Zielkurs</label><input name="target" class="pulse-input" inputmode="decimal" placeholder="z.B. 250,00" required></div><div class="pulse-field"><label>Währung</label><select name="currency" id="alert-ccy-sel" class="pulse-select"><option value="USD" ${cur === 'USD' ? 'selected' : ''}>USD</option><option value="EUR" ${cur === 'EUR' ? 'selected' : ''}>EUR</option></select></div><div class="pulse-field full"><button type="submit" class="btn-primary">🔔 Alarm speichern</button></div></form></div><div class="sheet-section"><h3>Alarme (${data.alerts?.length || 0})</h3><div class="universe-list">${listHtml}</div></div>`;
    } catch (err) { $('sheet-body').innerHTML = `<p class="neg">Fehler: ${esc(err.message)}</p>`; }
  }

  function openHoldingSheet() {
    const eligible = state.universe.filter(t => ['Aktie', 'ETF', 'Krypto', 'Rohstoff'].includes(t.type));
    const opts = eligible.map(t => `<option value="${esc(t.symbol)}">${esc(t.symbol)} · ${esc(t.name)}</option>`).join('');
    openSheet('holding', 'DEPOT · EUR', 'Position hinzufügen', `<form id="holding-form" class="pulse-form"><div class="pulse-field full"><label>Wertpapier</label><select name="symbol" class="pulse-select">${opts}</select></div><div class="pulse-field"><label>Stückzahl</label><input name="quantity" class="pulse-input" inputmode="decimal" required></div><div class="pulse-field"><label>Einstand gesamt (EUR)</label><input name="cost_eur" class="pulse-input" inputmode="decimal" required></div><div class="pulse-field full"><button type="submit" class="btn-primary">+ Position speichern</button></div></form>`);
  }

  function parseDecimal(raw) {
    const num = Number(String(raw || '').trim().replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) throw new Error('Bitte eine gültige positive Zahl eingeben.');
    return num;
  }

  async function triggerRefresh() {
    if (state.refreshing) return;
    state.refreshing = true;
    $('refresh-btn')?.classList.add('is-spinning');
    try {
      await api('/api/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'all' }) });
      toast('Aktualisierung läuft im Hintergrund …', 'pos');
      await loadFeed({ preserveIndex: true, silent: true });
    } catch (err) { toast('Refresh fehlgeschlagen: ' + err.message, 'neg'); }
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
    $('mode-btn')?.addEventListener('click', () => applyMode(state.mode === 'reel' ? 'grid' : 'reel'));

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
        if (mode === 'LIVE' && (!card?.intraday || card.intraday.length < 2)) { toast('Intraday-Daten noch nicht verfügbar'); return; }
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
        api('/api/portfolio/' + encodeURIComponent(delH.dataset.delHolding), { method: 'DELETE' }).then(() => { toast('Position entfernt'); return loadFeed({ preserveIndex: true, silent: true }); }).catch(err => toast(err.message, 'neg'));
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
      const jumpClose = e.target.closest('[data-jump-close]');
      if (jumpClose) { closeSheet(); jumpToSymbol(jumpClose.dataset.jumpClose); return; }
      const openDet = e.target.closest('[data-open-detail]');
      if (openDet) { openTickerSheet(openDet.dataset.openDetail); return; }
      const remSym = e.target.closest('[data-remove-sym]');
      if (remSym) {
        const sym = remSym.dataset.removeSym;
        api('/api/universe/' + encodeURIComponent(sym), { method: 'DELETE' }).then(() => { toast(`${sym} entfernt`); state.universe = state.universe.filter(t => t.symbol !== sym); $('universe-list').innerHTML = renderUniverseList($('search-input')?.value || ''); loadFeed({ preserveIndex: true, silent: true }); }).catch(err => toast(err.message, 'neg'));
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
          toast(`${res.symbol} hinzugefügt`, 'pos');
          await loadFeed({ preserveIndex: true, silent: true });
          closeSheet();
        } catch (err) { toast(err.message, 'neg'); }
      } else if (form.id === 'alert-form') {
        try {
          const fd = new FormData(form);
          const payload = { symbol: String(fd.get('symbol')), direction: String(fd.get('direction')), target: parseDecimal(fd.get('target')), currency: String(fd.get('currency')) };
          await api('/api/alerts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          toast(`Alarm für ${payload.symbol} angelegt`, 'pos');
          openAlertsSheet(payload.symbol);
        } catch (err) { toast(err.message, 'neg'); }
      } else if (form.id === 'holding-form') {
        try {
          const fd = new FormData(form);
          const costEur = Number(String(fd.get('cost_eur') || '').trim().replace(',', '.'));
          const payload = { symbol: String(fd.get('symbol')), quantity: parseDecimal(fd.get('quantity')), cost_eur: costEur };
          await api('/api/portfolio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          toast(`${payload.symbol} gespeichert`, 'pos'); closeSheet(); await loadFeed({ preserveIndex: true, silent: true });
        } catch (err) { toast(err.message, 'neg'); }
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && state.sheetOpen) { closeSheet(); return; }
      const tag = document.activeElement?.tagName;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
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
    applyMode(state.mode);
    startClock();
    bindEvents();
    loadFeed();
    connectSSE();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
