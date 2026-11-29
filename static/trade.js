'use strict';

(() => {
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const SOL_MINT = 'So11111111111111111111111111111111111111112';
  const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const QUOTE_REFRESH_SEC = 12;

  const SYMBOL_MAP = {
    SOLUSDT: 'SOL', 'SOL-USD': 'SOL', SOL: 'SOL',
    BTCUSDT: 'cbBTC', 'BTC-USD': 'cbBTC', cbBTC: 'cbBTC', WBTC: 'WBTC',
    ETHUSDT: 'WETH', 'ETH-USD': 'WETH', WETH: 'WETH',
    JUPUSDT: 'JUP', JUP: 'JUP', JTOUSDT: 'JTO', JTO: 'JTO',
    PYTHUSDT: 'PYTH', PYTH: 'PYTH', '1000BONKUSDT': 'BONK', BONK: 'BONK',
    RAYUSDT: 'RAY', RAY: 'RAY', RENDERUSDT: 'RENDER', RENDER: 'RENDER',
    WIFUSDT: 'WIF', WIF: 'WIF',
    NVDA: 'NVDAx', NVDAx: 'NVDAx',
    AAPL: 'AAPLx', AAPLx: 'AAPLx',
    TSLA: 'TSLAx', TSLAx: 'TSLAx',
    MSFT: 'MSFTx', MSFTx: 'MSFTx',
    AMZN: 'AMZNx', AMZNx: 'AMZNx',
    GOOGL: 'GOOGLx', GOOGLx: 'GOOGLx',
    META: 'METAx', METAx: 'METAx',
    SPY: 'SPYx', SPYx: 'SPYx',
    QQQ: 'QQQx', QQQx: 'QQQx',
    'GC=F': 'GLDx', GLD: 'GLDx', GLDx: 'GLDx',
    COIN: 'COINx', COINx: 'COINx',
    MSTR: 'MSTRx', MSTRx: 'MSTRx',
    CRCL: 'CRCLx', CRCLx: 'CRCLx',
    PLTR: 'PLTRx', PLTRx: 'PLTRx',
    HOOD: 'HOODx', HOODx: 'HOODx',
  };

  const state = {
    symbol: new URLSearchParams(location.search).get('symbol') || 'SOLUSDT',
    interval: '15m',
    range: 'all',
    chartData: null,
    chart: null,
    mainSeries: null,
    compareSeries: null,
    userLines: [],
    entryLines: [],
    activeTool: 'crosshair',
    measureAnchor: null,
    indicators: {
      spotCvd: true,
      perpCvd: true,
      oi: true,
      funding: true,
      premium: true,
      ma: false,
      mono: true,
    },
    side: (new URLSearchParams(location.search).get('side') || '').toLowerCase() === 'sell' ? 'sell' : 'buy',
    inMint: USDC_MINT,
    outMint: SOL_MINT,
    registry: [],
    perpMarkets: [],
    tradfiUniverse: [],
    quote: null,
    quoteTimer: null,
    quoteCountdown: QUOTE_REFRESH_SEC,
    quoteReqId: 0,
    executing: false,
    shieldCache: new Map(),
    shieldReqId: 0,
    signals: [],
    mktTab: 'perps',
    searchCat: 'all',
    symbolModalMode: 'switch',
    tokenModalSide: 'in',
    tokenModalCat: 'all',
    tokenSearchTimer: null,
    tokenSearchSeq: 0,
    tokenRemoteHits: [],
    heatmapOpen: false,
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
    const trimmed = url.trim();
    if (trimmed.startsWith('https://') || trimmed.startsWith('data:image/')) {
      return trimmed;
    }
    return null;
  }

  function fmtPx(val, maxDec = 2) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    const abs = Math.abs(val);
    if (abs > 0 && abs < 0.01) return val.toFixed(6);
    if (abs > 0 && abs < 5) return val.toFixed(Math.max(4, maxDec));
    return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: maxDec });
  }

  function fmtBal(val) {
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return '0.00';
    if (val < 0.0001) return val.toFixed(6);
    if (val < 1) return val.toLocaleString('en-US', { maximumFractionDigits: 6 });
    return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 5 });
  }

  function fmtCompact(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    const sign = val < 0 ? '-' : '';
    const a = Math.abs(val);
    if (a >= 1e9) return sign + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return sign + (a / 1e3).toFixed(1) + 'K';
    return sign + a.toFixed(2);
  }

  function fmtPct(val, digits = 2) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    return (val > 0 ? '+' : '') + val.toFixed(digits) + '%';
  }

  function shortMint(mint) {
    if (!mint || mint.length < 10) return mint || '';
    return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
  }

  async function api(url, opts) {
    const resp = await fetch(url, opts);
    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try {
        const j = await resp.json();
        msg = j.detail || j.error || msg;
      } catch (_) {}
      throw new Error(msg);
    }
    return resp.json();
  }

  function uint8ToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }

  function base64ToUint8(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function getWalletState() {
    return window.AtlasWallet?.getState?.() || {
      connected: false,
      mode: 'disconnected',
      address: null,
      balances: [],
      totalUsd: null,
      loadingBalances: false,
    };
  }

  function getWalletBalance(mint) {
    if (!mint || !window.AtlasWallet?.getBalance) return 0;
    return Number(window.AtlasWallet.getBalance(mint)?.ui_amount || 0);
  }

  function getTokenMeta(mint) {
    if (!mint) return { mint: '', symbol: '—', name: '', decimals: 6, category: 'crypto', icon: null, verified: false };
    const fromReg = state.registry.find(t => t.mint === mint);
    if (fromReg) return fromReg;
    const fromBal = window.AtlasWallet?.getBalance?.(mint);
    if (fromBal) {
      return {
        mint: fromBal.mint,
        symbol: fromBal.symbol || shortMint(mint),
        name: fromBal.name || 'Solana Token',
        decimals: fromBal.decimals ?? 6,
        icon: fromBal.icon || null,
        usd_price: fromBal.usd_price ?? null,
        category: fromBal.category || 'crypto',
        verified: false,
      };
    }
    return {
      mint,
      symbol: mint === USDC_MINT ? 'USDC' : mint === SOL_MINT ? 'SOL' : shortMint(mint),
      name: mint === USDC_MINT ? 'USD Coin' : mint === SOL_MINT ? 'Solana' : 'Solana Token',
      decimals: mint === SOL_MINT ? 9 : 6,
      icon: null,
      usd_price: null,
      category: 'crypto',
      verified: false,
    };
  }

  function renderTokenAvatarInner(tok) {
    const sym = String(tok?.symbol || '?').trim();
    const monogram = esc(sym.slice(0, 2).toUpperCase() || '?');
    const icon = safeIconUrl(tok?.icon);
    if (icon) {
      return `<span class="tok-monogram">${monogram}</span><img class="tok-avatar-img" src="${esc(icon)}" alt="" loading="lazy" onerror="this.remove()">`;
    }
    return `<span class="tok-monogram">${monogram}</span>`;
  }

  // --- Header Telemetry ---
  function renderHeaderTelemetry(data) {
    const st = data?.stats || {};
    $('active-sym-label').textContent = data?.display_symbol || state.symbol;

    const kindEl = $('active-sym-kind');
    if (kindEl) {
      const cls = data?.asset_class;
      kindEl.textContent = cls === 'crypto_perp' ? 'PERP' : cls === 'xstock' ? 'xSTOCK' : cls === 'solana' ? 'SOLANA' : 'TRADFI';
    }

    $('hdr-price').textContent = st.last_price != null ? '$' + fmtPx(st.last_price) : '—';

    const chgEl = $('hdr-chg');
    chgEl.textContent = fmtPct(st.change_24h_pct);
    chgEl.className = 'atlas-num ' + (st.change_24h_pct > 0 ? 'pos' : st.change_24h_pct < 0 ? 'neg' : '');

    $('hdr-vol').textContent = st.volume_24h_usd != null ? '$' + fmtCompact(st.volume_24h_usd) : '—';

    const oiWrap = $('hdr-oi-wrap');
    const frWrap = $('hdr-fr-wrap');
    const basisWrap = $('hdr-basis-wrap');

    if (data?.asset_class === 'crypto_perp') {
      oiWrap.hidden = false;
      frWrap.hidden = false;
      basisWrap.hidden = true;
      $('hdr-oi').textContent = st.oi_usd != null ? '$' + fmtCompact(st.oi_usd) : (st.oi_coins != null ? fmtCompact(st.oi_coins) : '—');
      const fr = st.funding_8h_pct;
      const frEl = $('hdr-fr');
      frEl.textContent = fr != null ? `${fr > 0 ? '+' : ''}${fr.toFixed(4)}%` : '—';
      frEl.className = 'atlas-num ' + (fr > 0.02 ? 'neg' : fr < 0 ? 'pos' : '');
    } else if (data?.asset_class === 'xstock') {
      oiWrap.hidden = true;
      frWrap.hidden = true;
      basisWrap.hidden = false;
      const bEl = $('hdr-basis');
      bEl.textContent = st.basis_pct != null ? fmtPct(st.basis_pct) : 'n/a';
      bEl.className = 'atlas-num ' + (st.basis_pct != null ? (st.basis_pct < 0 ? 'pos' : 'neg') : '');
    } else {
      oiWrap.hidden = true;
      frWrap.hidden = true;
      basisWrap.hidden = true;
    }
  }

  // --- Chart Engine (TradingView Lightweight Charts v5 Multi-Pane + Canvas Fallback) ---
  function destroyChart() {
    if (state.chart) {
      try {
        state.chart.remove();
      } catch (_) {}
      state.chart = null;
    }
    state.mainSeries = null;
    state.compareSeries = null;
    state.userLines = [];
    state.entryLines = [];
    const stage = $('chart-stage');
    if (stage) {
      stage.querySelectorAll('.lwc-fallback-wrap').forEach(el => el.remove());
    }
  }

  function attachPaneLegend(chart, paneIdx, titleHtml, initialVal = '') {
    try {
      const panes = chart.panes();
      const pane = panes[paneIdx];
      const host = pane?.getHTMLElement?.();
      if (!host) return null;
      host.style.position = 'relative';
      const el = document.createElement('div');
      el.className = 'pane-legend';
      el.innerHTML = `<span class="lg-title">${titleHtml}</span><span class="lg-val">${esc(initialVal)}</span>`;
      host.appendChild(el);
      return el.querySelector('.lg-val');
    } catch (_) {
      return null;
    }
  }

  function renderFallbackCanvas(data) {
    const stage = $('chart-stage');
    if (!stage) return;
    const wrap = document.createElement('div');
    wrap.className = 'lwc-fallback-wrap';
    wrap.style.cssText = 'position:absolute;inset:0;padding:12px;';
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block;';
    wrap.appendChild(canvas);
    stage.appendChild(wrap);

    const candles = data.candles || [];
    if (!candles.length) return;
    const rect = wrap.getBoundingClientRect();
    const w = Math.max(300, rect.width || 700);
    const h = Math.max(240, rect.height || 420);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const maxP = Math.max(...highs);
    const minP = Math.min(...lows);
    const span = (maxP - minP) || 1;
    const padL = 10, padR = 64, padT = 28, padB = 24;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const xAt = i => padL + (i / Math.max(1, candles.length - 1)) * plotW;
    const yAt = v => padT + (1 - (v - minP) / span) * plotH;
    const bw = Math.max(2, Math.min(8, plotW / candles.length * 0.65));

    candles.forEach((c, i) => {
      const x = xAt(i);
      const up = c.close >= c.open;
      ctx.strokeStyle = up ? '#f4f4f5' : '#71717a';
      ctx.beginPath();
      ctx.moveTo(x, yAt(c.high));
      ctx.lineTo(x, yAt(c.low));
      ctx.stroke();

      const yO = yAt(c.open), yC = yAt(c.close);
      ctx.fillStyle = up ? '#f4f4f5' : '#27272a';
      ctx.fillRect(x - bw / 2, Math.min(yO, yC), bw, Math.max(1.5, Math.abs(yO - yC)));
    });
    ctx.fillStyle = '#f4f4f5';
    ctx.font = '600 12px Inter, sans-serif';
    ctx.fillText(`${data.symbol} · ${data.interval} · ${data.exchange || ''}`, 12, 18);
  }

  function applyRangeFilter() {
    if (!state.chart || !state.chartData?.candles?.length) return;
    const candles = state.chartData.candles;
    const tsApi = state.chart.timeScale();
    if (state.range === 'all') {
      tsApi.fitContent();
      return;
    }
    const secMap = {
      '1d': 86400,
      '5d': 5 * 86400,
      '1m': 30 * 86400,
      '3m': 90 * 86400,
      '6m': 180 * 86400,
      '1y': 365 * 86400,
    };
    const span = secMap[state.range];
    if (!span) {
      tsApi.fitContent();
      return;
    }
    const lastTs = candles[candles.length - 1].time;
    const fromTs = Math.max(candles[0].time, lastTs - span);
    tsApi.setVisibleRange({ from: fromTs, to: lastTs });
  }

  function drawReferencePriceLines() {
    if (!state.mainSeries || !state.chartData) return;
    state.entryLines.forEach(pl => {
      try { state.mainSeries.removePriceLine(pl); } catch (_) {}
    });
    state.entryLines = [];

    if (state.chartData.underlying_price && state.chartData.asset_class === 'xstock') {
      state.entryLines.push(state.mainSeries.createPriceLine({
        price: state.chartData.underlying_price,
        color: '#f59e0b',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: `${state.chartData.underlying_symbol} Close`,
      }));
    }
  }

  function renderChart(data) {
    destroyChart();
    const stage = $('chart-stage');
    if (!stage || !data?.candles?.length) return;

    if (typeof window.LightweightCharts === 'undefined' || !window.LightweightCharts.createChart) {
      renderFallbackCanvas(data);
      return;
    }

    const LWC = window.LightweightCharts;
    const mono = state.indicators.mono;
    const upColor = mono ? '#f4f4f5' : '#22c55e';
    const dnColor = mono ? '#18181d' : '#ef4444';
    const dnBorder = mono ? '#71717a' : '#ef4444';
    const wickUp = mono ? '#e4e4e7' : '#22c55e';
    const wickDn = mono ? '#71717a' : '#ef4444';

    const chart = LWC.createChart(stage, {
      autoSize: true,
      layout: {
        background: { type: LWC.ColorType.Solid, color: '#09090b' },
        textColor: '#a1a1aa',
        fontFamily: 'JetBrains Mono, Inter, monospace',
        fontSize: 11,
        panes: {
          separatorColor: 'rgba(255, 255, 255, 0.08)',
          separatorHoverColor: '#3b82f6',
          enableResize: true,
        },
      },
      grid: {
        vertLines: { color: 'rgba(255, 255, 255, 0.035)' },
        horzLines: { color: 'rgba(255, 255, 255, 0.035)' },
      },
      crosshair: {
        mode: LWC.CrosshairMode.Normal,
        vertLine: { color: 'rgba(244, 244, 245, 0.32)', style: 2, labelBackgroundColor: '#18181d' },
        horzLine: { color: 'rgba(244, 244, 245, 0.32)', style: 2, labelBackgroundColor: '#18181d' },
      },
      rightPriceScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        scaleMargins: { top: 0.1, bottom: 0.1 },
      },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        timeVisible: data.interval !== '1d',
        secondsVisible: false,
      },
    });
    state.chart = chart;

    const mainSeries = chart.addSeries(LWC.CandlestickSeries, {
      upColor,
      downColor: dnColor,
      borderUpColor: upColor,
      borderDownColor: dnBorder,
      wickUpColor: wickUp,
      wickDownColor: wickDn,
    }, 0);
    mainSeries.setData(data.candles);
    state.mainSeries = mainSeries;

    const lastC = data.candles[data.candles.length - 1];
    const mainLg = attachPaneLegend(
      chart,
      0,
      `${esc(data.display_symbol || data.symbol)} · ${esc(data.interval)} · ${esc(data.exchange || '')}`,
      `O ${fmtPx(lastC.open)}  H ${fmtPx(lastC.high)}  L ${fmtPx(lastC.low)}  C ${fmtPx(lastC.close)}`
    );

    if (state.indicators.ma && data.ma50?.length) {
      const ma50S = chart.addSeries(LWC.LineSeries, { color: '#f59e0b', lineWidth: 1.5, priceLineVisible: false }, 0);
      ma50S.setData(data.ma50);
    }
    if (state.indicators.ma && data.ma200?.length) {
      const ma200S = chart.addSeries(LWC.LineSeries, { color: '#a855f7', lineWidth: 1.5, priceLineVisible: false }, 0);
      ma200S.setData(data.ma200);
    }

    let nextPane = 1;
    const stretchFactors = [3.1];
    const legendUpdaters = [];

    if (data.asset_class === 'crypto_perp') {
      if ((state.indicators.spotCvd && data.spot_cvd?.length) || (state.indicators.perpCvd && data.perp_cvd?.length)) {
        const pIdx = nextPane++;
        stretchFactors.push(1.15);
        let spotS = null;
        let perpS = null;
        if (state.indicators.spotCvd && data.spot_cvd?.length) {
          spotS = chart.addSeries(LWC.CandlestickSeries, {
            upColor: '#f4f4f5',
            downColor: '#27272a',
            borderUpColor: '#f4f4f5',
            borderDownColor: '#71717a',
            wickUpColor: '#f4f4f5',
            wickDownColor: '#71717a',
            priceFormat: { type: 'volume' },
          }, pIdx);
          spotS.setData(data.spot_cvd);
        }
        if (state.indicators.perpCvd && data.perp_cvd?.length) {
          perpS = chart.addSeries(LWC.LineSeries, {
            color: '#3b82f6',
            lineWidth: 1.6,
            priceLineVisible: false,
            priceFormat: { type: 'volume' },
          }, pIdx);
          perpS.setData(data.perp_cvd);
        }
        const spotLast = data.spot_cvd?.[data.spot_cvd.length - 1]?.close;
        const perpLast = data.perp_cvd?.[data.perp_cvd.length - 1]?.value;
        const lg = attachPaneLegend(
          chart,
          pIdx,
          'Spot Volume CVD (Candles) <span class="lg-blue">&amp; Perp CVD</span>',
          `Spot ${fmtCompact(spotLast)} · Perp ${fmtCompact(perpLast)}`
        );
        legendUpdaters.push(param => {
          if (!lg) return;
          const sd = spotS ? param.seriesData?.get(spotS) : null;
          const pd = perpS ? param.seriesData?.get(perpS) : null;
          if (!sd && !pd) {
            lg.textContent = `Spot ${fmtCompact(spotLast)} · Perp ${fmtCompact(perpLast)}`;
            return;
          }
          lg.textContent = `Spot ${fmtCompact(sd?.close ?? spotLast)} · Perp ${fmtCompact(pd?.value ?? perpLast)}`;
        });
      }

      if (state.indicators.oi && data.open_interest?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(1.0);
        const oiS = chart.addSeries(LWC.CandlestickSeries, {
          upColor: '#2563eb',
          downColor: '#52525b',
          borderUpColor: '#3b82f6',
          borderDownColor: '#71717a',
          wickUpColor: '#3b82f6',
          wickDownColor: '#71717a',
          priceFormat: { type: 'volume' },
        }, pIdx);
        oiS.setData(data.open_interest);
        const oiLast = data.open_interest[data.open_interest.length - 1].close;
        const lg = attachPaneLegend(chart, pIdx, 'Aggregated Open Interest', fmtCompact(oiLast));
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData?.get(oiS);
          lg.textContent = d ? `O ${fmtCompact(d.open)} H ${fmtCompact(d.high)} L ${fmtCompact(d.low)} C ${fmtCompact(d.close)}` : fmtCompact(oiLast);
        });
      }

      if (state.indicators.funding && data.funding_rate?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.95);
        const frS = chart.addSeries(LWC.AreaSeries, {
          lineColor: '#3b82f6',
          topColor: 'rgba(59, 130, 246, 0.34)',
          bottomColor: 'rgba(59, 130, 246, 0.02)',
          lineWidth: 1.6,
          priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
        }, pIdx);
        frS.setData(data.funding_rate);
        const frLast = data.funding_rate[data.funding_rate.length - 1].value;
        const lg = attachPaneLegend(chart, pIdx, 'OI-Weighted Funding Rate (8h)', `${frLast.toFixed(4)}%`);
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData?.get(frS);
          const v = d ? d.value : frLast;
          lg.textContent = `${v.toFixed(4)}% (${(v * 3 * 365).toFixed(1)}% APR)`;
        });
      }

      if (state.indicators.premium && data.premium?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.75);
        const prS = chart.addSeries(LWC.HistogramSeries, {
          color: '#71717a',
          priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
        }, pIdx);
        prS.setData(data.premium);
        const prLast = data.premium[data.premium.length - 1].value;
        const lg = attachPaneLegend(chart, pIdx, 'Aggregated Premium (%)', `${prLast.toFixed(4)}%`);
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData?.get(prS);
          lg.textContent = `${(d ? d.value : prLast).toFixed(4)}%`;
        });
      }
    } else {
      if (data.volume?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.95);
        const volS = chart.addSeries(LWC.HistogramSeries, {
          color: '#52525b',
          priceFormat: { type: 'volume' },
        }, pIdx);
        volS.setData(data.volume);
        const vLast = data.volume[data.volume.length - 1].value;
        const lg = attachPaneLegend(chart, pIdx, 'Volume', fmtCompact(vLast));
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData?.get(volS);
          lg.textContent = fmtCompact(d ? d.value : vLast);
        });
      }
      if (data.basis_series?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.9);
        const bsS = chart.addSeries(LWC.AreaSeries, {
          lineColor: '#3b82f6',
          topColor: 'rgba(59, 130, 246, 0.28)',
          bottomColor: 'rgba(59, 130, 246, 0.02)',
          lineWidth: 1.6,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        }, pIdx);
        bsS.setData(data.basis_series);
        const bLast = data.basis_series[data.basis_series.length - 1].value;
        const lg = attachPaneLegend(chart, pIdx, `On-Chain Basis vs ${esc(data.underlying_symbol)} (%)`, fmtPct(bLast));
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData?.get(bsS);
          lg.textContent = fmtPct(d ? d.value : bLast);
        });
      }
    }

    try {
      const panes = chart.panes();
      panes.forEach((p, idx) => {
        if (typeof p.setStretchFactor === 'function' && stretchFactors[idx]) {
          p.setStretchFactor(stretchFactors[idx]);
        }
      });
    } catch (_) {}

    chart.subscribeCrosshairMove(param => {
      if (mainLg) {
        const d = param.seriesData?.get(mainSeries);
        if (d) {
          mainLg.textContent = `O ${fmtPx(d.open)}  H ${fmtPx(d.high)}  L ${fmtPx(d.low)}  C ${fmtPx(d.close)}`;
        } else {
          mainLg.textContent = `O ${fmtPx(lastC.open)}  H ${fmtPx(lastC.high)}  L ${fmtPx(lastC.low)}  C ${fmtPx(lastC.close)}`;
        }
      }
      legendUpdaters.forEach(fn => fn(param));
    });

    chart.subscribeClick(param => {
      if (!param.point || !param.time) return;
      const px = mainSeries.coordinateToPrice(param.point.y);
      if (px == null || !Number.isFinite(px)) return;

      if (state.activeTool === 'hline') {
        const line = mainSeries.createPriceLine({
          price: px,
          color: '#3b82f6',
          lineWidth: 1,
          lineStyle: 0,
          axisLabelVisible: true,
          title: 'Line',
        });
        state.userLines.push(line);
        setActiveTool('crosshair');
      } else if (state.activeTool === 'measure') {
        if (!state.measureAnchor) {
          state.measureAnchor = { price: px, time: param.time };
          const mr = $('measure-readout');
          mr.hidden = false;
          mr.textContent = `Measure start: $${fmtPx(px)} — click target bar`;
        } else {
          const pctDiff = ((px / state.measureAnchor.price) - 1) * 100;
          const mr = $('measure-readout');
          mr.hidden = false;
          mr.textContent = `Δ ${fmtPct(pctDiff)} ($${fmtPx(state.measureAnchor.price)} → $${fmtPx(px)})`;
          state.measureAnchor = null;
          setActiveTool('crosshair');
        }
      }
    });

    drawReferencePriceLines();
    applyRangeFilter();
  }

  async function loadChart(symbol = state.symbol, interval = state.interval) {
    state.symbol = symbol;
    state.interval = interval;
    const loader = $('chart-loading');
    if (loader) loader.hidden = false;
    try {
      const data = await api(`/api/crypto/chart/${encodeURIComponent(symbol)}?interval=${encodeURIComponent(interval)}&limit=200`);
      state.chartData = data;
      renderHeaderTelemetry(data);
      renderChart(data);
      $('chart-status-pill').textContent = `LIVE · ${data.exchange || 'Binance + Hyperliquid + Jupiter'}`;
      syncJupiterPairToSymbol(symbol);
      loadSignals(symbol);
    } catch (err) {
      $('chart-status-pill').textContent = `Feed Error: ${err.message}`;
      window.AtlasShell?.toast?.(`Unable to load ${symbol}: ${err.message}`, 'neg');
    } finally {
      if (loader) loader.hidden = true;
    }
  }

  function setActiveTool(tool) {
    state.activeTool = tool;
    document.querySelectorAll('.rail-tool[data-tool]').forEach(btn => {
      if (['crosshair', 'hline', 'measure'].includes(btn.dataset.tool)) {
        btn.classList.toggle('is-active', btn.dataset.tool === tool);
      }
    });
  }

  // --- Jupiter Ultra v1 Swap Engine ---
  function renderTokenPills() {
    const inTok = getTokenMeta(state.inMint);
    const outTok = getTokenMeta(state.outMint);

    const inAv = $('in-token-avatar');
    const outAv = $('out-token-avatar');
    if (inAv) inAv.innerHTML = renderTokenAvatarInner(inTok);
    if (outAv) outAv.innerHTML = renderTokenAvatarInner(outTok);

    if ($('in-token-sym')) $('in-token-sym').textContent = inTok.symbol;
    if ($('out-token-sym')) $('out-token-sym').textContent = outTok.symbol;
    if ($('in-tok-name')) $('in-tok-name').textContent = inTok.name || '';
    if ($('out-tok-name')) $('out-tok-name').textContent = outTok.name || '';

    updateBalanceLabels();
    updateInputUsdEstimate();
  }

  function updateBalanceLabels() {
    const inBal = getWalletBalance(state.inMint);
    const outBal = getWalletBalance(state.outMint);
    if ($('in-balance')) $('in-balance').textContent = fmtBal(inBal);
    if ($('out-balance')) $('out-balance').textContent = fmtBal(outBal);
    syncCtaState();
  }

  function updateInputUsdEstimate() {
    const amt = Number($('in-amount-input')?.value);
    const inTok = getTokenMeta(state.inMint);
    const estEl = $('in-usd-est');
    if (!estEl) return;
    if (!Number.isFinite(amt) || amt <= 0) {
      estEl.textContent = '$0.00';
      return;
    }
    if (state.quote?.in_usd != null && state.quote.input_mint === state.inMint) {
      estEl.textContent = '$' + fmtPx(state.quote.in_usd);
    } else if (typeof inTok.usd_price === 'number') {
      estEl.textContent = '$' + fmtPx(amt * inTok.usd_price);
    } else {
      estEl.textContent = '—';
    }
  }

  function syncJupiterPairToSymbol(sym, explicitMint = null) {
    if (explicitMint) {
      if (state.side === 'buy') {
        state.inMint = explicitMint === USDC_MINT ? SOL_MINT : USDC_MINT;
        state.outMint = explicitMint;
      } else {
        state.inMint = explicitMint;
        state.outMint = explicitMint === USDC_MINT ? SOL_MINT : USDC_MINT;
      }
      renderTokenPills();
      fetchShieldWarnings(state.inMint, state.outMint);
      fetchQuote(false);
      return;
    }

    if (!state.registry.length) {
      renderTokenPills();
      return;
    }

    const upper = String(sym || '').toUpperCase();
    const mappedSym = SYMBOL_MAP[upper] || SYMBOL_MAP[sym] || 'SOL';
    const tok = state.registry.find(t => t.symbol.toUpperCase() === mappedSym.toUpperCase())
      || state.registry.find(t => t.symbol === 'SOL')
      || state.registry.find(t => t.mint !== USDC_MINT);
    if (!tok) return;

    if (state.side === 'buy') {
      state.inMint = USDC_MINT;
      state.outMint = tok.mint;
    } else {
      state.inMint = tok.mint;
      state.outMint = USDC_MINT;
    }
    renderTokenPills();
    fetchShieldWarnings(state.inMint, state.outMint);
    fetchQuote(false);
  }

  function resetQuoteCountdown() {
    state.quoteCountdown = QUOTE_REFRESH_SEC;
    const el = $('quote-countdown');
    if (el) el.textContent = `${state.quoteCountdown}s`;
  }

  function scheduleQuote() {
    clearTimeout(state.quoteTimer);
    updateInputUsdEstimate();
    syncCtaState();
    state.quoteTimer = setTimeout(() => fetchQuote(false), 320);
  }

  async function fetchShieldWarnings(inMint, outMint) {
    const box = $('shield-warnings');
    if (!box) return;
    const mints = Array.from(new Set([inMint, outMint].filter(Boolean)));
    if (!mints.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }

    const nowMs = Date.now();
    const need = mints.filter(m => {
      const hit = state.shieldCache.get(m);
      return !hit || (nowMs - hit.ts) > 60000;
    });

    const seq = ++state.shieldReqId;
    if (need.length) {
      try {
        const res = await api(`/api/jupiter/shield?mints=${encodeURIComponent(need.join(','))}`);
        const wMap = res?.warnings || {};
        for (const m of need) {
          state.shieldCache.set(m, { ts: Date.now(), items: Array.isArray(wMap[m]) ? wMap[m] : [] });
        }
      } catch (_) {
        // Keep cached values if shield check temporarily fails
      }
    }
    if (seq !== state.shieldReqId) return;

    const rows = [];
    for (const m of mints) {
      const items = state.shieldCache.get(m)?.items || [];
      if (!items.length) continue;
      const tok = getTokenMeta(m);
      for (const w of items) {
        const label = w?.type || w?.severity || 'SECURITY';
        const msg = w?.message || w?.description || 'Token caution flagged by Jupiter Shield';
        rows.push(
          `<div class="shield-item">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0;margin-top:1px;">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
              <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
            <span><strong>${esc(tok.symbol)}</strong> · ${esc(label)}: ${esc(msg)}</span>
          </div>`
        );
      }
    }

    if (rows.length) {
      box.innerHTML = rows.join('');
      box.hidden = false;
    } else {
      box.innerHTML = '';
      box.hidden = true;
    }
  }

  async function fetchQuote(withTaker = false) {
    const inMint = state.inMint;
    const outMint = state.outMint;
    const amt = Number($('in-amount-input')?.value);
    const outDisp = $('out-amount-display');

    if (!inMint || !outMint || inMint === outMint || !Number.isFinite(amt) || amt <= 0) {
      if (outDisp) outDisp.value = '—';
      if ($('out-usd-est')) $('out-usd-est').textContent = '$0.00';
      if ($('q-rate')) $('q-rate').textContent = '—';
      if ($('q-impact')) {
        $('q-impact').textContent = '—';
        $('q-impact').className = '';
      }
      if ($('q-route')) $('q-route').textContent = '—';
      if ($('q-fee')) $('q-fee').textContent = 'Ultra MEV-Protected';
      if ($('q-basis-row')) $('q-basis-row').hidden = true;
      state.quote = null;
      updateInputUsdEstimate();
      syncCtaState();
      return null;
    }

    const inTok = getTokenMeta(inMint);
    const outTok = getTokenMeta(outMint);
    const dec = Number.isFinite(Number(inTok.decimals)) ? Number(inTok.decimals) : 6;
    const rawAmt = Math.max(1, Math.round(amt * (10 ** dec)));

    const wallet = getWalletState();
    const reqSeq = ++state.quoteReqId;
    try {
      const takerParam = withTaker && wallet.address ? `&taker=${encodeURIComponent(wallet.address)}` : '';
      const q = await api(`/api/jupiter/quote?input_mint=${encodeURIComponent(inMint)}&output_mint=${encodeURIComponent(outMint)}&amount=${rawAmt}${takerParam}`);
      if (reqSeq !== state.quoteReqId && !withTaker) return q;
      state.quote = q;
      resetQuoteCountdown();

      if (outDisp) outDisp.value = fmtPx(q.out_amount_ui, 6);
      if ($('out-usd-est')) $('out-usd-est').textContent = q.out_usd != null ? `$${fmtPx(q.out_usd)}` : '—';
      if ($('in-usd-est') && q.in_usd != null) $('in-usd-est').textContent = `$${fmtPx(q.in_usd)}`;
      if ($('q-rate')) {
        $('q-rate').textContent = q.effective_rate != null
          ? `1 ${inTok.symbol} = ${fmtPx(q.effective_rate, 6)} ${outTok.symbol}`
          : '—';
      }

      const imp = q.price_impact_pct;
      const impEl = $('q-impact');
      if (impEl) {
        const impNum = Number(imp || 0);
        impEl.textContent = imp != null ? `${impNum.toFixed(3)}%` : '0.000%';
        impEl.className = Math.abs(impNum) >= 1.5 ? 'neg' : Math.abs(impNum) >= 0.5 ? 'warn' : 'pos';
      }

      const routeText = (q.route_labels || [])
        .map(r => `${r.label}${r.percent != null ? ` ${Math.round(r.percent)}%` : ''}`)
        .join(' → ') || q.router || 'Ultra';
      if ($('q-route')) $('q-route').textContent = routeText;

      const execMode = q.gasless ? 'Gasless' : 'MEV-Protected';
      const routerName = (q.router || 'Ultra').toUpperCase();
      if ($('q-fee')) {
        $('q-fee').textContent = `${routerName} · ${q.fee_bps || 0} bps · ${execMode}`;
      }

      const xTok = outTok.category === 'xstock' ? outTok : (inTok.category === 'xstock' ? inTok : null);
      const basisRow = $('q-basis-row');
      if (basisRow) {
        if (xTok && xTok.basis_pct != null) {
          basisRow.hidden = false;
          const bEl = $('q-basis');
          bEl.textContent = `${fmtPct(xTok.basis_pct)} vs ${xTok.underlying} ($${fmtPx(xTok.underlying_price)})`;
          bEl.className = xTok.basis_pct < 0 ? 'pos' : 'neg';
        } else {
          basisRow.hidden = true;
        }
      }
      syncCtaState();
      return q;
    } catch (err) {
      if (outDisp) outDisp.value = '—';
      if ($('q-route')) $('q-route').textContent = err.message.slice(0, 48);
      state.quote = null;
      syncCtaState();
      return null;
    }
  }

  function showSwapFeedback(msg, tone = '') {
    const el = $('swap-feedback');
    if (!el) return;
    el.hidden = false;
    el.className = 'swap-feedback' + (tone === 'ok' ? ' is-ok' : tone === 'err' ? ' is-err' : '');
    el.innerHTML = msg;
  }

  function clearSwapFeedback() {
    const el = $('swap-feedback');
    if (!el) return;
    el.hidden = true;
    el.innerHTML = '';
  }

  function syncCtaState() {
    const btn = $('execute-swap-btn');
    const sub = $('exec-subnote');
    if (!btn) return;

    if (state.executing) {
      btn.disabled = true;
      return;
    }

    const wallet = getWalletState();
    const inTok = getTokenMeta(state.inMint);
    const amt = Number($('in-amount-input')?.value);
    const bal = getWalletBalance(state.inMint);

    if (!wallet.connected || !wallet.address) {
      btn.disabled = false;
      btn.textContent = 'Connect Solana Wallet';
      if (sub) sub.textContent = 'Connect Phantom, Solflare, Backpack, or Jupiter via Wallet Standard';
      return;
    }

    if (wallet.mode === 'watch') {
      btn.disabled = false;
      btn.textContent = 'Connect Browser Wallet to Sign';
      if (sub) sub.textContent = 'Watch-Only mode active · Signing requires a browser wallet extension';
      return;
    }

    if (state.inMint === state.outMint) {
      btn.disabled = true;
      btn.textContent = 'Select Different Tokens';
      return;
    }

    if (!Number.isFinite(amt) || amt <= 0) {
      btn.disabled = true;
      btn.textContent = 'Enter Swap Amount';
      return;
    }

    if (amt > bal + 1e-12) {
      btn.disabled = true;
      btn.textContent = `Insufficient ${inTok.symbol} Balance`;
      if (sub) sub.textContent = `Available: ${fmtBal(bal)} ${inTok.symbol}`;
      return;
    }

    btn.disabled = false;
    btn.textContent = 'Swap via Jupiter Ultra';
    if (sub) sub.textContent = 'Non-custodial Solana VersionedTransaction · Signed locally in your wallet';
  }

  async function handlePrimaryCtaClick() {
    const wallet = getWalletState();
    if (!wallet.connected || wallet.mode !== 'wallet') {
      window.AtlasWallet?.openModal?.();
      return;
    }
    await executeSwap();
  }

  async function executeSwap() {
    const wallet = getWalletState();
    if (!wallet.connected || wallet.mode !== 'wallet' || !wallet.address) {
      window.AtlasWallet?.openModal?.();
      return;
    }

    const inMint = state.inMint;
    const outMint = state.outMint;
    const amt = Number($('in-amount-input')?.value);
    const inTok = getTokenMeta(inMint);
    const outTok = getTokenMeta(outMint);
    const bal = getWalletBalance(inMint);

    if (!Number.isFinite(amt) || amt <= 0) {
      showSwapFeedback('Please enter a valid positive amount.', 'err');
      return;
    }
    if (amt > bal + 1e-12) {
      syncCtaState();
      return;
    }

    const btn = $('execute-swap-btn');
    state.executing = true;
    btn.disabled = true;
    clearSwapFeedback();

    try {
      btn.textContent = 'Building Ultra Order…';
      const q = await fetchQuote(true);
      if (!q || !q.transaction || !q.request_id) {
        throw new Error('No signable transaction returned. Verify wallet balance and SOL for network fees.');
      }

      btn.textContent = 'Awaiting Wallet Signature…';
      const txBytes = base64ToUint8(q.transaction);
      const signedBytes = await window.AtlasWallet.signTransaction(txBytes);
      const signedB64 = uint8ToBase64(signedBytes);

      btn.textContent = 'Submitting to Jupiter Ultra…';
      const execRes = await api('/api/jupiter/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signed_transaction: signedB64,
          request_id: q.request_id,
          input_mint: inMint,
          output_mint: outMint,
          input_symbol: inTok.symbol,
          output_symbol: outTok.symbol,
          input_amount: q.in_amount_ui,
          output_amount: q.out_amount_ui,
          usd_value: q.out_usd || q.in_usd,
          price_impact_pct: q.price_impact_pct,
          fee_bps: q.fee_bps,
          route: (q.route_labels || []).map(r => r.label).join(' → ') || q.router || 'Jupiter Ultra v1',
          wallet: wallet.address,
        }),
      });

      if (execRes.status === 'Success' && execRes.signature) {
        showSwapFeedback(
          `Swap confirmed: ${fmtPx(q.in_amount_ui, 4)} ${esc(inTok.symbol)} → <strong>${fmtPx(q.out_amount_ui, 6)} ${esc(outTok.symbol)}</strong> · <a href="https://solscan.io/tx/${esc(execRes.signature)}" target="_blank" rel="noopener">Solscan ↗</a>`,
          'ok'
        );
        window.AtlasShell?.toast?.(`Swapped ${inTok.symbol} → ${outTok.symbol} on Solana`, 'pos');
        await window.AtlasWallet.refreshBalances();
        loadTrades();
      } else {
        const errMsg = execRes.error || execRes.message || JSON.stringify(execRes);
        showSwapFeedback(`Execution status: ${esc(errMsg)}`, 'err');
        window.AtlasShell?.toast?.('Swap did not confirm cleanly', 'warn');
      }
    } catch (err) {
      showSwapFeedback(esc(err.message), 'err');
      window.AtlasShell?.toast?.(err.message, 'neg');
    } finally {
      state.executing = false;
      syncCtaState();
    }
  }

  // --- Wallet Holdings & Live Executions ---
  function renderHoldings() {
    const listEl = $('positions-list');
    const eqEl = $('acct-equity');
    if (!listEl || !eqEl) return;

    const w = getWalletState();
    if (!w.connected || !w.address) {
      eqEl.textContent = 'Not Connected';
      listEl.innerHTML = '<div class="muted-xs">Connect a Solana wallet or watch address to view live SPL &amp; Token-2022 balances.</div>';
      return;
    }

    if (w.loadingBalances && !(w.balances || []).length) {
      eqEl.textContent = 'Syncing…';
      listEl.innerHTML = '<div class="muted-xs">Fetching on-chain SOL, SPL &amp; Token-2022 balances…</div>';
      return;
    }

    eqEl.textContent = w.totalUsd != null ? `$${fmtPx(w.totalUsd)}` : window.AtlasWallet.shortAddress(w.address);

    const rows = w.balances || [];
    if (!rows.length) {
      listEl.innerHTML = '<div class="muted-xs">No non-zero SPL or Token-2022 balances found on Mainnet.</div>';
      return;
    }

    listEl.innerHTML = rows.map(b => {
      const tok = getTokenMeta(b.mint);
      const isStable = b.mint === USDC_MINT || b.mint === 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
      return `<div class="pos-row">
        <div class="pos-left-row">
          <span class="tok-avatar">${renderTokenAvatarInner({ ...tok, icon: b.icon || tok.icon, symbol: b.symbol })}</span>
          <div class="pos-left">
            <strong>${esc(b.symbol)}</strong>
            <span class="muted-xs atlas-num">${fmtBal(Number(b.ui_amount || 0))} · ${esc(b.program || 'spl')}</span>
          </div>
        </div>
        <div class="pos-right-inline">
          <div class="pos-right">
            <span>${b.usd_value != null ? '$' + fmtPx(b.usd_value) : '—'}</span>
          </div>
          ${!isStable && Number(b.ui_amount || 0) > 0
            ? `<button type="button" class="atlas-btn atlas-btn-sm" data-close-pos="${esc(b.mint)}" data-close-amt="${esc(b.ui_amount)}">Sell</button>`
            : ''}
        </div>
      </div>`;
    }).join('');
  }

  async function loadTrades() {
    try {
      const res = await api('/api/trading/trades?mode=live&limit=15');
      const trades = res.trades || [];
      if ($('trades-count')) $('trades-count').textContent = `${trades.length} fill${trades.length === 1 ? '' : 's'}`;
      const el = $('trades-list');
      if (!el) return;
      el.innerHTML = trades.length
        ? trades.map(t => `<div class="trade-row">
            <div class="pos-left">
              <strong><span class="${t.side === 'BUY' ? 'pos' : 'neg'}">${esc(t.side)}</span> ${esc(t.output_symbol)}</strong>
              <span class="muted-xs">${esc(t.route || 'Jupiter Ultra')}</span>
            </div>
            <div class="pos-right">
              <span>${fmtPx(t.output_amount, 4)} ${esc(t.output_symbol)}</span>
              <span class="muted-xs">${t.usd_value != null ? '$' + fmtPx(t.usd_value) : ''}${t.tx_signature ? ` · <a href="https://solscan.io/tx/${esc(t.tx_signature)}" target="_blank" rel="noopener">TX ↗</a>` : ''}</span>
            </div>
          </div>`).join('')
        : '<div class="muted-xs">No live Solana executions recorded yet.</div>';
    } catch (_) {}
  }

  // --- Jupiter Token Selector Modal ---
  function openTokenModal(side) {
    state.tokenModalSide = side;
    state.tokenModalCat = 'all';
    state.tokenRemoteHits = [];
    document.querySelectorAll('#token-cat-chips .chip').forEach(c => {
      c.classList.toggle('is-active', c.dataset.tokCat === 'all');
    });
    const title = $('token-modal-title');
    if (title) title.textContent = side === 'in' ? 'Select Pay Token' : 'Select Receive Token';
    const inp = $('token-search-input');
    if (inp) inp.value = '';
    $('token-modal').hidden = false;
    renderTokenModal('');
    setTimeout(() => inp?.focus(), 30);
  }

  function renderTokenModal(query = '') {
    const listEl = $('token-modal-list');
    if (!listEl) return;

    const q = String(query || '').trim().toLowerCase();
    const activeMint = state.tokenModalSide === 'in' ? state.inMint : state.outMint;

    const combined = [];
    const seen = new Set();

    // Include wallet balance tokens first if not already in registry
    for (const b of getWalletState().balances || []) {
      if (!b.mint || seen.has(b.mint)) continue;
      const inReg = state.registry.find(r => r.mint === b.mint);
      if (inReg) continue;
      seen.add(b.mint);
      combined.push({
        mint: b.mint,
        symbol: b.symbol || shortMint(b.mint),
        name: b.name || 'Wallet Token',
        decimals: b.decimals ?? 6,
        icon: b.icon || null,
        usd_price: b.usd_price ?? null,
        category: b.category || 'crypto',
        verified: false,
      });
    }

    for (const t of [...state.registry, ...state.tokenRemoteHits]) {
      if (!t?.mint || seen.has(t.mint)) continue;
      seen.add(t.mint);
      combined.push(t);
    }

    const filtered = combined.filter(t => {
      if (state.tokenModalCat !== 'all' && t.category !== state.tokenModalCat) return false;
      if (!q) return true;
      return (
        String(t.symbol || '').toLowerCase().includes(q) ||
        String(t.name || '').toLowerCase().includes(q) ||
        String(t.mint || '').toLowerCase().includes(q)
      );
    });

    // Sort: active wallet balances first, then verified registry order
    filtered.sort((a, b) => {
      const balA = getWalletBalance(a.mint);
      const balB = getWalletBalance(b.mint);
      if ((balB > 0) !== (balA > 0)) return balB > 0 ? 1 : -1;
      if (balB > 0 && balA > 0) {
        const usdA = balA * (a.usd_price || 0);
        const usdB = balB * (b.usd_price || 0);
        if (usdB !== usdA) return usdB - usdA;
      }
      return 0;
    });

    if (!filtered.length) {
      listEl.innerHTML = '<div class="muted-xs" style="padding:14px;text-align:center;">No matching Solana tokens. Paste a Base58 mint address to query Jupiter Ultra.</div>';
      return;
    }

    listEl.innerHTML = filtered.slice(0, 60).map(t => {
      const bal = getWalletBalance(t.mint);
      const isSel = t.mint === activeMint;
      const verifiedIcon = t.verified
        ? `<span class="verified-dot" title="Verified Jupiter Token"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="20 6 9 17 4 12"/></svg></span>`
        : '';
      const catTag = t.category === 'xstock' ? 'xStock' : t.category === 'stable' ? 'Stable' : 'Solana';
      return `<button type="button" class="tok-modal-row${isSel ? ' is-selected' : ''}" data-pick-mint="${esc(t.mint)}">
        <div class="pos-left-row">
          <span class="tok-avatar tok-avatar-lg">${renderTokenAvatarInner(t)}</span>
          <div class="pos-left">
            <div style="display:flex;align-items:center;gap:5px;">
              <strong>${esc(t.symbol)}</strong>
              ${verifiedIcon}
              <span class="atlas-badge" style="font-size:9px;padding:1px 5px;">${esc(catTag)}</span>
            </div>
            <div class="tok-modal-sub">
              <span>${esc(t.name)}</span>
              <span>·</span>
              <span class="atlas-num">${esc(shortMint(t.mint))}</span>
            </div>
          </div>
        </div>
        <div class="pos-right">
          <span>${bal > 0 ? fmtBal(bal) : (t.usd_price != null ? '$' + fmtPx(t.usd_price) : '—')}</span>
          <span class="muted-xs">${bal > 0 && t.usd_price != null ? '$' + fmtPx(bal * t.usd_price) : (t.usd_price != null ? '$' + fmtPx(t.usd_price) : '')}</span>
        </div>
      </button>`;
    }).join('');
  }

  function scheduleTokenRemoteSearch(rawQuery) {
    clearTimeout(state.tokenSearchTimer);
    const q = String(rawQuery || '').trim();
    if (q.length < 2) {
      state.tokenRemoteHits = [];
      renderTokenModal(q);
      return;
    }
    const seq = ++state.tokenSearchSeq;
    const delay = BASE58_RE.test(q) ? 80 : 220;
    state.tokenSearchTimer = setTimeout(async () => {
      try {
        const res = await api(`/api/jupiter/search?query=${encodeURIComponent(q)}`);
        if (seq !== state.tokenSearchSeq) return;
        const hits = res.tokens || [];
        state.tokenRemoteHits = hits;
        for (const t of hits) {
          if (t?.mint && !state.registry.some(r => r.mint === t.mint)) {
            state.registry.push(t);
          }
        }
        renderTokenModal(q);
      } catch (_) {}
    }, delay);
  }

  // --- Signals, Markets & Heatmap ---
  async function loadSignals(sym = state.symbol) {
    try {
      const res = await api(`/api/signals?symbol=${encodeURIComponent(sym)}`);
      state.signals = res.signals || [];
      if ($('signals-count')) $('signals-count').textContent = String(state.signals.length);
      const host = $('signals-list');
      if (!host) return;
      host.innerHTML = state.signals.length
        ? state.signals.map(s => {
          const dirCls = s.direction === 'LONG' ? 'atlas-badge-pos' : 'atlas-badge-neg';
          return `<div class="signal-card">
            <div class="sig-top">
              <span class="atlas-badge ${dirCls}">${esc(s.direction)} · ${esc(s.category)}</span>
              <span class="muted-xs">${esc(s.metric_label)}: <strong class="atlas-num">${esc(s.metric_value)}</strong></span>
            </div>
            <div class="sig-title">${esc(s.title)}</div>
            <div class="sig-desc">${esc(s.rationale)}</div>
            <div class="sig-foot">
              <span class="muted-xs">${esc(s.asset_class)}</span>
              <button type="button" class="atlas-btn atlas-btn-sm" data-trade-signal="${esc(s.id)}">Load ${esc(s.trade_symbol)} →</button>
            </div>
          </div>`;
        }).join('')
        : '<div class="muted-xs">No active quantitative outlier setups right now.</div>';
    } catch (_) {}
  }

  async function loadMarketsData() {
    try {
      const [regRes, perpsRes, uniRes] = await Promise.all([
        api('/api/jupiter/registry'),
        api('/api/crypto/markets'),
        api('/api/markets'),
      ]);
      state.registry = regRes.tokens || [];
      state.perpMarkets = perpsRes.markets || [];
      state.tradfiUniverse = uniRes.universe || [];
      renderTokenPills();
      renderMarketsList();
    } catch (_) {}
  }

  function renderMarketsList() {
    const listEl = $('dock-markets-list');
    if (!listEl) return;
    const q = ($('market-filter-input')?.value || '').trim().toLowerCase();

    if (state.mktTab === 'perps') {
      const rows = state.perpMarkets.filter(m => !q || m.symbol.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
      listEl.innerHTML = rows.map(m => `<button type="button" class="mkt-row" data-pick-symbol="${esc(m.symbol)}">
          <div class="pos-left">
            <strong>${esc(m.symbol)}</strong>
            <span class="muted-xs">Vol $${fmtCompact(m.volume_24h_usd)} · Fund ${m.funding_8h_pct != null ? (m.funding_8h_pct > 0 ? '+' : '') + m.funding_8h_pct.toFixed(4) + '%' : '—'}</span>
          </div>
          <div class="pos-right">
            <span>$${fmtPx(m.price)}</span>
            <span class="${m.change_24h_pct >= 0 ? 'pos' : 'neg'}">${fmtPct(m.change_24h_pct)}</span>
          </div>
        </button>`).join('') || '<div class="muted-xs">No matching perp markets.</div>';
    } else if (state.mktTab === 'xstocks') {
      const rows = state.registry.filter(t => t.category === 'xstock' && (!q || t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q)));
      listEl.innerHTML = rows.map(t => `<button type="button" class="mkt-row" data-pick-symbol="${esc(t.symbol)}">
          <div class="pos-left-row">
            <span class="tok-avatar">${renderTokenAvatarInner(t)}</span>
            <div class="pos-left">
              <strong>${esc(t.symbol)}</strong>
              <span class="muted-xs">${esc(t.name)} · Basis ${t.basis_pct != null ? fmtPct(t.basis_pct) : 'n/a'}</span>
            </div>
          </div>
          <div class="pos-right">
            <span>$${fmtPx(t.usd_price)}</span>
            <span class="${(t.change_24h || 0) >= 0 ? 'pos' : 'neg'}">${fmtPct(t.change_24h)}</span>
          </div>
        </button>`).join('') || '<div class="muted-xs">No matching xStocks.</div>';
    } else {
      const rows = state.tradfiUniverse.filter(u => !q || u.symbol.toLowerCase().includes(q) || u.name.toLowerCase().includes(q));
      listEl.innerHTML = rows.map(u => `<button type="button" class="mkt-row" data-pick-symbol="${esc(u.symbol)}">
          <div class="pos-left">
            <strong>${esc(u.symbol)}</strong>
            <span class="muted-xs">${esc(u.name)} · ${esc(u.type)}</span>
          </div>
          <div class="pos-right">
            <span>${fmtPx(u.price)} ${esc(u.currency || '')}</span>
            <span class="${(u.change_pct || 0) >= 0 ? 'pos' : 'neg'}">${fmtPct(u.change_pct)}</span>
          </div>
        </button>`).join('') || '<div class="muted-xs">No matching TradFi markets.</div>';
    }
  }

  async function renderHeatmap() {
    const grid = $('heatmap-grid');
    if (!grid) return;
    grid.innerHTML = '<div class="muted-xs">Loading Crypto &amp; xStocks Heatmap…</div>';
    try {
      const hm = await api('/api/crypto/heatmap');
      const items = [
        ...(hm.perps || []).slice(0, 12).map(p => ({
          symbol: p.symbol,
          price: p.price,
          pct: p.change_24h_pct,
          sub: p.funding_8h_pct != null ? `FR ${p.funding_8h_pct.toFixed(3)}%` : 'Perp',
        })),
        ...(hm.xstocks || []).slice(0, 12).map(x => ({
          symbol: x.symbol,
          price: x.usd_price,
          pct: x.change_24h,
          sub: x.basis_pct != null ? `Basis ${fmtPct(x.basis_pct)}` : 'xStock',
        })),
      ];
      grid.innerHTML = items.map(it => {
        const p = it.pct || 0;
        const alpha = Math.min(0.36, 0.08 + Math.abs(p) * 0.035);
        const bg = p >= 0 ? `rgba(34, 197, 94, ${alpha.toFixed(2)})` : `rgba(239, 68, 68, ${alpha.toFixed(2)})`;
        return `<button type="button" class="hm-tile" style="background:${bg}" data-pick-symbol="${esc(it.symbol)}">
            <span class="hm-sym">${esc(it.symbol)}</span>
            <span class="hm-px">$${fmtPx(it.price)}</span>
            <span class="hm-sub ${p >= 0 ? 'pos' : 'neg'}">${fmtPct(it.pct)} · ${esc(it.sub)}</span>
          </button>`;
      }).join('');
    } catch (err) {
      grid.innerHTML = `<div class="muted-xs">${esc(err.message)}</div>`;
    }
  }

  async function renderSymbolModal(query = '') {
    const listEl = $('symbol-modal-list');
    if (!listEl) return;
    const q = query.trim().toLowerCase();

    const items = [];
    if (state.searchCat === 'all' || state.searchCat === 'perps') {
      items.push(...state.perpMarkets.map(p => ({
        symbol: p.symbol,
        name: p.name,
        tag: 'PERP',
        price: '$' + fmtPx(p.price),
        pct: p.change_24h_pct,
      })));
    }
    if (state.searchCat === 'all' || state.searchCat === 'xstocks') {
      items.push(...state.registry.filter(t => t.category === 'xstock').map(t => ({
        symbol: t.symbol,
        name: `${t.name} (Token-2022)`,
        tag: 'xSTOCK',
        price: '$' + fmtPx(t.usd_price),
        pct: t.change_24h,
      })));
    }
    if (state.searchCat === 'all' || state.searchCat === 'solana') {
      items.push(...state.registry.filter(t => t.category === 'crypto').map(t => ({
        symbol: t.symbol,
        name: t.name,
        tag: 'SOLANA',
        price: '$' + fmtPx(t.usd_price),
        pct: t.change_24h,
      })));
    }
    if (state.searchCat === 'all' || state.searchCat === 'tradfi') {
      items.push(...state.tradfiUniverse.map(u => ({
        symbol: u.symbol,
        name: `${u.name} (${u.type})`,
        tag: u.region || 'TRADFI',
        price: fmtPx(u.price),
        pct: u.change_pct,
      })));
    }

    const filtered = items.filter(it => !q || it.symbol.toLowerCase().includes(q) || it.name.toLowerCase().includes(q));
    if (q.length >= 2 && filtered.length < 3) {
      try {
        const res = await api(`/api/jupiter/search?query=${encodeURIComponent(query.trim())}`);
        for (const t of res.tokens || []) {
          if (t?.mint && !state.registry.some(r => r.mint === t.mint)) {
            state.registry.push(t);
          }
          if (!filtered.some(f => f.symbol === t.symbol)) {
            filtered.push({
              symbol: t.symbol,
              name: `${t.name} (${shortMint(t.mint)})`,
              tag: 'JUPITER',
              mint: t.mint,
              price: t.usd_price != null ? '$' + fmtPx(t.usd_price) : '—',
              pct: null,
            });
          }
        }
      } catch (_) {}
    }

    listEl.innerHTML = filtered.slice(0, 60).map(it => `<button type="button" class="mkt-row" data-pick-symbol="${esc(it.symbol)}"${it.mint ? ` data-pick-mint-hint="${esc(it.mint)}"` : ''}>
        <div class="pos-left">
          <div style="display:flex;align-items:center;gap:6px;">
            <strong>${esc(it.symbol)}</strong>
            <span class="atlas-badge" style="font-size:9.5px;padding:1px 5px;">${esc(it.tag)}</span>
          </div>
          <span class="muted-xs">${esc(it.name)}</span>
        </div>
        <div class="pos-right">
          <span>${esc(it.price)}</span>
          <span class="${(it.pct || 0) >= 0 ? 'pos' : 'neg'}">${it.pct != null ? fmtPct(it.pct) : ''}</span>
        </div>
      </button>`).join('') || '<div class="muted-xs" style="padding:12px;text-align:center;">No matching instruments.</div>';
  }

  async function addCompareOverlay(targetSymbol) {
    const target = String(targetSymbol || '').trim().toUpperCase();
    if (!target || !state.chart || !state.chartData?.candles?.length) return;
    try {
      const cmp = await api(`/api/crypto/chart/${encodeURIComponent(target)}?interval=${encodeURIComponent(state.interval)}&limit=200`);
      if (state.compareSeries) {
        state.chart.removeSeries(state.compareSeries);
        state.compareSeries = null;
      }
      const baseMain = state.chartData.candles[0].close;
      const cmpMap = new Map(cmp.candles.map(c => [c.time, c.close]));
      const firstCmp = cmp.candles[0]?.close;
      if (!firstCmp) return;
      const lineData = state.chartData.candles
        .filter(c => cmpMap.has(c.time))
        .map(c => ({ time: c.time, value: (cmpMap.get(c.time) / firstCmp) * baseMain }));

      state.compareSeries = state.chart.addSeries(window.LightweightCharts.LineSeries, {
        color: '#f59e0b',
        lineWidth: 1.5,
        priceLineVisible: false,
        title: `vs ${cmp.symbol}`,
      }, 0);
      state.compareSeries.setData(lineData);
      window.AtlasShell?.toast?.(`Added comparison overlay: ${cmp.symbol}`, 'info');
    } catch (err) {
      window.AtlasShell?.toast?.(`Compare failed: ${err.message}`, 'neg');
    }
  }

  function openSymbolModal(mode = 'switch') {
    state.symbolModalMode = mode;
    const title = $('symbol-modal-title');
    if (title) title.textContent = mode === 'compare' ? 'Compare Overlay Market' : 'Select Market';
    $('symbol-modal').hidden = false;
    $('symbol-search-input').value = '';
    renderSymbolModal('');
    setTimeout(() => $('symbol-search-input').focus(), 40);
  }

  function handleGlobalSearchSelect(item) {
    if (!item) return false;
    if (item.mint && !state.registry.some(r => r.mint === item.mint)) {
      state.registry.push({
        mint: item.mint,
        symbol: item.symbol,
        name: item.name || item.symbol,
        decimals: 6,
        usd_price: typeof item.price === 'number' ? item.price : null,
        category: item.category === 'xstock' ? 'xstock' : 'crypto',
        verified: item.kind !== 'JUPITER',
      });
    }

    if (item.kind === 'JUPITER' && item.mint) {
      syncJupiterPairToSymbol(item.symbol, item.mint);
      window.AtlasShell?.toast?.(`Loaded ${item.symbol} into Jupiter Swap`, 'info');
      return true;
    }

    if (item.symbol) {
      loadChart(item.symbol, state.interval).then(() => {
        if (item.mint && item.mint !== USDC_MINT) {
          syncJupiterPairToSymbol(item.symbol, item.mint);
        }
      });
    }
    return true;
  }

  // --- Event Binding ---
  function bindEvents() {
    $('dock-toggle-btn')?.addEventListener('click', () => {
      const dock = $('right-dock');
      dock.classList.toggle('is-collapsed');
      $('dock-toggle-btn').classList.toggle('is-dock-open', !dock.classList.contains('is-collapsed'));
    });

    $('symbol-btn')?.addEventListener('click', () => openSymbolModal('switch'));
    $('compare-btn')?.addEventListener('click', () => openSymbolModal('compare'));

    $('tf-group')?.addEventListener('click', e => {
      const btn = e.target.closest('.tf-btn');
      if (!btn) return;
      document.querySelectorAll('.tf-btn').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      loadChart(state.symbol, btn.dataset.iv);
    });

    $('range-pills')?.addEventListener('click', e => {
      const btn = e.target.closest('.range-btn');
      if (!btn) return;
      state.range = btn.dataset.range;
      document.querySelectorAll('.range-btn').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      applyRangeFilter();
    });

    $('indicators-btn')?.addEventListener('click', e => {
      e.stopPropagation();
      const pop = $('indicators-popover');
      const btn = $('indicators-btn');
      if (!pop || !btn) return;
      const willShow = pop.hidden;
      pop.hidden = !willShow;
      if (willShow) {
        const rect = btn.getBoundingClientRect();
        pop.style.top = `${Math.round(rect.bottom + 6)}px`;
        pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 264, Math.round(rect.left)))}px`;
      }
    });

    document.addEventListener('click', e => {
      const pop = $('indicators-popover');
      if (pop && !pop.hidden && !e.target.closest('.popover-anchor')) {
        pop.hidden = true;
      }
    });

    $('indicators-popover')?.addEventListener('change', e => {
      const key = e.target.dataset.ind;
      if (key) {
        state.indicators[key] = e.target.checked;
        if (state.chartData) renderChart(state.chartData);
      }
    });

    $('heatmap-btn')?.addEventListener('click', () => {
      const hm = $('heatmap-overlay');
      const slider = $('heatmap-opacity');
      state.heatmapOpen = !state.heatmapOpen;
      hm.hidden = !state.heatmapOpen;
      if (slider) slider.hidden = !state.heatmapOpen;
      $('heatmap-btn').classList.toggle('is-active', state.heatmapOpen);
      if (state.heatmapOpen) renderHeatmap();
    });
    $('heatmap-close-btn')?.addEventListener('click', () => {
      state.heatmapOpen = false;
      $('heatmap-overlay').hidden = true;
      if ($('heatmap-opacity')) $('heatmap-opacity').hidden = true;
      $('heatmap-btn').classList.remove('is-active');
    });
    $('heatmap-opacity')?.addEventListener('input', e => {
      $('heatmap-overlay').style.opacity = String(Number(e.target.value) / 100);
    });

    $('refresh-chart-btn')?.addEventListener('click', () => loadChart(state.symbol, state.interval));

    // Left rail tools
    document.querySelector('.left-rail')?.addEventListener('click', e => {
      const btn = e.target.closest('.rail-tool');
      if (!btn) return;
      const tool = btn.dataset.tool;
      if (['crosshair', 'hline', 'measure'].includes(tool)) {
        state.measureAnchor = null;
        setActiveTool(tool);
      } else if (tool === 'fit' && state.chart) {
        state.chart.timeScale().fitContent();
      } else if (tool === 'zoom-in' && state.chart) {
        const ts = state.chart.timeScale();
        const r = ts.getVisibleLogicalRange();
        if (r) ts.setVisibleLogicalRange({ from: r.from + (r.to - r.from) * 0.18, to: r.to });
      } else if (tool === 'zoom-out' && state.chart) {
        const ts = state.chart.timeScale();
        const r = ts.getVisibleLogicalRange();
        if (r) ts.setVisibleLogicalRange({ from: r.from - (r.to - r.from) * 0.25, to: r.to });
      } else if (tool === 'clear-lines') {
        state.userLines.forEach(pl => {
          try { state.mainSeries?.removePriceLine(pl); } catch (_) {}
        });
        state.userLines = [];
        $('measure-readout').hidden = true;
      }
    });

    // Dock tabs
    document.querySelector('.dock-tabs')?.addEventListener('click', e => {
      const tab = e.target.closest('.dock-tab');
      if (!tab) return;
      const target = tab.dataset.dockTab;
      document.querySelectorAll('.dock-tab').forEach(t => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.dock-pane').forEach(p => {
        const active = p.id === `dock-pane-${target}`;
        p.hidden = !active;
        p.classList.toggle('is-active', active);
      });
    });

    // Jupiter Swap interactions
    $('side-buy-btn')?.addEventListener('click', () => {
      state.side = 'buy';
      $('side-buy-btn').classList.add('is-active');
      $('side-sell-btn').classList.remove('is-active');
      syncJupiterPairToSymbol(state.symbol);
    });

    $('side-sell-btn')?.addEventListener('click', () => {
      state.side = 'sell';
      $('side-sell-btn').classList.add('is-active');
      $('side-buy-btn').classList.remove('is-active');
      syncJupiterPairToSymbol(state.symbol);
    });

    $('in-token-btn')?.addEventListener('click', () => openTokenModal('in'));
    $('out-token-btn')?.addEventListener('click', () => openTokenModal('out'));
    $('in-amount-input')?.addEventListener('input', scheduleQuote);
    $('refresh-quote-btn')?.addEventListener('click', () => fetchQuote(false));

    $('flip-tokens-btn')?.addEventListener('click', () => {
      const prevIn = state.inMint;
      state.inMint = state.outMint;
      state.outMint = prevIn;
      state.side = state.inMint === USDC_MINT ? 'buy' : 'sell';
      $('side-buy-btn')?.classList.toggle('is-active', state.side === 'buy');
      $('side-sell-btn')?.classList.toggle('is-active', state.side === 'sell');
      renderTokenPills();
      fetchShieldWarnings(state.inMint, state.outMint);
      fetchQuote(false);
    });

    document.querySelectorAll('.amt-quick-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const pct = Number(btn.dataset.pct);
        const bal = getWalletBalance(state.inMint);
        if (bal <= 0) {
          $('in-amount-input').value = '0';
          scheduleQuote();
          return;
        }
        const tok = getTokenMeta(state.inMint);
        const maxDec = Math.min(Number(tok.decimals ?? 6), 6);
        const rawVal = bal * pct;
        const formatted = Number(rawVal.toFixed(maxDec));
        $('in-amount-input').value = formatted > 0 ? String(formatted) : String(rawVal);
        scheduleQuote();
      });
    });

    $('execute-swap-btn')?.addEventListener('click', handlePrimaryCtaClick);

    $('refresh-acct-btn')?.addEventListener('click', () => {
      const w = getWalletState();
      if (!w.connected) {
        window.AtlasWallet?.openModal?.();
      } else {
        window.AtlasWallet?.refreshBalances?.();
        loadTrades();
      }
    });

    $('positions-list')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-close-pos]');
      if (!btn) return;
      const mint = btn.dataset.closePos;
      const amt = btn.dataset.closeAmt;
      state.side = 'sell';
      $('side-sell-btn')?.classList.add('is-active');
      $('side-buy-btn')?.classList.remove('is-active');
      state.inMint = mint;
      state.outMint = mint === USDC_MINT ? SOL_MINT : USDC_MINT;
      $('in-amount-input').value = amt;
      renderTokenPills();
      fetchShieldWarnings(state.inMint, state.outMint);
      fetchQuote(false);
    });

    // Token Selector Modal events
    $('token-cat-chips')?.addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.tokenModalCat = chip.dataset.tokCat;
      document.querySelectorAll('#token-cat-chips .chip').forEach(c => c.classList.toggle('is-active', c === chip));
      renderTokenModal($('token-search-input').value);
    });

    $('token-search-input')?.addEventListener('input', e => {
      renderTokenModal(e.target.value);
      scheduleTokenRemoteSearch(e.target.value);
    });

    $('token-modal-list')?.addEventListener('click', e => {
      const row = e.target.closest('[data-pick-mint]');
      if (!row) return;
      const mint = row.dataset.pickMint;
      if (state.tokenModalSide === 'in') {
        if (mint === state.outMint) {
          state.outMint = state.inMint;
        }
        state.inMint = mint;
      } else {
        if (mint === state.inMint) {
          state.inMint = state.outMint;
        }
        state.outMint = mint;
      }
      $('token-modal').hidden = true;
      renderTokenPills();
      fetchShieldWarnings(state.inMint, state.outMint);
      fetchQuote(false);
    });

    // Signals
    $('signals-list')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-trade-signal]');
      if (!btn) return;
      const sig = state.signals.find(s => s.id === btn.dataset.tradeSignal);
      if (!sig) return;
      state.side = sig.direction === 'SHORT' ? 'sell' : 'buy';
      $('side-buy-btn').classList.toggle('is-active', state.side === 'buy');
      $('side-sell-btn').classList.toggle('is-active', state.side === 'sell');
      document.querySelector('.dock-tab[data-dock-tab="swap"]')?.click();
      loadChart(sig.symbol, state.interval).then(() => {
        if (sig.jupiter_input_mint && sig.jupiter_output_mint) {
          state.inMint = sig.jupiter_input_mint;
          state.outMint = sig.jupiter_output_mint;
          renderTokenPills();
          fetchShieldWarnings(state.inMint, state.outMint);
          fetchQuote(false);
        }
      });
    });

    $('refresh-signals-btn')?.addEventListener('click', () => loadSignals(state.symbol));

    // Markets & Search Modal
    $('mkt-cat-chips')?.addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.mktTab = chip.dataset.mktCat;
      document.querySelectorAll('#mkt-cat-chips .chip').forEach(c => c.classList.toggle('is-active', c === chip));
      renderMarketsList();
    });
    $('market-filter-input')?.addEventListener('input', renderMarketsList);

    $('modal-cat-chips')?.addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.searchCat = chip.dataset.searchCat;
      document.querySelectorAll('#modal-cat-chips .chip').forEach(c => c.classList.toggle('is-active', c === chip));
      renderSymbolModal($('symbol-search-input').value);
    });
    $('symbol-search-input')?.addEventListener('input', e => renderSymbolModal(e.target.value));

    document.addEventListener('click', e => {
      const pick = e.target.closest('[data-pick-symbol]');
      if (pick) {
        const sym = pick.dataset.pickSymbol;
        const mintHint = pick.dataset.pickMintHint || null;
        $('symbol-modal').hidden = true;
        if (state.heatmapOpen) {
          state.heatmapOpen = false;
          $('heatmap-overlay').hidden = true;
          if ($('heatmap-opacity')) $('heatmap-opacity').hidden = true;
          $('heatmap-btn').classList.remove('is-active');
        }
        if (state.symbolModalMode === 'compare') {
          state.symbolModalMode = 'switch';
          addCompareOverlay(sym);
          return;
        }
        if (mintHint && !state.registry.some(t => t.symbol.toUpperCase() === sym.toUpperCase())) {
          syncJupiterPairToSymbol(sym, mintHint);
        } else {
          loadChart(sym, state.interval);
        }
        return;
      }

      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        const modal = $(closeBtn.dataset.closeModal);
        if (modal) modal.hidden = true;
        return;
      }

      if (e.target.classList.contains('atlas-modal-backdrop')) {
        e.target.hidden = true;
      }
    });

    // Quick Price Alert Modal
    $('alert-modal-btn')?.addEventListener('click', () => {
      const sel = $('trade-alert-sym');
      const syms = state.tradfiUniverse.map(t => `<option value="${esc(t.symbol)}">${esc(t.symbol)} · ${esc(t.name)}</option>`);
      if (!state.tradfiUniverse.some(t => t.symbol === state.symbol)) {
        syms.unshift(`<option value="${esc(state.symbol)}">${esc(state.symbol)}</option>`);
      }
      sel.innerHTML = syms.join('');
      sel.value = state.symbol;
      if (state.chartData?.stats?.last_price) {
        $('trade-alert-target').value = state.chartData.stats.last_price.toFixed(2);
      }
      $('trade-alert-msg').textContent = '';
      $('alert-modal').hidden = false;
    });

    $('trade-alert-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await api('/api/alerts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: $('trade-alert-sym').value,
            direction: $('trade-alert-dir').value,
            target: Number($('trade-alert-target').value),
            currency: $('trade-alert-ccy').value,
          }),
        });
        $('trade-alert-msg').textContent = 'Alert saved in shared SQLite database.';
        window.AtlasShell?.toast?.('Price alert saved', 'pos');
      } catch (err) {
        $('trade-alert-msg').textContent = 'Error: ' + err.message;
      }
    });

    window.addEventListener('keydown', e => {
      const tag = document.activeElement?.tagName;
      if (e.key === 'Escape') {
        ['symbol-modal', 'token-modal', 'alert-modal'].forEach(id => {
          const el = $(id);
          if (el) el.hidden = true;
        });
      } else if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
        e.preventDefault();
        openSymbolModal('switch');
      }
    });

    // Wallet synchronization
    const syncWallet = () => {
      renderHoldings();
      updateBalanceLabels();
      if (!$('token-modal')?.hidden) {
        renderTokenModal($('token-search-input')?.value || '');
      }
    };
    window.AtlasWallet?.subscribe?.(syncWallet);
    window.addEventListener('atlas:wallet-changed', syncWallet);
    window.addEventListener('atlas:balances-updated', syncWallet);
  }

  function startQuoteAutoRefresh() {
    setInterval(() => {
      if (state.executing) return;
      const swapPane = $('dock-pane-swap');
      if (swapPane && swapPane.hidden) return;
      const amt = Number($('in-amount-input')?.value);
      if (!state.inMint || !state.outMint || state.inMint === state.outMint || !Number.isFinite(amt) || amt <= 0) {
        const el = $('quote-countdown');
        if (el) el.textContent = `${QUOTE_REFRESH_SEC}s`;
        return;
      }
      state.quoteCountdown = Math.max(0, state.quoteCountdown - 1);
      const el = $('quote-countdown');
      if (el) el.textContent = `${state.quoteCountdown}s`;
      if (state.quoteCountdown <= 0) {
        resetQuoteCountdown();
        fetchQuote(false);
      }
    }, 1000);
  }

  async function boot() {
    window.AtlasShell?.init?.({
      activePage: 'trade',
      onSearchSelect: handleGlobalSearchSelect,
    });

    bindEvents();
    renderTokenPills();
    renderHoldings();
    syncCtaState();
    startQuoteAutoRefresh();

    await loadMarketsData();
    loadTrades();
    await loadChart(state.symbol, state.interval);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
