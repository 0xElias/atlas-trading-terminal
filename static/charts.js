'use strict';

(() => {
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
      cbPremium: true,
      ma: false,
      mono: true,
    },
    registry: [],
    perpMarkets: [],
    tradfiUniverse: [],
    venuesData: null,
    venuesReqId: 0,
    signals: [],
    mktTab: 'perps',
    searchCat: 'all',
    heatmapOpen: false,
    compareSelecting: false,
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

  // --- Header Telemetry ---
  function renderHeaderTelemetry(data) {
    const st = data?.stats || {};
    $('active-sym-label').textContent = data?.display_symbol || state.symbol;

    const kindBadge = $('active-sym-kind');
    if (kindBadge) {
      if (data?.asset_class === 'crypto_perp') {
        kindBadge.textContent = 'PERP';
        kindBadge.className = 'atlas-badge atlas-badge-info';
      } else if (data?.asset_class === 'xstock') {
        kindBadge.textContent = 'xSTOCK';
        kindBadge.className = 'atlas-badge atlas-badge-warn';
      } else {
        kindBadge.textContent = 'MARKET';
        kindBadge.className = 'atlas-badge';
      }
    }

    $('hdr-price').textContent = st.last_price != null ? '$' + fmtPx(st.last_price) : '—';

    const chgEl = $('hdr-chg');
    chgEl.textContent = fmtPct(st.change_24h_pct);
    chgEl.className = 'atlas-num ' + (st.change_24h_pct > 0 ? 'pos' : st.change_24h_pct < 0 ? 'neg' : '');

    $('hdr-vol').textContent = st.volume_24h_usd != null ? '$' + fmtCompact(st.volume_24h_usd) : '—';

    const oiWrap = $('hdr-oi-wrap');
    const frWrap = $('hdr-fr-wrap');
    const cbPremWrap = $('hdr-cbprem-wrap');
    const basisWrap = $('hdr-basis-wrap');

    if (data?.asset_class === 'crypto_perp') {
      const exSum = data.exchange_summary || null;
      oiWrap.hidden = false;
      frWrap.hidden = false;
      basisWrap.hidden = true;

      const oiVal = exSum?.total_oi_usd != null ? exSum.total_oi_usd : st.oi_usd;
      $('hdr-oi').textContent = oiVal != null ? '$' + fmtCompact(oiVal) : (st.oi_coins != null ? fmtCompact(st.oi_coins) : '—');
      oiWrap.title = exSum?.venues_count
        ? `Aggregated Open Interest across ${exSum.venues_count} venues`
        : 'Open Interest';

      const fr = exSum?.oi_weighted_funding_8h_pct != null ? exSum.oi_weighted_funding_8h_pct : st.funding_8h_pct;
      const frEl = $('hdr-fr');
      frEl.textContent = fr != null ? `${fr > 0 ? '+' : ''}${fr.toFixed(4)}%` : '—';
      frEl.className = 'atlas-num ' + (fr > 0.02 ? 'neg' : fr < 0 ? 'pos' : '');

      const cbPrem = exSum?.coinbase_premium_pct;
      if (cbPremWrap) {
        if (cbPrem != null && Number.isFinite(Number(cbPrem))) {
          const v = Number(cbPrem);
          cbPremWrap.hidden = false;
          const cbEl = $('hdr-cbprem');
          cbEl.textContent = `${v > 0 ? '+' : ''}${v.toFixed(3)}%`;
          cbEl.className = 'atlas-num ' + (v >= 0 ? 'pos' : 'neg');
        } else {
          cbPremWrap.hidden = true;
        }
      }
    } else if (data?.asset_class === 'xstock') {
      oiWrap.hidden = true;
      frWrap.hidden = true;
      if (cbPremWrap) cbPremWrap.hidden = true;
      basisWrap.hidden = false;
      const bEl = $('hdr-basis');
      bEl.textContent = st.basis_pct != null ? fmtPct(st.basis_pct) : 'n/a';
      bEl.className = 'atlas-num ' + (st.basis_pct != null ? (st.basis_pct < 0 ? 'pos' : 'neg') : '');
    } else {
      oiWrap.hidden = true;
      frWrap.hidden = true;
      if (cbPremWrap) cbPremWrap.hidden = true;
      basisWrap.hidden = true;
    }
  }

  // --- Chart Engine (TradingView Lightweight Charts v5 Multi-Pane + Canvas Fallback) ---
  function destroyChart() {
    if (state.chart) {
      try { state.chart.remove(); } catch (_) {}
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

  function drawReferenceLines() {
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
    const dnColor = mono ? '#1c1c21' : '#ef4444';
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
        vertLine: { color: 'rgba(244, 244, 245, 0.35)', style: 2, labelBackgroundColor: '#1f1f26' },
        horzLine: { color: 'rgba(244, 244, 245, 0.35)', style: 2, labelBackgroundColor: '#1f1f26' },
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
      const ma200S = chart.addSeries(LWC.LineSeries, { color: '#3b82f6', lineWidth: 1.5, priceLineVisible: false }, 0);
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
          `Spot Volume CVD (Candles) <span class="lg-blue">&amp; Perp CVD</span>`,
          `Spot ${fmtCompact(spotLast)} · Perp ${fmtCompact(perpLast)}`
        );
        legendUpdaters.push(param => {
          if (!lg) return;
          const sd = spotS ? param.seriesData.get(spotS) : null;
          const pd = perpS ? param.seriesData.get(perpS) : null;
          if (sd || pd) {
            lg.textContent = `${sd ? 'Spot ' + fmtCompact(sd.close) : ''}${sd && pd ? ' · ' : ''}${pd ? 'Perp ' + fmtCompact(pd.value) : ''}`;
          }
        });
      }

      if (state.indicators.oi && data.open_interest?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(1.0);
        const oiS = chart.addSeries(LWC.CandlestickSeries, {
          upColor: '#3b82f6',
          downColor: '#1e3a8a',
          borderUpColor: '#60a5fa',
          borderDownColor: '#3b82f6',
          wickUpColor: '#93c5fd',
          wickDownColor: '#3b82f6',
          priceFormat: { type: 'volume' },
        }, pIdx);
        oiS.setData(data.open_interest);
        const lastOi = data.open_interest[data.open_interest.length - 1]?.close;
        const lg = attachPaneLegend(chart, pIdx, `Open Interest (Candles)`, fmtCompact(lastOi));
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData.get(oiS);
          if (d) lg.textContent = `O ${fmtCompact(d.open)}  C ${fmtCompact(d.close)}`;
        });
      }

      if (state.indicators.funding && data.funding_rate?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.85);
        const frS = chart.addSeries(LWC.AreaSeries, {
          lineColor: '#3b82f6',
          topColor: 'rgba(59, 130, 246, 0.30)',
          bottomColor: 'rgba(59, 130, 246, 0.02)',
          lineWidth: 1.5,
          priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
        }, pIdx);
        frS.setData(data.funding_rate);
        const lastFr = data.funding_rate[data.funding_rate.length - 1]?.value;
        const lg = attachPaneLegend(chart, pIdx, `OI-Weighted 8h Funding (%)`, lastFr != null ? `${lastFr.toFixed(4)}%` : '—');
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData.get(frS);
          if (d && typeof d.value === 'number') lg.textContent = `${d.value > 0 ? '+' : ''}${d.value.toFixed(4)}%`;
        });
      }

      if (state.indicators.premium && data.premium?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.85);
        const premS = chart.addSeries(LWC.HistogramSeries, {
          priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
        }, pIdx);
        premS.setData(data.premium.map(pt => ({
          time: pt.time,
          value: pt.value,
          color: pt.value >= 0 ? 'rgba(244, 244, 245, 0.72)' : 'rgba(113, 113, 122, 0.72)',
        })));
        const lastPr = data.premium[data.premium.length - 1]?.value;
        const lg = attachPaneLegend(chart, pIdx, `Aggregated Premium (%)`, lastPr != null ? `${lastPr.toFixed(4)}%` : '—');
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData.get(premS);
          if (d && typeof d.value === 'number') lg.textContent = `${d.value > 0 ? '+' : ''}${d.value.toFixed(4)}%`;
        });
      }

      if (state.indicators.cbPremium && data.coinbase_premium?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.85);
        const cbS = chart.addSeries(LWC.HistogramSeries, {
          priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
        }, pIdx);
        cbS.setData(data.coinbase_premium.map(pt => ({
          time: pt.time,
          value: pt.value,
          color: pt.value >= 0 ? 'rgba(34, 197, 94, 0.85)' : 'rgba(239, 68, 68, 0.85)',
        })));
        const lastCb = data.coinbase_premium[data.coinbase_premium.length - 1]?.value;
        const lg = attachPaneLegend(
          chart,
          pIdx,
          `Coinbase Premium Index (%)`,
          lastCb != null ? `${lastCb >= 0 ? '+' : ''}${lastCb.toFixed(4)}%` : '—'
        );
        legendUpdaters.push(param => {
          if (!lg) return;
          const d = param.seriesData.get(cbS);
          if (d && typeof d.value === 'number') {
            lg.textContent = `${d.value >= 0 ? '+' : ''}${d.value.toFixed(4)}%`;
          }
        });
      }
    } else if (data.asset_class === 'xstock') {
      if (data.volume?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.95);
        const volS = chart.addSeries(LWC.HistogramSeries, {
          priceFormat: { type: 'volume' },
        }, pIdx);
        volS.setData(data.volume.map(v => ({
          time: v.time,
          value: v.value,
          color: v.color || 'rgba(59, 130, 246, 0.55)',
        })));
        attachPaneLegend(chart, pIdx, `On-Chain Volume (USD)`, fmtCompact(data.volume[data.volume.length - 1]?.value));
      }
      if (state.indicators.premium && data.basis_series?.length) {
        const pIdx = nextPane++;
        stretchFactors.push(0.95);
        const basisS = chart.addSeries(LWC.AreaSeries, {
          lineColor: '#f59e0b',
          topColor: 'rgba(245, 158, 11, 0.28)',
          bottomColor: 'rgba(245, 158, 11, 0.02)',
          lineWidth: 1.6,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        }, pIdx);
        basisS.setData(data.basis_series);
        attachPaneLegend(
          chart,
          pIdx,
          `<span class="lg-amber">xStock On-Chain Basis (%) vs ${esc(data.underlying_symbol || 'TradFi')}</span>`,
          fmtPct(data.stats?.basis_pct)
        );
      }
    } else if (data.volume?.length) {
      const pIdx = nextPane++;
      stretchFactors.push(0.95);
      const volS = chart.addSeries(LWC.HistogramSeries, { priceFormat: { type: 'volume' } }, pIdx);
      volS.setData(data.volume);
      attachPaneLegend(chart, pIdx, `Volume`, fmtCompact(data.volume[data.volume.length - 1]?.value));
    }

    try {
      const panes = chart.panes();
      panes.forEach((p, idx) => {
        if (stretchFactors[idx] && typeof p.setStretchFactor === 'function') {
          p.setStretchFactor(stretchFactors[idx]);
        }
      });
    } catch (_) {}

    chart.subscribeCrosshairMove(param => {
      if (!param || !param.time) return;
      const d = param.seriesData.get(mainSeries);
      if (d && mainLg) {
        mainLg.textContent = `O ${fmtPx(d.open)}  H ${fmtPx(d.high)}  L ${fmtPx(d.low)}  C ${fmtPx(d.close)}`;
      }
      legendUpdaters.forEach(fn => fn(param));
    });

    chart.subscribeClick(param => {
      if (!param?.point || !state.mainSeries) return;
      const price = state.mainSeries.coordinateToPrice(param.point.y);
      if (price == null || !Number.isFinite(price)) return;

      if (state.activeTool === 'hline') {
        const pl = state.mainSeries.createPriceLine({
          price,
          color: '#3b82f6',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: `Level ${fmtPx(price)}`,
        });
        state.userLines.push(pl);
        setActiveTool('crosshair');
      } else if (state.activeTool === 'measure') {
        if (state.measureAnchor == null) {
          state.measureAnchor = price;
          const mEl = $('measure-readout');
          mEl.hidden = false;
          mEl.textContent = `Anchor $${fmtPx(price)} — click 2nd point`;
        } else {
          const pct = ((price - state.measureAnchor) / state.measureAnchor) * 100;
          const mEl = $('measure-readout');
          mEl.hidden = false;
          mEl.textContent = `Δ ${fmtPct(pct)} ($${fmtPx(state.measureAnchor)} → $${fmtPx(price)})`;
          state.measureAnchor = null;
          setActiveTool('crosshair');
        }
      }
    });

    drawReferenceLines();
    if (state.compareSymbol) {
      loadCompareOverlay(state.compareSymbol);
    }
    applyRangeFilter();
  }

  async function loadCompareOverlay(compSym) {
    if (!state.chart || !state.chartData?.candles?.length || !compSym) return;
    if (state.compareSeries) {
      try { state.chart.removeSeries(state.compareSeries); } catch (_) {}
      state.compareSeries = null;
    }
    try {
      const compData = await api(`/api/crypto/chart/${encodeURIComponent(compSym)}?interval=${encodeURIComponent(state.interval)}&limit=180`);
      if (!compData?.candles?.length) return;
      const LWC = window.LightweightCharts;
      const baseMain = state.chartData.candles[0].close || 1;
      const baseComp = compData.candles[0].close || 1;
      const scale = baseMain / baseComp;
      const line = state.chart.addSeries(LWC.LineSeries, {
        color: '#f59e0b',
        lineWidth: 1.5,
        priceLineVisible: false,
      }, 0);
      line.setData(compData.candles.map(c => ({ time: c.time, value: c.close * scale })));
      state.compareSeries = line;
      state.compareSymbol = compSym;
      $('compare-btn').textContent = `vs ${compSym} ×`;
    } catch (_) {}
  }

  function setActiveTool(tool) {
    state.activeTool = tool;
    document.querySelectorAll('.rail-tool').forEach(b => {
      b.classList.toggle('is-active', b.dataset.tool === tool);
    });
  }

  async function loadChart(sym = state.symbol, iv = state.interval) {
    state.symbol = sym;
    state.interval = iv;
    $('chart-loading').hidden = false;

    try {
      const url = `/api/crypto/chart/${encodeURIComponent(sym)}?interval=${encodeURIComponent(iv)}&limit=180`;
      const data = await api(url);
      state.chartData = data;
      renderHeaderTelemetry(data);
      $('chart-status-pill').textContent = `LIVE · ${data.exchange || 'Market Data'}`;
      renderChart(data);

      const u = new URL(location.href);
      u.searchParams.set('symbol', sym);
      history.replaceState(null, '', u);

      loadSignals(sym);
      loadSymbolVenues(sym);
    } catch (err) {
      $('chart-status-pill').textContent = `Feed error: ${err.message}`;
      window.AtlasShell?.toast?.(`Failed to load ${sym}: ${err.message}`, 'neg');
    } finally {
      $('chart-loading').hidden = true;
    }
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
              <span class="muted-xs atlas-num">${esc(s.metric_label)}: <strong>${esc(s.metric_value)}</strong></span>
            </div>
            <div class="sig-title">${esc(s.title)}</div>
            <div class="sig-desc">${esc(s.rationale)}</div>
            <div class="sig-foot">
              <span class="muted-xs">${esc(s.asset_class)}</span>
              <button type="button" class="atlas-btn atlas-btn-sm" data-chart-signal="${esc(s.symbol || s.trade_symbol)}">Chart ${esc(s.symbol || s.trade_symbol)} →</button>
            </div>
          </div>`).join('')
        : '<div class="muted-xs">No active outlier setups right now.</div>';
    } catch (_) {}
  }

  async function loadSymbolVenues(sym = state.symbol) {
    const seq = ++state.venuesReqId;
    const sumEl = $('venues-summary');
    const matEl = $('venues-matrix');
    const countEl = $('venues-count');
    if (!sumEl || !matEl) return;

    try {
      const res = await api(`/api/exchanges/venues/${encodeURIComponent(sym)}`);
      if (seq !== state.venuesReqId) return;
      state.venuesData = res;

      const venues = res.venues || [];
      const s = res.summary || {};
      if (countEl) countEl.textContent = String(venues.length);

      if (!venues.length) {
        sumEl.innerHTML = '';
        matEl.innerHTML = '<div class="muted-xs" style="padding:12px;text-align:center;">Multi-exchange venue matrix is available for supported crypto markets.</div>';
        return;
      }

      const oiW = s.oi_weighted_funding_8h_pct;
      const oiWStr = oiW != null ? `${oiW > 0 ? '+' : ''}${oiW.toFixed(4)}%` : '—';
      const oiWApr = oiW != null ? `${(oiW * 3 * 365).toFixed(1)}% APR` : '8h OI-weighted';
      const arbApr = s.funding_arb_apr_pct;
      const arbStr = arbApr != null ? `${arbApr.toFixed(1)}% APR` : '—';
      const arbSub = s.best_long_venue && s.best_short_venue
        ? `Long ${s.best_long_venue} · Short ${s.best_short_venue}`
        : 'Cross-venue spread';
      const cbPrem = s.coinbase_premium_pct;
      const cbStr = cbPrem != null ? `${cbPrem > 0 ? '+' : ''}${cbPrem.toFixed(3)}%` : '—';
      const cbCls = cbPrem != null ? (cbPrem >= 0 ? 'pos' : 'neg') : '';
      const lsRatio = s.binance_long_short_ratio;
      const lsStr = lsRatio != null ? lsRatio.toFixed(2) : '—';
      const lsSub = (s.binance_long_pct != null && s.binance_short_pct != null)
        ? `${s.binance_long_pct.toFixed(1)}% L / ${s.binance_short_pct.toFixed(1)}% S`
        : 'Binance accounts';

      sumEl.innerHTML = `
        <div class="venue-kpi-card">
          <span class="venue-kpi-label">Aggregated OI</span>
          <strong class="venue-kpi-val atlas-num">${s.total_oi_usd != null ? '$' + fmtCompact(s.total_oi_usd) : '—'}</strong>
          <span class="venue-kpi-sub">${venues.length} active venues</span>
        </div>
        <div class="venue-kpi-card">
          <span class="venue-kpi-label">OI-Weighted Funding</span>
          <strong class="venue-kpi-val atlas-num ${oiW != null ? (oiW > 0.02 ? 'neg' : oiW < 0 ? 'pos' : '') : ''}">${esc(oiWStr)}</strong>
          <span class="venue-kpi-sub">${esc(oiWApr)}</span>
        </div>
        <div class="venue-kpi-card">
          <span class="venue-kpi-label">Coinbase Premium</span>
          <strong class="venue-kpi-val atlas-num ${cbCls}">${esc(cbStr)}</strong>
          <span class="venue-kpi-sub">Max spread ${s.max_spread_bps != null ? s.max_spread_bps.toFixed(1) + ' bps' : '—'}</span>
        </div>
        <div class="venue-kpi-card">
          <span class="venue-kpi-label">Binance L/S Ratio</span>
          <strong class="venue-kpi-val atlas-num">${esc(lsStr)}</strong>
          <span class="venue-kpi-sub">${esc(lsSub)}</span>
        </div>
        <div class="venue-kpi-card is-wide">
          <span class="venue-kpi-label">Funding Arbitrage Opportunity</span>
          <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;">
            <strong class="venue-kpi-val atlas-num ${arbApr != null && arbApr >= 15 ? 'pos' : ''}">${esc(arbStr)}</strong>
            <span class="venue-kpi-sub">${esc(arbSub)}</span>
          </div>
        </div>
      `;

      matEl.innerHTML = `
        <table class="venue-matrix-table">
          <thead>
            <tr>
              <th>Venue</th>
              <th>Price</th>
              <th>Sprd</th>
              <th>24h Vol</th>
              <th>OI</th>
              <th>8h FR</th>
            </tr>
          </thead>
          <tbody>
            ${venues.map(v => {
              const isPerp = String(v.type || '').toLowerCase() === 'perp';
              const sp = v.spread_bps;
              const spStr = sp != null ? `${sp > 0 ? '+' : ''}${sp.toFixed(1)}` : '—';
              const spCls = sp != null ? (Math.abs(sp) > 10 ? 'warn' : '') : '';
              const fr = v.funding_8h_pct;
              const frStr = fr != null ? `${fr > 0 ? '+' : ''}${fr.toFixed(3)}%` : '—';
              const frCls = fr != null ? (fr > 0.02 ? 'neg' : fr < 0 ? 'pos' : '') : 'muted';
              return `<tr>
                <td>
                  <span class="venue-cell-name">
                    <span>${esc(v.venue)}</span>
                    <span class="venue-type-tag ${isPerp ? 'is-perp' : 'is-spot'}">${esc(isPerp ? 'P' : 'S')}</span>
                  </span>
                </td>
                <td>$${fmtPx(v.price)}</td>
                <td class="${spCls}">${esc(spStr)}</td>
                <td>${v.volume_24h_usd != null ? '$' + fmtCompact(v.volume_24h_usd) : '—'}</td>
                <td>${v.oi_usd != null ? '$' + fmtCompact(v.oi_usd) : '—'}</td>
                <td class="${frCls}">${esc(frStr)}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      `;
    } catch (_) {
      if (seq !== state.venuesReqId) return;
      if (countEl) countEl.textContent = '0';
      sumEl.innerHTML = '';
      matEl.innerHTML = '<div class="muted-xs" style="padding:12px;text-align:center;">Unable to load multi-venue breakdown for this symbol.</div>';
    }
  }

  async function loadMarketsData() {
    try {
      const [regRes, exMktsRes, legacyPerpsRes, uniRes] = await Promise.all([
        api('/api/jupiter/registry').catch(() => ({ tokens: [] })),
        api('/api/exchanges/markets?limit=40').catch(() => null),
        api('/api/crypto/markets').catch(() => ({ markets: [] })),
        api('/api/markets').catch(() => ({ universe: [] })),
      ]);
      state.registry = regRes?.tokens || [];
      const exList = exMktsRes?.markets || [];
      state.perpMarkets = exList.length ? exList : (legacyPerpsRes?.markets || []);
      state.tradfiUniverse = uniRes?.universe || [];
      renderMarketsList();
    } catch (_) {}
  }

  function renderMarketsList() {
    const listEl = $('panel-markets-list');
    if (!listEl) return;
    const q = ($('market-filter-input')?.value || '').trim().toLowerCase();

    if (state.mktTab === 'perps') {
      const rows = state.perpMarkets.filter(m => !q || m.symbol.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q));
      listEl.innerHTML = rows.map(m => {
        const vol = m.total_volume_24h_usd ?? m.volume_24h_usd;
        const oi = m.total_oi_usd ?? m.oi_usd;
        const fr = m.oi_weighted_funding_8h_pct ?? m.funding_8h_pct;
        const frStr = fr != null ? `${fr > 0 ? '+' : ''}${fr.toFixed(4)}%` : '—';
        const vBadge = m.venues_count ? `<span class="mkt-venue-pill">${esc(m.venues_count)}v</span>` : '';
        return `<div class="mkt-row" data-pick-symbol="${esc(m.symbol)}">
          <div class="mkt-left">
            <div class="mkt-sym-row">
              <strong>${esc(m.symbol)}</strong>
              ${vBadge}
            </div>
            <span class="muted-xs atlas-num">Vol $${fmtCompact(vol)}${oi != null ? ` · OI $${fmtCompact(oi)}` : ''} · FR ${frStr}</span>
          </div>
          <div class="mkt-right">
            <span>$${fmtPx(m.price)}</span>
            <span class="${(m.change_24h_pct || 0) >= 0 ? 'pos' : 'neg'}">${fmtPct(m.change_24h_pct)}</span>
          </div>
        </div>`;
      }).join('');
    } else if (state.mktTab === 'xstocks') {
      const rows = state.registry.filter(t => t.category === 'xstock' && (!q || t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q)));
      listEl.innerHTML = rows.map(t => `<div class="mkt-row" data-pick-symbol="${esc(t.symbol)}">
          <div class="mkt-left">
            <strong>${esc(t.symbol)}</strong>
            <span class="muted-xs atlas-num">${esc(t.underlying || '')} Basis ${t.basis_pct != null ? fmtPct(t.basis_pct) : '—'}</span>
          </div>
          <div class="mkt-right">
            <span>$${fmtPx(t.usd_price)}</span>
            <span class="${(t.change_24h || 0) >= 0 ? 'pos' : 'neg'}">${fmtPct(t.change_24h)}</span>
          </div>
        </div>`).join('');
    } else {
      const rows = state.tradfiUniverse.filter(u => !q || u.symbol.toLowerCase().includes(q) || u.name.toLowerCase().includes(q));
      listEl.innerHTML = rows.map(u => `<div class="mkt-row" data-pick-symbol="${esc(u.symbol)}">
          <div class="mkt-left">
            <strong>${esc(u.symbol)}</strong>
            <span class="muted-xs">${esc(u.name)} · ${esc(u.region)}</span>
          </div>
          <div class="mkt-right">
            <span>${fmtPx(u.price)}</span>
            <span class="${(u.change_pct || 0) >= 0 ? 'pos' : 'neg'}">${fmtPct(u.change_pct)}</span>
          </div>
        </div>`).join('');
    }
  }

  async function toggleHeatmap() {
    state.heatmapOpen = !state.heatmapOpen;
    const panel = $('heatmap-overlay');
    const slider = $('heatmap-opacity');
    panel.hidden = !state.heatmapOpen;
    if (slider) slider.hidden = !state.heatmapOpen;
    $('heatmap-btn').classList.toggle('is-panel-open', state.heatmapOpen);
    if (!state.heatmapOpen) return;

    const grid = $('heatmap-grid');
    grid.innerHTML = '<div class="muted-xs">Loading live Crypto Perps &amp; xStocks heatmap…</div>';
    try {
      const data = await api('/api/crypto/heatmap');
      const tiles = [];
      (data.perps || []).forEach(p => {
        const chg = Number(p.change_24h_pct || 0);
        const alpha = Math.min(0.45, Math.max(0.08, Math.abs(chg) / 14));
        const bg = chg >= 0 ? `rgba(34, 197, 94, ${alpha})` : `rgba(239, 68, 68, ${alpha})`;
        tiles.push(`<div class="hm-tile" style="background:${bg}" data-hm-sym="${esc(p.symbol)}">
          <div class="hm-sym">${esc(p.symbol)}</div>
          <div class="hm-pct ${chg >= 0 ? 'pos' : 'neg'}">${fmtPct(chg)}</div>
          <div class="hm-meta">$${fmtPx(p.price)} · FR ${p.funding_8h_pct != null ? p.funding_8h_pct.toFixed(3) + '%' : '—'}</div>
        </div>`);
      });
      (data.xstocks || []).forEach(x => {
        const chg = Number(x.change_24h || 0);
        const alpha = Math.min(0.42, Math.max(0.08, Math.abs(chg) / 10));
        const bg = chg >= 0 ? `rgba(59, 130, 246, ${alpha})` : `rgba(245, 158, 11, ${alpha})`;
        tiles.push(`<div class="hm-tile" style="background:${bg}" data-hm-sym="${esc(x.symbol)}">
          <div class="hm-sym">${esc(x.symbol)}</div>
          <div class="hm-pct ${chg >= 0 ? 'pos' : 'neg'}">${fmtPct(chg)}</div>
          <div class="hm-meta">$${fmtPx(x.usd_price)} · Basis ${fmtPct(x.basis_pct)}</div>
        </div>`);
      });
      grid.innerHTML = tiles.join('');
    } catch (err) {
      grid.innerHTML = `<div class="muted-xs">Heatmap error: ${esc(err.message)}</div>`;
    }
  }

  // --- Symbol Search Modal ---
  function renderSymbolModal(query = '') {
    const q = query.trim().toLowerCase();
    const listEl = $('symbol-modal-list');
    const rows = [];

    if (state.searchCat === 'all' || state.searchCat === 'perps') {
      state.perpMarkets.forEach(m => {
        const label = m.name || (m.base ? `${m.base} Perpetual` : m.symbol);
        if (!q || m.symbol.toLowerCase().includes(q) || label.toLowerCase().includes(q)) {
          rows.push({
            sym: m.symbol,
            label,
            badge: 'PERP',
            badgeCls: 'atlas-badge-info',
            px: m.price != null ? '$' + fmtPx(m.price) : '—',
            chg: m.change_24h_pct,
          });
        }
      });
    }
    if (state.searchCat === 'all' || state.searchCat === 'xstocks') {
      state.registry.filter(t => t.category === 'xstock').forEach(t => {
        if (!q || t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q)) {
          rows.push({
            sym: t.symbol,
            label: `${t.name} (${t.underlying})`,
            badge: 'xSTOCK',
            badgeCls: 'atlas-badge-warn',
            px: t.usd_price != null ? '$' + fmtPx(t.usd_price) : '—',
            chg: t.change_24h,
          });
        }
      });
    }
    if (state.searchCat === 'all' || state.searchCat === 'tradfi') {
      state.tradfiUniverse.forEach(u => {
        if (!q || u.symbol.toLowerCase().includes(q) || u.name.toLowerCase().includes(q)) {
          rows.push({
            sym: u.symbol,
            label: `${u.name} · ${u.region}`,
            badge: u.type || 'TRADFI',
            badgeCls: '',
            px: u.price != null ? fmtPx(u.price) : '—',
            chg: u.change_pct,
          });
        }
      });
    }

    listEl.innerHTML = rows.slice(0, 60).map(r => `<button type="button" class="sym-pick-row" data-modal-sym="${esc(r.sym)}">
      <div class="sym-pick-left">
        <span class="atlas-badge ${r.badgeCls}">${esc(r.badge)}</span>
        <strong class="atlas-num" style="font-size:12.5px;">${esc(r.sym)}</strong>
        <span class="sym-pick-name">${esc(r.label)}</span>
      </div>
      <div class="mkt-right">
        <span>${esc(r.px)}</span>
        ${r.chg != null ? `<span class="${r.chg >= 0 ? 'pos' : 'neg'}">${fmtPct(r.chg)}</span>` : ''}
      </div>
    </button>`).join('') || '<div class="muted-xs" style="padding:12px;">No matching market found.</div>';
  }

  function openModal(id) {
    const el = $(id);
    if (el) el.hidden = false;
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.hidden = true;
  }

  // --- Event Wiring ---
  function bindEvents() {
    document.querySelectorAll('[data-close-modal]').forEach(btn => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.atlas-modal-backdrop').forEach(bg => {
      bg.addEventListener('click', e => {
        if (e.target === bg) bg.hidden = true;
      });
    });

    $('symbol-btn')?.addEventListener('click', () => {
      state.compareSelecting = false;
      $('symbol-modal-title').textContent = 'Select Market';
      renderSymbolModal('');
      openModal('symbol-modal');
      setTimeout(() => $('symbol-search-input')?.focus(), 20);
    });

    $('compare-btn')?.addEventListener('click', () => {
      if (state.compareSymbol) {
        if (state.compareSeries && state.chart) {
          try { state.chart.removeSeries(state.compareSeries); } catch (_) {}
        }
        state.compareSeries = null;
        state.compareSymbol = null;
        $('compare-btn').innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>Compare</span>`;
        return;
      }
      state.compareSelecting = true;
      $('symbol-modal-title').textContent = 'Select Comparison Overlay';
      renderSymbolModal('');
      openModal('symbol-modal');
      setTimeout(() => $('symbol-search-input')?.focus(), 20);
    });

    $('symbol-search-input')?.addEventListener('input', e => renderSymbolModal(e.target.value));
    $('modal-cat-chips')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-search-cat]');
      if (!btn) return;
      state.searchCat = btn.dataset.searchCat;
      document.querySelectorAll('#modal-cat-chips .chip').forEach(c => c.classList.toggle('is-active', c === btn));
      renderSymbolModal($('symbol-search-input').value);
    });

    $('symbol-modal-list')?.addEventListener('click', e => {
      const row = e.target.closest('[data-modal-sym]');
      if (!row) return;
      const sym = row.dataset.modalSym;
      closeModal('symbol-modal');
      if (state.compareSelecting) {
        state.compareSelecting = false;
        loadCompareOverlay(sym);
      } else {
        loadChart(sym, state.interval);
      }
    });

    $('tf-group')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-iv]');
      if (!btn) return;
      document.querySelectorAll('.tf-btn').forEach(b => b.classList.toggle('is-active', b === btn));
      loadChart(state.symbol, btn.dataset.iv);
    });

    $('range-pills')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-range]');
      if (!btn) return;
      state.range = btn.dataset.range;
      document.querySelectorAll('.range-btn').forEach(b => b.classList.toggle('is-active', b === btn));
      applyRangeFilter();
    });

    $('indicators-btn')?.addEventListener('click', e => {
      e.stopPropagation();
      const pop = $('indicators-popover');
      pop.hidden = !pop.hidden;
    });
    document.addEventListener('click', e => {
      const pop = $('indicators-popover');
      if (pop && !pop.hidden && !e.target.closest('.popover-anchor')) pop.hidden = true;
    });
    $('indicators-popover')?.addEventListener('change', e => {
      const inp = e.target.closest('[data-ind]');
      if (!inp) return;
      state.indicators[inp.dataset.ind] = inp.checked;
      if (state.chartData) renderChart(state.chartData);
    });

    $('heatmap-btn')?.addEventListener('click', toggleHeatmap);
    $('heatmap-close-btn')?.addEventListener('click', toggleHeatmap);
    $('heatmap-opacity')?.addEventListener('input', e => {
      $('heatmap-overlay').style.opacity = String(Number(e.target.value) / 100);
    });
    $('heatmap-grid')?.addEventListener('click', e => {
      const tile = e.target.closest('[data-hm-sym]');
      if (!tile) return;
      toggleHeatmap();
      loadChart(tile.dataset.hmSym, state.interval);
    });

    $('refresh-chart-btn')?.addEventListener('click', () => loadChart(state.symbol, state.interval));
    $('panel-toggle-btn')?.addEventListener('click', () => {
      const panel = $('right-panel');
      const hidden = panel.classList.toggle('is-hidden');
      $('panel-toggle-btn').classList.toggle('is-panel-open', !hidden);
    });

    document.querySelectorAll('.rail-tool').forEach(btn => {
      btn.addEventListener('click', () => {
        const tool = btn.dataset.tool;
        if (tool === 'zoom-in' && state.chart) {
          const ts = state.chart.timeScale();
          const lr = ts.getVisibleLogicalRange();
          if (lr) {
            const span = (lr.to - lr.from) * 0.2;
            ts.setVisibleLogicalRange({ from: lr.from + span, to: lr.to - span * 0.4 });
          }
          return;
        }
        if (tool === 'zoom-out' && state.chart) {
          const ts = state.chart.timeScale();
          const lr = ts.getVisibleLogicalRange();
          if (lr) {
            const span = (lr.to - lr.from) * 0.25;
            ts.setVisibleLogicalRange({ from: lr.from - span, to: lr.to + span * 0.4 });
          }
          return;
        }
        if (tool === 'fit' && state.chart) {
          state.chart.timeScale().fitContent();
          return;
        }
        if (tool === 'clear-lines') {
          state.userLines.forEach(pl => {
            try { state.mainSeries?.removePriceLine(pl); } catch (_) {}
          });
          state.userLines = [];
          $('measure-readout').hidden = true;
          setActiveTool('crosshair');
          return;
        }
        state.measureAnchor = null;
        setActiveTool(tool);
      });
    });

    document.querySelectorAll('.panel-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.panelTab;
        document.querySelectorAll('.panel-tab').forEach(b => {
          const active = b === btn;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-selected', String(active));
        });
        document.querySelectorAll('.panel-pane').forEach(p => {
          const active = p.id === `panel-pane-${t}`;
          p.classList.toggle('is-active', active);
          p.hidden = !active;
        });
      });
    });

    $('refresh-signals-btn')?.addEventListener('click', () => loadSignals(state.symbol));
    $('refresh-venues-btn')?.addEventListener('click', () => loadSymbolVenues(state.symbol));
    $('signals-list')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-chart-signal]');
      if (!btn) return;
      loadChart(btn.dataset.chartSignal, state.interval);
    });

    $('mkt-cat-chips')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-mkt-cat]');
      if (!btn) return;
      state.mktTab = btn.dataset.mktCat;
      document.querySelectorAll('#mkt-cat-chips .chip').forEach(c => c.classList.toggle('is-active', c === btn));
      renderMarketsList();
    });
    $('market-filter-input')?.addEventListener('input', renderMarketsList);
    $('panel-markets-list')?.addEventListener('click', e => {
      const row = e.target.closest('[data-pick-symbol]');
      if (!row) return;
      loadChart(row.dataset.pickSymbol, state.interval);
    });

    $('alert-modal-btn')?.addEventListener('click', () => {
      const sel = $('chart-alert-sym');
      sel.innerHTML = state.tradfiUniverse.map(u => `<option value="${esc(u.symbol)}">${esc(u.symbol)} — ${esc(u.name)}</option>`).join('');
      openModal('alert-modal');
    });

    $('chart-alert-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await api('/api/alerts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: $('chart-alert-sym').value,
            direction: $('chart-alert-dir').value,
            target: Number($('chart-alert-target').value),
            currency: $('chart-alert-ccy').value,
          }),
        });
        $('chart-alert-msg').textContent = 'Alert saved.';
        window.AtlasShell?.toast?.('Price alert saved', 'pos');
        setTimeout(() => closeModal('alert-modal'), 650);
      } catch (err) {
        $('chart-alert-msg').textContent = err.message;
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === '/' && !e.target.closest('input, select, textarea')) {
        e.preventDefault();
        $('symbol-btn')?.click();
      } else if (e.key === 'Escape') {
        document.querySelectorAll('.atlas-modal-backdrop').forEach(m => { m.hidden = true; });
        $('indicators-popover').hidden = true;
      }
    });
  }

  async function init() {
    window.AtlasShell?.init?.({
      activePage: 'charts',
      onSearchSelect: item => {
        if (!item) return false;
        if (item.category === 'tradfi' && !item.tradeSymbol) return false;
        loadChart(item.symbol, state.interval);
        return true;
      },
    });
    bindEvents();
    await loadMarketsData();
    await loadChart(state.symbol, state.interval);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
