'use strict';

(() => {
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const SOL_MINT = 'So11111111111111111111111111111111111111112';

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
    'GC=F': 'GLDx', GLDx: 'GLDx',
    COINx: 'COINx', MSTRx: 'MSTRx', CRCLx: 'CRCLx', PLTRx: 'PLTRx', HOODx: 'HOODx',
  };

  const state = {
    symbol: new URLSearchParams(location.search).get('symbol') || 'SOLUSDT',
    interval: '15m',
    range: 'all',
    chartData: null,
    chart: null,
    paneSeries: {},
    paneLegends: {},
    userLines: [],
    entryLines: [],
    mainSeries: null,
    compareSeries: null,
    compareSymbol: null,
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
    tradeMode: 'paper', // 'paper' | 'live'
    side: (new URLSearchParams(location.search).get('side') || '').toLowerCase() === 'sell' ? 'sell' : 'buy',
    tokCat: 'all',
    registry: [],
    perpMarkets: [],
    tradfiUniverse: [],
    paperAccount: null,
    walletAddress: null,
    walletProvider: null,
    walletBalances: [],
    quote: null,
    quoteTimer: null,
    quoteReqId: 0,
    signals: [],
    mktTab: 'perps',
    searchCat: 'all',
    heatmapOpen: false,
  };

  const $ = id => document.getElementById(id);

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function fmtPx(val, maxDec = 2) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    const abs = Math.abs(val);
    if (abs > 0 && abs < 0.01) return val.toFixed(6);
    if (abs > 0 && abs < 5) return val.toFixed(Math.max(4, maxDec));
    return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: maxDec });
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

  function updateClock() {
    const el = $('berlin-time');
    if (!el) return;
    el.textContent = new Intl.DateTimeFormat('de-DE', {
      timeZone: 'Europe/Berlin',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date()) + ' BER';
  }

  // --- Header Telemetry ---
  function renderHeaderTelemetry(data) {
    const st = data?.stats || {};
    $('active-sym-label').textContent = data?.display_symbol || state.symbol;
    $('hdr-price').textContent = st.last_price != null ? '$' + fmtPx(st.last_price) : '—';

    const chgEl = $('hdr-chg');
    chgEl.textContent = fmtPct(st.change_24h_pct);
    chgEl.className = st.change_24h_pct > 0 ? 'pos' : st.change_24h_pct < 0 ? 'neg' : '';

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
      frEl.className = fr > 0.02 ? 'neg' : fr < 0 ? 'pos' : '';
    } else if (data?.asset_class === 'xstock') {
      oiWrap.hidden = true;
      frWrap.hidden = true;
      basisWrap.hidden = false;
      const bEl = $('hdr-basis');
      bEl.textContent = st.basis_pct != null ? fmtPct(st.basis_pct) : 'n/a';
      bEl.className = st.basis_pct != null ? (st.basis_pct < 0 ? 'pos' : 'neg') : '';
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
    state.paneSeries = {};
    state.paneLegends = {};
    state.mainSeries = null;
    state.compareSeries = null;
    state.userLines = [];
    state.entryLines = [];
    const stage = $('chart-stage');
    if (stage) {
      stage.querySelectorAll('.lwc-fallback-wrap, .pane-legend-fallback').forEach(el => el.remove());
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
      ctx.strokeStyle = up ? '#f1f5f9' : '#64748b';
      ctx.beginPath();
      ctx.moveTo(x, yAt(c.high));
      ctx.lineTo(x, yAt(c.low));
      ctx.stroke();

      const yO = yAt(c.open), yC = yAt(c.close);
      ctx.fillStyle = up ? '#f1f5f9' : '#272b36';
      ctx.fillRect(x - bw / 2, Math.min(yO, yC), bw, Math.max(1.5, Math.abs(yO - yC)));
    });
    ctx.fillStyle = '#e2e8f0';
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

  function drawPositionPriceLines() {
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

    const mappedTok = SYMBOL_MAP[state.symbol.toUpperCase()] || SYMBOL_MAP[state.symbol];
    const positions = state.paperAccount?.positions || [];
    const pos = positions.find(p => p.symbol === mappedTok && p.mint !== USDC_MINT);
    if (pos && pos.avg_cost_usd > 0) {
      state.entryLines.push(state.mainSeries.createPriceLine({
        price: pos.avg_cost_usd,
        color: '#22c55e',
        lineWidth: 1,
        lineStyle: 0,
        axisLabelVisible: true,
        title: `Entry (${pos.symbol})`,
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
    const upColor = mono ? '#f1f5f9' : '#22c55e';
    const dnColor = mono ? '#1e222b' : '#ef4444';
    const dnBorder = mono ? '#64748b' : '#ef4444';
    const wickUp = mono ? '#e2e8f0' : '#22c55e';
    const wickDn = mono ? '#64748b' : '#ef4444';

    const chart = LWC.createChart(stage, {
      autoSize: true,
      layout: {
        background: { type: LWC.ColorType.Solid, color: '#050608' },
        textColor: '#94a3b8',
        fontFamily: 'JetBrains Mono, Inter, monospace',
        fontSize: 11,
        panes: {
          separatorColor: '#1b1f29',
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
        vertLine: { color: 'rgba(226, 232, 240, 0.38)', style: 2, labelBackgroundColor: '#1e293b' },
        horzLine: { color: 'rgba(226, 232, 240, 0.38)', style: 2, labelBackgroundColor: '#1e293b' },
      },
      rightPriceScale: {
        borderColor: '#1b1f29',
        scaleMargins: { top: 0.1, bottom: 0.1 },
      },
      timeScale: {
        borderColor: '#1b1f29',
        timeVisible: data.interval !== '1d',
        secondsVisible: false,
      },
    });
    state.chart = chart;

    // Pane 0: Main Price Candles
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
      // Pane 1: Spot CVD Candles + Perp CVD Line
      if ((state.indicators.spotCvd && data.spot_cvd?.length) || (state.indicators.perpCvd && data.perp_cvd?.length)) {
        const pIdx = nextPane++;
        stretchFactors.push(1.15);
        let spotS = null;
        let perpS = null;
        if (state.indicators.spotCvd && data.spot_cvd?.length) {
          spotS = chart.addSeries(LWC.CandlestickSeries, {
            upColor: '#f1f5f9',
            downColor: '#334155',
            borderUpColor: '#f1f5f9',
            borderDownColor: '#64748b',
            wickUpColor: '#f1f5f9',
            wickDownColor: '#64748b',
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
          `<Atlas> Spot Volume CVD (Candles) <span class="lg-blue">&amp; Perp CVD</span>`,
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

      // Pane 2: Open Interest Candles
      if (state.indicators.oi && data.open_interest?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(1.0);
        const oiS = chart.addSeries(LWC.CandlestickSeries, {
          upColor: '#2563eb',
          downColor: '#475569',
          borderUpColor: '#3b82f6',
          borderDownColor: '#64748b',
          wickUpColor: '#3b82f6',
          wickDownColor: '#64748b',
          priceFormat: { type: 'volume' },
        }, pIdx);
        oiS.setData(data.open_interest);
        const oiLast = data.open_interest[data.open_interest.length - 1].close;
        const lg = attachPaneLegend(chart, pIdx, '<Atlas> Aggregated Open Interest Coins Candles', fmtCompact(oiLast));
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData?.get(oiS);
          lg.textContent = d ? `O ${fmtCompact(d.open)} H ${fmtCompact(d.high)} L ${fmtCompact(d.low)} C ${fmtCompact(d.close)}` : fmtCompact(oiLast);
        });
      }

      // Pane 3: Funding Rate (%) Area
      if (state.indicators.funding && data.funding_rate?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.95);
        const frS = chart.addSeries(LWC.AreaSeries, {
          lineColor: '#3b82f6',
          topColor: 'rgba(59, 130, 246, 0.36)',
          bottomColor: 'rgba(59, 130, 246, 0.02)',
          lineWidth: 1.6,
          priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
        }, pIdx);
        frS.setData(data.funding_rate);
        const frLast = data.funding_rate[data.funding_rate.length - 1].value;
        const lg = attachPaneLegend(chart, pIdx, '<Atlas> Funding Rate (%) OI Weighted 8h', `${frLast.toFixed(4)}%`);
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData?.get(frS);
          const v = d ? d.value : frLast;
          lg.textContent = `${v.toFixed(4)}% (${(v * 3 * 365).toFixed(1)}% APR)`;
        });
      }

      // Pane 4: Premium (%) Histogram
      if (state.indicators.premium && data.premium?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.75);
        const prS = chart.addSeries(LWC.HistogramSeries, {
          color: '#94a3b8',
          priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
        }, pIdx);
        prS.setData(data.premium);
        const prLast = data.premium[data.premium.length - 1].value;
        const lg = attachPaneLegend(chart, pIdx, '<Atlas> Aggregated Premium (%)', `${prLast.toFixed(4)}%`);
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData?.get(prS);
          lg.textContent = `${(d ? d.value : prLast).toFixed(4)}%`;
        });
      }
    } else {
      // xStock or TradFi: Pane 1 Volume + Pane 2 On-Chain Basis % (for xStocks)
      if (data.volume?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.95);
        const volS = chart.addSeries(LWC.HistogramSeries, {
          color: '#64748b',
          priceFormat: { type: 'volume' },
        }, pIdx);
        volS.setData(data.volume);
        const vLast = data.volume[data.volume.length - 1].value;
        const lg = attachPaneLegend(chart, pIdx, '<Atlas> Volume', fmtCompact(vLast));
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
          lineColor: '#06b6d4',
          topColor: 'rgba(6, 182, 212, 0.30)',
          bottomColor: 'rgba(6, 182, 212, 0.02)',
          lineWidth: 1.6,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        }, pIdx);
        bsS.setData(data.basis_series);
        const bLast = data.basis_series[data.basis_series.length - 1].value;
        const lg = attachPaneLegend(chart, pIdx, `<Atlas> On-Chain Basis vs ${esc(data.underlying_symbol)} (%)`, fmtPct(bLast));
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

    drawPositionPriceLines();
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
      syncJupiterPairToSymbol(symbol);
      loadSignals(symbol);
    } catch (err) {
      $('chart-status-pill').textContent = `Error: ${err.message}`;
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

  // --- Jupiter Trade Engine & Wallet ---
  function filteredTokensForTicket() {
    return state.registry.filter(t => {
      if (t.category === 'stable') return false;
      if (state.tokCat === 'all') return true;
      return t.category === state.tokCat;
    });
  }

  function populateTokenSelects(keepSelection = false) {
    const inSel = $('in-token-sel');
    const outSel = $('out-token-sel');
    if (!inSel || !outSel || !state.registry.length) return;

    const prevIn = inSel.value;
    const prevOut = outSel.value;
    const allOpts = state.registry
      .filter(t => t.category === 'stable' || state.tokCat === 'all' || t.category === state.tokCat)
      .map(t => `<option value="${esc(t.mint)}" data-dec="${t.decimals}" data-sym="${esc(t.symbol)}">${esc(t.symbol)} — ${esc(t.name)}</option>`)
      .join('');

    inSel.innerHTML = allOpts;
    outSel.innerHTML = allOpts;

    if (keepSelection && prevIn && prevOut) {
      inSel.value = prevIn;
      outSel.value = prevOut;
    } else {
      syncJupiterPairToSymbol(state.symbol);
    }
  }

  function syncJupiterPairToSymbol(sym) {
    if (!state.registry.length) return;
    const upper = String(sym || '').toUpperCase();
    const mappedSym = SYMBOL_MAP[upper] || SYMBOL_MAP[sym] || 'SOL';
    const tok = state.registry.find(t => t.symbol.toUpperCase() === mappedSym.toUpperCase())
      || state.registry.find(t => t.symbol === 'SOL')
      || state.registry[2];
    if (!tok) return;

    const inSel = $('in-token-sel');
    const outSel = $('out-token-sel');
    if (state.side === 'buy') {
      inSel.value = USDC_MINT;
      outSel.value = tok.mint;
    } else {
      inSel.value = tok.mint;
      outSel.value = USDC_MINT;
    }
    updateInputBalanceLabel();
    scheduleQuote();
  }

  function getAvailableBalance(mint) {
    if (state.tradeMode === 'paper') {
      const pos = (state.paperAccount?.positions || []).find(p => p.mint === mint);
      return pos ? Number(pos.amount) : 0;
    }
    const bal = state.walletBalances.find(b => b.mint === mint);
    return bal ? Number(bal.ui_amount) : 0;
  }

  function updateInputBalanceLabel() {
    const mint = $('in-token-sel')?.value;
    const bal = getAvailableBalance(mint);
    $('in-balance').textContent = bal.toLocaleString('en-US', { maximumFractionDigits: 6 });
  }

  function scheduleQuote() {
    clearTimeout(state.quoteTimer);
    state.quoteTimer = setTimeout(fetchQuote, 360);
  }

  async function fetchQuote(withTaker = false) {
    const inMint = $('in-token-sel')?.value;
    const outMint = $('out-token-sel')?.value;
    const amt = Number($('in-amount-input')?.value);
    const outDisp = $('out-amount-display');

    if (!inMint || !outMint || inMint === outMint || !Number.isFinite(amt) || amt <= 0) {
      outDisp.value = '—';
      $('out-usd-est').textContent = '$0.00';
      $('q-rate').textContent = '—';
      $('q-impact').textContent = '—';
      $('q-route').textContent = '—';
      state.quote = null;
      return null;
    }

    const inTok = state.registry.find(t => t.mint === inMint) || { decimals: 6, symbol: 'IN' };
    const outTok = state.registry.find(t => t.mint === outMint) || { decimals: 6, symbol: 'OUT' };
    const rawAmt = Math.max(1, Math.round(amt * (10 ** inTok.decimals)));

    const reqSeq = ++state.quoteReqId;
    try {
      const takerParam = withTaker && state.walletAddress ? `&taker=${encodeURIComponent(state.walletAddress)}` : '';
      const q = await api(`/api/jupiter/quote?input_mint=${encodeURIComponent(inMint)}&output_mint=${encodeURIComponent(outMint)}&amount=${rawAmt}${takerParam}`);
      if (reqSeq !== state.quoteReqId && !withTaker) return q;
      state.quote = q;

      outDisp.value = fmtPx(q.out_amount_ui, 6);
      $('out-usd-est').textContent = q.out_usd != null ? `$${fmtPx(q.out_usd)}` : '—';
      $('q-rate').textContent = q.effective_rate != null ? `1 ${inTok.symbol} = ${fmtPx(q.effective_rate, 6)} ${outTok.symbol}` : '—';

      const imp = q.price_impact_pct;
      const impEl = $('q-impact');
      impEl.textContent = imp != null ? `${Number(imp).toFixed(3)}%` : '0.00%';
      impEl.className = Math.abs(imp || 0) >= 1.0 ? 'neg' : 'pos';

      const routeText = (q.route_labels || []).map(r => `${r.label}${r.percent != null ? ` ${Math.round(r.percent)}%` : ''}`).join(' · ') || q.router;
      $('q-route').textContent = routeText;
      $('q-fee').textContent = `${q.fee_bps || 0} bps · ${q.gasless ? 'Gasless' : 'MEV Protected'}`;

      const xTok = outTok.category === 'xstock' ? outTok : (inTok.category === 'xstock' ? inTok : null);
      const basisRow = $('q-basis-row');
      if (xTok && xTok.basis_pct != null) {
        basisRow.hidden = false;
        $('q-basis').textContent = `${fmtPct(xTok.basis_pct)} vs ${xTok.underlying} ($${fmtPx(xTok.underlying_price)})`;
      } else {
        basisRow.hidden = true;
      }
      return q;
    } catch (err) {
      outDisp.value = 'Err';
      $('q-route').textContent = err.message.slice(0, 48);
      state.quote = null;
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

  async function executeSwap() {
    const inMint = $('in-token-sel').value;
    const outMint = $('out-token-sel').value;
    const amt = Number($('in-amount-input').value);
    const inTok = state.registry.find(t => t.mint === inMint) || { symbol: inMint.slice(0, 5), decimals: 6 };
    const outTok = state.registry.find(t => t.mint === outMint) || { symbol: outMint.slice(0, 5), decimals: 6 };

    if (!Number.isFinite(amt) || amt <= 0) {
      showSwapFeedback('Please enter a valid positive amount.', 'err');
      return;
    }

    const btn = $('execute-swap-btn');
    btn.disabled = true;

    try {
      if (state.tradeMode === 'paper') {
        btn.textContent = 'Executing Paper Swap…';
        const res = await api('/api/trading/paper/swap', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            input_mint: inMint,
            output_mint: outMint,
            ui_amount: amt,
            input_symbol: inTok.symbol,
            output_symbol: outTok.symbol,
          }),
        });
        state.paperAccount = res.account;
        renderAccountPanel();
        loadTrades();
        updateInputBalanceLabel();
        drawPositionPriceLines();
        const t = res.trade;
        showSwapFeedback(
          `Paper Filled: ${fmtPx(t.input_amount, 4)} ${esc(t.input_symbol)} → <strong>${fmtPx(t.output_amount, 6)} ${esc(t.output_symbol)}</strong> via ${esc(t.route)}`,
          'ok'
        );
      } else {
        if (!state.walletProvider || !state.walletAddress) {
          await connectWallet();
          if (!state.walletAddress) throw new Error('Connect Phantom or Solflare first.');
        }
        if (typeof window.solanaWeb3 === 'undefined') {
          throw new Error('@solana/web3.js CDN failed to load.');
        }

        btn.textContent = 'Building Ultra TX…';
        const q = await fetchQuote(true);
        if (!q || !q.transaction || !q.request_id) {
          throw new Error('No signable transaction returned. Check wallet balance & gas SOL.');
        }

        btn.textContent = 'Sign in Wallet…';
        const txBytes = base64ToUint8(q.transaction);
        const tx = window.solanaWeb3.VersionedTransaction.deserialize(txBytes);
        const signed = await state.walletProvider.signTransaction(tx);
        const signedB64 = uint8ToBase64(signed.serialize());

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
            route: (q.route_labels || []).map(r => r.label).join(' → ') || q.router,
            wallet: state.walletAddress,
          }),
        });

        if (execRes.status === 'Success' && execRes.signature) {
          showSwapFeedback(
            `Confirmed! <a href="https://solscan.io/tx/${esc(execRes.signature)}" target="_blank" rel="noopener">View on Solscan ↗</a>`,
            'ok'
          );
          await loadWalletBalances();
          loadTrades();
        } else {
          showSwapFeedback(`Execution Result: ${esc(JSON.stringify(execRes))}`, 'err');
        }
      }
    } catch (err) {
      showSwapFeedback(esc(err.message), 'err');
    } finally {
      btn.disabled = false;
      syncModeUi();
    }
  }

  function detectWalletProvider() {
    if (window.phantom?.solana?.isPhantom) return window.phantom.solana;
    if (window.solana) return window.solana;
    if (window.solflare?.isSolflare) return window.solflare;
    if (window.backpack?.solana) return window.backpack.solana;
    return null;
  }

  async function connectWallet() {
    const provider = detectWalletProvider();
    if (!provider) {
      showSwapFeedback('No Solana wallet detected. Install <a href="https://phantom.app" target="_blank" rel="noopener">Phantom</a> or <a href="https://solflare.com" target="_blank" rel="noopener">Solflare</a>, or use Paper Mode.', 'err');
      return;
    }
    try {
      const resp = await provider.connect();
      const pk = (resp?.publicKey || provider.publicKey)?.toString();
      if (!pk) throw new Error('Wallet public key unavailable');
      state.walletProvider = provider;
      state.walletAddress = pk;
      state.tradeMode = 'live';
      $('wallet-btn').classList.add('is-connected');
      $('wallet-btn-label').textContent = `${pk.slice(0, 4)}…${pk.slice(-4)}`;
      syncModeUi();
      await loadWalletBalances();
    } catch (err) {
      showSwapFeedback(`Wallet connection cancelled: ${esc(err.message)}`, 'err');
    }
  }

  async function loadWalletBalances() {
    if (!state.walletAddress) return;
    try {
      const res = await api(`/api/jupiter/balances/${encodeURIComponent(state.walletAddress)}`);
      state.walletBalances = res.balances || [];
      renderAccountPanel(res.total_usd);
      updateInputBalanceLabel();
    } catch (err) {
      showSwapFeedback(`RPC Balance Error: ${esc(err.message)}`, 'err');
    }
  }

  async function loadPaperAccount() {
    try {
      state.paperAccount = await api('/api/trading/paper/account');
      if (state.tradeMode === 'paper') {
        renderAccountPanel();
        updateInputBalanceLabel();
        drawPositionPriceLines();
      }
    } catch (_) {}
  }

  function renderAccountPanel(liveTotalUsd = null) {
    const listEl = $('positions-list');
    if (!listEl) return;

    if (state.tradeMode === 'paper') {
      const acct = state.paperAccount;
      if (!acct) return;
      $('acct-title').textContent = 'Paper Portfolio';
      const pnlCls = acct.total_pnl_usd > 0 ? 'pos' : acct.total_pnl_usd < 0 ? 'neg' : 'neu';
      $('acct-equity').innerHTML = `$${fmtPx(acct.equity_usd)} <span class="${pnlCls}">(${fmtPct(acct.total_pnl_pct)})</span>`;
      $('mode-badge-text').textContent = `PAPER $${fmtCompact(acct.equity_usd)}`;

      const positions = acct.positions || [];
      listEl.innerHTML = positions.length
        ? positions.map(p => {
          const isStable = p.mint === USDC_MINT;
          const pCls = p.pnl_usd > 0 ? 'pos' : p.pnl_usd < 0 ? 'neg' : 'neu';
          return `<div class="pos-row">
            <div class="pos-left">
              <strong>${esc(p.symbol)}</strong>
              <span class="muted-xs">${fmtPx(p.amount, 5)} · Avg $${fmtPx(p.avg_cost_usd)}</span>
            </div>
            <div class="pos-right">
              <span>$${fmtPx(p.usd_value)}</span>
              ${isStable
                ? '<span class="muted-xs">Cash</span>'
                : `<span class="${pCls}">${p.pnl_usd >= 0 ? '+' : ''}$${fmtPx(p.pnl_usd)} (${fmtPct(p.pnl_pct)})</span>`}
              ${!isStable ? `<button type="button" class="mini-btn" data-close-pos="${esc(p.mint)}" data-close-amt="${p.amount}">Sell 100%</button>` : ''}
            </div>
          </div>`;
        }).join('')
        : '<div class="muted-xs">No positions</div>';
    } else {
      $('acct-title').textContent = 'Solana Live Wallet';
      $('acct-equity').innerHTML = liveTotalUsd != null ? `$${fmtPx(liveTotalUsd)}` : 'Connected';
      const rows = state.walletBalances || [];
      listEl.innerHTML = rows.length
        ? rows.map(b => `<div class="pos-row">
            <div class="pos-left">
              <strong>${esc(b.symbol)}</strong>
              <span class="muted-xs">${fmtPx(b.ui_amount, 5)} · ${esc(b.program)}</span>
            </div>
            <div class="pos-right">
              <span>${b.usd_value != null ? '$' + fmtPx(b.usd_value) : '—'}</span>
              <button type="button" class="mini-btn" data-close-pos="${esc(b.mint)}" data-close-amt="${b.ui_amount}">Sell</button>
            </div>
          </div>`).join('')
        : '<div class="muted-xs">No SPL / Token-2022 balances found on Mainnet.</div>';
    }
  }

  async function loadTrades() {
    try {
      const res = await api('/api/trading/trades?limit=15');
      const trades = res.trades || [];
      $('trades-count').textContent = `${trades.length} fills`;
      const el = $('trades-list');
      el.innerHTML = trades.length
        ? trades.map(t => `<div class="trade-row">
            <div class="pos-left">
              <strong><span class="${t.side === 'BUY' ? 'pos' : 'neg'}">${esc(t.side)}</span> ${esc(t.output_symbol)}</strong>
              <span class="muted-xs">${esc(t.mode.toUpperCase())} · ${esc(t.route || 'Jupiter')}</span>
            </div>
            <div class="pos-right">
              <span>${fmtPx(t.output_amount, 4)} ${esc(t.output_symbol)}</span>
              <span class="muted-xs">${t.usd_value != null ? '$' + fmtPx(t.usd_value) : ''}${t.tx_signature ? ` · <a href="https://solscan.io/tx/${esc(t.tx_signature)}" target="_blank" rel="noopener">TX ↗</a>` : ''}</span>
            </div>
          </div>`).join('')
        : '<div class="muted-xs">No executions yet. Execute your first swap above.</div>';
    } catch (_) {}
  }

  function syncModeUi() {
    const isLive = state.tradeMode === 'live';
    const badge = $('mode-switch-btn');
    badge.classList.toggle('is-live', isLive);
    badge.classList.toggle('is-paper', !isLive);
    if (isLive) {
      $('mode-badge-text').textContent = state.walletAddress ? 'LIVE SOLANA' : 'LIVE (NO WALLET)';
    } else if (state.paperAccount) {
      $('mode-badge-text').textContent = `PAPER $${fmtCompact(state.paperAccount.equity_usd)}`;
    } else {
      $('mode-badge-text').textContent = 'PAPER $10K';
    }

    const btn = $('execute-swap-btn');
    btn.classList.toggle('is-live-ready', isLive);
    btn.textContent = isLive
      ? (state.walletAddress ? 'Sign & Execute on Solana (Jupiter Ultra)' : 'Connect Wallet to Trade Live')
      : 'Execute Paper Swap';
    $('exec-subnote').textContent = isLive
      ? 'Non-custodial Solana VersionedTransaction · Sign directly in Phantom/Solflare'
      : 'Real-time Jupiter Ultra v1 pricing · Simulated $10k paper balance';
    $('reset-paper-btn').hidden = isLive;

    if (isLive) {
      renderAccountPanel();
    } else {
      loadPaperAccount();
    }
    updateInputBalanceLabel();
  }

  // --- Signals, Markets & Heatmap ---
  async function loadSignals(sym = state.symbol) {
    try {
      const res = await api(`/api/signals?symbol=${encodeURIComponent(sym)}`);
      state.signals = res.signals || [];
      $('signals-count').textContent = String(state.signals.length);
      const host = $('signals-list');
      host.innerHTML = state.signals.length
        ? state.signals.map(s => `<div class="signal-card">
            <div class="sig-top">
              <span class="sig-badge ${esc(s.direction)}">${esc(s.direction)} · ${esc(s.category)}</span>
              <span class="muted-xs">${esc(s.metric_label)}: <strong>${esc(s.metric_value)}</strong></span>
            </div>
            <div class="sig-title">${esc(s.title)}</div>
            <div class="sig-desc">${esc(s.rationale)}</div>
            <div class="sig-foot">
              <span class="muted-xs">${esc(s.asset_class)}</span>
              <button type="button" class="mini-btn" data-trade-signal="${esc(s.id)}">Load ${esc(s.trade_symbol)} →</button>
            </div>
          </div>`).join('')
        : '<div class="muted-xs">No active outlier setups right now.</div>';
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
      populateTokenSelects(true);
      renderMarketsList();
    } catch (_) {}
  }

  function renderMarketsList() {
    const listEl = $('dock-markets-list');
    if (!listEl) return;
    const q = ($('market-filter-input')?.value || '').trim().toLowerCase();

    if (state.mktTab === 'perps') {
      const rows = state.perpMarkets.filter(m => !q || m.symbol.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
      listEl.innerHTML = rows.map(m => `<div class="mkt-row" data-pick-symbol="${esc(m.symbol)}">
          <div class="pos-left">
            <strong>${esc(m.symbol)}</strong>
            <span class="muted-xs">Vol $${fmtCompact(m.volume_24h_usd)} · Fund ${m.funding_8h_pct != null ? (m.funding_8h_pct > 0 ? '+' : '') + m.funding_8h_pct.toFixed(4) + '%' : '—'}</span>
          </div>
          <div class="pos-right">
            <span>$${fmtPx(m.price)}</span>
            <span class="${m.change_24h_pct >= 0 ? 'pos' : 'neg'}">${fmtPct(m.change_24h_pct)}</span>
          </div>
        </div>`).join('');
    } else if (state.mktTab === 'xstocks') {
      const rows = state.registry.filter(t => t.category === 'xstock' && (!q || t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q)));
      listEl.innerHTML = rows.map(t => `<div class="mkt-row" data-pick-symbol="${esc(t.symbol)}">
          <div class="pos-left">
            <strong>${esc(t.symbol)}</strong>
            <span class="muted-xs">${esc(t.name)} · Basis ${t.basis_pct != null ? fmtPct(t.basis_pct) : 'n/a'}</span>
          </div>
          <div class="pos-right">
            <span>$${fmtPx(t.usd_price)}</span>
            <span class="${(t.change_24h || 0) >= 0 ? 'pos' : 'neg'}">${fmtPct(t.change_24h)}</span>
          </div>
        </div>`).join('');
    } else {
      const rows = state.tradfiUniverse.filter(u => !q || u.symbol.toLowerCase().includes(q) || u.name.toLowerCase().includes(q));
      listEl.innerHTML = rows.map(u => `<div class="mkt-row" data-pick-symbol="${esc(u.symbol)}">
          <div class="pos-left">
            <strong>${esc(u.symbol)}</strong>
            <span class="muted-xs">${esc(u.name)} · ${esc(u.type)}</span>
          </div>
          <div class="pos-right">
            <span>${fmtPx(u.price)} ${esc(u.currency || '')}</span>
            <span class="${(u.change_pct || 0) >= 0 ? 'pos' : 'neg'}">${fmtPct(u.change_pct)}</span>
          </div>
        </div>`).join('');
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
        const alpha = Math.min(0.45, 0.10 + Math.abs(p) * 0.04);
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

    let items = [];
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
        tag: u.region,
        price: fmtPx(u.price),
        pct: u.change_pct,
      })));
    }

    let filtered = items.filter(it => !q || it.symbol.toLowerCase().includes(q) || it.name.toLowerCase().includes(q));
    if (q.length >= 2 && filtered.length < 3) {
      try {
        const res = await api(`/api/jupiter/search?query=${encodeURIComponent(query.trim())}`);
        for (const t of res.tokens || []) {
          if (!state.registry.some(r => r.mint === t.mint)) {
            state.registry.push(t);
            populateTokenSelects(true);
          }
          if (!filtered.some(f => f.symbol === t.symbol)) {
            filtered.push({
              symbol: t.symbol,
              name: `${t.name} (${t.mint.slice(0, 6)}…)`,
              tag: 'JUP',
              price: t.usd_price != null ? '$' + fmtPx(t.usd_price) : '—',
              pct: null,
            });
          }
        }
      } catch (_) {}
    }

    listEl.innerHTML = filtered.slice(0, 60).map(it => `<div class="mkt-row" data-pick-symbol="${esc(it.symbol)}">
        <div class="pos-left">
          <strong>${esc(it.symbol)} <span class="chip">${esc(it.tag)}</span></strong>
          <span class="muted-xs">${esc(it.name)}</span>
        </div>
        <div class="pos-right">
          <span>${esc(it.price)}</span>
          <span class="${(it.pct || 0) >= 0 ? 'pos' : 'neg'}">${it.pct != null ? fmtPct(it.pct) : ''}</span>
        </div>
      </div>`).join('') || '<div class="muted-xs">No matching instruments.</div>';
  }

  async function addCompareOverlay() {
    const target = prompt('Compare symbol (e.g. BTCUSDT, ETHUSDT, SPY):', state.symbol === 'BTCUSDT' ? 'ETHUSDT' : 'BTCUSDT');
    if (!target || !state.chart || !state.chartData?.candles?.length) return;
    try {
      const cmp = await api(`/api/crypto/chart/${encodeURIComponent(target.trim().toUpperCase())}?interval=${encodeURIComponent(state.interval)}&limit=200`);
      if (state.compareSeries) {
        state.chart.removeSeries(state.compareSeries);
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
    } catch (err) {
      showSwapFeedback(`Compare failed: ${esc(err.message)}`, 'err');
    }
  }

  // --- Event Binding ---
  function bindEvents() {
    $('drawer-btn')?.addEventListener('click', () => $('nav-drawer').hidden = false);
    $('wallet-btn')?.addEventListener('click', connectWallet);
    $('mode-switch-btn')?.addEventListener('click', () => {
      state.tradeMode = state.tradeMode === 'paper' ? 'live' : 'paper';
      syncModeUi();
    });

    $('dock-toggle-btn')?.addEventListener('click', () => {
      const dock = $('right-dock');
      dock.classList.toggle('is-collapsed');
      $('dock-toggle-btn').classList.toggle('is-active', !dock.classList.contains('is-collapsed'));
    });

    $('symbol-btn')?.addEventListener('click', () => {
      $('symbol-modal').hidden = false;
      $('symbol-search-input').value = '';
      renderSymbolModal('');
      setTimeout(() => $('symbol-search-input').focus(), 40);
    });

    $('compare-btn')?.addEventListener('click', addCompareOverlay);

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
      pop.hidden = !pop.hidden;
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
      state.heatmapOpen = !state.heatmapOpen;
      hm.hidden = !state.heatmapOpen;
      $('heatmap-btn').classList.toggle('is-active', state.heatmapOpen);
      if (state.heatmapOpen) renderHeatmap();
    });
    $('heatmap-close-btn')?.addEventListener('click', () => {
      state.heatmapOpen = false;
      $('heatmap-overlay').hidden = true;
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
      document.querySelectorAll('.dock-tab').forEach(t => t.classList.toggle('is-active', t === tab));
      document.querySelectorAll('.dock-pane').forEach(p => {
        p.hidden = p.id !== `dock-pane-${target}`;
        p.classList.toggle('is-active', p.id === `dock-pane-${target}`);
      });
    });

    // Jupiter ticket interactions
    $('swap-cat-chips')?.addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.tokCat = chip.dataset.tokCat;
      document.querySelectorAll('#swap-cat-chips .chip').forEach(c => c.classList.toggle('is-active', c === chip));
      populateTokenSelects(false);
    });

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

    $('in-token-sel')?.addEventListener('change', () => {
      updateInputBalanceLabel();
      scheduleQuote();
    });
    $('out-token-sel')?.addEventListener('change', scheduleQuote);
    $('in-amount-input')?.addEventListener('input', scheduleQuote);

    $('flip-tokens-btn')?.addEventListener('click', () => {
      const inS = $('in-token-sel');
      const outS = $('out-token-sel');
      const tmp = inS.value;
      inS.value = outS.value;
      outS.value = tmp;
      updateInputBalanceLabel();
      scheduleQuote();
    });

    document.querySelector('.pct-row')?.addEventListener('click', e => {
      const btn = e.target.closest('.pct-btn');
      if (!btn) return;
      const pct = Number(btn.dataset.pct);
      const bal = getAvailableBalance($('in-token-sel').value);
      const val = Number((bal * pct).toFixed(6));
      $('in-amount-input').value = val > 0 ? String(val) : '0';
      scheduleQuote();
    });

    $('execute-swap-btn')?.addEventListener('click', executeSwap);
    $('refresh-acct-btn')?.addEventListener('click', () => state.tradeMode === 'paper' ? loadPaperAccount() : loadWalletBalances());
    $('reset-paper-btn')?.addEventListener('click', async () => {
      if (!confirm('Reset simulated paper portfolio back to $10,000 USDC?')) return;
      state.paperAccount = await api('/api/trading/paper/reset', { method: 'POST' });
      renderAccountPanel();
      updateInputBalanceLabel();
      drawPositionPriceLines();
      showSwapFeedback('Paper portfolio reset to $10,000.00 USDC.', 'ok');
    });

    $('positions-list')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-close-pos]');
      if (!btn) return;
      const mint = btn.dataset.closePos;
      const amt = btn.dataset.closeAmt;
      state.side = 'sell';
      $('side-sell-btn').classList.add('is-active');
      $('side-buy-btn').classList.remove('is-active');
      $('in-token-sel').value = mint;
      $('out-token-sel').value = USDC_MINT;
      $('in-amount-input').value = amt;
      updateInputBalanceLabel();
      fetchQuote();
    });

    $('signals-list')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-trade-signal]');
      if (!btn) return;
      const sig = state.signals.find(s => s.id === btn.dataset.tradeSignal);
      if (!sig) return;
      state.side = sig.direction === 'SHORT' ? 'sell' : 'buy';
      $('side-buy-btn').classList.toggle('is-active', state.side === 'buy');
      $('side-sell-btn').classList.toggle('is-active', state.side === 'sell');
      document.querySelector('.dock-tab[data-dock-tab="jupiter"]')?.click();
      loadChart(sig.symbol, state.interval).then(() => {
        $('in-token-sel').value = sig.jupiter_input_mint;
        $('out-token-sel').value = sig.jupiter_output_mint;
        updateInputBalanceLabel();
        fetchQuote();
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
        $('symbol-modal').hidden = true;
        if (state.heatmapOpen) {
          state.heatmapOpen = false;
          $('heatmap-overlay').hidden = true;
          $('heatmap-btn').classList.remove('is-active');
        }
        loadChart(sym, state.interval);
      }
      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        $(closeBtn.dataset.closeModal).hidden = true;
      }
      if (e.target.classList.contains('modal-backdrop')) {
        e.target.hidden = true;
      }
    });

    // Quick Alert Modal
    $('alert-modal-btn')?.addEventListener('click', () => {
      const sel = $('trade-alert-sym');
      sel.innerHTML = state.tradfiUniverse.map(t => `<option value="${esc(t.symbol)}">${esc(t.symbol)} · ${esc(t.name)}</option>`).join('');
      if (state.tradfiUniverse.some(t => t.symbol === state.symbol)) sel.value = state.symbol;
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
      } catch (err) {
        $('trade-alert-msg').textContent = 'Error: ' + err.message;
      }
    });

    // Settings Modal
    $('settings-modal-btn')?.addEventListener('click', async () => {
      $('settings-modal').hidden = false;
      try {
        const cfg = await api('/api/jupiter/settings');
        $('cfg-sol-rpc').value = cfg.solana_rpc_url || 'https://api.mainnet-beta.solana.com';
        $('settings-status').textContent = cfg.has_api_key
          ? `Configured key: ${cfg.masked_api_key}`
          : 'Using free keyless Jupiter Ultra v1 tier (~1 RPS).';
      } catch (_) {}
    });

    $('settings-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        const res = await api('/api/jupiter/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jupiter_api_key: $('cfg-jup-key').value,
            solana_rpc_url: $('cfg-sol-rpc').value,
          }),
        });
        $('settings-status').textContent = res.has_api_key
          ? `Saved! Active key: ${res.masked_api_key}`
          : 'Saved! Using free keyless tier.';
      } catch (err) {
        $('settings-status').textContent = 'Save error: ' + err.message;
      }
    });

    window.addEventListener('keydown', e => {
      const tag = document.activeElement?.tagName;
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop').forEach(m => m.hidden = true);
      } else if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
        e.preventDefault();
        $('symbol-btn')?.click();
      }
    });
  }

  async function boot() {
    updateClock();
    setInterval(updateClock, 1000);
    bindEvents();
    await loadMarketsData();
    await loadPaperAccount();
    loadTrades();
    await loadChart(state.symbol, state.interval);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
