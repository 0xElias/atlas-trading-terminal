"""Feed builder and ticker detail aggregator for Atlas Pulse with Crypto & xStocks integration."""

import re
from datetime import date, datetime

import pandas as pd

from . import extensions as ext
from .helpers import market_open, price_series, yoy
from .jupiter import SYMBOL_TO_JUPITER_MAP
from .risk import metrics, returns
from .sources import SERIES, number
from .store import BERLIN, now

_MACRO_SYMBOLS = {'SPY', 'QQQ', 'URTH', '^GDAXI', '^STOXX50E', '^VIX', 'EURUSD=X', 'DX-Y.NYB'}


def _clamp(value, low, high):
    return max(low, min(high, value))


def _latest_common_spread(dgs10_rows, dgs2_rows):
    """Compute the latest common 10Y-2Y Treasury spread."""
    a = {x['date']: x['value'] for x in dgs10_rows or []}
    b = {x['date']: x['value'] for x in dgs2_rows or []}
    common = sorted(a.keys() & b.keys())
    if not common:
        return None
    dt = common[-1]
    return {'date': dt, 'value': float(a[dt] - b[dt])}


def _compute_52w_stats(rows, p, override_close=None):
    """Compute 52-week high, low, and normalized current position (0..100)."""
    if not len(p):
        return {'high52': None, 'low52': None, 'high52_pos': None}
    cutoff = p.index[-1] - pd.DateOffset(years=1)
    recent = [x for x in rows if pd.Timestamp(x['date']) >= cutoff]
    highs = [x['high'] for x in recent if x.get('high') is not None]
    lows = [x['low'] for x in recent if x.get('low') is not None]
    high52 = float(max(highs)) if highs else None
    low52 = float(min(lows)) if lows else None
    latest = override_close if override_close is not None else (
        rows[-1].get('close') if rows else None
    )
    if high52 is not None and low52 is not None and high52 > low52 and latest is not None:
        pos = (float(latest) - low52) / (high52 - low52) * 100.0
        high52_pos = _clamp(pos, 0.0, 100.0)
    else:
        high52_pos = None
    return {'high52': high52, 'low52': low52, 'high52_pos': high52_pos}


def _compute_vs_world(p, world_p):
    """Compute 1-year return comparison against URTH benchmark."""
    if not len(p) or not len(world_p):
        return None
    pair = pd.concat([p, world_p], axis=1, join='inner').dropna()
    if len(pair) <= 1:
        return None
    end = pair.index[-1]
    start = end - pd.DateOffset(years=1)
    base = pair.loc[pair.index <= start]
    if not len(base) or (start - base.index[-1]).days > 7:
        return None
    ret = (pair.iloc[-1] / base.iloc[-1] - 1) * 100
    title_ret = float(ret.iloc[0])
    world_ret = float(ret.iloc[1])
    return {
        'title': title_ret,
        'world': world_ret,
        'diff': title_ret - world_ret,
        'beat': bool(title_ret > world_ret),
        'start': base.index[-1].date().isoformat(),
        'end': end.date().isoformat(),
    }


def _series_points(rows, limit):
    """Extract up to `limit` real closing price points formatted for charting."""
    out = []
    for row in rows[-limit:]:
        c = number(row.get('close'))
        if c is not None:
            out.append({'t': row['date'], 'p': float(c)})
    return out


