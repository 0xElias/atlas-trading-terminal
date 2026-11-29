'use strict';

(() => {
  const PERP_TO_TERMINAL = {
    BTCUSDT: 'BTC-USD',
    ETHUSDT: 'ETH-USD',
    SOLUSDT: 'SOL-USD',
  };

  const VENUE_SHORT = {
    binance: 'Binance',
    bybit: 'Bybit',
    okx: 'OKX',
    hyperliquid: 'Hyperliquid',
    bitget: 'Bitget',
    gateio: 'Gate.io',
    kraken: 'Kraken',
    coinbase: 'Coinbase',
    deribit: 'Deribit',
    defillama: 'DeFiLlama',
    jupiter: 'Jupiter',
    geckoterminal: 'GeckoTerminal',
    yahoo: 'Yahoo',
    fred: 'FRED',
    edgar: 'SEC',
  };

  const state = {
    segment: 'perps',
    query: '',
    stats: null,
    global: null,
    venueStatus: null,
    exMarkets: [],
    perps: [],
    xstocks: [],
    tradfi: [],
    signals: [],
    options: null,
    defi: null,
    macro: null,
  };

  const $ = id => document.getElementById(id);

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function safeIconUrl(url) {
    if (typeof url !== 'string') return null;
    const t = url.trim();
    if (t.startsWith('https://') || t.startsWith('data:image/')) return t;
    return null;
  }

  function fmtPx(val, currency = 'USD') {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    const prefix = currency === 'EUR' ? '€' : currency === 'USD' ? '$' : '';
    const suffix = currency && currency !== 'USD' && currency !== 'EUR' ? ` ${currency}` : '';
    const abs = Math.abs(val);
    if (abs > 0 && abs < 0.01) return prefix + val.toFixed(6) + suffix;
    if (abs > 0 && abs < 5) return prefix + val.toFixed(4) + suffix;
    return prefix + val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + suffix;
  }

  function fmtCompactUsd(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    const sign = val < 0 ? '-' : '';
    const abs = Math.abs(val);
    if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
    return `${sign}$${abs.toFixed(2)}`;
  }

  function fmtPct(val, digits = 2) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    return `${val > 0 ? '+' : ''}${val.toFixed(digits)}%`;
  }

  async function fetchJson(url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
  }

  function renderVenuesStrip() {
    const badge = $('ov-venues-badge');
    const pills = $('ov-venues-pills');
    if (!badge || !pills) return;

    const vs = state.venueStatus;
    const venues = vs?.venues || [];
    if (!venues.length) {
      badge.className = 'atlas-badge';
      badge.textContent = 'Offline';
      pills.innerHTML = '<span class="ov-venue-pill is-idle"><span class="ov-venue-dot"></span><span>Venue telemetry unavailable</span></span>';
      return;
    }

    const active = vs.active_count ?? venues.filter(v => v.status === 'ok').length;
    const total = vs.total_count ?? venues.length;
    badge.className = `atlas-badge ${active > 0 ? 'atlas-badge-pos' : 'atlas-badge-warn'}`;
    badge.textContent = `${active}/${total} Live`;

    pills.innerHTML = venues.map(v => {
      const st = v.status === 'ok'
        ? 'is-ok'
        : v.status === 'degraded'
          ? 'is-degraded'
          : v.status === 'error'
            ? 'is-error'
            : 'is-idle';
      const label = VENUE_SHORT[v.id] || v.name || v.id;
      const parts = [v.name || label, String(v.status || 'idle').toUpperCase()];
      if (typeof v.latency_ms === 'number') parts.push(`${Math.round(v.latency_ms)} ms`);
      if (typeof v.markets_count === 'number' && v.markets_count > 0) parts.push(`${v.markets_count} markets`);
      if (v.error) parts.push(v.error);
      return `<span class="ov-venue-pill ${st}" title="${esc(parts.join(' · '))}"><span class="ov-venue-dot" aria-hidden="true"></span><span>${esc(label)}</span></span>`;
    }).join('');
  }

  function renderKpis() {
    const st = state.stats || {};
    const gl = state.global || {};

    const mcap = st.crypto_market_cap_usd ?? gl.total_market_cap_usd;
    $('ov-kpi-mcap').textContent = fmtCompactUsd(mcap);
    const mcapChg = gl.market_cap_change_24h_pct;
    const btcDom = gl.btc_dominance_pct;
    const mcapParts = [];
    if (typeof mcapChg === 'number') {
      mcapParts.push(`<span class="${mcapChg >= 0 ? 'pos' : 'neg'}">${fmtPct(mcapChg)} 24h</span>`);
    }
    if (typeof btcDom === 'number') {
      mcapParts.push(`BTC Dom ${btcDom.toFixed(1)}%`);
    }
    $('ov-kpi-mcap-sub').innerHTML = mcapParts.length ? mcapParts.join(' · ') : 'Global crypto market cap';

    const fng = st.fear_greed_value ?? gl.fear_greed_value;
    const fngLbl = st.fear_greed_label ?? gl.fear_greed_label;
    const fngEl = $('ov-kpi-fng');
    fngEl.textContent = fng != null ? `${fng} / 100` : '—';
    fngEl.className = 'ov-kpi-val atlas-num';
    if (typeof fng === 'number') {
      if (fng <= 25) fngEl.classList.add('neg');
      else if (fng <= 49) fngEl.classList.add('warn');
      else fngEl.classList.add('pos');
    }
    $('ov-kpi-fng-sub').textContent = fngLbl ? `Sentiment: ${fngLbl}` : 'Crypto Fear & Greed';

    const mktCount = st.tradeable_markets;
    $('ov-kpi-markets').textContent = mktCount != null ? Number(mktCount).toLocaleString('en-US') : '—';
    const venueTxt = st.active_venues != null ? `${st.active_venues} active venues` : 'Perps, xStocks & TradFi';
    $('ov-kpi-markets-sub').textContent = st.unique_products != null
      ? `${Number(st.unique_products).toLocaleString('en-US')} products · ${venueTxt}`
      : venueTxt;

    const spread = state.macro?.spread;
    const spEl = $('ov-kpi-spread');
    spEl.className = 'ov-kpi-val atlas-num';
    if (typeof spread?.value === 'number') {
      spEl.textContent = `${spread.value >= 0 ? '+' : ''}${spread.value.toFixed(2)}%`;
      spEl.classList.add(spread.value < 0 ? 'neg' : 'pos');
      $('ov-kpi-spread-sub').textContent = spread.date ? `FRED · ${spread.date}` : 'US Treasury curve';
    } else {
      spEl.textContent = '—';
      $('ov-kpi-spread-sub').textContent = 'US Treasury yield curve';
    }
  }

  function renderMarketsBoard() {
    const thead = $('ov-markets-thead');
    const tbody = $('ov-markets-tbody');
    const countBadge = $('ov-markets-count');
    if (!thead || !tbody) return;

    const q = state.query.trim().toLowerCase();

    if (state.segment === 'perps') {
      thead.innerHTML = `
        <tr>
          <th>Market</th>
          <th class="is-num">Price</th>
          <th class="is-num">24h</th>
          <th class="is-num">Agg. OI</th>
          <th class="is-num">OI Funding</th>
          <th class="is-num">Agg. 24h Vol</th>
          <th class="is-num">Workspace</th>
        </tr>
      `;
      const sourceRows = state.exMarkets.length ? state.exMarkets : state.perps;
      const rows = sourceRows.filter(m =>
        !q || m.symbol.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q) || (m.base || '').toLowerCase().includes(q)
      );
      countBadge.textContent = String(rows.length);
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="7" class="ov-empty-cell">No perpetual markets match "${esc(state.query)}".</td></tr>`;
        return;
      }
      tbody.innerHTML = rows.map(m => {
        const chgCls = typeof m.change_24h_pct === 'number' ? (m.change_24h_pct >= 0 ? 'pos' : 'neg') : 'muted';
        const oi = m.total_oi_usd ?? m.hl_oi_usd;
        const fr = m.oi_weighted_funding_8h_pct ?? m.funding_8h_pct;
        const vol = m.total_volume_24h_usd ?? m.volume_24h_usd;
        const frCls = typeof fr === 'number' ? (fr > 0.02 ? 'neg' : fr < 0 ? 'pos' : 'secondary') : 'muted';
        const termSym = PERP_TO_TERMINAL[m.symbol] || m.symbol;

        const venuePill = typeof m.venues_count === 'number' && m.venues_count > 0
          ? `<span class="ov-pill-xs">${m.venues_count} venue${m.venues_count === 1 ? '' : 's'}</span>`
          : '';
        const cbPrem = typeof m.coinbase_premium_pct === 'number'
          ? `<span class="ov-pill-xs ${m.coinbase_premium_pct >= 0 ? 'is-pos' : 'is-neg'}" title="Coinbase Spot vs Binance Perp Premium">CB ${fmtPct(m.coinbase_premium_pct, 2)}</span>`
          : '';
        const arbLine = typeof m.funding_arb_apr_pct === 'number' && m.funding_arb_apr_pct >= 15
          ? `<div class="ov-funding-sub atlas-num" title="${esc(m.best_long_venue || '')} vs ${esc(m.best_short_venue || '')}">Arb ${m.funding_arb_apr_pct.toFixed(1)}% APR</div>`
          : '';

        return `
          <tr>
            <td>
              <div class="ov-sym-cell">
                <span class="ov-tok-mono">${esc((m.base || m.symbol).slice(0, 3))}</span>
                <div>
                  <div class="ov-sym-primary">${esc(m.symbol)}</div>
                  <div class="ov-sym-meta">
                    <span class="ov-sym-secondary">${esc(m.name || 'Perpetual')}</span>
                    ${venuePill}${cbPrem}
                  </div>
                </div>
              </div>
            </td>
            <td class="is-num">${fmtPx(m.price)}</td>
            <td class="is-num ${chgCls}">${fmtPct(m.change_24h_pct)}</td>
            <td class="is-num">${fmtCompactUsd(oi)}</td>
            <td class="is-num">
              <span class="${frCls}">${typeof fr === 'number' ? `${fr > 0 ? '+' : ''}${fr.toFixed(4)}%` : '—'}</span>
              ${arbLine}
            </td>
            <td class="is-num">${fmtCompactUsd(vol)}</td>
            <td class="is-num">
              <div class="ov-row-actions">
                <a href="/charts?symbol=${encodeURIComponent(m.symbol)}" class="atlas-btn atlas-btn-primary atlas-btn-sm">Chart</a>
                <a href="/terminal?symbol=${encodeURIComponent(termSym)}" class="atlas-btn atlas-btn-sm">Terminal</a>
              </div>
            </td>
          </tr>
        `;
      }).join('');
      return;
    }

    if (state.segment === 'xstocks') {
      thead.innerHTML = `
        <tr>
          <th>xStock</th>
          <th class="is-num">On-Chain Price</th>
          <th class="is-num">24h Change</th>
          <th class="is-num">Underlying</th>
          <th class="is-num">Basis</th>
          <th class="is-num">Workspace</th>
        </tr>
      `;
      const rows = state.xstocks.filter(t =>
        !q || t.symbol.toLowerCase().includes(q) || (t.name || '').toLowerCase().includes(q) || (t.underlying || '').toLowerCase().includes(q)
      );
      countBadge.textContent = String(rows.length);
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="ov-empty-cell">No xStocks match "${esc(state.query)}".</td></tr>`;
        return;
      }
      tbody.innerHTML = rows.map(t => {
        const chgCls = typeof t.change_24h === 'number' ? (t.change_24h >= 0 ? 'pos' : 'neg') : 'muted';
        const basisCls = typeof t.basis_pct === 'number' ? (t.basis_pct < 0 ? 'pos' : 'warn') : 'muted';
        const iconUrl = safeIconUrl(t.icon);
        const iconHtml = iconUrl
          ? `<img class="ov-tok-icon" src="${esc(iconUrl)}" alt="">`
          : `<span class="ov-tok-mono">${esc(t.symbol.slice(0, 2))}</span>`;
        const termSym = t.underlying || t.symbol;
        return `
          <tr>
            <td>
              <div class="ov-sym-cell">
                ${iconHtml}
                <div>
                  <div class="ov-sym-primary">${esc(t.symbol)}</div>
                  <div class="ov-sym-secondary">${esc(t.name)} · Tokenized Equity</div>
                </div>
              </div>
            </td>
            <td class="is-num">${fmtPx(t.usd_price)}</td>
            <td class="is-num ${chgCls}">${fmtPct(t.change_24h)}</td>
            <td class="is-num secondary">${esc(t.underlying || '—')}</td>
            <td class="is-num ${basisCls}">${typeof t.basis_pct === 'number' ? fmtPct(t.basis_pct) : '—'}</td>
            <td class="is-num">
              <div class="ov-row-actions">
                <a href="/charts?symbol=${encodeURIComponent(t.symbol)}" class="atlas-btn atlas-btn-primary atlas-btn-sm">Chart</a>
                <a href="/terminal?symbol=${encodeURIComponent(termSym)}" class="atlas-btn atlas-btn-sm">Terminal</a>
              </div>
            </td>
          </tr>
        `;
      }).join('');
      return;
    }

    thead.innerHTML = `
      <tr>
        <th>Instrument</th>
        <th class="is-num">Last Price</th>
        <th class="is-num">Change</th>
        <th>Class</th>
        <th class="is-num">Date</th>
        <th class="is-num">Workspace</th>
      </tr>
    `;
    const rows = state.tradfi.filter(u =>
      !q || u.symbol.toLowerCase().includes(q) || (u.name || '').toLowerCase().includes(q) || (u.type || '').toLowerCase().includes(q)
    );
    countBadge.textContent = String(rows.length);
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="ov-empty-cell">No equities or macro tickers match "${esc(state.query)}".</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map(u => {
      const chgCls = typeof u.change_pct === 'number' ? (u.change_pct >= 0 ? 'pos' : 'neg') : 'muted';
      const chartTarget = u.trade_symbol || u.symbol;
      return `
        <tr>
          <td>
            <div class="ov-sym-cell">
              <span class="ov-tok-mono">${esc(u.symbol.replace('^', '').slice(0, 3))}</span>
              <div>
                <div class="ov-sym-primary">${esc(u.symbol)}</div>
                <div class="ov-sym-secondary">${esc(u.name || u.symbol)}</div>
              </div>
            </div>
          </td>
          <td class="is-num">${fmtPx(u.price, u.currency || 'USD')}</td>
          <td class="is-num ${chgCls}">${fmtPct(u.change_pct)}</td>
          <td><span class="atlas-badge">${esc(u.type || u.region || 'Market')}</span></td>
          <td class="is-num muted">${esc(u.date || '—')}</td>
          <td class="is-num">
            <div class="ov-row-actions">
              <a href="/terminal?symbol=${encodeURIComponent(u.symbol)}" class="atlas-btn atlas-btn-primary atlas-btn-sm">Terminal</a>
              <a href="/charts?symbol=${encodeURIComponent(chartTarget)}" class="atlas-btn atlas-btn-sm">Chart</a>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderSignals() {
    const listEl = $('ov-signals-list');
    const countEl = $('ov-signals-count');
    if (!listEl) return;

    const sigs = state.signals || [];
    countEl.textContent = String(sigs.length);

    if (!sigs.length) {
      listEl.innerHTML = `<div class="ov-empty-inline">No high-conviction microstructure, arb, or volatility setups active right now.</div>`;
      return;
    }

    listEl.innerHTML = sigs.slice(0, 6).map(s => {
      const dir = (s.direction || 'LONG').toUpperCase();
      const dirCls = dir === 'SHORT' ? 'atlas-badge-neg' : 'atlas-badge-pos';
      const sym = s.symbol || s.trade_symbol || 'SOLUSDT';
      return `
        <article class="ov-signal-item">
          <div class="ov-signal-top">
            <span class="atlas-badge ${dirCls}">${esc(dir)} · ${esc(s.category || 'Signal')}</span>
            <span class="atlas-num" style="font-size:11.5px;color:var(--text-secondary);">
              ${esc(s.metric_label || '')} <strong>${esc(s.metric_value || '')}</strong>
            </span>
          </div>
          <div class="ov-signal-title">${esc(s.title)}</div>
          <div class="ov-signal-rationale">${esc(s.rationale)}</div>
          <div class="ov-signal-foot">
            <span style="font-size:11px;color:var(--text-muted);">${esc(s.asset_class || '')}</span>
            <a href="/charts?symbol=${encodeURIComponent(sym)}" class="atlas-btn atlas-btn-sm">Chart ${esc(sym)} →</a>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderDeribitOptions() {
    const body = $('ov-options-body');
    const oiBadge = $('ov-options-oi-badge');
    if (!body) return;

    const opt = state.options;
    if (!opt || (!opt.btc && !opt.eth)) {
      if (oiBadge) oiBadge.textContent = 'Unavailable';
      body.innerHTML = '<div class="ov-empty-inline">Deribit options &amp; DVOL telemetry unavailable.</div>';
      return;
    }

    const btc = opt.btc || {};
    const eth = opt.eth || {};
    const totalOi = opt.total_options_oi_usd;
    if (oiBadge) {
      oiBadge.textContent = totalOi != null ? `OI ${fmtCompactUsd(totalOi)}` : 'Options';
    }

    const vol24 =
      typeof btc.options_volume_24h_usd === 'number' || typeof eth.options_volume_24h_usd === 'number'
        ? (btc.options_volume_24h_usd || 0) + (eth.options_volume_24h_usd || 0)
        : null;

    const btcChg = btc.dvol_change_24h;
    const ethChg = eth.dvol_change_24h;

    body.innerHTML = `
      <div class="ov-mini-grid">
        <div class="ov-mini-tile">
          <span class="ov-mini-label">BTC DVOL</span>
          <span class="ov-mini-val atlas-num">${typeof btc.dvol === 'number' ? btc.dvol.toFixed(2) : '—'}</span>
          <span class="ov-mini-sub atlas-num ${typeof btcChg === 'number' ? (btcChg >= 0 ? 'warn' : 'pos') : ''}">
            ${typeof btcChg === 'number' ? `${btcChg >= 0 ? '+' : ''}${btcChg.toFixed(2)} pts 24h` : '30d Implied Vol'}
          </span>
        </div>
        <div class="ov-mini-tile">
          <span class="ov-mini-label">ETH DVOL</span>
          <span class="ov-mini-val atlas-num">${typeof eth.dvol === 'number' ? eth.dvol.toFixed(2) : '—'}</span>
          <span class="ov-mini-sub atlas-num ${typeof ethChg === 'number' ? (ethChg >= 0 ? 'warn' : 'pos') : ''}">
            ${typeof ethChg === 'number' ? `${ethChg >= 0 ? '+' : ''}${ethChg.toFixed(2)} pts 24h` : '30d Implied Vol'}
          </span>
        </div>
        <div class="ov-mini-tile">
          <span class="ov-mini-label">Put / Call OI</span>
          <span class="ov-mini-val atlas-num">${typeof btc.put_call_oi_ratio === 'number' ? btc.put_call_oi_ratio.toFixed(2) : '—'}</span>
          <span class="ov-mini-sub atlas-num">ETH P/C ${typeof eth.put_call_oi_ratio === 'number' ? eth.put_call_oi_ratio.toFixed(2) : '—'}</span>
        </div>
        <div class="ov-mini-tile">
          <span class="ov-mini-label">24h Options Vol</span>
          <span class="ov-mini-val atlas-num">${fmtCompactUsd(vol24)}</span>
          <span class="ov-mini-sub atlas-num">Total OI ${fmtCompactUsd(totalOi)}</span>
        </div>
      </div>
    `;
  }

  function renderDefiLiquidity() {
    const body = $('ov-defi-body');
    if (!body) return;

    const defi = state.defi;
    if (!defi || (defi.total_stablecoin_mcap_usd == null && defi.total_defi_tvl_usd == null)) {
      body.innerHTML = '<div class="ov-empty-inline">DeFiLlama stablecoin &amp; TVL telemetry unavailable.</div>';
      return;
    }

    const chg7dUsd = defi.stablecoin_change_7d_usd;
    const chg7dPct = defi.stablecoin_change_7d_pct;
    const flowCls = typeof chg7dPct === 'number' ? (chg7dPct >= 0 ? 'pos' : 'neg') : '';
    const flowStr = typeof chg7dUsd === 'number' || typeof chg7dPct === 'number'
      ? `${typeof chg7dUsd === 'number' ? `${chg7dUsd >= 0 ? '+' : ''}${fmtCompactUsd(chg7dUsd)}` : ''} ${typeof chg7dPct === 'number' ? `(${fmtPct(chg7dPct)})` : ''} 7d`
      : 'Global stablecoin cap';

    const stables = (defi.stablecoins || []).slice(0, 4);
    const chains = (defi.top_chains || []).slice(0, 4);

    body.innerHTML = `
      <div class="ov-mini-grid">
        <div class="ov-mini-tile">
          <span class="ov-mini-label">Stablecoin Supply</span>
          <span class="ov-mini-val atlas-num">${fmtCompactUsd(defi.total_stablecoin_mcap_usd)}</span>
          <span class="ov-mini-sub atlas-num ${flowCls}">${esc(flowStr.trim())}</span>
        </div>
        <div class="ov-mini-tile">
          <span class="ov-mini-label">Total DeFi TVL</span>
          <span class="ov-mini-val atlas-num">${fmtCompactUsd(defi.total_defi_tvl_usd)}</span>
          <span class="ov-mini-sub">Cross-chain protocol TVL</span>
        </div>
      </div>

      ${stables.length ? `
        <div class="ov-share-section">
          <div class="ov-share-head">Top Stablecoins</div>
          <div class="ov-share-list">
            ${stables.map(s => {
              const pct = typeof s.share_pct === 'number' ? Math.max(0, Math.min(100, s.share_pct)) : 0;
              return `
                <div class="ov-share-row">
                  <div class="ov-share-meta">
                    <span class="ov-share-name">${esc(s.symbol)}</span>
                    <span class="ov-share-nums atlas-num">${fmtCompactUsd(s.mcap_usd)} · ${pct.toFixed(1)}%</span>
                  </div>
                  <div class="ov-share-track"><div class="ov-share-fill is-accent" style="width:${pct.toFixed(1)}%"></div></div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      ${chains.length ? `
        <div class="ov-share-section">
          <div class="ov-share-head">Top Chains by TVL</div>
          <div class="ov-share-list">
            ${chains.map(c => {
              const pct = typeof c.share_pct === 'number' ? Math.max(0, Math.min(100, c.share_pct)) : 0;
              return `
                <div class="ov-share-row">
                  <div class="ov-share-meta">
                    <span class="ov-share-name">${esc(c.name)}</span>
                    <span class="ov-share-nums atlas-num">${fmtCompactUsd(c.tvl_usd)} · ${pct.toFixed(1)}%</span>
                  </div>
                  <div class="ov-share-track"><div class="ov-share-fill" style="width:${pct.toFixed(1)}%"></div></div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}
    `;
  }

  function renderMacroBenchmarks() {
    const grid = $('ov-macro-grid');
    if (!grid) return;

    const spread = state.macro?.spread;
    const bySym = new Map((state.tradfi || []).map(u => [u.symbol, u]));
    const vix = bySym.get('^VIX');
    const gold = bySym.get('GC=F');
    const dxy = bySym.get('DX-Y.NYB');

    const tiles = [
      {
        name: '10Y–2Y Spread',
        val: typeof spread?.value === 'number' ? `${spread.value >= 0 ? '+' : ''}${spread.value.toFixed(2)}%` : '—',
        sub: spread?.date ? `FRED · ${spread.date}` : 'US Treasury Curve',
        cls: typeof spread?.value === 'number' ? (spread.value < 0 ? 'neg' : 'pos') : '',
        href: '/terminal?tab=ECO',
      },
      {
        name: 'VIX Volatility',
        val: typeof vix?.price === 'number' ? vix.price.toFixed(2) : '—',
        sub: typeof vix?.change_pct === 'number' ? `${fmtPct(vix.change_pct)} · CBOE` : 'CBOE Volatility Index',
        cls: typeof vix?.change_pct === 'number' ? (vix.change_pct > 0 ? 'warn' : 'pos') : '',
        href: '/terminal?symbol=%5EVIX',
      },
      {
        name: 'Gold (GC=F)',
        val: typeof gold?.price === 'number' ? fmtPx(gold.price) : '—',
        sub: typeof gold?.change_pct === 'number' ? `${fmtPct(gold.change_pct)} · Futures` : 'COMEX Gold',
        cls: typeof gold?.change_pct === 'number' ? (gold.change_pct >= 0 ? 'pos' : 'neg') : '',
        href: '/terminal?symbol=GC%3DF',
      },
      {
        name: 'US Dollar (DXY)',
        val: typeof dxy?.price === 'number' ? dxy.price.toFixed(2) : '—',
        sub: typeof dxy?.change_pct === 'number' ? `${fmtPct(dxy.change_pct)} · ICE` : 'US Dollar Index',
        cls: typeof dxy?.change_pct === 'number' ? (dxy.change_pct >= 0 ? 'pos' : 'neg') : '',
        href: '/terminal?symbol=DX-Y.NYB',
      },
    ];

    grid.innerHTML = tiles.map(t => `
      <a href="${t.href}" class="ov-macro-tile">
        <span class="ov-macro-name">${esc(t.name)}</span>
        <span class="ov-macro-val atlas-num ${t.cls}">${esc(t.val)}</span>
        <span class="ov-macro-sub">${esc(t.sub)}</span>
      </a>
    `).join('');
  }

  async function loadAll(showToast = false) {
    const btn = $('ov-refresh-btn');
    if (btn) btn.disabled = true;

    try {
      const [
        statsRes,
        venuesRes,
        exMarketsRes,
        cryptoRes,
        regRes,
        mktsRes,
        sigRes,
        optRes,
        defiRes,
        macroRes,
      ] = await Promise.allSettled([
        fetchJson('/api/landing/stats'),
        fetchJson('/api/exchanges/status'),
        fetchJson('/api/exchanges/markets?limit=35'),
        fetchJson('/api/crypto/markets'),
        fetchJson('/api/jupiter/registry'),
        fetchJson('/api/markets'),
        fetchJson('/api/signals'),
        fetchJson('/api/exchanges/options'),
        fetchJson('/api/exchanges/defi'),
        fetchJson('/api/macro?mode=summary'),
      ]);

      if (statsRes.status === 'fulfilled') state.stats = statsRes.value;
      if (venuesRes.status === 'fulfilled') state.venueStatus = venuesRes.value;
      if (exMarketsRes.status === 'fulfilled') {
        state.exMarkets = exMarketsRes.value.markets || [];
      }
      if (cryptoRes.status === 'fulfilled') {
        state.perps = cryptoRes.value.markets || [];
        state.global = cryptoRes.value.global || null;
      }
      if (regRes.status === 'fulfilled') {
        state.xstocks = (regRes.value.tokens || []).filter(t => t.category === 'xstock');
      }
      if (mktsRes.status === 'fulfilled') {
        state.tradfi = mktsRes.value.universe || [];
      }
      if (sigRes.status === 'fulfilled') {
        state.signals = sigRes.value.signals || [];
      }
      if (optRes.status === 'fulfilled') {
        state.options = optRes.value;
      }
      if (defiRes.status === 'fulfilled') {
        state.defi = defiRes.value;
      }
      if (macroRes.status === 'fulfilled') {
        state.macro = macroRes.value;
      }

      renderVenuesStrip();
      renderKpis();
      renderMarketsBoard();
      renderSignals();
      renderDeribitOptions();
      renderDefiLiquidity();
      renderMacroBenchmarks();

      const stamp = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Berlin',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date());
      $('ov-last-updated').textContent = `Updated ${stamp} BER`;

      if (showToast) {
        window.AtlasShell?.toast?.('Overview telemetry refreshed', 'pos');
      }
    } catch (err) {
      if (showToast) {
        window.AtlasShell?.toast?.(`Refresh failed: ${err.message}`, 'neg');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function bindUi() {
    document.querySelectorAll('[data-ov-seg]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.segment = btn.getAttribute('data-ov-seg') || 'perps';
        document.querySelectorAll('[data-ov-seg]').forEach(b => {
          const active = b === btn;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-selected', String(active));
        });
        renderMarketsBoard();
      });
    });

    $('ov-market-search')?.addEventListener('input', e => {
      state.query = e.target.value || '';
      renderMarketsBoard();
    });

    $('ov-refresh-btn')?.addEventListener('click', () => loadAll(true));
  }

  function boot() {
    window.AtlasShell?.init?.({ activePage: 'overview' });
    bindUi();
    loadAll(false);
    setInterval(() => {
      if (!document.hidden) loadAll(false);
    }, 45000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
