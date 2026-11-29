'use strict';

(function (global) {
  const drawRegistry = new WeakMap();
  const animRegistry = new WeakMap();
  let resizeObserver = null;

  const PALETTE = {
    pos: '#22c55e',
    neg: '#ef4444',
    info: '#3b82f6',
    warn: '#f59e0b',
    accent: '#f4f4f5',
    bg: '#09090b',
    grid: 'rgba(255, 255, 255, 0.06)',
    baseline: 'rgba(255, 255, 255, 0.14)',
    refLine: 'rgba(255, 255, 255, 0.24)',
    text: '#f4f4f5',
    textSecondary: '#a1a1aa',
    textMuted: '#71717a',
    monoFont: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    sansFont: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  };

  function prefersReducedMotion() {
    return typeof global.matchMedia === 'function'
      && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function cancelAnim(canvas) {
    const id = animRegistry.get(canvas);
    if (id != null) {
      cancelAnimationFrame(id);
      animRegistry.delete(canvas);
    }
  }

  function ensureObserver() {
    if (resizeObserver || typeof ResizeObserver === 'undefined') return;
    resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const fn = drawRegistry.get(entry.target);
        if (fn && entry.contentRect.width > 4 && entry.contentRect.height > 4) {
          requestAnimationFrame(() => fn(true));
        }
      }
    });
  }

  function setupCanvas(canvas, drawFn) {
    if (!canvas) return null;
    drawRegistry.set(canvas, drawFn);
    ensureObserver();
    if (resizeObserver) resizeObserver.observe(canvas);

    const rect = canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (!w || !h || w < 4 || h < 4) return null;

    const dpr = Math.min(global.devicePixelRatio || 1, 2.5);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function numVal(pt) {
    if (!pt || typeof pt !== 'object') return null;
    for (const k of ['p', 'close', 'value', 'y']) {
      if (typeof pt[k] === 'number' && Number.isFinite(pt[k])) return pt[k];
    }
    return null;
  }

  function labelVal(pt) {
    if (!pt || typeof pt !== 'object') return '';
    return String(pt.t ?? pt.date ?? pt.label ?? pt.x ?? '');
  }

  function fmtPrice(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    if (Math.abs(val) >= 1000) return val.toLocaleString('en-US', { maximumFractionDigits: 1 });
    if (Math.abs(val) >= 10) return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  }

  function fmtCompact(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    const sign = val < 0 ? '-' : '';
    const abs = Math.abs(val);
    if (abs >= 1e9) return sign + (abs / 1e9).toFixed(1) + 'B';
    if (abs >= 1e6) return sign + (abs / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return sign + (abs / 1e3).toFixed(1) + 'K';
    return val.toFixed(0);
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || PALETTE.pos).replace('#', '');
    if (clean.length !== 6) return `rgba(34, 197, 94, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function drawAreaChart(canvas, rawPoints, opts = {}) {
    if (!canvas) return;
    cancelAnim(canvas);
    const points = (rawPoints || []).filter(pt => numVal(pt) !== null);
    let activeIdx = null;
    const shouldAnimate = opts.animate !== false && !prefersReducedMotion() && points.length >= 2;
    let animStart = null;
    const drawDuration = 360;

    const renderFrame = (progress, pulsePhase, skipPulse) => {
      const box = setupCanvas(canvas, () => renderFrame(1, 0, true));
      if (!box) return;
      const { ctx, w, h } = box;

      if (points.length < 2) {
        ctx.fillStyle = PALETTE.textMuted;
        ctx.font = `500 12px ${PALETTE.sansFont}`;
        ctx.textAlign = 'center';
        ctx.fillText('Insufficient data points', w / 2, h / 2);
        return;
      }

      const color = opts.color || PALETTE.pos;
      const prevClose = typeof opts.prevClose === 'number' && Number.isFinite(opts.prevClose) ? opts.prevClose : null;
      const ma50 = Array.isArray(opts.ma50) ? opts.ma50 : points.map(p => (typeof p.ma50 === 'number' ? p.ma50 : null));
      const ma200 = Array.isArray(opts.ma200) ? opts.ma200 : points.map(p => (typeof p.ma200 === 'number' ? p.ma200 : null));

      const values = points.map(numVal);
      const extras = [];
      if (prevClose !== null) extras.push(prevClose);
      for (const v of ma50) if (typeof v === 'number' && Number.isFinite(v)) extras.push(v);
      for (const v of ma200) if (typeof v === 'number' && Number.isFinite(v)) extras.push(v);

      let min = Math.min(...values, ...extras);
      let max = Math.max(...values, ...extras);
      if (min === max) {
        const pad = Math.abs(min) * 0.02 || 1;
        min -= pad;
        max += pad;
      } else {
        const pad = (max - min) * 0.08;
        min -= pad;
        max += pad;
      }

      const padL = 8;
      const padR = 58;
      const padT = 14;
      const padB = 22;
      const plotW = Math.max(10, w - padL - padR);
      const plotH = Math.max(10, h - padT - padB);
      const xAt = i => padL + (i / (points.length - 1)) * plotW;
      const yAt = v => padT + (1 - (v - min) / (max - min)) * plotH;

      // Subtle horizontal gridlines + right axis labels
      ctx.lineWidth = 1;
      ctx.font = `500 10px ${PALETTE.monoFont}`;
      ctx.textAlign = 'left';
      for (let g = 0; g <= 2; g++) {
        const ratio = g / 2;
        const y = padT + ratio * plotH;
        const val = max - ratio * (max - min);
        ctx.strokeStyle = PALETTE.grid;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
        ctx.fillStyle = PALETTE.textMuted;
        ctx.fillText(fmtPrice(val), w - padR + 6, y + 3);
      }

      // Previous close dashed reference
      if (prevClose !== null && prevClose >= min && prevClose <= max) {
        const py = yAt(prevClose);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = PALETTE.refLine;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, py);
        ctx.lineTo(w - padR, py);
        ctx.stroke();
        ctx.restore();
      }

      // Left-to-right clip reveal during draw-in animation
      ctx.save();
      if (progress < 1) {
        ctx.beginPath();
        ctx.rect(0, 0, padL + plotW * progress + 2, h);
        ctx.clip();
      }

      // Restrained institutional area fill
      const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      grad.addColorStop(0, hexToRgba(color, 0.18));
      grad.addColorStop(1, hexToRgba(color, 0.01));
      ctx.beginPath();
      ctx.moveTo(xAt(0), padT + plotH);
      for (let i = 0; i < points.length; i++) {
        ctx.lineTo(xAt(i), yAt(values[i]));
      }
      ctx.lineTo(xAt(points.length - 1), padT + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Optional MA50 / MA200 overlays
      const drawOverlay = (arr, stroke) => {
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < points.length; i++) {
          const v = arr[i];
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            started = false;
            continue;
          }
          const x = xAt(i);
          const y = yAt(v);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        ctx.restore();
      };
      if (opts.showMa !== false) {
        if (ma200.some(v => typeof v === 'number')) drawOverlay(ma200, 'rgba(59, 130, 246, 0.85)');
        if (ma50.some(v => typeof v === 'number')) drawOverlay(ma50, 'rgba(245, 158, 11, 0.85)');
      }

      // Crisp price curve
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < points.length; i++) {
        const x = xAt(i);
        const y = yAt(values[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
      ctx.restore();

      // Bottom time/date anchors
      ctx.fillStyle = PALETTE.textMuted;
      ctx.font = `500 10px ${PALETTE.monoFont}`;
      ctx.textAlign = 'left';
      ctx.fillText(labelVal(points[0]), padL, h - 5);
      ctx.textAlign = 'right';
      ctx.fillText(labelVal(points[points.length - 1]), w - padR, h - 5);

      // End live indicator dot
      if (progress >= 1 && activeIdx === null) {
        const lastX = xAt(points.length - 1);
        const lastY = yAt(values[values.length - 1]);
        if (!skipPulse) {
          const haloR = 4.5 + 4 * (0.5 + 0.5 * Math.sin(pulsePhase));
          const haloAlpha = 0.35 - 0.24 * (0.5 + 0.5 * Math.sin(pulsePhase));
          ctx.beginPath();
          ctx.arc(lastX, lastY, haloR, 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(color, haloAlpha);
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(lastX, lastY, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }

      // Interactive scrub crosshair
      if (activeIdx !== null && points[activeIdx]) {
        const sx = xAt(activeIdx);
        const sy = yAt(values[activeIdx]);
        ctx.save();
        ctx.strokeStyle = 'rgba(244, 244, 245, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(sx, padT);
        ctx.lineTo(sx, padT + plotH);
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = PALETTE.accent;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    };

    const startLoop = () => {
      cancelAnim(canvas);
      const step = ts => {
        if (!canvas.isConnected || activeIdx !== null) {
          animRegistry.delete(canvas);
          return;
        }
        if (animStart === null) animStart = ts;
        const elapsed = ts - animStart;
        const progress = shouldAnimate ? Math.min(1, easeOutCubic(Math.min(1, elapsed / drawDuration))) : 1;
        const pulsePhase = (ts - animStart) * 0.0045;
        const keepRunning = elapsed < drawDuration + 2400;
        renderFrame(progress, pulsePhase, !keepRunning);
        if (keepRunning) {
          animRegistry.set(canvas, requestAnimationFrame(step));
        } else {
          animRegistry.delete(canvas);
        }
      };
      animRegistry.set(canvas, requestAnimationFrame(step));
    };

    const handleClientX = clientX => {
      if (points.length < 2) return;
      cancelAnim(canvas);
      const rect = canvas.getBoundingClientRect();
      const padL = 8;
      const padR = 58;
      const plotW = Math.max(10, rect.width - padL - padR);
      const rel = Math.max(0, Math.min(1, (clientX - rect.left - padL) / plotW));
      const idx = Math.round(rel * (points.length - 1));
      if (idx !== activeIdx) {
        activeIdx = idx;
        renderFrame(1, 0, true);
      }
      if (typeof opts.onScrub === 'function') {
        const pt = points[idx];
        opts.onScrub({ ...pt, price: numVal(pt), label: labelVal(pt), index: idx });
      }
    };

    const clearScrub = () => {
      if (activeIdx !== null) {
        activeIdx = null;
        renderFrame(1, 0, true);
      }
      if (typeof opts.onScrub === 'function') opts.onScrub(null);
    };

    canvas.onpointermove = e => {
      if (e.pointerType === 'touch' && e.buttons === 0) return;
      handleClientX(e.clientX);
    };
    canvas.onpointerdown = e => handleClientX(e.clientX);
    canvas.onpointerleave = clearScrub;
    canvas.ontouchmove = e => {
      if (e.touches && e.touches[0]) handleClientX(e.touches[0].clientX);
    };
    canvas.ontouchend = clearScrub;

    if (shouldAnimate) {
      startLoop();
    } else {
      renderFrame(1, 0, true);
    }
  }

  function drawYieldCurve(canvas, points, inverted, opts = {}) {
    if (!canvas) return;
    cancelAnim(canvas);
    const valid = (points || []).filter(p => typeof p.value === 'number' && Number.isFinite(p.value));
    const shouldAnimate = opts.animate !== false && !prefersReducedMotion() && valid.length >= 2;
    let animStart = null;
    const duration = 380;

    const renderFrame = progress => {
      const box = setupCanvas(canvas, () => renderFrame(1));
      if (!box) return;
      const { ctx, w, h } = box;
      if (valid.length < 2) {
        ctx.fillStyle = PALETTE.textMuted;
        ctx.font = `500 12px ${PALETTE.sansFont}`;
        ctx.textAlign = 'center';
        ctx.fillText('Yield curve unavailable', w / 2, h / 2);
        return;
      }

      const color = inverted ? PALETTE.neg : PALETTE.pos;
      const vals = valid.map(p => p.value);
      let min = Math.min(...vals);
      let max = Math.max(...vals);
      const padSpan = Math.max(0.2, (max - min) * 0.25);
      min -= padSpan;
      max += padSpan;

      const padL = 38;
      const padR = 38;
      const padT = 28;
      const padB = 28;
      const plotW = Math.max(10, w - padL - padR);
      const plotH = Math.max(10, h - padT - padB);
      const xAt = i => padL + (i / (valid.length - 1)) * plotW;
      const yAt = v => padT + (1 - (v - min) / (max - min)) * plotH;

      // Subtle horizontal gridlines
      ctx.strokeStyle = PALETTE.grid;
      ctx.lineWidth = 1;
      for (let g = 0; g <= 2; g++) {
        const y = padT + (g / 2) * plotH;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
      }

      // Clip progressive draw-in from 3M -> 2Y -> 10Y
      ctx.save();
      if (progress < 1) {
        ctx.beginPath();
        ctx.rect(0, 0, padL + plotW * progress + 4, h);
        ctx.clip();
      }

      const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      grad.addColorStop(0, hexToRgba(color, 0.18));
      grad.addColorStop(1, hexToRgba(color, 0.01));
      ctx.beginPath();
      ctx.moveTo(xAt(0), padT + plotH);
      valid.forEach((p, i) => ctx.lineTo(xAt(i), yAt(p.value)));
      ctx.lineTo(xAt(valid.length - 1), padT + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      valid.forEach((p, i) => {
        const x = xAt(i);
        const y = yAt(p.value);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
      ctx.restore();

      // Tenor nodes & labels
      valid.forEach((p, i) => {
        const nodeThreshold = i / Math.max(1, valid.length - 1);
        const nodePop = Math.max(0, Math.min(1, (progress - nodeThreshold * 0.72) / 0.28));
        if (nodePop <= 0.01) return;
        const x = xAt(i);
        const y = yAt(p.value);
        const radius = 4.6 * (0.4 + 0.6 * easeOutCubic(nodePop));

        ctx.save();
        ctx.globalAlpha = nodePop;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = PALETTE.bg;
        ctx.fill();
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = color;
        ctx.stroke();

        ctx.fillStyle = PALETTE.text;
        ctx.font = `600 11.5px ${PALETTE.monoFont}`;
        ctx.textAlign = 'center';
        ctx.fillText(p.value.toFixed(2) + '%', x, y - 10);

        ctx.fillStyle = PALETTE.textSecondary;
        ctx.font = `600 10.5px ${PALETTE.sansFont}`;
        ctx.fillText(String(p.label || p.tenor || ''), x, h - 7);
        ctx.restore();
      });
    };

    if (!shouldAnimate) {
      renderFrame(1);
      return;
    }

    const step = ts => {
      if (!canvas.isConnected) {
        animRegistry.delete(canvas);
        return;
      }
      if (animStart === null) animStart = ts;
      const t = Math.min(1, (ts - animStart) / duration);
      renderFrame(easeOutCubic(t));
      if (t < 1) {
        animRegistry.set(canvas, requestAnimationFrame(step));
      } else {
        animRegistry.delete(canvas);
      }
    };
    animRegistry.set(canvas, requestAnimationFrame(step));
  }

  function drawBarChart(canvas, labels, seriesA, seriesB, labelA, labelB) {
    if (!canvas) return;
    cancelAnim(canvas);
    const render = () => {
      const box = setupCanvas(canvas, render);
      if (!box) return;
      const { ctx, w, h } = box;
      const len = Math.min(labels?.length || 0, seriesA?.length || 0);
      if (!len) {
        ctx.fillStyle = PALETTE.textMuted;
        ctx.font = `500 12px ${PALETTE.sansFont}`;
        ctx.textAlign = 'center';
        ctx.fillText('No quarterly data', w / 2, h / 2);
        return;
      }

      const vals = [];
      for (let i = 0; i < len; i++) {
        if (typeof seriesA[i] === 'number' && Number.isFinite(seriesA[i])) vals.push(seriesA[i]);
        if (seriesB && typeof seriesB[i] === 'number' && Number.isFinite(seriesB[i])) vals.push(seriesB[i]);
      }
      if (!vals.length) return;

      const minVal = Math.min(0, ...vals);
      const maxVal = Math.max(0, ...vals) || 1;
      const span = maxVal - minVal || 1;

      const padL = 46;
      const padR = 10;
      const padT = 26;
      const padB = 24;
      const plotW = Math.max(10, w - padL - padR);
      const plotH = Math.max(10, h - padT - padB);
      const yAt = v => padT + (1 - (v - minVal) / span) * plotH;
      const zeroY = yAt(0);

      // Legend
      ctx.font = `600 10.5px ${PALETTE.sansFont}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = PALETTE.info;
      ctx.fillRect(padL, 7, 8, 8);
      ctx.fillStyle = PALETTE.textSecondary;
      ctx.fillText(labelA || 'Revenue', padL + 13, 15);
      if (seriesB && labelB) {
        const offset = padL + 84;
        ctx.fillStyle = PALETTE.pos;
        ctx.fillRect(offset, 7, 8, 8);
        ctx.fillStyle = PALETTE.textSecondary;
        ctx.fillText(labelB, offset + 13, 15);
      }

      // Baseline
      ctx.strokeStyle = PALETTE.baseline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, zeroY);
      ctx.lineTo(w - padR, zeroY);
      ctx.stroke();

      // Y-axis max label
      ctx.fillStyle = PALETTE.textMuted;
      ctx.font = `500 10px ${PALETTE.monoFont}`;
      ctx.textAlign = 'right';
      ctx.fillText(fmtCompact(maxVal), padL - 6, padT + 8);
      if (minVal < 0) ctx.fillText(fmtCompact(minVal), padL - 6, padT + plotH);

      const groupW = plotW / len;
      const hasB = Array.isArray(seriesB) && seriesB.length >= len;
      const barW = Math.max(4, Math.min(20, (groupW * (hasB ? 0.34 : 0.56))));

      for (let i = 0; i < len; i++) {
        const cx = padL + groupW * i + groupW / 2;
        const vA = seriesA[i];
        if (typeof vA === 'number' && Number.isFinite(vA)) {
          const yA = yAt(vA);
          const xA = hasB ? cx - barW - 2 : cx - barW / 2;
          ctx.fillStyle = PALETTE.info;
          ctx.fillRect(xA, Math.min(zeroY, yA), barW, Math.max(2, Math.abs(zeroY - yA)));
        }
        if (hasB) {
          const vB = seriesB[i];
          if (typeof vB === 'number' && Number.isFinite(vB)) {
            const yB = yAt(vB);
            const xB = cx + 2;
            ctx.fillStyle = vB >= 0 ? PALETTE.pos : PALETTE.neg;
            ctx.fillRect(xB, Math.min(zeroY, yB), barW, Math.max(2, Math.abs(zeroY - yB)));
          }
        }
        if (len <= 10 || i % 2 === 0 || i === len - 1) {
          ctx.fillStyle = PALETTE.textMuted;
          ctx.font = `500 9.5px ${PALETTE.monoFont}`;
          ctx.textAlign = 'center';
          ctx.fillText(String(labels[i]).slice(0, 7), cx, h - 6);
        }
      }
    };
    render();
  }

  function drawDonutChart(canvas, slices, opts = {}) {
    if (!canvas) return;
    cancelAnim(canvas);
    const valid = (slices || []).filter(s => typeof s.value === 'number' && s.value > 0);
    const palette = [
      PALETTE.pos,
      PALETTE.info,
      PALETTE.warn,
      PALETTE.accent,
      PALETTE.neg,
      '#60a5fa',
      '#a1a1aa',
    ];
    const shouldAnimate = opts.animate !== false && !prefersReducedMotion() && valid.length > 0;
    let animStart = null;
    const duration = 420;

    const renderFrame = sweepRatio => {
      const box = setupCanvas(canvas, () => renderFrame(1));
      if (!box) return;
      const { ctx, w, h } = box;
      const total = valid.reduce((acc, s) => acc + s.value, 0);
      if (!valid.length || total <= 0) {
        ctx.fillStyle = PALETTE.textMuted;
        ctx.font = `500 12px ${PALETTE.sansFont}`;
        ctx.textAlign = 'center';
        ctx.fillText('No allocation yet', w / 2, h / 2);
        return;
      }

      const cx = w / 2;
      const cy = h / 2;
      const outerR = Math.max(24, Math.min(w, h) * 0.44);
      const innerR = outerR * 0.64;
      const startBase = -Math.PI / 2;
      const maxEnd = startBase + Math.PI * 2 * sweepRatio;
      let start = startBase;

      valid.forEach((s, idx) => {
        if (start >= maxEnd) return;
        const fullEnd = start + (s.value / total) * Math.PI * 2;
        const end = Math.min(fullEnd, maxEnd);
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, start, end);
        ctx.arc(cx, cy, innerR, end, start, true);
        ctx.closePath();
        ctx.fillStyle = s.color || palette[idx % palette.length];
        ctx.fill();
        start = fullEnd;
      });

      ctx.save();
      ctx.globalAlpha = Math.min(1, sweepRatio * 1.4);
      ctx.fillStyle = PALETTE.text;
      ctx.font = `700 13px ${PALETTE.monoFont}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${valid.length} POS`, cx, cy + 2);
      ctx.fillStyle = PALETTE.textMuted;
      ctx.font = `500 10px ${PALETTE.sansFont}`;
      ctx.fillText('EUR Portfolio', cx, cy + 16);
      ctx.restore();
    };

    if (!shouldAnimate) {
      renderFrame(1);
      return;
    }

    const step = ts => {
      if (!canvas.isConnected) {
        animRegistry.delete(canvas);
        return;
      }
      if (animStart === null) animStart = ts;
      const t = Math.min(1, (ts - animStart) / duration);
      renderFrame(easeOutCubic(t));
      if (t < 1) {
        animRegistry.set(canvas, requestAnimationFrame(step));
      } else {
        animRegistry.delete(canvas);
      }
    };
    animRegistry.set(canvas, requestAnimationFrame(step));
  }

  global.AtlasCharts = {
    drawAreaChart,
    drawYieldCurve,
    drawBarChart,
    drawDonutChart,
    cancelAnim,
  };
})(window);