def _resolve_quote(ticker, price_rec, inst_rec, live_q):
    """Merge SQLite daily prices with optional live intraday quote."""
    rows = price_rec.get('data') or []
    meta = inst_rec.get('data') or {}
    if live_q and live_q.get('price') is not None:
        price = number(live_q.get('price'))
        prev_close = number(live_q.get('prev_close'))
        change = number(live_q.get('change'))
        change_pct = number(live_q.get('change_pct'))
        currency = live_q.get('currency') or meta.get('currency')
        date_str = live_q.get('date') or (rows[-1]['date'] if rows else None)
        updated = live_q.get('updated') or price_rec.get('updated')
        live = bool(live_q.get('live'))
        intraday = list(live_q.get('intraday') or [])
    else:
        has_rows = bool(rows) and not price_rec.get('error')
        price = number(rows[-1].get('close')) if has_rows else None
        prev_close = number(rows[-2].get('close')) if has_rows and len(rows) > 1 else None
        change = (price - prev_close) if (price is not None and prev_close) else None
        change_pct = (
            (price / prev_close - 1.0) * 100.0
            if (price is not None and prev_close)
            else None
        )
        currency = meta.get('currency')
        date_str = rows[-1]['date'] if rows else None
        updated = price_rec.get('updated')
        live = False
        intraday = []
    return {
        'price': price,
        'prev_close': prev_close,
        'change': change,
        'change_pct': change_pct,
        'currency': currency,
        'currency_error': meta.get('currency_error'),
        'date': date_str,
        'updated': updated,
        'source': price_rec.get('source'),
        'error': price_rec.get('error'),
        'live': live,
        'intraday': intraday,
    }


def _build_mood(snapshots, spread_obj):
    """Compute a deterministic market mood summary from real index, VIX, and breadth data."""
    by_sym = {s['symbol']: s for s in snapshots}
    vix = (by_sym.get('^VIX') or {}).get('price')
    spy_pct = (by_sym.get('SPY') or {}).get('change_pct')
    dax_pct = (by_sym.get('^GDAXI') or {}).get('change_pct')
    spread_val = spread_obj['value'] if spread_obj else None

    advancers = sum(1 for s in snapshots if s['change_pct'] is not None and s['change_pct'] > 0)
    decliners = sum(1 for s in snapshots if s['change_pct'] is not None and s['change_pct'] < 0)

    movers = [s for s in snapshots if s['change_pct'] is not None and s['symbol'] != '^VIX']
    if not movers:
        movers = [s for s in snapshots if s['change_pct'] is not None]

    top_gainer = None
    top_loser = None
    if movers:
        best = max(movers, key=lambda x: x['change_pct'])
        worst = min(movers, key=lambda x: x['change_pct'])
        top_gainer = {
            'symbol': best['symbol'],
            'name': best['name'],
            'price': best['price'],
            'change_pct': best['change_pct'],
            'currency': best['currency'],
        }
        top_loser = {
            'symbol': worst['symbol'],
            'name': worst['name'],
            'price': worst['price'],
            'change_pct': worst['change_pct'],
            'currency': worst['currency'],
        }

    score = 0.0
    total_dir = advancers + decliners
    if total_dir > 0:
        score += ((advancers - decliners) / total_dir) * 35.0
    if spy_pct is not None:
        score += _clamp(spy_pct * 15.0, -30.0, 30.0)
    if dax_pct is not None:
        score += _clamp(dax_pct * 10.0, -20.0, 20.0)
    if vix is not None:
        score += _clamp((20.0 - vix) * 1.5, -25.0, 20.0)
    if spread_val is not None:
        score += 10.0 if spread_val >= 0 else -10.0

    final_score = int(round(_clamp(score, -100.0, 100.0)))
    if final_score >= 20:
        tone, label, emoji = 'bull', 'RISK-ON', '🚀'
    elif final_score <= -20:
        tone, label, emoji = 'bear', 'RISK-OFF', '🐻'
    else:
        tone, label, emoji = 'chop', 'CHOPPY', '⚡'

    return {
        'score': final_score,
        'tone': tone,
        'label': label,
        'emoji': emoji,
        'vix': vix,
        'spy_pct': spy_pct,
        'dax_pct': dax_pct,
        'spread_2s10s': spread_val,
        'top_gainer': top_gainer,
        'top_loser': top_loser,
        'advancers': advancers,
        'decliners': decliners,
    }


