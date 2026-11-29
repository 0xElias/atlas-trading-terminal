'use strict';

(() => {
  const NAV_ITEMS = [
    {
      id: 'overview',
      label: 'Overview',
      href: '/overview',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
    },
    {
      id: 'trade',
      label: 'Trade',
      href: '/trade',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="3 17 9 11 13 15 21 7"/><polyline points="15 7 21 7 21 13"/></svg>',
    },
    {
      id: 'terminal',
      label: 'Terminal',
      href: '/terminal',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/></svg>',
    },
    {
      id: 'pulse',
      label: 'Pulse',
      href: '/pulse',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
    },
  ];

  let initialized = false;
  let clockTimer = null;
  let statusTimer = null;
  let searchCacheLoaded = false;
  let searchStaticItems = [];
  let searchRemoteItems = [];
  let searchFiltered = [];
  let searchSelectedIdx = 0;
  let searchDebounce = null;
  let searchSeq = 0;
  let onSearchSelectCb = null;

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function fmtPx(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    const abs = Math.abs(val);
    if (abs > 0 && abs < 0.01) return '$' + val.toFixed(6);
    if (abs > 0 && abs < 5) return '$' + val.toFixed(4);
    return '$' + val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtPct(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    return (val > 0 ? '+' : '') + val.toFixed(2) + '%';
  }

  function formatBerlinClock() {
    return (
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Berlin',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date()) + ' BER'
    );
  }

  function updateClock() {
    const el = document.getElementById('atlas-berlin-clock');
    if (el) el.textContent = formatBerlinClock();
  }

  function setMarketStatus(isOpen) {
    const pill = document.getElementById('atlas-status-pill');
    const lbl = document.getElementById('atlas-status-label');
    if (!pill || !lbl) return;
    pill.classList.toggle('is-open', Boolean(isOpen));
    pill.classList.toggle('is-closed', !isOpen);
    lbl.textContent = isOpen ? 'OPEN' : 'CLOSED';
  }

  async function pollStatus() {
    try {
      const resp = await fetch('/api/status');
      if (!resp.ok) return;
      const data = await resp.json();
      setMarketStatus(Boolean(data.market_open));
    } catch (_) {}
  }

  function buildTopbarHtml(activePage) {
    const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || '');
    const kbdHint = isMac ? '⌘K' : 'Ctrl K';

    const navHtml = NAV_ITEMS.map(item => {
      const activeCls = activePage === item.id ? ' is-active' : '';
      return `<a href="${item.href}" class="atlas-nav-link${activeCls}" data-atlas-page="${item.id}">${item.icon}<span>${item.label}</span></a>`;
    }).join('');

    return `
      <header id="atlas-topbar" class="atlas-topbar" role="banner">
        <div class="atlas-topbar-left">
          <a href="/" class="atlas-brand" title="Atlas Home">
            <span class="atlas-brand-mark">&lt; A &gt;</span>
            <span class="atlas-brand-name">ATLAS</span>
          </a>
          <nav class="atlas-nav" aria-label="Primary Navigation">
            ${navHtml}
          </nav>
        </div>

        <div class="atlas-topbar-right">
          <button type="button" id="atlas-search-btn" class="atlas-search-trigger" title="Search Markets &amp; Tokens (Cmd+K)">
            <span class="atlas-search-trigger-left">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>
              </svg>
              <span class="atlas-search-trigger-label">Search markets…</span>
            </span>
            <kbd class="atlas-kbd">${kbdHint}</kbd>
          </button>

          <div class="atlas-status-group" title="Traditional Equity Session &amp; Berlin Time">
            <span id="atlas-status-pill" class="atlas-status-pill is-closed">
              <span class="atlas-status-dot" aria-hidden="true"></span>
              <span id="atlas-status-label">CLOSED</span>
            </span>
            <span class="atlas-status-sep" aria-hidden="true"></span>
            <span id="atlas-berlin-clock" class="atlas-clock">--:--:-- BER</span>
          </div>

          <div id="atlas-wallet-wrap" class="atlas-wallet-wrap">
            <button type="button" id="atlas-wallet-btn" class="atlas-wallet-btn">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <rect x="2" y="5" width="20" height="14" rx="2"/><path d="M16 12h4"/>
              </svg>
              <span>Connect Wallet</span>
            </button>
          </div>

          <button type="button" id="atlas-settings-btn" class="atlas-icon-btn" title="Jupiter &amp; RPC Settings" aria-label="Settings">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <circle cx="12" cy="12" r="3"/>
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
            </svg>
          </button>
        </div>
      </header>
    `;
  }

  // =========================================================================
  // Toast Stack
  // =========================================================================
  function ensureToastStack() {
    let stack = document.getElementById('atlas-toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'atlas-toast-stack';
      stack.className = 'atlas-toast-stack';
      stack.setAttribute('aria-live', 'polite');
      document.body.appendChild(stack);
    }
    return stack;
  }

  function toast(msg, tone = 'info', durationMs = 3600) {
    const stack = ensureToastStack();
    const normTone = tone === 'ok' ? 'pos' : tone === 'err' || tone === 'error' ? 'neg' : tone;
    const cls = ['pos', 'neg', 'warn', 'info'].includes(normTone) ? `is-${normTone}` : 'is-info';
    const item = document.createElement('div');
    item.className = `atlas-toast ${cls}`;
    item.innerHTML = `<span class="atlas-toast-dot" aria-hidden="true"></span><span>${esc(msg)}</span>`;
    stack.appendChild(item);
    setTimeout(() => {
      item.remove();
    }, durationMs);
  }

  // =========================================================================
  // Cmd+K Command Palette Search
  // =========================================================================
  function ensureSearchModalDom() {
    if (document.getElementById('atlas-cmd-backdrop')) return;
    const backdrop = document.createElement('div');
    backdrop.id = 'atlas-cmd-backdrop';
    backdrop.className = 'atlas-modal-backdrop';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div id="atlas-cmd-modal" class="atlas-modal atlas-cmd-modal" role="dialog" aria-modal="true" aria-label="Search Markets and Tokens">
        <div class="atlas-cmd-input-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>
          </svg>
          <input
            type="text"
            id="atlas-cmd-input"
            class="atlas-cmd-input"
            placeholder="Search Crypto Perps, xStocks, Equities, Macro, or Solana mints…"
            autocomplete="off"
            spellcheck="false"
          />
          <kbd class="atlas-kbd">ESC</kbd>
        </div>
        <div id="atlas-cmd-list" class="atlas-cmd-list" role="listbox"></div>
        <div class="atlas-cmd-foot">
          <span>↑↓ Navigate · ↵ Open · Esc Close</span>
          <span id="atlas-cmd-count">Loading universe…</span>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) closeSearch();
    });

    const input = document.getElementById('atlas-cmd-input');
    input.addEventListener('input', () => {
      searchSelectedIdx = 0;
      renderSearchResults(input.value);
      scheduleRemoteJupiterSearch(input.value);
    });

    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (searchFiltered.length) {
          searchSelectedIdx = (searchSelectedIdx + 1) % searchFiltered.length;
          highlightSearchSelection();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (searchFiltered.length) {
          searchSelectedIdx = (searchSelectedIdx - 1 + searchFiltered.length) % searchFiltered.length;
          highlightSearchSelection();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const item = searchFiltered[searchSelectedIdx];
        if (item) selectSearchItem(item);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeSearch();
      }
    });
  }

  async function loadSearchCatalog() {
    if (searchCacheLoaded) return;
    try {
      const [mktsRes, cryptoRes, regRes] = await Promise.all([
        fetch('/api/markets').then(r => (r.ok ? r.json() : {})).catch(() => ({})),
        fetch('/api/crypto/markets').then(r => (r.ok ? r.json() : {})).catch(() => ({})),
        fetch('/api/jupiter/registry').then(r => (r.ok ? r.json() : {})).catch(() => ({})),
      ]);

      const items = [];
      const seen = new Set();

      for (const p of cryptoRes.markets || []) {
        const key = `perp:${p.symbol}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          symbol: p.symbol,
          name: p.name || `${p.base || p.symbol} Perpetual`,
          kind: 'PERP',
          category: 'perp',
          price: p.price,
          changePct: p.change_24h_pct,
          mint: p.jupiter_mint || null,
          href: `/trade?symbol=${encodeURIComponent(p.symbol)}`,
        });
      }

      for (const t of regRes.tokens || []) {
        const isX = t.category === 'xstock';
        const key = `tok:${t.symbol}:${t.mint || ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          symbol: t.symbol,
          name: t.name || t.symbol,
          kind: isX ? 'xSTOCK' : 'SOLANA',
          category: isX ? 'xstock' : 'solana',
          price: t.usd_price,
          changePct: t.change_24h,
          mint: t.mint || null,
          href: `/trade?symbol=${encodeURIComponent(t.symbol)}`,
        });
      }

      for (const u of mktsRes.universe || []) {
        const key = `tradfi:${u.symbol}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          symbol: u.symbol,
          name: `${u.name || u.symbol} (${u.type || u.region || 'Market'})`,
          kind: u.type || u.region || 'EQUITY',
          category: 'tradfi',
          price: u.price,
          changePct: u.change_pct,
          mint: null,
          tradeSymbol: u.trade_symbol || null,
          href: `/terminal?symbol=${encodeURIComponent(u.symbol)}`,
        });
      }

      searchStaticItems = items;
      searchCacheLoaded = true;
      const input = document.getElementById('atlas-cmd-input');
      if (input) renderSearchResults(input.value);
    } catch (_) {}
  }

  function scheduleRemoteJupiterSearch(query) {
    clearTimeout(searchDebounce);
    const trimmed = String(query || '').trim();
    if (trimmed.length < 2) {
      searchRemoteItems = [];
      return;
    }
    const seq = ++searchSeq;
    searchDebounce = setTimeout(async () => {
      try {
        const resp = await fetch(`/api/jupiter/search?query=${encodeURIComponent(trimmed)}`);
        if (!resp.ok || seq !== searchSeq) return;
        const data = await resp.json();
        const existingSymbols = new Set(searchStaticItems.map(i => `${i.symbol}:${i.mint || ''}`));
        searchRemoteItems = (data.tokens || [])
          .filter(t => t && t.symbol && !existingSymbols.has(`${t.symbol}:${t.mint || ''}`))
          .slice(0, 12)
          .map(t => ({
            symbol: t.symbol,
            name: t.name || t.mint || t.symbol,
            kind: 'JUPITER',
            category: 'solana',
            price: typeof t.usd_price === 'number' ? t.usd_price : null,
            changePct: null,
            mint: t.mint || null,
            href: `/trade?symbol=${encodeURIComponent(t.symbol)}`,
          }));
        const input = document.getElementById('atlas-cmd-input');
        if (input) renderSearchResults(input.value);
      } catch (_) {}
    }, 220);
  }

  function renderSearchResults(query = '') {
    const listEl = document.getElementById('atlas-cmd-list');
    const countEl = document.getElementById('atlas-cmd-count');
    if (!listEl) return;

    const q = String(query || '').trim().toLowerCase();
    const combined = [...searchStaticItems, ...searchRemoteItems];

    const matched = q
      ? combined.filter(it =>
          it.symbol.toLowerCase().includes(q) ||
          it.name.toLowerCase().includes(q) ||
          it.kind.toLowerCase().includes(q) ||
          (it.mint && it.mint.toLowerCase().includes(q))
        )
      : combined;

    // Prioritize exact prefix matches when searching
    if (q) {
      matched.sort((a, b) => {
        const aExact = a.symbol.toLowerCase() === q ? 0 : a.symbol.toLowerCase().startsWith(q) ? 1 : 2;
        const bExact = b.symbol.toLowerCase() === q ? 0 : b.symbol.toLowerCase().startsWith(q) ? 1 : 2;
        return aExact - bExact;
      });
    }

    searchFiltered = matched.slice(0, 40);
    if (searchSelectedIdx >= searchFiltered.length) searchSelectedIdx = 0;

    if (countEl) {
      countEl.textContent = searchCacheLoaded
        ? `${matched.length} result${matched.length === 1 ? '' : 's'}`
        : 'Loading universe…';
    }

    if (!searchFiltered.length) {
      listEl.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-muted);font-size:12.5px;">No matching markets or Solana tokens found.</div>`;
      return;
    }

    listEl.innerHTML = searchFiltered.map((it, idx) => {
      const selCls = idx === searchSelectedIdx ? ' is-selected' : '';
      const pctCls = typeof it.changePct === 'number' ? (it.changePct >= 0 ? 'pos' : 'neg') : 'muted';
      const badgeCls = it.kind === 'PERP'
        ? 'atlas-badge-info'
        : it.kind === 'xSTOCK'
          ? 'atlas-badge-warn'
          : it.kind === 'SOLANA' || it.kind === 'JUPITER'
            ? 'atlas-badge-pos'
            : '';
      return `
        <button type="button" class="atlas-cmd-item${selCls}" data-cmd-idx="${idx}" role="option" aria-selected="${idx === searchSelectedIdx}">
          <span class="atlas-cmd-item-left">
            <span class="atlas-badge ${badgeCls}">${esc(it.kind)}</span>
            <span class="atlas-cmd-sym">${esc(it.symbol)}</span>
            <span class="atlas-cmd-name">${esc(it.name)}</span>
          </span>
          <span class="atlas-cmd-item-right">
            <span class="atlas-num" style="font-size:12px;">${fmtPx(it.price)}</span>
            <span class="atlas-num ${pctCls}" style="font-size:11.5px;min-width:58px;text-align:right;">${fmtPct(it.changePct)}</span>
          </span>
        </button>
      `;
    }).join('');

    listEl.querySelectorAll('[data-cmd-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-cmd-idx'));
        if (searchFiltered[idx]) selectSearchItem(searchFiltered[idx]);
      });
    });
  }

  function highlightSearchSelection() {
    const listEl = document.getElementById('atlas-cmd-list');
    if (!listEl) return;
    const rows = listEl.querySelectorAll('.atlas-cmd-item');
    rows.forEach((row, idx) => {
      const active = idx === searchSelectedIdx;
      row.classList.toggle('is-selected', active);
      row.setAttribute('aria-selected', String(active));
      if (active) row.scrollIntoView({ block: 'nearest' });
    });
  }

  function selectSearchItem(item) {
    closeSearch();
    if (typeof onSearchSelectCb === 'function') {
      const handled = onSearchSelectCb(item);
      if (handled === true) return;
      if (handled === undefined) return;
    }
    window.location.href = item.href;
  }

  function openSearch(initialQuery = '') {
    ensureSearchModalDom();
    const backdrop = document.getElementById('atlas-cmd-backdrop');
    const input = document.getElementById('atlas-cmd-input');
    backdrop.hidden = false;
    searchSelectedIdx = 0;
    if (initialQuery) input.value = initialQuery;
    renderSearchResults(input.value);
    loadSearchCatalog();
    setTimeout(() => input.focus(), 10);
  }

  function closeSearch() {
    const backdrop = document.getElementById('atlas-cmd-backdrop');
    if (backdrop) backdrop.hidden = true;
  }

  // =========================================================================
  // Settings Modal (GET/POST /api/jupiter/settings)
  // =========================================================================
  function ensureSettingsModalDom() {
    if (document.getElementById('atlas-settings-backdrop')) return;
    const backdrop = document.createElement('div');
    backdrop.id = 'atlas-settings-backdrop';
    backdrop.className = 'atlas-modal-backdrop';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div id="atlas-settings-modal" class="atlas-modal" role="dialog" aria-modal="true" aria-labelledby="atlas-settings-title">
        <div class="atlas-modal-head">
          <h2 id="atlas-settings-title" class="atlas-modal-title">Execution &amp; RPC Settings</h2>
          <button type="button" id="atlas-settings-close" class="atlas-modal-close" aria-label="Close">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
        <form id="atlas-settings-form">
          <div class="atlas-modal-body">
            <div class="atlas-field">
              <label for="atlas-set-jup-key" class="atlas-label">Jupiter Ultra API Key (optional)</label>
              <input
                type="password"
                id="atlas-set-jup-key"
                class="atlas-input atlas-input-mono"
                placeholder="Leave blank to use Lite / public fallback"
                autocomplete="off"
              />
              <span id="atlas-set-jup-status" style="font-size:11px;color:var(--text-muted);">Checking current key…</span>
            </div>
            <div class="atlas-field">
              <label for="atlas-set-rpc-url" class="atlas-label">Solana Mainnet RPC Endpoint</label>
              <input
                type="url"
                id="atlas-set-rpc-url"
                class="atlas-input atlas-input-mono"
                placeholder="https://api.mainnet-beta.solana.com"
                autocomplete="off"
              />
              <span style="font-size:11px;color:var(--text-muted);">Used for primary SPL &amp; Token-2022 balance lookups with automatic Jupiter Ultra fallback.</span>
            </div>
          </div>
          <div class="atlas-modal-foot">
            <button type="button" id="atlas-settings-cancel" class="atlas-btn atlas-btn-ghost">Cancel</button>
            <button type="submit" id="atlas-settings-save" class="atlas-btn atlas-btn-primary">Save Settings</button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) closeSettings();
    });
    document.getElementById('atlas-settings-close').addEventListener('click', closeSettings);
    document.getElementById('atlas-settings-cancel').addEventListener('click', closeSettings);
    document.getElementById('atlas-settings-form').addEventListener('submit', async e => {
      e.preventDefault();
      const saveBtn = document.getElementById('atlas-settings-save');
      const keyInput = document.getElementById('atlas-set-jup-key');
      const rpcInput = document.getElementById('atlas-set-rpc-url');
      saveBtn.disabled = true;
      try {
        const resp = await fetch('/api/jupiter/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jupiter_api_key: keyInput.value.trim(),
            solana_rpc_url: rpcInput.value.trim() || 'https://api.mainnet-beta.solana.com',
          }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const res = await resp.json();
        toast(res.has_api_key ? 'Jupiter & RPC settings saved' : 'RPC settings saved', 'pos');
        closeSettings();
        if (window.AtlasWallet?.getState?.().connected) {
          window.AtlasWallet.refreshBalances();
        }
      } catch (err) {
        toast(`Failed to save settings: ${err.message}`, 'neg');
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  async function openSettings() {
    ensureSettingsModalDom();
    const backdrop = document.getElementById('atlas-settings-backdrop');
    const statusEl = document.getElementById('atlas-set-jup-status');
    const keyInput = document.getElementById('atlas-set-jup-key');
    const rpcInput = document.getElementById('atlas-set-rpc-url');

    backdrop.hidden = false;
    keyInput.value = '';
    statusEl.textContent = 'Loading configuration…';

    try {
      const resp = await fetch('/api/jupiter/settings');
      if (resp.ok) {
        const data = await resp.json();
        rpcInput.value = data.solana_rpc_url || 'https://api.mainnet-beta.solana.com';
        statusEl.textContent = data.has_api_key
          ? `Configured key: ${data.masked_api_key} (enter new key to replace, or leave blank to clear on save)`
          : 'No API key configured (using automatic Lite fallback).';
      }
    } catch (_) {
      statusEl.textContent = 'Unable to load current settings.';
    }
  }

  function closeSettings() {
    const backdrop = document.getElementById('atlas-settings-backdrop');
    if (backdrop) backdrop.hidden = true;
  }

  // =========================================================================
  // Initialization & Keyboard Shortcuts
  // =========================================================================
  function bindShortcuts() {
    document.addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const cmd = document.getElementById('atlas-cmd-backdrop');
        if (cmd && !cmd.hidden) closeSearch();
        else openSearch();
      } else if (e.key === 'Escape') {
        closeSearch();
        closeSettings();
      }
    });
  }

  function init(options = {}) {
    const { activePage = '', onSearchSelect = null } = options || {};
    onSearchSelectCb = typeof onSearchSelect === 'function' ? onSearchSelect : null;

    if (initialized) {
      document.querySelectorAll('.atlas-nav-link').forEach(link => {
        link.classList.toggle('is-active', link.getAttribute('data-atlas-page') === activePage);
      });
      window.AtlasWallet?.syncTriggerUi?.();
      return;
    }

    const mountTarget = document.getElementById('atlas-topbar-mount');
    const html = buildTopbarHtml(activePage);
    if (mountTarget) {
      mountTarget.innerHTML = html;
    } else {
      const wrapper = document.createElement('div');
      wrapper.id = 'atlas-topbar-mount';
      wrapper.innerHTML = html;
      document.body.insertBefore(wrapper, document.body.firstChild);
    }

    document.getElementById('atlas-search-btn')?.addEventListener('click', () => openSearch());
    document.getElementById('atlas-settings-btn')?.addEventListener('click', () => openSettings());
    document.getElementById('atlas-wallet-btn')?.addEventListener('click', () => {
      if (window.AtlasWallet) {
        window.AtlasWallet.togglePopover();
      }
    });

    updateClock();
    clockTimer = setInterval(updateClock, 1000);
    pollStatus();
    statusTimer = setInterval(pollStatus, 30000);

    bindShortcuts();
    window.AtlasWallet?.syncTriggerUi?.();
    initialized = true;
  }

  window.AtlasShell = {
    init,
    toast,
    openSearch,
    closeSearch,
    openSettings,
    closeSettings,
    setMarketStatus,
  };
})();
