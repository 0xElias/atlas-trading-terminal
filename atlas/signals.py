"""Deterministic quantitative market signals built strictly from live and SQLite data."""

from .helpers import price_series
from .jupiter import resolve_trade_token
from .sources import number
from .store import now


def generate_signals(
    db,
    crypto_service,
    jupiter_client,
    active_perp_chart: dict | None = None,
    exchange_agg=None,
) -> dict:
    """Evaluate deterministic microstructure, funding, xStock basis, and macro/technical signals."""
    signals: list[dict] = []

    # 1. Perp CVD & Microstructure Signals (if chart provided or fetch SOLUSDT / BTCUSDT cached)
    chart_candidates = []
    if active_perp_chart and active_perp_chart.get('asset_class') == 'crypto_perp':
        chart_candidates.append(active_perp_chart)
    else:
        for sym in ('SOLUSDT', 'BTCUSDT'):
            try:
                chart_candidates.append(crypto_service.get_perp_chart(sym, '15m', 80))
            except Exception:
                pass

    for chart in chart_candidates:
        sym = chart['symbol']
        candles = chart.get('candles') or []
        spot_cvd = chart.get('spot_cvd') or []
        perp_cvd = chart.get('perp_cvd') or []
        oi = chart.get('open_interest') or []
        tok = resolve_trade_token(sym)

        if len(candles) >= 20 and len(spot_cvd) >= 20 and len(perp_cvd) >= 20:
            px_chg = (candles[-1]['close'] / candles[-20]['close'] - 1.0) * 100.0 if candles[-20]['close'] else 0.0
            spot_delta = spot_cvd[-1]['close'] - spot_cvd[-20]['open']
            perp_delta = perp_cvd[-1]['value'] - perp_cvd[-20]['value']

            if px_chg <= -0.35 and spot_delta > 0 and perp_delta < 0:
                signals.append({
                    'id': f'cvd-abs-{sym}',
                    'symbol': sym,
                    'trade_symbol': tok['symbol'],
                    'asset_class': 'Crypto Perp',
                    'direction': 'LONG',
                    'category': 'CVD Absorption',
                    'title': f'{sym}: Spot Absorption vs Perp Selling',
                    'rationale': (
                        f'20-bar price {px_chg:+.2f}%, Spot CVD +{spot_delta:,.0f} while Perp CVD sheds {perp_delta:,.0f}.'
                    ),
                    'metric_label': 'Spot CVD Δ',
                    'metric_value': f'+{spot_delta:,.0f}',
                    'severity': 'high',
                    'timestamp': now(),
                })
            elif px_chg >= 0.45 and spot_delta < 0 and perp_delta > 0:
                signals.append({
                    'id': f'cvd-ext-{sym}',
                    'symbol': sym,
                    'trade_symbol': tok['symbol'],
                    'asset_class': 'Crypto Perp',
                    'direction': 'SHORT',
                    'category': 'Perp Divergence',
                    'title': f'{sym}: Perp-Driven Rally Without Spot Flow',
                    'rationale': (
                        f'20-bar price {px_chg:+.2f}%, Perp CVD +{perp_delta:,.0f} on negative Spot CVD ({spot_delta:,.0f}).'
                    ),
                    'metric_label': 'Spot CVD Δ',
                    'metric_value': f'{spot_delta:,.0f}',
                    'severity': 'medium',
                    'timestamp': now(),
                })

        if len(oi) >= 20 and oi[-20]['close'] > 0:
            oi_chg = (oi[-1]['close'] / oi[-20]['close'] - 1.0) * 100.0
            fr = (chart.get('stats') or {}).get('funding_8h_pct')
            if fr is not None and fr >= 0.025 and oi_chg >= 2.0:
                signals.append({
                    'id': f'crowd-long-{sym}',
                    'symbol': sym,
                    'trade_symbol': tok['symbol'],
                    'asset_class': 'Funding / OI',
                    'direction': 'SHORT',
                    'category': 'Long Crowding',
                    'title': f'{sym}: Elevated Funding ({fr:+.4f}%) & OI +{oi_chg:.1f}%',
                    'rationale': (
                        f'8h funding {fr:+.4f}% ({fr * 3 * 365:.1f}% APR) alongside rising Open Interest (+{oi_chg:.1f}%).'
                    ),
                    'metric_label': '8h Funding',
                    'metric_value': f'{fr:+.4f}%',
                    'severity': 'high',
                    'timestamp': now(),
                })
            elif fr is not None and fr <= -0.012 and oi_chg >= 1.5:
                signals.append({
                    'id': f'crowd-short-{sym}',
                    'symbol': sym,
                    'trade_symbol': tok['symbol'],
                    'asset_class': 'Funding / OI',
                    'direction': 'LONG',
                    'category': 'Short Squeeze',
                    'title': f'{sym}: Negative Funding ({fr:+.4f}%) & OI +{oi_chg:.1f}%',
                    'rationale': (
                        f'Shorts pay {abs(fr):.4f}% per 8h while Open Interest expands (+{oi_chg:.1f}%).'
                    ),
                    'metric_label': '8h Funding',
                    'metric_value': f'{fr:+.4f}%',
                    'severity': 'high',
                    'timestamp': now(),
                })

    # 2. Cross-market Funding extremes from perp markets snapshot
    try:
        perps = crypto_service.get_perp_markets().get('markets') or []
        for p in perps[:18]:
            fr = p.get('funding_8h_pct')
            sym = p['symbol']
            if any(s['symbol'] == sym for s in signals):
                continue
            if fr is not None and abs(fr) >= 0.03:
                tok = resolve_trade_token(sym)
                is_neg = fr < 0
                signals.append({
                    'id': f'mkt-fr-{sym}',
                    'symbol': sym,
                    'trade_symbol': tok['symbol'],
                    'asset_class': 'Funding Extreme',
                    'direction': 'LONG' if is_neg else 'SHORT',
                    'category': 'Carry / Squeeze',
                    'title': f'{sym}: Extreme 8h Funding ({fr:+.4f}%)',
                    'rationale': (
                        f'Annualized funding rate stands at {fr * 3 * 365:+.1f}% APR; '
                        f'24h move {p.get("change_24h_pct") or 0:+.2f}%.'
                    ),
                    'metric_label': 'APR Carry',
                    'metric_value': f'{fr * 3 * 365:+.1f}%',
                    'severity': 'medium',
                    'timestamp': now(),
                })
    except Exception:
        pass

    # 2b. Multi-Exchange Funding Arbitrage, Coinbase Premium & Deribit DVOL
    if exchange_agg is not None:
        try:
            agg_markets = (exchange_agg.get_aggregated_markets() or {}).get('markets') or []
            for m in agg_markets:
                sym = str(m.get('symbol') or '').upper()
                if not sym:
                    continue
                tok = resolve_trade_token(sym)

                spread = number(m.get('funding_spread_8h_pct'))
                if spread is not None and spread >= 0.025:
                    arb_apr = number(m.get('funding_arb_apr_pct'))
                    if arb_apr is None:
                        arb_apr = spread * 3.0 * 365.0
                    long_v = m.get('best_long_venue') or 'Long Venue'
                    short_v = m.get('best_short_venue') or 'Short Venue'
                    signals.append({
                        'id': f'arb-fr-{sym}',
                        'symbol': sym,
                        'trade_symbol': tok['symbol'],
                        'asset_class': 'Cross-Exchange Arb',
                        'direction': 'LONG',
                        'category': 'Funding Arb',
                        'title': f'{sym}: Funding Arb {arb_apr:.1f}% APR ({long_v} / {short_v})',
                        'rationale': (
                            f'8h funding spread {spread:.4f}% ({arb_apr:.1f}% APR): '
                            f'Long {long_v} vs Short {short_v}.'
                        ),
                        'metric_label': 'Arb APR',
                        'metric_value': f'{arb_apr:.1f}%',
                        'severity': 'high' if arb_apr >= 40.0 else 'medium',
                        'timestamp': now(),
                    })

                cb_prem = number(m.get('coinbase_premium_pct'))
                if cb_prem is not None and abs(cb_prem) >= 0.08:
                    is_pos = cb_prem > 0
                    signals.append({
                        'id': f'cb-prem-{sym}',
                        'symbol': sym,
                        'trade_symbol': tok['symbol'],
                        'asset_class': 'Coinbase Spot',
                        'direction': 'LONG' if is_pos else 'SHORT',
                        'category': 'Coinbase Premium',
                        'title': f'{sym}: Coinbase {"Premium" if is_pos else "Discount"} ({cb_prem:+.3f}%)',
                        'rationale': (
                            f'US spot {"demand premium" if is_pos else "selling discount"} '
                            f'of {cb_prem:+.3f}% vs offshore perpetuals.'
                        ),
                        'metric_label': 'CB Premium',
                        'metric_value': f'{cb_prem:+.3f}%',
                        'severity': 'high' if abs(cb_prem) >= 0.25 else 'medium',
                        'timestamp': now(),
                    })
        except Exception:
            pass

        try:
            deribit = exchange_agg.get_deribit_overview() or {}
            btc = deribit.get('btc') or {}
            dvol = number(btc.get('dvol'))
            if dvol is not None and dvol >= 60.0:
                chg = number(btc.get('dvol_change_24h'))
                chg_str = f' ({chg:+.2f} 24h)' if chg is not None else ''
                pcr = number(btc.get('put_call_oi_ratio'))
                pcr_str = f'; Put/Call OI {pcr:.2f}' if pcr is not None else ''
                signals.append({
                    'id': 'deribit-dvol-btc',
                    'symbol': 'BTCUSDT',
                    'trade_symbol': 'cbBTC',
                    'asset_class': 'Deribit Options',
                    'direction': 'SHORT',
                    'category': 'Implied Volatility',
                    'title': f'BTC DVOL Elevated ({dvol:.1f}) · High-Vol Regime',
                    'rationale': f'Deribit 30d implied volatility index at {dvol:.1f}{chg_str}{pcr_str}.',
                    'metric_label': 'BTC DVOL',
                    'metric_value': f'{dvol:.1f}',
                    'severity': 'high' if dvol >= 75.0 else 'medium',
                    'timestamp': now(),
                })
        except Exception:
            pass

    # 3. xStocks On-Chain vs TradFi Basis Arbitrage / Spread Signals
    try:
        xstocks = jupiter_client.get_registry_with_prices(db, category='xstock')
        for x in xstocks:
            basis = x.get('basis_pct')
            if basis is None:
                continue
            if abs(basis) >= 0.40:
                is_discount = basis < 0
                signals.append({
                    'id': f'basis-{x["symbol"]}',
                    'symbol': x['symbol'],
                    'trade_symbol': x['symbol'],
                    'asset_class': 'xStock Basis',
                    'direction': 'LONG' if is_discount else 'SHORT',
                    'category': 'On-Chain Basis',
                    'title': f'{x["symbol"]}: {"Discount" if is_discount else "Premium"} {basis:+.2f}% vs {x["underlying"]}',
                    'rationale': (
                        f'On-chain ${x["usd_price"]:.2f} vs {x["underlying"]} close ${x["underlying_price"]:.2f} '
                        f'(as of {x.get("underlying_date") or "n/a"}).'
                    ),
                    'metric_label': 'Basis',
                    'metric_value': f'{basis:+.2f}%',
                    'severity': 'high' if abs(basis) >= 1.0 else 'medium',
                    'timestamp': now(),
                })
    except Exception:
        pass

    # 4. TradFi & Macro Regime Signals from SQLite
    try:
        dgs10 = (db.get('macro', 'DGS10').get('data') or [])
        dgs2 = (db.get('macro', 'DGS2').get('data') or [])
        vix_rec = db.get('prices', '^VIX')
        vix_rows = vix_rec.get('data') or []
        if dgs10 and dgs2:
            spread = number(dgs10[-1].get('value')) - number(dgs2[-1].get('value'))
            vix_val = number(vix_rows[-1].get('close')) if vix_rows else None
            if vix_val is not None and vix_val >= 25.0:
                signals.append({
                    'id': 'macro-vix-elevated',
                    'symbol': '^VIX',
                    'trade_symbol': 'GLDx',
                    'asset_class': 'Macro Regime',
                    'direction': 'LONG',
                    'category': 'Volatility / Hedge',
                    'title': f'Elevated VIX ({vix_val:.2f}) · Gold & Hedge Focus',
                    'rationale': f'CBOE VIX above 25 ({vix_val:.2f}), 2s10s curve spread {spread:+.2f} pp.',
                    'metric_label': 'VIX',
                    'metric_value': f'{vix_val:.2f}',
                    'severity': 'high',
                    'timestamp': now(),
                })
            elif spread is not None and spread > 0 and vix_val is not None and vix_val < 18.0:
                signals.append({
                    'id': 'macro-risk-on',
                    'symbol': 'SPY',
                    'trade_symbol': 'SPYx',
                    'asset_class': 'Macro Regime',
                    'direction': 'LONG',
                    'category': 'Risk-On Regime',
                    'title': f'Positive Curve (+{spread:.2f} pp) & Calm VIX ({vix_val:.1f})',
                    'rationale': 'Positive 2s10s yield curve and subdued volatility support risk assets.',
                    'metric_label': '2s10s',
                    'metric_value': f'+{spread:.2f} pp',
                    'severity': 'low',
                    'timestamp': now(),
                })
    except Exception:
        pass

    # 4b. Crypto Fear & Greed Contrarian Signal (independent of FRED)
    try:
        ov = crypto_service.get_global_overview() if crypto_service is not None else {}
        fg = (ov or {}).get('fear_greed_value')
        if isinstance(fg, int):
            if fg <= 20:
                signals.append({
                    'id': 'crypto-fg-extreme-fear',
                    'symbol': 'BTCUSDT',
                    'trade_symbol': 'cbBTC',
                    'asset_class': 'Crypto Sentiment',
                    'direction': 'LONG',
                    'category': 'Contrarian Fear',
                    'title': f'Extreme Fear ({fg}/100) · BTC/SOL Accumulation Zone',
                    'rationale': f'Alternative.me Fear & Greed Index at {fg}/100 ({ov.get("fear_greed_label")}).',
                    'metric_label': 'F&G Index',
                    'metric_value': f'{fg}/100',
                    'severity': 'medium',
                    'timestamp': now(),
                })
            elif fg >= 80:
                signals.append({
                    'id': 'crypto-fg-extreme-greed',
                    'symbol': 'BTCUSDT',
                    'trade_symbol': 'cbBTC',
                    'asset_class': 'Crypto Sentiment',
                    'direction': 'SHORT',
                    'category': 'Contrarian Greed',
                    'title': f'Extreme Greed ({fg}/100) · Elevated Risk Regime',
                    'rationale': f'Alternative.me Fear & Greed Index at {fg}/100 ({ov.get("fear_greed_label")}).',
                    'metric_label': 'F&G Index',
                    'metric_value': f'{fg}/100',
                    'severity': 'medium',
                    'timestamp': now(),
                })
    except Exception:
        pass

    # 5. Technical MA50/MA200 & FinBERT signals on universe assets
    try:
        universe = (db.get('config', 'universe') or {}).get('data') or []
        syms = [t['symbol'] for t in universe]
        prices_map = db.get_many('prices', syms)
        news_map = db.get_many('news', syms)
        for t in universe:
            sym = t['symbol']
            p = price_series(prices_map[sym])
            if len(p) < 200:
                continue
            ma50_now = float(p.tail(50).mean())
            ma200_now = float(p.tail(200).mean())
            ma50_prev = float(p.iloc[:-1].tail(50).mean())
            ma200_prev = float(p.iloc[:-1].tail(200).mean())
            crossed_up = ma50_prev <= ma200_prev and ma50_now > ma200_now
            crossed_dn = ma50_prev >= ma200_prev and ma50_now < ma200_now
            if not (crossed_up or crossed_dn):
                continue
            tok = resolve_trade_token(sym)
            bull = crossed_up
            signals.append({
                'id': f'ma-cross-{sym}',
                'symbol': sym,
                'trade_symbol': tok['symbol'],
                'asset_class': 'Technical MA50/200',
                'direction': 'LONG' if bull else 'SHORT',
                'category': 'Golden Cross' if bull else 'Death Cross',
                'title': f'{sym}: {"Golden Cross" if bull else "Death Cross"} (MA50/MA200)',
                'rationale': f'MA50 ({ma50_now:.2f}) crosses MA200 ({ma200_now:.2f}).',
                'metric_label': 'MA50/200',
                'metric_value': f'{((ma50_now / ma200_now - 1) * 100):+.2f}%',
                'severity': 'medium',
                'timestamp': now(),
            })

        # Strong FinBERT sentiment outliers (>= +0.60 or <= -0.60 with >= 3 scored headlines)
        for t in universe:
            sym = t['symbol']
            items = news_map[sym].get('data') or []
            vals = [x['sentiment']['value'] for x in items if isinstance(x.get('sentiment'), dict) and 'value' in x['sentiment']]
            if len(vals) >= 3:
                avg = sum(vals) / len(vals)
                if abs(avg) >= 0.60:
                    tok = resolve_trade_token(sym)
                    bull = avg > 0
                    signals.append({
                        'id': f'sent-{sym}',
                        'symbol': sym,
                        'trade_symbol': tok['symbol'],
                        'asset_class': 'FinBERT Sentiment',
                        'direction': 'LONG' if bull else 'SHORT',
                        'category': 'News Flow',
                        'title': f'{sym}: Strong News Sentiment ({avg:+.2f})',
                        'rationale': f'Mean score across {len(vals)} headlines is {avg:+.2f}.',
                        'metric_label': 'FinBERT Avg',
                        'metric_value': f'{avg:+.2f}',
                        'severity': 'low',
                        'timestamp': now(),
                    })
    except Exception:
        pass

    severity_rank = {'high': 0, 'medium': 1, 'low': 2}
    signals.sort(key=lambda s: severity_rank.get(s.get('severity', 'low'), 3))
    return {
        'signals': signals[:24],
        'count': len(signals),
        'updated': now(),
    }