def _build_news_cards(universe, news_map):
    """Aggregate, deduplicate, and chunk real news headlines across the universe."""
    raw = []
    for t in universe:
        sym = t['symbol']
        rec = news_map[sym]
        for item in rec.get('data') or []:
            raw.append({
                'symbol': sym,
                'company': t['name'],
                'title': item.get('title'),
                'publisher': item.get('publisher'),
                'date': item.get('date'),
                'url': item.get('url'),
                'source': item.get('source'),
                'lang': item.get('lang'),
                'sentiment': item.get('sentiment'),
            })

    seen_titles = set()
    seen_urls = set()
    deduped = []
    for entry in sorted(raw, key=lambda x: x.get('date') or '', reverse=True):
        title = entry.get('title') or ''
        url = entry.get('url') or ''
        norm = re.sub(r'[^\w]+', ' ', title.casefold()).strip()
        if not norm or norm in seen_titles or (url and url in seen_urls):
            continue
        seen_titles.add(norm)
        if url:
            seen_urls.add(url)
        deduped.append(entry)

    cards = []
    for idx in range(0, len(deduped), 4):
        chunk = deduped[idx:idx + 4]
        scores = [
            x['sentiment']['value']
            for x in chunk
            if isinstance(x.get('sentiment'), dict) and 'value' in x['sentiment']
        ]
        avg_sent = sum(scores) / len(scores) if scores else None
        cards.append({
            'id': f'news-card-{idx // 4 + 1}',
            'type': 'news',
            'category': 'news',
            'accent': 'cyan',
            'items': chunk,
            'avg_sentiment': avg_sent,
        })
    return cards


def _build_macro_card(macro_map, spread_obj):
    """Build the macro & yield-curve card from stored FRED series."""
    def latest_point(series_id):
        rows = macro_map[series_id].get('data') or []
        if not rows:
            return {'value': None, 'date': None}
        last = rows[-1]
        return {'value': number(last.get('value')), 'date': last.get('date')}

    def latest_yoy(series_id):
        rows = yoy(macro_map[series_id].get('data') or [])
        if not rows:
            return {'value': None, 'date': None}
        last = rows[-1]
        return {'value': number(last.get('value')), 'date': last.get('date')}

    yield_curve = [
        {'label': label, 'series': sid, **latest_point(sid)}
        for sid, label in (('DGS3MO', '3M'), ('DGS2', '2J'), ('DGS10', '10J'))
    ]
    spread_val = spread_obj['value'] if spread_obj else None
    return {
        'id': 'macro-overview',
        'type': 'macro',
        'category': 'macro',
        'accent': 'violet',
        'yield_curve': yield_curve,
        'spread_2s10s': spread_val,
        'spread_date': spread_obj['date'] if spread_obj else None,
        'inverted': bool(spread_val is not None and spread_val < 0),
        'rates': {
            'DFF': {'label': SERIES['DFF'], **latest_point('DFF')},
            'ECBDFR': {'label': SERIES['ECBDFR'], **latest_point('ECBDFR')},
        },
        'inflation': {
            'CPIAUCSL': {'label': 'US CPI YoY', **latest_yoy('CPIAUCSL')},
            'CP0000EZ19M086NEST': {
                'label': 'Eurozone HVPI YoY',
                **latest_yoy('CP0000EZ19M086NEST'),
            },
        },
        'unemployment': {
            'UNRATE': {'label': SERIES['UNRATE'], **latest_point('UNRATE')},
            'LRHUTTTTDEM156S': {
                'label': SERIES['LRHUTTTTDEM156S'],
                **latest_point('LRHUTTTTDEM156S'),
            },
        },
        'bund': {
            'series': 'IRLTLT01DEM156N',
            'label': SERIES['IRLTLT01DEM156N'],
            **latest_point('IRLTLT01DEM156N'),
        },
    }


def _build_calendar_card(db):
    """Build the economic calendar card with days-until countdowns."""
    cal = ext.calendar_view(db, 30)
    today_berlin = datetime.now(BERLIN).date()
    events = []
    for ev in cal.get('events') or []:
        try:
            days_until = (date.fromisoformat(ev['date']) - today_berlin).days
        except ValueError:
            days_until = None
        events.append({**ev, 'days_until': days_until})
    return {
        'id': 'calendar-upcoming',
        'type': 'calendar',
        'category': 'calendar',
        'accent': 'violet',
        'events': events,
        'sources': cal.get('sources') or {},
        'links': cal.get('links') or {},
        'start': cal.get('start'),
        'end': cal.get('end'),
    }


