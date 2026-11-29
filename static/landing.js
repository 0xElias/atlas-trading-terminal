'use strict';

(() => {
  const canvas = document.getElementById('wave-canvas');
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const ribbons = [
    { color: 'rgba(248, 250, 252, 0.78)', amp: 24, freq: 0.017, speed: 0.018, phase: 0.2, width: 1.2 },
    { color: 'rgba(59, 130, 246, 0.90)', amp: 34, freq: 0.013, speed: -0.014, phase: 1.4, width: 1.35 },
    { color: 'rgba(6, 182, 212, 0.85)', amp: 29, freq: 0.021, speed: 0.022, phase: 2.6, width: 1.25 },
    { color: 'rgba(245, 158, 11, 0.88)', amp: 26, freq: 0.015, speed: -0.019, phase: 3.9, width: 1.25 },
    { color: 'rgba(168, 85, 247, 0.82)', amp: 22, freq: 0.024, speed: 0.016, phase: 5.0, width: 1.15 },
    { color: 'rgba(234, 179, 8, 0.72)', amp: 18, freq: 0.019, speed: -0.012, phase: 0.9, width: 1.1 },
    { color: 'rgba(148, 163, 184, 0.45)', amp: 14, freq: 0.028, speed: 0.025, phase: 4.3, width: 1.0 },
  ];

  let t = 0;

  function drawWaves() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || window.innerWidth;
    const h = rect.height || 165;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const midY = h / 2;
    const spread = Math.min(w * 0.19, 260);

    // Base razor hairline across full width
    const lineGrad = ctx.createLinearGradient(0, midY, w, midY);
    lineGrad.addColorStop(0, 'rgba(255, 255, 255, 0.02)');
    lineGrad.addColorStop(0.25, 'rgba(255, 255, 255, 0.22)');
    lineGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.45)');
    lineGrad.addColorStop(0.75, 'rgba(255, 255, 255, 0.22)');
    lineGrad.addColorStop(1, 'rgba(255, 255, 255, 0.02)');

    ctx.strokeStyle = lineGrad;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const step = 3;
    for (const r of ribbons) {
      ctx.beginPath();
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.width;
      for (let x = 0; x <= w; x += step) {
        const dx = x - w / 2;
        const env = Math.exp(-(dx * dx) / (2 * spread * spread));
        const yOff =
          Math.sin(dx * r.freq + r.phase + t * r.speed) * r.amp * env
          + Math.cos(dx * (r.freq * 0.55) - t * r.speed * 0.7) * (r.amp * 0.35) * env;
        const y = midY + yOff;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    if (!reducedMotion) {
      t += 1;
      requestAnimationFrame(drawWaves);
    }
  }

  function formatCompactUsd(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    if (val >= 1e12) return '$' + (val / 1e12).toFixed(2) + 'T';
    if (val >= 1e9) return '$' + (val / 1e9).toFixed(1) + 'B';
    if (val >= 1e6) return '$' + (val / 1e6).toFixed(1) + 'M';
    return '$' + val.toLocaleString('en-US', { maximumFractionDigits: 0 });
  }

  async function loadTelemetry() {
    try {
      const resp = await fetch('/api/landing/stats');
      if (!resp.ok) return;
      const data = await resp.json();

      const prodEl = document.getElementById('kpi-products');
      const mktsEl = document.getElementById('kpi-markets');
      const mcapEl = document.getElementById('kpi-mcap');
      const fngEl = document.getElementById('kpi-fng');
      const fngLbl = document.getElementById('kpi-fng-label');
      const dotEl = document.getElementById('kpi-dot');
      const venuesEl = document.getElementById('landing-venues-label');

      if (venuesEl && typeof data.active_venues === 'number' && data.active_venues > 0) {
        venuesEl.textContent = `Multi-Exchange · ${data.active_venues} Venues Live`;
      }

      if (prodEl && data.unique_products != null) {
        prodEl.textContent = Number(data.unique_products).toLocaleString('en-US');
      }
      if (mktsEl && data.tradeable_markets != null) {
        mktsEl.textContent = Number(data.tradeable_markets).toLocaleString('en-US');
      }
      if (mcapEl && data.crypto_market_cap_usd != null) {
        mcapEl.textContent = formatCompactUsd(data.crypto_market_cap_usd);
      }
      if (fngEl && data.fear_greed_value != null) {
        fngEl.textContent = `${data.fear_greed_value} / 100`;
        if (fngLbl) {
          fngLbl.textContent = `Fear & Greed · ${data.fear_greed_label || 'Live'}`;
        }
        if (dotEl) {
          dotEl.classList.remove('is-fear', 'is-extreme');
          if (data.fear_greed_value <= 24) dotEl.classList.add('is-extreme');
          else if (data.fear_greed_value <= 49) dotEl.classList.add('is-fear');
        }
      } else if (fngEl) {
        fngEl.textContent = data.market_open ? 'OPEN' : '24/7';
        if (fngLbl) fngLbl.textContent = 'Crypto & Solana On-Chain';
      }
    } catch (_) {}
  }

  window.addEventListener('resize', () => {
    if (reducedMotion) drawWaves();
  });

  drawWaves();
  loadTelemetry();
})();
