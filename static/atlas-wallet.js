'use strict';

(() => {
  const STORAGE_KEY = 'atlas.wallet.v1';
  const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  const INSTALL_LINKS = [
    { id: 'phantom', name: 'Phantom', url: 'https://phantom.app/download', mark: 'P' },
    { id: 'solflare', name: 'Solflare', url: 'https://solflare.com/download', mark: 'S' },
    { id: 'backpack', name: 'Backpack', url: 'https://backpack.app/download', mark: 'B' },
    { id: 'jupiter', name: 'Jupiter Mobile / Extension', url: 'https://jup.ag', mark: 'J' },
  ];

  const standardWallets = new Map();
  const subscribers = new Set();

  let activeStandardWallet = null;
  let activeStandardAccount = null;
  let activeLegacyProvider = null;
  let silentReconnectAttempted = false;
  let popoverOpen = false;
  let modalOpen = false;

  const state = {
    connected: false,
    mode: 'disconnected', // 'disconnected' | 'wallet' | 'watch'
    address: null,
    walletId: null,
    walletName: null,
    walletIcon: null,
    balances: [],
    totalUsd: null,
    balanceSource: null,
    loadingBalances: false,
    error: null,
  };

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
    const trimmed = url.trim();
    if (trimmed.startsWith('data:image/') || trimmed.startsWith('https://')) {
      return trimmed;
    }
    return null;
  }

  function shortAddress(addr) {
    if (!addr || addr.length < 10) return addr || '';
    return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
  }

  function formatUsd(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    return '$' + val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function cloneState() {
    return {
      connected: state.connected,
      mode: state.mode,
      address: state.address,
      walletId: state.walletId,
      walletName: state.walletName,
      walletIcon: state.walletIcon,
      balances: Array.isArray(state.balances) ? state.balances.slice() : [],
      totalUsd: state.totalUsd,
      balanceSource: state.balanceSource,
      loadingBalances: state.loadingBalances,
      error: state.error,
    };
  }

  function notify(eventName = 'atlas:wallet-changed') {
    const snap = cloneState();
    subscribers.forEach(fn => {
      try {
        fn(snap);
      } catch (_) {}
    });
    window.dispatchEvent(new CustomEvent(eventName, { detail: snap }));
    syncTriggerUi();
    if (popoverOpen) renderPopoverBody();
  }

  function savePersistence() {
    try {
      if (!state.connected || !state.address) {
        localStorage.removeItem(STORAGE_KEY);
        return;
      }
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          mode: state.mode,
          walletId: state.walletId,
          walletName: state.walletName,
          address: state.address,
        })
      );
    } catch (_) {}
  }

  function loadPersistence() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function normalizeWalletId(name) {
    return String(name || '')
      .toLowerCase()
      .replace(/\s+wallet$/i, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'solana-wallet';
  }

  function isSolanaStandardWallet(wallet) {
    if (!wallet || typeof wallet !== 'object') return false;
    const features = wallet.features || {};
    const chains = Array.isArray(wallet.chains) ? wallet.chains : [];
    const hasSolChain = chains.some(c => typeof c === 'string' && c.startsWith('solana:'));
    const hasSolSign = Boolean(features['solana:signTransaction'] || features['solana:signAndSendTransaction']);
    const hasConnect = Boolean(features['standard:connect']);
    return hasConnect && (hasSolChain || hasSolSign);
  }

  function registerStandardWallets(...wallets) {
    let added = false;
    for (const w of wallets) {
      if (!isSolanaStandardWallet(w)) continue;
      const id = normalizeWalletId(w.name);
      if (!standardWallets.has(id)) {
        standardWallets.set(id, {
          id,
          name: w.name || id,
          icon: safeIconUrl(w.icon),
          kind: 'standard',
          wallet: w,
        });
        added = true;
      }
    }
    if (added) {
      if (modalOpen) renderModalWallets();
      trySilentReconnect();
    }
  }

  function initWalletStandard() {
    const api = {
      register: (...wallets) => {
        const flat = [];
        for (const item of wallets) {
          if (Array.isArray(item)) flat.push(...item);
          else if (item) flat.push(item);
        }
        registerStandardWallets(...flat);
        return () => {};
      },
    };

    window.addEventListener('wallet-standard:register-wallet', event => {
      try {
        if (typeof event.detail === 'function') {
          event.detail(api);
        } else if (event.detail && Array.isArray(event.detail.wallets)) {
          api.register(...event.detail.wallets);
        }
      } catch (_) {}
    });

    try {
      if (Array.isArray(window.navigator?.wallets)) {
        api.register(...window.navigator.wallets);
      }
    } catch (_) {}

    try {
      window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }));
    } catch (_) {}
  }

  function getLegacyCandidates() {
    const list = [];
    const add = (id, name, provider) => {
      if (!provider || typeof provider !== 'object') return;
      if (typeof provider.connect !== 'function') return;
      list.push({ id, name, icon: null, kind: 'legacy', provider });
    };

    if (window.phantom?.solana) add('phantom', 'Phantom', window.phantom.solana);
    if (window.solflare) add('solflare', 'Solflare', window.solflare);
    if (window.backpack?.solana) add('backpack', 'Backpack', window.backpack.solana);
    if (window.jupiter?.solana) add('jupiter', 'Jupiter', window.jupiter.solana);
    if (window.okxwallet?.solana) add('okx', 'OKX Wallet', window.okxwallet.solana);
    if (window.coinbaseSolana) add('coinbase', 'Coinbase Wallet', window.coinbaseSolana);
    if (window.braveSolana) add('brave', 'Brave Wallet', window.braveSolana);

    if (window.solana) {
      const s = window.solana;
      let id = 'solana';
      let name = 'Solana Wallet';
      if (s.isPhantom) {
        id = 'phantom';
        name = 'Phantom';
      } else if (s.isSolflare) {
        id = 'solflare';
        name = 'Solflare';
      } else if (s.isBackpack) {
        id = 'backpack';
        name = 'Backpack';
      } else if (s.isJupiter) {
        id = 'jupiter';
        name = 'Jupiter';
      } else if (s.isBraveWallet) {
        id = 'brave';
        name = 'Brave Wallet';
      } else if (s.isOkxWallet || s.isOKExWallet) {
        id = 'okx';
        name = 'OKX Wallet';
      }
      add(id, name, s);
    }

    return list;
  }

  function buildUnifiedWalletEntries() {
    const byId = new Map();

    for (const [id, entry] of standardWallets.entries()) {
      byId.set(id, { ...entry, legacyProvider: null });
    }

    for (const leg of getLegacyCandidates()) {
      const existing = byId.get(leg.id);
      if (existing) {
        if (!existing.legacyProvider) existing.legacyProvider = leg.provider;
      } else {
        byId.set(leg.id, {
          id: leg.id,
          name: leg.name,
          icon: leg.icon,
          kind: 'legacy',
          wallet: null,
          legacyProvider: leg.provider,
        });
      }
    }

    return Array.from(byId.values());
  }

  function getDetectedWallets() {
    return buildUnifiedWalletEntries().map(w => ({
      id: w.id,
      name: w.name,
      icon: w.icon,
      kind: w.kind,
      installed: true,
    }));
  }

  function attachProviderListeners(entry) {
    if (entry.wallet?.features?.['standard:events']?.on) {
      try {
        entry.wallet.features['standard:events'].on('change', ({ accounts }) => {
          if (!state.connected || state.mode !== 'wallet' || state.walletId !== entry.id) return;
          if (!accounts || !accounts.length) {
            disconnect(true);
            return;
          }
          const next = accounts[0];
          if (next?.address && next.address !== state.address) {
            activeStandardAccount = next;
            state.address = next.address;
            savePersistence();
            notify('atlas:wallet-changed');
            refreshBalances();
          }
        });
      } catch (_) {}
    }
    if (entry.legacyProvider && typeof entry.legacyProvider.on === 'function') {
      try {
        entry.legacyProvider.on('accountChanged', pubkey => {
          if (!state.connected || state.mode !== 'wallet' || state.walletId !== entry.id) return;
          const nextAddr = pubkey?.toString?.();
          if (!nextAddr) {
            disconnect(true);
            return;
          }
          if (nextAddr !== state.address) {
            state.address = nextAddr;
            savePersistence();
            notify('atlas:wallet-changed');
            refreshBalances();
          }
        });
        entry.legacyProvider.on('disconnect', () => {
          if (state.connected && state.mode === 'wallet' && state.walletId === entry.id) {
            disconnect(true);
          }
        });
      } catch (_) {}
    }
  }

  async function connectWallet(walletId, { silent = false } = {}) {
    const entries = buildUnifiedWalletEntries();
    const targetId = walletId ? normalizeWalletId(walletId) : null;
    const entry = targetId ? entries.find(e => e.id === targetId || e.id === walletId) : entries[0];

    if (!entry) {
      if (!silent) {
        const msg = 'No compatible Solana wallet extension detected.';
        state.error = msg;
        notify('atlas:wallet-changed');
        throw new Error(msg);
      }
      return null;
    }

    state.error = null;

    try {
      let address = null;
      let stdAccount = null;

      if (entry.wallet && entry.wallet.features?.['standard:connect']) {
        const res = await entry.wallet.features['standard:connect'].connect(
          silent ? { silent: true } : undefined
        );
        const accounts = res?.accounts || entry.wallet.accounts || [];
        const solAcct =
          accounts.find(a => Array.isArray(a.chains) && a.chains.some(c => c.startsWith('solana:'))) ||
          accounts[0];
        if (solAcct?.address) {
          stdAccount = solAcct;
          address = String(solAcct.address);
        }
      }

      if (!address && entry.legacyProvider) {
        const resp = await entry.legacyProvider.connect(silent ? { onlyIfTrusted: true } : undefined);
        const pk = resp?.publicKey || entry.legacyProvider.publicKey;
        if (pk) address = pk.toString();
      }

      if (!address || !BASE58_RE.test(address)) {
        throw new Error('Wallet did not return a valid Solana address.');
      }

      activeStandardWallet = entry.wallet || null;
      activeStandardAccount = stdAccount;
      activeLegacyProvider = entry.legacyProvider || null;

      state.connected = true;
      state.mode = 'wallet';
      state.address = address;
      state.walletId = entry.id;
      state.walletName = entry.name;
      state.walletIcon = entry.icon;
      state.balances = [];
      state.totalUsd = null;
      state.balanceSource = null;
      state.error = null;

      attachProviderListeners(entry);
      savePersistence();
      closeModal();
      notify('atlas:wallet-changed');
      await refreshBalances();
      return cloneState();
    } catch (err) {
      if (!silent) {
        state.error = err?.message || 'Wallet connection failed.';
        renderModalError(state.error);
        notify('atlas:wallet-changed');
        throw err;
      }
      return null;
    }
  }

  async function connectWatchAddress(base58Address) {
    const addr = String(base58Address || '').trim();
    if (!BASE58_RE.test(addr)) {
      const msg = 'Enter a valid Base58 Solana public key (32–44 characters).';
      state.error = msg;
      renderModalError(msg);
      notify('atlas:wallet-changed');
      throw new Error(msg);
    }

    activeStandardWallet = null;
    activeStandardAccount = null;
    activeLegacyProvider = null;

    state.connected = true;
    state.mode = 'watch';
    state.address = addr;
    state.walletId = 'watch';
    state.walletName = 'Watch-Only';
    state.walletIcon = null;
    state.balances = [];
    state.totalUsd = null;
    state.balanceSource = null;
    state.error = null;

    savePersistence();
    closeModal();
    notify('atlas:wallet-changed');
    await refreshBalances();
    return cloneState();
  }

  async function disconnect(fromProviderEvent = false) {
    if (!fromProviderEvent && state.mode === 'wallet') {
      try {
        if (activeStandardWallet?.features?.['standard:disconnect']) {
          await activeStandardWallet.features['standard:disconnect'].disconnect();
        } else if (activeLegacyProvider && typeof activeLegacyProvider.disconnect === 'function') {
          await activeLegacyProvider.disconnect();
        }
      } catch (_) {}
    }

    activeStandardWallet = null;
    activeStandardAccount = null;
    activeLegacyProvider = null;

    state.connected = false;
    state.mode = 'disconnected';
    state.address = null;
    state.walletId = null;
    state.walletName = null;
    state.walletIcon = null;
    state.balances = [];
    state.totalUsd = null;
    state.balanceSource = null;
    state.loadingBalances = false;
    state.error = null;

    popoverOpen = false;
    syncPopoverVisibility();
    savePersistence();
    notify('atlas:wallet-changed');
    window.dispatchEvent(new CustomEvent('atlas:balances-updated', { detail: cloneState() }));
  }

  async function refreshBalances() {
    if (!state.connected || !state.address) return null;
    state.loadingBalances = true;
    state.error = null;
    notify('atlas:balances-updated');

    try {
      const resp = await fetch(`/api/jupiter/balances/${encodeURIComponent(state.address)}`);
      if (!resp.ok) {
        let msg = `HTTP ${resp.status}`;
        try {
          const errBody = await resp.json();
          msg = errBody.detail || errBody.error || msg;
        } catch (_) {}
        throw new Error(msg);
      }
      const data = await resp.json();
      state.balances = Array.isArray(data.balances) ? data.balances : [];
      state.totalUsd = typeof data.total_usd === 'number' ? data.total_usd : null;
      state.balanceSource = data.source || null;
      state.loadingBalances = false;
      state.error = null;
      notify('atlas:balances-updated');
      return data;
    } catch (err) {
      state.loadingBalances = false;
      state.error = err?.message || 'Unable to fetch Solana balances.';
      notify('atlas:balances-updated');
      return null;
    }
  }

  async function signTransaction(txBytesUint8Array) {
    if (!state.connected || state.mode !== 'wallet') {
      throw new Error('Connect a signing Solana wallet first (Watch-Only cannot sign).');
    }
    if (!(txBytesUint8Array instanceof Uint8Array)) {
      throw new Error('signTransaction requires a Uint8Array.');
    }

    if (activeStandardWallet?.features?.['solana:signTransaction'] && activeStandardAccount) {
      const signFeature = activeStandardWallet.features['solana:signTransaction'];
      const output = await signFeature.signTransaction({
        transaction: txBytesUint8Array,
        account: activeStandardAccount,
        chain: 'solana:mainnet',
      });
      const first = Array.isArray(output) ? output[0] : output;
      if (first?.signedTransaction instanceof Uint8Array) {
        return first.signedTransaction;
      }
      if (first?.signedTransaction) {
        return new Uint8Array(first.signedTransaction);
      }
      throw new Error('Wallet Standard did not return signedTransaction bytes.');
    }

    const legacy = activeLegacyProvider || getLegacyCandidates().find(c => c.id === state.walletId)?.provider;
    if (!legacy || typeof legacy.signTransaction !== 'function') {
      throw new Error('Connected wallet does not support signTransaction.');
    }
    if (typeof window.solanaWeb3?.VersionedTransaction === 'undefined') {
      throw new Error('@solana/web3.js VersionedTransaction is not loaded.');
    }

    const tx = window.solanaWeb3.VersionedTransaction.deserialize(txBytesUint8Array);
    const signed = await legacy.signTransaction(tx);
    return signed.serialize();
  }

  function getBalance(mint) {
    if (!mint) return null;
    return state.balances.find(b => b.mint === mint) || null;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }

  // =========================================================================
  // DOM Rendering: Modal, Popover & Topbar Trigger Sync
  // =========================================================================
  function ensureModalDom() {
    if (document.getElementById('atlas-wallet-modal-backdrop')) return;
    const backdrop = document.createElement('div');
    backdrop.id = 'atlas-wallet-modal-backdrop';
    backdrop.className = 'atlas-modal-backdrop';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div id="atlas-wallet-modal" class="atlas-modal" role="dialog" aria-modal="true" aria-labelledby="atlas-wallet-modal-title">
        <div class="atlas-modal-head">
          <h2 id="atlas-wallet-modal-title" class="atlas-modal-title">Connect Solana Wallet</h2>
          <button type="button" id="atlas-wallet-modal-close" class="atlas-modal-close" aria-label="Close">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
        <div class="atlas-modal-body">
          <div id="atlas-wallet-modal-error" class="atlas-badge atlas-badge-neg" hidden style="padding:8px 10px;text-transform:none;letter-spacing:0;white-space:normal;"></div>
          <div>
            <div class="atlas-label" style="margin-bottom:8px;">Detected Browser Wallets</div>
            <div id="atlas-wallet-detected-list" class="atlas-wallet-list"></div>
          </div>
          <div class="atlas-divider">Or Watch Address</div>
          <form id="atlas-watch-form" class="atlas-watch-form">
            <input
              type="text"
              id="atlas-watch-input"
              class="atlas-input atlas-input-mono"
              placeholder="Solana Base58 public key…"
              autocomplete="off"
              spellcheck="false"
            />
            <button type="submit" class="atlas-btn atlas-btn-secondary">Watch</button>
          </form>
          <div style="font-size:11.5px;color:var(--text-muted);line-height:1.45;">
            Non-custodial: transactions are signed locally in your extension. Watch-Only inspects live SPL &amp; Token-2022 holdings without signing privileges.
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) closeModal();
    });
    document.getElementById('atlas-wallet-modal-close').addEventListener('click', closeModal);
    document.getElementById('atlas-watch-form').addEventListener('submit', async e => {
      e.preventDefault();
      const input = document.getElementById('atlas-watch-input');
      try {
        await connectWatchAddress(input.value);
        window.AtlasShell?.toast?.('Watching Solana address', 'info');
      } catch (_) {}
    });
  }

  function renderModalError(msg) {
    const el = document.getElementById('atlas-wallet-modal-error');
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
    } else {
      el.hidden = false;
      el.textContent = msg;
    }
  }

  function renderModalWallets() {
    const host = document.getElementById('atlas-wallet-detected-list');
    if (!host) return;
    const wallets = getDetectedWallets();

    if (wallets.length) {
      host.innerHTML = wallets.map(w => {
        const iconHtml = w.icon
          ? `<img class="atlas-wallet-icon" src="${esc(w.icon)}" alt="">`
          : `<span class="atlas-wallet-icon">${esc(w.name.slice(0, 1).toUpperCase())}</span>`;
        const tag = w.kind === 'standard' ? 'Standard' : 'Injected';
        return `
          <button type="button" class="atlas-wallet-item" data-connect-wallet="${esc(w.id)}">
            <span class="atlas-wallet-item-left">
              ${iconHtml}
              <span>
                <strong style="display:block;font-size:13px;">${esc(w.name)}</strong>
                <span style="font-size:11px;color:var(--text-muted);">${esc(tag)} · Solana Mainnet</span>
              </span>
            </span>
            <span class="atlas-badge atlas-badge-pos">Detected</span>
          </button>
        `;
      }).join('');

      host.querySelectorAll('[data-connect-wallet]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-connect-wallet');
          btn.disabled = true;
          try {
            await connectWallet(id);
            window.AtlasShell?.toast?.(`Connected ${state.walletName}`, 'pos');
          } catch (_) {
            btn.disabled = false;
          }
        });
      });
    } else {
      host.innerHTML = `
        <div style="font-size:12px;color:var(--text-secondary);padding:6px 0 4px;">
          No Solana wallet extension detected in this browser. Install one below or watch any public address.
        </div>
        ${INSTALL_LINKS.map(item => `
          <a class="atlas-wallet-item" href="${esc(item.url)}" target="_blank" rel="noopener">
            <span class="atlas-wallet-item-left">
              <span class="atlas-wallet-icon">${esc(item.mark)}</span>
              <span>
                <strong style="display:block;font-size:12.5px;">${esc(item.name)}</strong>
                <span style="font-size:11px;color:var(--text-muted);">Install Browser Extension</span>
              </span>
            </span>
            <span class="atlas-badge">Install ↗</span>
          </a>
        `).join('')}
      `;
    }
  }

  function openModal() {
    ensureModalDom();
    popoverOpen = false;
    syncPopoverVisibility();
    renderModalError(null);
    renderModalWallets();
    const backdrop = document.getElementById('atlas-wallet-modal-backdrop');
    backdrop.hidden = false;
    modalOpen = true;
    const watchInput = document.getElementById('atlas-watch-input');
    if (watchInput && state.mode === 'watch' && state.address) {
      watchInput.value = state.address;
    }
  }

  function closeModal() {
    const backdrop = document.getElementById('atlas-wallet-modal-backdrop');
    if (backdrop) backdrop.hidden = true;
    modalOpen = false;
  }

  function ensurePopoverDom() {
    const wrap = document.getElementById('atlas-wallet-wrap');
    if (!wrap) return null;
    let pop = document.getElementById('atlas-wallet-popover');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'atlas-wallet-popover';
      pop.className = 'atlas-popover';
      pop.hidden = true;
      wrap.appendChild(pop);
    }
    return pop;
  }

  function renderPopoverBody() {
    const pop = ensurePopoverDom();
    if (!pop || !state.connected) return;

    const topBalances = (state.balances || []).slice(0, 4);
    const modeBadge = state.mode === 'watch'
      ? '<span class="atlas-badge atlas-badge-info">Watch-Only</span>'
      : `<span class="atlas-badge atlas-badge-pos">${esc(state.walletName || 'Connected')}</span>`;

    pop.innerHTML = `
      <div class="atlas-popover-head">
        <div>
          <div class="atlas-popover-addr">${esc(shortAddress(state.address))}</div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">
            ${state.balanceSource ? `Source: ${esc(state.balanceSource)}` : 'Solana Mainnet'}
          </div>
        </div>
        ${modeBadge}
      </div>
      <div class="atlas-popover-body">
        <div class="atlas-popover-equity">
          <span style="font-size:11.5px;color:var(--text-secondary);">Total Equity</span>
          <strong class="atlas-num" style="font-size:16px;">${state.loadingBalances ? 'Loading…' : formatUsd(state.totalUsd)}</strong>
        </div>
        ${topBalances.length ? `
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${topBalances.map(b => `
              <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;">
                <span style="color:var(--text-secondary);"><strong>${esc(b.symbol)}</strong> · <span class="atlas-num">${Number(b.ui_amount || 0).toLocaleString('en-US', { maximumFractionDigits: 4 })}</span></span>
                <span class="atlas-num">${b.usd_value != null ? formatUsd(b.usd_value) : '—'}</span>
              </div>
            `).join('')}
          </div>
        ` : `<div style="font-size:12px;color:var(--text-muted);">${state.loadingBalances ? 'Fetching SPL & Token-2022 balances…' : 'No non-zero SPL balances found.'}</div>`}
        <div class="atlas-popover-actions">
          <button type="button" class="atlas-btn atlas-btn-sm" id="atlas-pop-copy">Copy Address</button>
          <a class="atlas-btn atlas-btn-sm" href="https://solscan.io/account/${esc(state.address)}" target="_blank" rel="noopener">Solscan ↗</a>
          <button type="button" class="atlas-btn atlas-btn-sm" id="atlas-pop-refresh">Refresh</button>
          <button type="button" class="atlas-btn atlas-btn-sm" id="atlas-pop-switch">Switch Wallet</button>
        </div>
        <button type="button" class="atlas-btn atlas-btn-danger atlas-btn-sm" id="atlas-pop-disconnect" style="width:100%;">Disconnect</button>
      </div>
    `;

    pop.querySelector('#atlas-pop-copy')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(state.address);
        window.AtlasShell?.toast?.('Address copied to clipboard', 'pos');
      } catch (_) {
        window.AtlasShell?.toast?.(state.address, 'info');
      }
    });
    pop.querySelector('#atlas-pop-refresh')?.addEventListener('click', () => {
      refreshBalances();
    });
    pop.querySelector('#atlas-pop-switch')?.addEventListener('click', () => {
      openModal();
    });
    pop.querySelector('#atlas-pop-disconnect')?.addEventListener('click', () => {
      disconnect();
    });
  }

  function syncPopoverVisibility() {
    const pop = document.getElementById('atlas-wallet-popover');
    if (pop) pop.hidden = !popoverOpen || !state.connected;
  }

  function togglePopover() {
    if (!state.connected) {
      openModal();
      return;
    }
    popoverOpen = !popoverOpen;
    if (popoverOpen) renderPopoverBody();
    syncPopoverVisibility();
  }

  function syncTriggerUi() {
    const btn = document.getElementById('atlas-wallet-btn');
    if (!btn) return;
    if (state.connected && state.address) {
      btn.classList.add('is-connected');
      btn.classList.toggle('is-watch', state.mode === 'watch');
      const usdPart = state.totalUsd != null
        ? `<span class="atlas-wallet-usd">${esc(formatUsd(state.totalUsd))}</span>`
        : '';
      btn.innerHTML = `
        <span class="atlas-wallet-dot" aria-hidden="true"></span>
        <span>${esc(shortAddress(state.address))}</span>
        ${usdPart}
      `;
    } else {
      btn.classList.remove('is-connected', 'is-watch');
      btn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <rect x="2" y="5" width="20" height="14" rx="2"/>
          <path d="M16 12h4"/>
        </svg>
        <span>Connect Wallet</span>
      `;
    }
  }

  function bindGlobalEvents() {
    document.addEventListener('click', e => {
      const wrap = document.getElementById('atlas-wallet-wrap');
      if (popoverOpen && wrap && !wrap.contains(e.target)) {
        popoverOpen = false;
        syncPopoverVisibility();
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (modalOpen) closeModal();
        if (popoverOpen) {
          popoverOpen = false;
          syncPopoverVisibility();
        }
      }
    });
  }

  async function trySilentReconnect() {
    if (silentReconnectAttempted || state.connected) return;
    const saved = loadPersistence();
    if (!saved || !saved.address) return;

    if (saved.mode === 'watch' && BASE58_RE.test(saved.address)) {
      silentReconnectAttempted = true;
      await connectWatchAddress(saved.address).catch(() => {});
      return;
    }

    if (saved.mode === 'wallet' && saved.walletId) {
      const detected = getDetectedWallets();
      const hasMatch = detected.some(w => w.id === saved.walletId);
      if (!hasMatch) return;
      silentReconnectAttempted = true;
      await connectWallet(saved.walletId, { silent: true }).catch(() => {});
    }
  }

  function init() {
    initWalletStandard();
    bindGlobalEvents();
    trySilentReconnect();
    setTimeout(trySilentReconnect, 150);
    setTimeout(trySilentReconnect, 600);
  }

  window.AtlasWallet = {
    get state() {
      return cloneState();
    },
    getState: cloneState,
    getDetectedWallets,
    connectWallet,
    connectWatchAddress,
    disconnect,
    refreshBalances,
    signTransaction,
    getBalance,
    openModal,
    closeModal,
    togglePopover,
    syncTriggerUi,
    subscribe,
    shortAddress,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