def _symbol_risk(price_s, currency, rf_usd, rf_eur):
    """Compute compact 252-day risk metrics for feed cards."""
    if len(returns(price_s)) < 2:
        return {
            'volatility': None,
            'sharpe': None,
            'max_drawdown': None,
            'annual_return': None,
        }
    rf = rf_usd if currency == 'USD' else rf_eur if currency == 'EUR' else None
    m = metrics(price_s, rf / 100.0 if rf is not None else None)
    if not m:
        return {
            'volatility': None,
            'sharpe': None,
            'max_drawdown': None,
            'annual_return': None,
        }
    return {
        'volatility': m['volatility'],
        'sharpe': m['sharpe'],
        'max_drawdown': m['max_drawdown'],
        'annual_return': m['annual_return'],
    }


def _trade_symbol_for(sym: str, inst_type: str) -> str:
    s = sym.upper()
    if s in SYMBOL_TO_JUPITER_MAP:
        if s.endswith('-USD'):
            return s.replace('-USD', 'USDT')
        return s
    if inst_type == 'Krypto':
        return s.replace('-USD', 'USDT')
    return sym


def _build_crypto_pulse_card(crypto_service, jupiter_client, db, exchange_agg=None):
    """Build Crypto & xStocks Pulse summary card when crypto/jupiter/exchange services are passed."""
    ov = {}
    perps = []
    xstocks = []
    if crypto_service is not None:
        try:
            ov = crypto_service.get_global_overview()
        except Exception:
            ov = {}
        try:
            perps = (crypto_service.get_perp_markets().get('markets') or [])[:6]
        except Exception:
            perps = []
    if jupiter_client is not None:
        try:
            xstocks = jupiter_client.get_registry_with_prices(db, category='xstock')[:8]
        except Exception:
            xstocks = []

    deribit = None
    defi = None
    exchange_summary = None
    venues_active = None
    if exchange_agg is not None:
        try:
            deribit = exchange_agg.get_deribit_overview()
        except Exception:
            deribit = None
        try:
            defi = exchange_agg.get_defi_liquidity()
        except Exception:
            defi = None
        try:
            exchange_summary = (exchange_agg.get_aggregated_markets() or {}).get('summary')
        except Exception:
            exchange_summary = None
        try:
            venues_active = (exchange_agg.get_venue_status() or {}).get('active_count')
        except Exception:
            venues_active = None

    return {
        'id': 'crypto-jupiter-pulse',
        'type': 'crypto_pulse',
        'category': 'crypto',
        'accent': 'cyan',
        'global': ov,
        'perps': perps,
        'xstocks': xstocks,
        'deribit': deribit,
        'defi': defi,
        'exchange_summary': exchange_summary,
        'venues_active': venues_active,
    }


