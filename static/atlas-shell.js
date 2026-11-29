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
      id: 'charts',
      label: 'Charts',
      href: '/charts',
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
          <button type="button" id="atlas-search-btn" class="atlas-search-trigger" title="Search Markets (Cmd+K)">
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

          <a href="/docs" target="_blank" rel="noopener" class="atlas-btn atlas-btn-sm" title="OpenAPI Documentation">API</a>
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
      <div id="atlas-cmd-modal" class="atlas-modal atlas-cmd-modal" role="dialog" aria-modal="true" aria-label="Search Markets">
        <div class="atlas-cmd-input-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>
          </svg>
          <input
            type="text"
            id="atlas-cmd-input"
            class="atlas-cmd-input"
            placeholder="Search Crypto Perps, xStocks, Equities, or Macro…"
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
          href: `/charts?symbol=${encodeURIComponent(p.symbol)}`,
        });
      }

      for (const t of regRes.tokens || []) {
        if (t.category === 'stable') continue;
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
          href: `/charts?symbol=${encodeURIComponent(t.symbol)}`,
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
          .slice(0, 10)
          .map(t => ({
            symbol: t.symbol,
            name: t.name || t.mint || t.symbol,
            kind: t.category === 'xstock' ? 'xSTOCK' : 'SOLANA',
            category: t.category === 'xstock' ? 'xstock' : 'solana',
            price: typeof t.usd_price === 'number' ? t.usd_price : null,
            changePct: null,
            mint: t.mint || null,
            href: `/charts?symbol=${encodeURIComponent(t.symbol)}`,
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
      listEl.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-muted);font-size:12.5px;">No matching markets found.</div>`;
      return;
    }

    listEl.innerHTML = searchFiltered.map((it, idx) => {
      const selCls = idx === searchSelectedIdx ? ' is-selected' : '';
      const pctCls = typeof it.changePct === 'number' ? (it.changePct >= 0 ? 'pos' : 'neg') : 'muted';
      const badgeCls = it.kind === 'PERP'
        ? 'atlas-badge-info'
        : it.kind === 'xSTOCK'
          ? 'atlas-badge-warn'
          : it.kind === 'SOLANA'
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
      if (handled === true || handled === undefined) return;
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

  function bindShortcuts() {
    document.addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const cmd = document.getElementById('atlas-cmd-backdrop');
        if (cmd && !cmd.hidden) closeSearch();
        else openSearch();
      } else if (e.key === 'Escape') {
        closeSearch();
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

    updateClock();
    clockTimer = setInterval(updateClock, 1000);
    pollStatus();
    statusTimer = setInterval(pollStatus, 30000);

    bindShortcuts();
    initialized = true;
  }

  window.AtlasShell = {
    init,
    toast,
    openSearch,
    closeSearch,
    setMarketStatus,
  };
})();
