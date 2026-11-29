'use strict';

(() => {
  const PERP_TO_TERMINAL = {
    BTCUSDT: 'BTC-USD',
    ETHUSDT: 'ETH-USD',
    SOLUSDT: 'SOL-USD',
  };

  const state = {
    segment: 'perps',
    query: '',
    stats: null,
    global: null,
    perps: [],
    xstocks: [],
    tradfi: [],
    signals: [],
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
    $('ov-kpi-markets-sub').textContent = st.unique_products != null
      ? `${Number(st.unique_products).toLocaleString('en-US')} tracked products & xStocks`
      : 'Perps, xStocks & TradFi';
  }

  function renderWalletUi() {
    const w = window.AtlasWallet?.getState?.() || { connected: false, mode: 'disconnected', balances: [] };
    const kpiVal = $('ov-kpi-wallet');
    const kpiSub = $('ov-kpi-wallet-sub');
    const kpiBadge = $('ov-kpi-wallet-badge');
    const cardBadge = $('ov-wallet-mode-badge');
    const cardBody = $('ov-wallet-body');

    if (!w.connected || !w.address) {
      kpiBadge.className = 'atlas-badge';
      kpiBadge.textContent = 'Disconnected';
      kpiVal.textContent = 'Not Connected';
      kpiSub.innerHTML = `<button type="button" id="ov-kpi-connect-btn" class="ov-inline-action">Connect wallet or watch address →</button>`;
      $('ov-kpi-connect-btn')?.addEventListener('click', () => window.AtlasWallet?.openModal?.());

      cardBadge.className = 'atlas-badge';
      cardBadge.textContent = 'Non-Custodial';
      cardBody.innerHTML = `
        <div class="ov-wallet-empty">
          <p class="ov-wallet-desc">Connect Phantom, Solflare, Backpack, or Jupiter via Wallet Standard, or watch any Base58 Solana address.</p>
          <button type="button" id="ov-card-connect-btn" class="atlas-btn atlas-btn-primary" style="width:100%;">Connect Solana Wallet</button>
        </div>
      `;
      $('ov-card-connect-btn')?.addEventListener('click', () => window.AtlasWallet?.openModal?.());
      return;
    }

    const isWatch = w.mode === 'watch';
    const shortAddr = window.AtlasWallet.shortAddress(w.address);
    const equityStr = w.loadingBalances
      ? 'Loading…'
      : (typeof w.totalUsd === 'number' ? fmtPx(w.totalUsd) : '—');
    const count = (w.balances || []).length;

    kpiBadge.className = `atlas-badge ${isWatch ? 'atlas-badge-info' : 'atlas-badge-pos'}`;
    kpiBadge.textContent = isWatch ? 'Watch-Only' : (w.walletName || 'Connected');
    kpiVal.textContent = equityStr;
    kpiSub.innerHTML = `<span class="atlas-num">${esc(shortAddr)}</span> · ${count} asset${count === 1 ? '' : 's'}`;

    cardBadge.className = `atlas-badge ${isWatch ? 'atlas-badge-info' : 'atlas-badge-pos'}`;
    cardBadge.textContent = isWatch ? 'Watch-Only' : (w.walletName || 'Connected');

    const rows = (w.balances || []).slice(0, 6);
    cardBody.innerHTML = `
      <div class="ov-wallet-summary">
        <div class="ov-wallet-top">
          <div>
            <div class="atlas-num" style="font-size:12px;font-weight:600;">${esc(shortAddr)}</div>
            <div style="font-size:11px;color:var(--text-muted);">${w.balanceSource ? `Source: ${esc(w.balanceSource)}` : 'Solana Mainnet'}</div>
          </div>
          <div style="text-align:right;">
            <div class="atlas-num" style="font-size:17px;font-weight:700;">${equityStr}</div>
            <div style="font-size:11px;color:var(--text-muted);">${count} SPL / Token-2022</div>
          </div>
        </div>

        ${rows.length ? `
          <div class="ov-wallet-holdings">
            ${rows.map(b => `
              <div class="ov-holding-row">
                <div class="ov-holding-left">
                  <strong class="atlas-num" style="font-size:12px;">${esc(b.symbol)}</strong>
                  <span style="font-size:11px;color:var(--text-muted);">${Number(b.ui_amount || 0).toLocaleString('en-US', { maximumFractionDigits: 4 })}</span>
                </div>
                <div class="ov-holding-right">
                  <span class="atlas-num" style="font-size:12px;">${b.usd_value != null ? fmtPx(b.usd_value) : '—'}</span>
                  <a href="/trade?symbol=${encodeURIComponent(b.symbol)}" class="atlas-btn atlas-btn-sm">Swap</a>
                </div>
              </div>
            `).join('')}
          </div>
        ` : `<div class="ov-empty-inline">${w.loadingBalances ? 'Fetching on-chain holdings…' : (w.error ? esc(w.error) : 'No non-zero SPL balances detected.')}</div>`}

        <div class="ov-wallet-foot">
          <button type="button" id="ov-wallet-refresh-btn" class="atlas-btn atlas-btn-sm" style="flex:1;">Refresh</button>
          <button type="button" id="ov-wallet-switch-btn" class="atlas-btn atlas-btn-sm" style="flex:1;">Switch</button>
          <a href="/trade" class="atlas-btn atlas-btn-primary atlas-btn-sm" style="flex:1;">Trade</a>
        </div>
      </div>
    `;

    $('ov-wallet-refresh-btn')?.addEventListener('click', () => window.AtlasWallet?.refreshBalances?.());
    $('ov-wallet-switch-btn')?.addEventListener('click', () => window.AtlasWallet?.openModal?.());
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
          <th class="is-num">Last Price</th>
          <th class="is-num">24h Change</th>
          <th class="is-num">8h Funding</th>
          <th class="is-num">24h Volume</th>
          <th class="is-num">Workspace</th>
        </tr>
      `;
      const rows = state.perps.filter(m =>
        !q || m.symbol.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q) || (m.base || '').toLowerCase().includes(q)
      );
      countBadge.textContent = String(rows.length);
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="ov-empty-cell">No perpetual markets match "${esc(state.query)}".</td></tr>`;
        return;
      }
      tbody.innerHTML = rows.map(m => {
        const chgCls = typeof m.change_24h_pct === 'number' ? (m.change_24h_pct >= 0 ? 'pos' : 'neg') : 'muted';
        const fr = m.funding_8h_pct;
        const frCls = typeof fr === 'number' ? (fr > 0.02 ? 'neg' : fr < 0 ? 'pos' : 'secondary') : 'muted';
        const termSym = PERP_TO_TERMINAL[m.symbol] || m.symbol;
        return `
          <tr>
            <td>
              <div class="ov-sym-cell">
                <span class="ov-tok-mono">${esc((m.base || m.symbol).slice(0, 3))}</span>
                <div>
                  <div class="ov-sym-primary">${esc(m.symbol)}</div>
                  <div class="ov-sym-secondary">${esc(m.name || 'Perpetual')}</div>
                </div>
              </div>
            </td>
            <td class="is-num">${fmtPx(m.price)}</td>
            <td class="is-num ${chgCls}">${fmtPct(m.change_24h_pct)}</td>
            <td class="is-num ${frCls}">${typeof fr === 'number' ? `${fr > 0 ? '+' : ''}${fr.toFixed(4)}%` : '—'}</td>
            <td class="is-num">${fmtCompactUsd(m.volume_24h_usd)}</td>
            <td class="is-num">
              <div class="ov-row-actions">
                <a href="/trade?symbol=${encodeURIComponent(m.symbol)}" class="atlas-btn atlas-btn-primary atlas-btn-sm">Trade</a>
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
                  <div class="ov-sym-secondary">${esc(t.name)} · Token-2022</div>
                </div>
              </div>
            </td>
            <td class="is-num">${fmtPx(t.usd_price)}</td>
            <td class="is-num ${chgCls}">${fmtPct(t.change_24h)}</td>
            <td class="is-num secondary">${esc(t.underlying || '—')}</td>
            <td class="is-num ${basisCls}">${typeof t.basis_pct === 'number' ? fmtPct(t.basis_pct) : '—'}</td>
            <td class="is-num">
              <div class="ov-row-actions">
                <a href="/trade?symbol=${encodeURIComponent(t.symbol)}" class="atlas-btn atlas-btn-primary atlas-btn-sm">Trade</a>
                <a href="/terminal?symbol=${encodeURIComponent(termSym)}" class="atlas-btn atlas-btn-sm">Terminal</a>
              </div>
            </td>
          </tr>
        `;
      }).join('');
      return;
    }

    // Equities & Macro (TradFi Universe)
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
      const tradeTarget = u.trade_symbol || u.symbol;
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
              ${u.trade_symbol ? `<a href="/trade?symbol=${encodeURIComponent(tradeTarget)}" class="atlas-btn atlas-btn-sm">Trade</a>` : ''}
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
      listEl.innerHTML = `<div class="ov-empty-inline">No high-conviction microstructure or funding anomalies active right now.</div>`;
      return;
    }

    listEl.innerHTML = sigs.slice(0, 5).map(s => {
      const dir = (s.direction || 'LONG').toUpperCase();
      const dirCls = dir === 'SHORT' ? 'atlas-badge-neg' : 'atlas-badge-pos';
      const side = dir === 'SHORT' ? 'sell' : 'buy';
      const sym = s.trade_symbol || s.symbol || 'SOL';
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
            <a href="/trade?symbol=${encodeURIComponent(sym)}&side=${side}" class="atlas-btn atlas-btn-sm">Trade ${esc(sym)} →</a>
          </div>
        </article>
      `;
    }).join('');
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
        href: '/terminal?view=ECO',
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
      const [statsRes, cryptoRes, regRes, mktsRes, sigRes, macroRes] = await Promise.allSettled([
        fetchJson('/api/landing/stats'),
        fetchJson('/api/crypto/markets'),
        fetchJson('/api/jupiter/registry'),
        fetchJson('/api/markets'),
        fetchJson('/api/signals'),
        fetchJson('/api/macro?mode=summary'),
      ]);

      if (statsRes.status === 'fulfilled') state.stats = statsRes.value;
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
      if (macroRes.status === 'fulfilled') {
        state.macro = macroRes.value;
      }

      renderKpis();
      renderMarketsBoard();
      renderSignals();
      renderMacroBenchmarks();
      renderWalletUi();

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
    $('ov-kpi-connect-btn')?.addEventListener('click', () => window.AtlasWallet?.openModal?.());
    $('ov-card-connect-btn')?.addEventListener('click', () => window.AtlasWallet?.openModal?.());

    window.addEventListener('atlas:wallet-changed', renderWalletUi);
    window.addEventListener('atlas:balances-updated', renderWalletUi);
  }

  function boot() {
    window.AtlasShell?.init?.({ activePage: 'overview' });
    bindUi();
    renderWalletUi();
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