def build_feed(
    db,
    universe,
    live_map=None,
    category='for-you',
    crypto_service=None,
    jupiter_client=None,
    exchange_agg=None,
) -> dict:
    """Assemble the complete Atlas Pulse feed payload for the requested category."""
    live_map = live_map or {}
    symbols = [t['symbol'] for t in universe]
    prices_map = db.get_many('prices', symbols, 'Yahoo Finance · yfinance')
    inst_map = db.get_many('instrument', symbols)
    news_map = db.get_many('news', symbols, 'Yahoo Finance / Google News RSS / FinBERT')
    macro_map = db.get_many('macro', list(SERIES.keys()))

    world_s = price_series(prices_map.get('URTH', {'data': None}))
    rf_usd = (
        number((macro_map['DGS3MO'].get('data') or [{}])[-1].get('value'))
        if macro_map['DGS3MO'].get('data')
        else None
    )
    rf_eur = (
        number((macro_map['ECBDFR'].get('data') or [{}])[-1].get('value'))
        if macro_map['ECBDFR'].get('data')
        else None
    )
    spread_obj = _latest_common_spread(
        macro_map['DGS10'].get('data'),
        macro_map['DGS2'].get('data'),
    )

    snapshots = []
    ticker_cards = []
    for t in universe:
        sym = t['symbol']
        p_rec = prices_map[sym]
        i_rec = inst_map[sym]
        rows = p_rec.get('data') or []
        q = _resolve_quote(sym, p_rec, i_rec, live_map.get(sym))
        p_s = price_series(p_rec)

        w_stats = _compute_52w_stats(rows, p_s, override_close=q['price'])
        ma50 = float(p_s.tail(50).mean()) if len(p_s) >= 50 else None
        ma200 = float(p_s.tail(200).mean()) if len(p_s) >= 200 else None
        if ma50 is not None and ma200 is not None:
            ma_signal = 'GOLDEN CROSS' if ma50 > ma200 else 'DEATH CROSS'
        else:
            ma_signal = None

        vs_world = _compute_vs_world(p_s, world_s) if sym != 'URTH' else None
        risk_summary = _symbol_risk(p_s, q['currency'], rf_usd, rf_eur)
        sym_news = news_map[sym].get('data') or []
        latest_headline = sym_news[0] if sym_news else None

        tags = [t['region'], t['type']]
        if q['live']:
            tags.append('LIVE')
        if q['change_pct'] is not None and abs(q['change_pct']) >= 2.0:
            tags.append('BIG MOVE')
        if w_stats['high52_pos'] is not None:
            if w_stats['high52_pos'] >= 95.0:
                tags.append('52W HIGH')
            elif w_stats['high52_pos'] <= 5.0:
                tags.append('52W LOW')

        snapshots.append({
            'symbol': sym,
            'name': t['name'],
            'region': t['region'],
            'type': t['type'],
            'price': q['price'],
            'change': q['change'],
            'change_pct': q['change_pct'],
            'currency': q['currency'],
            'live': q['live'],
            'date': q['date'],
        })

        accent = 'emerald' if (q['change_pct'] or 0.0) >= 0.0 else 'coral'
        ticker_cards.append({
            'id': f'ticker-{sym}',
            'type': 'ticker',
            'category': 'macro' if sym in _MACRO_SYMBOLS else 'movers',
            'accent': accent,
            'symbol': sym,
            'trade_symbol': _trade_symbol_for(sym, t['type']),
            'jupiter_symbol': SYMBOL_TO_JUPITER_MAP.get(sym.upper()),
            'name': t['name'],
            'region': t['region'],
            'instrument_type': t['type'],
            'price': q['price'],
            'prev_close': q['prev_close'],
            'change': q['change'],
            'change_pct': q['change_pct'],
            'currency': q['currency'],
            'date': q['date'],
            'updated': q['updated'],
            'source': q['source'],
            'live': q['live'],
            'error': q['error'],
            'intraday': q['intraday'],
            'series_1m': _series_points(rows, 22),
            'series_3m': _series_points(rows, 63),
            'series_1y': _series_points(rows, 252),
            'high52': w_stats['high52'],
            'low52': w_stats['low52'],
            'high52_pos': w_stats['high52_pos'],
            'ma50': ma50,
            'ma200': ma200,
            'ma_signal': ma_signal,
            'vs_world': vs_world,
            'risk': risk_summary,
            'latest_headline': latest_headline,
            'tags': tags,
        })

    ticker_cards.sort(
        key=lambda c: (c['change_pct'] is None, -(abs(c['change_pct']) if c['change_pct'] is not None else 0.0))
    )

    is_open = market_open()
    live_count = sum(1 for s in snapshots if s['live'])
    mood = _build_mood(snapshots, spread_obj)

    vibe_card = {
        'id': 'vibe-market-pulse',
        'type': 'vibe',
        'category': 'for-you',
        'accent': (
            'emerald' if mood['tone'] == 'bull'
            else 'coral' if mood['tone'] == 'bear'
            else 'violet'
        ),
        'mood': mood,
        'market_open': is_open,
        'live_count': live_count,
        'total_symbols': len(universe),
    }

    by_move_desc = sorted(
        snapshots,
        key=lambda x: (x['change_pct'] is None, -(x['change_pct'] if x['change_pct'] is not None else 0.0)),
    )
    gainers = [x for x in by_move_desc if x['change_pct'] is not None and x['change_pct'] > 0][:4]
    losers = sorted(
        [x for x in snapshots if x['change_pct'] is not None and x['change_pct'] < 0],
        key=lambda x: x['change_pct'],
    )[:4]
    heatmap_card = {
        'id': 'heatmap-universe',
        'type': 'heatmap',
        'category': 'movers',
        'accent': 'emerald' if mood['advancers'] >= mood['decliners'] else 'coral',
        'items': by_move_desc,
        'gainers': gainers,
        'losers': losers,
    }

    news_cards = _build_news_cards(universe, news_map)
    macro_card = _build_macro_card(macro_map, spread_obj)
    portfolio_data = ext.portfolio(db)
    portfolio_card = {
        'id': 'portfolio-depot',
        'type': 'portfolio',
        'category': 'portfolio',
        'accent': 'gold',
        **portfolio_data,
    }
    calendar_card = _build_calendar_card(db)

    if category == 'movers':
        cards = [heatmap_card] + ticker_cards
    elif category == 'news':
        cards = news_cards
    elif category == 'macro':
        macro_tickers = [
            c for c in ticker_cards
            if c['symbol'] in _MACRO_SYMBOLS or c['instrument_type'] in ('Index', 'ETF', 'Rohstoff')
        ]
        cards = [macro_card] + macro_tickers
    elif category == 'portfolio':
        cards = [portfolio_card]
    elif category == 'calendar':
        cards = [calendar_card]
    elif category == 'crypto':
        crypto_card = _build_crypto_pulse_card(crypto_service, jupiter_client, db, exchange_agg=exchange_agg)
        crypto_tickers = [c for c in ticker_cards if c['instrument_type'] == 'Krypto']
        cards = [crypto_card] + crypto_tickers
    elif category == 'xstocks':
        xstock_card = _build_crypto_pulse_card(crypto_service, jupiter_client, db, exchange_agg=exchange_agg)
        xstock_tickers = [c for c in ticker_cards if c.get('jupiter_symbol') and str(c['jupiter_symbol']).endswith('x')]
        cards = [xstock_card] + xstock_tickers
    else:
        cards = [vibe_card]
        cards.extend(ticker_cards[:2])
        cards.append(heatmap_card)
        if news_cards:
            cards.append(news_cards[0])
        cards.extend(ticker_cards[2:4])
        cards.append(macro_card)
        cards.append(portfolio_card)

        remaining_tickers = ticker_cards[4:]
        remaining_news = news_cards[1:]
        news_idx = 0
        cal_inserted = False
        for idx, t_card in enumerate(remaining_tickers):
            cards.append(t_card)
            if (idx + 1) % 3 == 0 and news_idx < len(remaining_news):
                cards.append(remaining_news[news_idx])
                news_idx += 1
            if not cal_inserted and idx >= 2:
                cards.append(calendar_card)
                cal_inserted = True
        while news_idx < len(remaining_news):
            cards.append(remaining_news[news_idx])
            news_idx += 1
        if not cal_inserted:
            cards.append(calendar_card)

    alerts_unread = ext.alert_view(db)['unread']
    return {
        'generated_at': now(),
        'market_open': is_open,
        'category': category,
        'mood': mood,
        'ticker_tape': snapshots,
        'cards': cards,
        'alerts_unread': alerts_unread,
        'universe': universe,
        'stats': {
            'card_count': len(cards),
            'live_count': live_count,
            'total_symbols': len(universe),
        },
    }


def build_ticker_detail(db, symbol, live_map=None) -> dict | None:
    """Build the full Deep-Dive payload for one universe symbol, or None if unknown."""
    live_map = live_map or {}
    universe = db.get('config', 'universe')['data'] or []
    sym = symbol.upper()
    ticker = next((t for t in universe if t['symbol'] == sym), None)
    if not ticker:
        return None

    price_rec = db.get('prices', sym, 'Yahoo Finance · yfinance')
    inst_rec = db.get('instrument', sym, 'Yahoo Finance')
    bench_rec = db.get('prices', 'URTH', 'Yahoo Finance · yfinance')
    spy_rec = db.get('prices', 'SPY', 'Yahoo Finance · yfinance')
    rf_usd_rec = db.get('macro', 'DGS3MO', 'FRED · DGS3MO')
    rf_eur_rec = db.get('macro', 'ECBDFR', 'FRED · ECBDFR')

    q = _resolve_quote(sym, price_rec, inst_rec, live_map.get(sym))
    summary = {**ticker, **q, 'trade_symbol': _trade_symbol_for(sym, ticker['type'])}

    rows = price_rec.get('data') or []
    p = price_series(price_rec)
    w = price_series(bench_rec)
    spy = price_series(spy_rec)

    if len(p):
        frame = pd.DataFrame(rows)
        frame['ma50'] = p.rolling(50).mean().to_numpy()
        frame['ma200'] = p.rolling(200).mean().to_numpy()
        rows_with_ma = frame.astype(object).where(pd.notna(frame), None).to_dict('records')
        stats = _compute_52w_stats(rows_with_ma, p, override_close=q['price'])
        comparison = _compute_vs_world(p, w) or {'error': 'Keine gemeinsamen Kursdaten für 1 Jahr'}
    else:
        rows_with_ma = None
        stats = {'high52': None, 'low52': None, 'high52_pos': None}
        comparison = {'error': 'Keine gemeinsamen Kursdaten für 1 Jahr'}

    if ticker['type'] != 'Aktie':
        fundamentals = {
            'data': {'applicable': False},
            'updated': None,
            'source': 'Nicht anwendbar',
            'error': None,
        }
    else:
        f_src = 'SEC EDGAR' if ticker['region'] == 'US' else 'Yahoo Finance'
        fundamentals = db.get('fundamentals', sym, f_src)

    cur = q['currency']
    rf_usd = (
        number((rf_usd_rec.get('data') or [{}])[-1].get('value'))
        if rf_usd_rec.get('data')
        else None
    )
    rf_eur = (
        number((rf_eur_rec.get('data') or [{}])[-1].get('value'))
        if rf_eur_rec.get('data')
        else None
    )
    rf = rf_usd if cur == 'USD' else rf_eur if cur == 'EUR' else None
    m = metrics(p, rf / 100.0 if rf is not None else None, spy, w) if len(returns(p)) == 252 else None
    if m:
        if len(returns(spy)) < 252:
            m['beta_spy'] = None
        if len(returns(w)) < 252:
            m['beta_world'] = None
    risk_payload = {
        'metrics': m,
        'currency': cur,
        'rf': rf,
        'error': price_rec.get('error') or (None if m else 'Weniger als 252 Tagesrenditen'),
    }

    news_rec = db.get('news', sym, 'Yahoo Finance / Google News RSS / FinBERT')
    scores = [
        x['sentiment']['value']
        for x in (news_rec.get('data') or [])
        if isinstance(x.get('sentiment'), dict) and 'value' in x['sentiment']
    ]
    news_payload = {
        **news_rec,
        'average': sum(scores) / len(scores) if scores else None,
        'scored': len(scores),
    }

    alerts = [a for a in ext.alert_view(db)['alerts'] if a['symbol'] == sym]

    return {
        'summary': summary,
        'intraday': q['intraday'],
        'prices': {**price_rec, 'data': rows_with_ma},
        'stats': stats,
        'comparison': comparison,
        'fundamentals': fundamentals,
        'risk': risk_payload,
        'news': news_payload,
        'alerts': alerts,
    }
