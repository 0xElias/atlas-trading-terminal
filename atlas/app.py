"""Unified FastAPI application for Atlas Terminal 3.0 (Landing, Pro Trade, Macro Terminal, Live Pulse)."""

import asyncio
from contextlib import asynccontextmanager
import json
import logging
import os
import re
import threading
from typing import Annotated, Literal

import pandas as pd
from fastapi import Body, FastAPI, HTTPException, Query, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import extensions as ext
from .crypto import CryptoDataService
from .helpers import market_open, price_series, yoy
from .jupiter import JupiterClient, TOKENS_BY_SYMBOL, resolve_trade_token
from .pulse_feed import build_feed, build_ticker_detail
from .pulse_live import LiveEngine
from .risk import correlation, metrics, returns
from .signals import generate_signals
from .sources import Jobs, SERIES, error
from .store import Config, ROOT, Store, now
from .trading import (
    execute_paper_swap,
    get_paper_account,
    initialize_trading,
    list_trades,
    log_live_trade,
    reset_paper_account,
)

LOG = logging.getLogger('atlas')
MARKETS = ['SPY', 'QQQ', '^GDAXI', '^STOXX50E', 'URTH', '^VIX', 'EURUSD=X', 'GC=F', 'BTC-USD', 'SOL-USD']
CORE_SYMBOLS = {'SPY', 'URTH', 'EURUSD=X'}


class AddRequest(BaseModel):
    symbol: str


class RefreshRequest(BaseModel):
    kind: Literal['all', 'prices', 'news', 'fundamentals', 'macro', 'calendar'] = 'all'


class HoldingRequest(BaseModel):
    symbol: str
    quantity: float = Field(gt=0, le=1e12, allow_inf_nan=False)
    cost_eur: float = Field(ge=0, le=1e15, allow_inf_nan=False)


class AlertRequest(BaseModel):
    symbol: str
    direction: Literal['above', 'below']
    target: float = Field(gt=0, le=1e12, allow_inf_nan=False)
    currency: Literal['EUR', 'USD']


class JupiterExecuteRequest(BaseModel):
    signed_transaction: str
    request_id: str
    api_key: str | None = None
    input_mint: str | None = None
    output_mint: str | None = None
    input_symbol: str | None = None
    output_symbol: str | None = None
    input_amount: float | None = None
    output_amount: float | None = None
    usd_value: float | None = None
    price_impact_pct: float | None = None
    fee_bps: int | None = None
    route: str | None = None
    wallet: str | None = None


class JupiterSettingsRequest(BaseModel):
    jupiter_api_key: str = ''
    solana_rpc_url: str = 'https://api.mainnet-beta.solana.com'


class PaperSwapRequest(BaseModel):
    input_mint: str
    output_mint: str
    ui_amount: float = Field(gt=0, le=1e12, allow_inf_nan=False)
    input_symbol: str = ''
    output_symbol: str = ''
    note: str = ''


class LiveTradeLogRequest(BaseModel):
    input_mint: str
    output_mint: str
    input_amount: float = Field(gt=0, le=1e12, allow_inf_nan=False)
    output_amount: float = Field(ge=0, le=1e15, allow_inf_nan=False)
    input_symbol: str = ''
    output_symbol: str = ''
    usd_value: float | None = None
    price_impact_pct: float | None = None
    fee_bps: int | None = None
    route: str = ''
    tx_signature: str | None = None
    wallet: str | None = None
    note: str | None = None


class _SelectiveGZipMiddleware:
    """Apply GZip compression while bypassing SSE streaming responses."""

    def __init__(self, app, minimum_size=500):
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope, receive, send):
        if scope['type'] == 'http' and scope.get('path') == '/api/stream':
            await self.app(scope, receive, send)
            return
        await self.gzip(scope, receive, send)


class _StaticCacheMiddleware:
    """Set Cache-Control: no-cache on /static/ responses without buffering streams."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http' or not scope.get('path', '').startswith('/static/'):
            await self.app(scope, receive, send)
            return

        async def send_with_cache(message):
            if message['type'] == 'http.response.start':
                headers = [
                    (k, v)
                    for k, v in message.get('headers', [])
                    if k.lower() != b'cache-control'
                ]
                headers.append((b'cache-control', b'no-cache'))
                message = {**message, 'headers': headers}
            await send(message)

        await self.app(scope, receive, send_with_cache)


def _sse_frame(event: str, payload: dict) -> str:
    return f'event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n'


def create_app(
    db_path=None,
    config_path=None,
    run_jobs=True,
    run_live=True,
    poll_interval=15.0,
):
    """Create and configure the unified Atlas Terminal 3.0 FastAPI application."""
    config = Config(config_path or ROOT / 'config.yaml')
    cfg = config.read()
    db = Store(db_path or ROOT / cfg.get('database', 'atlas.sqlite3'))
    jobs = Jobs(db, config)
    ext.initialize(db)
    initialize_trading(db)

    jupiter = JupiterClient(config=config)
    crypto_svc = CryptoDataService()
    live_engine = LiveEngine(db, config, jobs, poll_interval=poll_interval)

    def sync_universe():
        db.put('config', 'universe', config.read()['tickers'], 'config.yaml')

    sync_universe()

    def universe():
        return db.get('config', 'universe')['data']

    def item(symbol):
        sym = symbol.upper()
        match = next((t for t in universe() if t['symbol'] == sym), None)
        if not match:
            raise HTTPException(404, 'Ticker nicht im Universum: ' + symbol)
        return match

    def update_prices():
        if market_open() or any(t.get('type') == 'Krypto' for t in universe()):
            jobs.run('prices')
            ext.evaluate_alerts(db)

    @asynccontextmanager
    async def lifespan(app):
        scheduler = None
        if run_jobs:
            try:
                from apscheduler.schedulers.background import BackgroundScheduler

                scheduler = BackgroundScheduler(timezone='Europe/Berlin')
                scheduler.add_job(
                    update_prices, 'interval', minutes=15, max_instances=1, coalesce=True
                )
                scheduler.add_job(
                    lambda: jobs.run('news'),
                    'interval',
                    minutes=30,
                    max_instances=1,
                    coalesce=True,
                )
                for kind in ('fundamentals', 'macro'):
                    scheduler.add_job(
                        jobs.run,
                        'interval',
                        days=1,
                        args=[kind],
                        max_instances=1,
                        coalesce=True,
                    )
                scheduler.add_job(
                    ext.refresh_calendar,
                    'interval',
                    hours=6,
                    args=[db],
                    max_instances=1,
                    coalesce=True,
                )
                scheduler.add_job(
                    ext.evaluate_alerts,
                    'interval',
                    seconds=30,
                    args=[db],
                    max_instances=1,
                    coalesce=True,
                )
                scheduler.start()
                db.put('progress', 'scheduler', {'active': True}, 'APScheduler')
            except Exception as exc:
                LOG.exception('Scheduler nicht verfügbar')
                db.put('progress', 'scheduler', None, 'APScheduler', error(exc))

            if not run_live:
                jobs.initial = True
                threading.Thread(
                    target=jobs.load,
                    kwargs={'force': False, 'market_is_open': market_open()},
                    daemon=True,
                ).start()
                threading.Thread(
                    target=ext.refresh_calendar,
                    kwargs={'db': db, 'force': False, 'max_age': 6 * 3600},
                    daemon=True,
                ).start()

        if run_live:
            live_engine.start()

        try:
            yield
        finally:
            live_engine.stop()
            if scheduler:
                scheduler.shutdown(wait=False)
            db.close()

    app = FastAPI(title='Atlas Terminal 3.0', lifespan=lifespan)
    app.state.db = db
    app.state.jobs = jobs
    app.state.config = config
    app.state.live = live_engine
    app.state.jupiter = jupiter
    app.state.crypto = crypto_svc

    app.add_middleware(_StaticCacheMiddleware)
    app.add_middleware(_SelectiveGZipMiddleware, minimum_size=500)

    def pr(symbol):
        return db.get('prices', symbol, 'Yahoo Finance · yfinance')

    def ma(symbol):
        return db.get('macro', symbol, 'FRED · ' + symbol)

    def last(symbol):
        data = ma(symbol)['data']
        return data[-1]['value'] if data else None

    def quote_summary(
        symbol,
        include_spark=False,
        price_rec=None,
        inst_rec=None,
        ticker=None,
    ):
        t = ticker or item(symbol)
        sym = t['symbol']
        rec = price_rec if price_rec is not None else pr(sym)
        rows = rec['data'] or []
        inst = inst_rec if inst_rec is not None else db.get('instrument', sym, 'Yahoo Finance')
        meta = (inst or {}).get('data') or {}
        prev = rows[-2]['close'] if len(rows) > 1 else None
        price = rows[-1]['close'] if rows else None
        summary = {
            **t,
            'price': price,
            'change': price - prev if price is not None and prev else None,
            'change_pct': (price / prev - 1) * 100 if price is not None and prev else None,
            'currency': meta.get('currency'),
            'currency_error': meta.get('currency_error'),
            'date': rows[-1]['date'] if rows else None,
            'updated': rec['updated'],
            'source': rec['source'],
            'error': rec['error'],
        }
        if include_spark:
            summary['spark'] = [
                float(row['close']) for row in rows[-30:] if row.get('close') is not None
            ]
        return summary

    def build_macro(mode='full', years=None):
        raw = db.get_many('macro', list(SERIES.keys()))
        data = {}
        for series_id, name in SERIES.items():
            rec = raw[series_id]
            if not rec.get('source'):
                rec['source'] = f'FRED · {series_id}'
            data[series_id] = {**rec, 'name': name}
        for series_id in ('CPIAUCSL', 'CP0000EZ19M086NEST'):
            data[series_id]['yoy'] = yoy(data[series_id]['data'])

        a = {x['date']: x['value'] for x in data['DGS10']['data'] or []}
        b = {x['date']: x['value'] for x in data['DGS2']['data'] or []}
        common = sorted(a.keys() & b.keys())
        spread = {'date': common[-1], 'value': a[common[-1]] - b[common[-1]]} if common else None

        if mode == 'summary':
            for entry in data.values():
                if entry.get('data'):
                    entry['data'] = entry['data'][-1:]
                if entry.get('yoy'):
                    entry['yoy'] = entry['yoy'][-1:]
        elif years is not None:
            cutoff = (
                pd.Timestamp.now(tz='Europe/Berlin').date() - pd.Timedelta(days=365 * years + 31)
            ).isoformat()
            for entry in data.values():
                if entry.get('data'):
                    entry['data'] = [x for x in entry['data'] if x['date'] >= cutoff]
                if entry.get('yoy'):
                    entry['yoy'] = [x for x in entry['yoy'] if x['date'] >= cutoff]

        return {'series': data, 'spread': spread}

    # --- HTML Views ---

    @app.get('/')
    def landing_page():
        return FileResponse(ROOT / 'static' / 'landing.html')

    @app.get('/overview')
    @app.get('/app')
    def overview_page():
        return FileResponse(ROOT / 'static' / 'overview.html')

    @app.get('/trade')
    def trade_page():
        return FileResponse(ROOT / 'static' / 'trade.html')

    @app.get('/terminal')
    def terminal_page():
        return FileResponse(ROOT / 'static' / 'terminal.html')

    @app.get('/pulse')
    def pulse_page():
        return FileResponse(ROOT / 'static' / 'pulse.html')

    @app.get('/favicon.ico', include_in_schema=False)
    def favicon():
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
            '<rect width="32" height="32" rx="7" fill="#09090b"/>'
            '<rect x="0.75" y="0.75" width="30.5" height="30.5" rx="6.25" fill="none" stroke="#27272a" stroke-width="1.5"/>'
            '<text x="16" y="21" text-anchor="middle" font-family="Inter,system-ui,sans-serif" '
            'font-size="14" font-weight="700" fill="#f4f4f5">A</text>'
            '</svg>'
        )
        return Response(content=svg, media_type='image/svg+xml', headers={'Cache-Control': 'public, max-age=86400'})

    # --- Landing Telemetry ---

    @app.get('/api/landing/stats')
    def landing_stats():
        uni = universe()
        perp_data = crypto_svc.get_perp_markets()
        global_ov = crypto_svc.get_global_overview()
        stored_rows = 0
        for rec in db.get_many('prices', [t['symbol'] for t in uni]).values():
            stored_rows += len(rec.get('data') or [])
        return {
            'unique_products': len(uni) + len(TOKENS_BY_SYMBOL),
            'tradeable_markets': (perp_data.get('total_binance_markets') or 0) + (perp_data.get('total_hyperliquid_markets') or 0) + len(uni),
            'crypto_market_cap_usd': global_ov.get('total_market_cap_usd'),
            'fear_greed_value': global_ov.get('fear_greed_value'),
            'fear_greed_label': global_ov.get('fear_greed_label'),
            'stored_datapoints': stored_rows,
            'live_clients': live_engine.client_count(),
            'market_open': market_open(),
            'updated': now(),
        }

    # --- Crypto Derivatives & Unified Multi-Pane Chart API ---

    @app.get('/api/crypto/markets')
    def crypto_markets():
        perps = crypto_svc.get_perp_markets()
        ov = crypto_svc.get_global_overview()
        return {**perps, 'global': ov}

    @app.get('/api/crypto/heatmap')
    def crypto_heatmap():
        return crypto_svc.get_heatmap_data(db, jupiter)

    @app.get('/api/crypto/chart/{symbol}')
    def crypto_chart(symbol: str, interval: str = '15m', limit: int = 200):
        sym = symbol.strip()
        sym_upper = sym.upper()
        uni_syms = {t['symbol'] for t in universe()}

        # 1. Exact Jupiter / xStock token symbol
        if sym_upper in TOKENS_BY_SYMBOL and sym_upper not in ('USDC', 'USDT'):
            tok = TOKENS_BY_SYMBOL[sym_upper]
            if tok['category'] == 'xstock' or sym_upper in ('JLP', 'HNT'):
                try:
                    return crypto_svc.get_solana_token_chart(tok, interval, limit, db=db, jupiter_client=jupiter)
                except Exception as exc:
                    raise HTTPException(502, str(exc)) from exc
            if tok.get('binance_symbol'):
                try:
                    return crypto_svc.get_perp_chart(tok['binance_symbol'], interval, limit)
                except Exception:
                    try:
                        return crypto_svc.get_solana_token_chart(tok, interval, limit, db=db, jupiter_client=jupiter)
                    except Exception as exc:
                        raise HTTPException(502, str(exc)) from exc

        # 2. TradFi / Config universe symbol (e.g. AAPL, NVDA, SAP.DE, GC=F, SPY, BTC-USD)
        if sym_upper in uni_syms:
            if sym_upper in ('BTC-USD', 'ETH-USD', 'SOL-USD'):
                perp_sym = sym_upper.replace('-USD', 'USDT')
                try:
                    return crypto_svc.get_perp_chart(perp_sym, interval, limit)
                except Exception:
                    pass
            try:
                live_q = live_engine.get_live_map().get(sym_upper)
                return crypto_svc.get_tradfi_chart(sym_upper, db, interval=interval, live_quote=live_q)
            except Exception as exc:
                raise HTTPException(404, str(exc)) from exc

        # 3. Direct Binance USDT-M perp symbol (e.g. SOLUSDT, BTCUSDT, JUPUSDT)
        try:
            return crypto_svc.get_perp_chart(sym_upper, interval, limit)
        except Exception as exc:
            raise HTTPException(502, str(exc)) from exc

    # --- Jupiter Exchange API Proxy & Wallet RPC ---

    @app.get('/api/jupiter/registry')
    def jupiter_registry(category: str | None = None):
        return {
            'tokens': jupiter.get_registry_with_prices(db, category=category),
            'has_api_key': bool(jupiter.get_api_key()),
            'updated': now(),
        }

    @app.get('/api/jupiter/search')
    def jupiter_search(query: str = ''):
        return {'tokens': jupiter.search_tokens(query)}

    @app.get('/api/jupiter/shield')
    def jupiter_shield(mints: str = ''):
        mint_list = [m.strip() for m in mints.split(',') if m.strip()]
        return jupiter.get_shield(mint_list)

    @app.get('/api/jupiter/quote')
    def jupiter_quote(
        input_mint: str,
        output_mint: str,
        amount: int = Query(gt=0),
        taker: str | None = None,
        api_key: str | None = None,
    ):
        try:
            return jupiter.get_quote(input_mint, output_mint, amount, taker=taker, api_key_override=api_key)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, error(exc)) from exc

    @app.post('/api/jupiter/execute')
    def jupiter_execute(body: JupiterExecuteRequest):
        try:
            res = jupiter.execute_order(body.signed_transaction, body.request_id, api_key_override=body.api_key)
            if res.get('status') == 'Success' and body.input_mint and body.output_mint and body.input_amount:
                log_live_trade(db, {
                    'input_mint': body.input_mint,
                    'output_mint': body.output_mint,
                    'input_symbol': body.input_symbol or '',
                    'output_symbol': body.output_symbol or '',
                    'input_amount': body.input_amount,
                    'output_amount': body.output_amount or 0.0,
                    'usd_value': body.usd_value,
                    'price_impact_pct': body.price_impact_pct,
                    'fee_bps': body.fee_bps,
                    'route': body.route or 'Jupiter Ultra v1',
                    'tx_signature': res.get('signature'),
                    'wallet': body.wallet,
                })
            return res
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, error(exc)) from exc

    @app.get('/api/jupiter/balances/{wallet}')
    def jupiter_balances(wallet: str, rpc_url: str | None = None):
        try:
            return jupiter.get_wallet_balances(wallet, rpc_url=rpc_url)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, error(exc)) from exc

    @app.get('/api/jupiter/settings')
    def jupiter_settings():
        key = jupiter.get_api_key()
        masked = (key[:4] + '…' + key[-4:]) if len(key) > 8 else ('***' if key else '')
        return {
            'has_api_key': bool(key),
            'masked_api_key': masked,
            'solana_rpc_url': jupiter.get_solana_rpc(),
        }

    @app.post('/api/jupiter/settings')
    def update_jupiter_settings(body: JupiterSettingsRequest):
        config.update_field('jupiter_api_key', body.jupiter_api_key.strip())
        rpc = body.solana_rpc_url.strip() or 'https://api.mainnet-beta.solana.com'
        config.update_field('solana_rpc_url', rpc)
        return jupiter_settings()

    # --- Quantitative Signals & Paper/Live Trading ---

    @app.get('/api/signals')
    def api_signals(symbol: str | None = None):
        active_chart = None
        if symbol:
            sym = symbol.strip().upper()
            if sym.endswith('USDT'):
                try:
                    active_chart = crypto_svc.get_perp_chart(sym, '15m', 80)
                except Exception:
                    active_chart = None
        return generate_signals(db, crypto_svc, jupiter, active_perp_chart=active_chart)

    @app.get('/api/trading/paper/account')
    def paper_account():
        return get_paper_account(db, jupiter)

    @app.post('/api/trading/paper/swap')
    def paper_swap(body: PaperSwapRequest):
        try:
            return execute_paper_swap(
                db,
                jupiter,
                input_mint=body.input_mint,
                output_mint=body.output_mint,
                ui_amount=body.ui_amount,
                input_symbol=body.input_symbol,
                output_symbol=body.output_symbol,
                note=body.note,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, error(exc)) from exc

    @app.post('/api/trading/paper/reset')
    def paper_reset():
        return reset_paper_account(db, jupiter)

    @app.get('/api/trading/trades')
    def trading_trades(mode: str = 'all', limit: int = 50):
        return {'trades': list_trades(db, mode=mode, limit=limit)}

    @app.post('/api/trading/trades/log')
    def trading_log_live(body: LiveTradeLogRequest):
        try:
            return log_live_trade(db, body.model_dump())
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    # --- Atlas Terminal & Pulse Unified Endpoints ---

    @app.get('/api/status')
    def status():
        return {
            'status': 'ok',
            'initial': jobs.initial,
            'progress': {k: db.get('progress', k, 'Atlas Terminal') for k in jobs.locks},
            'scheduler': db.get('progress', 'scheduler', 'APScheduler'),
            'time': now(),
            'market_open': market_open(),
            'live_clients': live_engine.client_count(),
            'last_tick': live_engine.last_tick,
        }

    @app.get('/api/universe')
    def get_universe():
        return universe()

    @app.get('/api/markets')
    def get_markets():
        tickers = universe()
        symbols = [t['symbol'] for t in tickers]
        prices_map = db.get_many('prices', symbols, 'Yahoo Finance · yfinance')
        inst_map = db.get_many('instrument', symbols, 'Yahoo Finance')
        summaries = {}
        universe_rows = []
        for t in tickers:
            sym = t['symbol']
            summary = quote_summary(
                sym,
                include_spark=True,
                price_rec=prices_map.get(sym),
                inst_rec=inst_map.get(sym),
                ticker=t,
            )
            summary['trade_symbol'] = resolve_trade_token(sym)['symbol'] if sym in TOKENS_BY_SYMBOL or sym.endswith('-USD') or sym in (
                'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'SPY', 'QQQ', 'GC=F'
            ) else None
            summaries[sym] = summary
            universe_rows.append(summary)
        market_rows = [summaries[s] for s in MARKETS if s in summaries]
        return {'markets': market_rows, 'universe': universe_rows}

    @app.get('/api/bootstrap')
    def bootstrap():
        return {
            'universe': universe(),
            'markets': get_markets(),
            'macro_summary': build_macro(mode='summary'),
            'status': status(),
            'alerts_unread': ext.alert_view(db)['unread'],
        }

    @app.get('/api/quote/{symbol}')
    def quote(symbol: str):
        t = item(symbol)
        sym = t['symbol']
        rec = pr(sym)
        bench_rec = pr('URTH')
        p = price_series(rec)
        w = price_series(bench_rec)
        rows = rec['data'] or []
        stats = {}
        comparison = {'error': 'Keine gemeinsamen Kursdaten für 1 Jahr'}

        if len(p):
            frame = pd.DataFrame(rows)
            frame['ma50'] = p.rolling(50).mean().to_numpy()
            frame['ma200'] = p.rolling(200).mean().to_numpy()
            rows = frame.astype(object).where(pd.notna(frame), None).to_dict('records')
            window = p.loc[p.index >= p.index[-1] - pd.DateOffset(years=1)]
            recent = [x for x in rows if pd.Timestamp(x['date']) >= window.index[0]]
            highs = [x['high'] for x in recent if x.get('high') is not None]
            lows = [x['low'] for x in recent if x.get('low') is not None]
            high52 = max(highs) if highs else None
            low52 = min(lows) if lows else None
            latest_close = rows[-1].get('close') if rows else None
            if (
                high52 is not None
                and low52 is not None
                and high52 > low52
                and latest_close is not None
            ):
                pos = (float(latest_close) - float(low52)) / (float(high52) - float(low52)) * 100.0
                high52_pos = max(0.0, min(100.0, pos))
            else:
                high52_pos = None
            stats = {'high52': high52, 'low52': low52, 'high52_pos': high52_pos}

            pair = pd.concat([p, w], axis=1, join='inner').dropna()
            if len(pair) > 1:
                end = pair.index[-1]
                start = end - pd.DateOffset(years=1)
                base = pair.loc[pair.index <= start]
                if len(base) and (start - base.index[-1]).days <= 7:
                    ret = (pair.iloc[-1] / base.iloc[-1] - 1) * 100
                    comparison = {
                        'title': float(ret.iloc[0]),
                        'world': float(ret.iloc[1]),
                        'beat': bool(ret.iloc[0] > ret.iloc[1]),
                        'start': base.index[-1].date().isoformat(),
                        'end': end.date().isoformat(),
                    }

        return {
            'summary': quote_summary(sym, price_rec=rec, ticker=t),
            'prices': {**rec, 'data': rows or None},
            'stats': stats,
            'comparison': comparison,
            'benchmark': {k: v for k, v in bench_rec.items() if k != 'data'},
        }

    @app.get('/api/fundamentals/{symbol}')
    def fundamentals(symbol: str):
        t = item(symbol)
        if t['type'] != 'Aktie':
            return {
                'data': {'applicable': False},
                'updated': None,
                'source': 'Nicht anwendbar',
                'error': None,
            }
        source = 'SEC EDGAR' if t['region'] == 'US' else 'Yahoo Finance'
        return db.get('fundamentals', t['symbol'], source)

    @app.get('/api/news/{symbol}')
    def news(symbol: str):
        rec = db.get('news', item(symbol)['symbol'], 'Yahoo Finance / Google News RSS / FinBERT')
        scores = [
            x['sentiment']['value']
            for x in rec['data'] or []
            if 'value' in x.get('sentiment', {})
        ]
        return {
            **rec,
            'average': sum(scores) / len(scores) if scores else None,
            'scored': len(scores),
        }

    @app.get('/api/macro')
    def macro(
        mode: Literal['full', 'summary'] = 'full',
        years: Annotated[int | None, Query(ge=1, le=100)] = None,
    ):
        return build_macro(mode=mode, years=years)

    @app.get('/api/risk')
    def risk(symbols: str = 'AAPL,SAP.DE,SPY,URTH'):
        ss = list(dict.fromkeys(s.upper() for s in symbols.split(',') if s))
        spy_rec = pr('SPY')
        world_rec = pr('URTH')
        spy = price_series(spy_rec)
        world = price_series(world_rec)
        prices_map = db.get_many('prices', ss, 'Yahoo Finance · yfinance')
        inst_map = db.get_many('instrument', ss)
        rf_usd = last('DGS3MO')
        rf_eur = last('ECBDFR')
        result = []
        valid = {}

        for sym in ss:
            item(sym)
            rec = prices_map[sym]
            p = price_series(rec)
            meta = inst_map[sym]['data'] or {}
            cur = meta.get('currency')
            rf = rf_usd if cur == 'USD' else rf_eur if cur == 'EUR' else None
            m = metrics(p, rf / 100 if rf is not None else None, spy, world) if len(returns(p)) == 252 else None
            if m:
                valid[sym] = p
                if len(returns(spy)) < 252:
                    m['beta_spy'] = None
                if len(returns(world)) < 252:
                    m['beta_world'] = None
            warnings = []
            if m and m['sharpe'] is None:
                warnings.append(
                    'Sharpe: risikoloser Zins oder Währung nicht verfügbar'
                    if rf is None
                    else 'Sharpe: Volatilität null'
                )
            for label, key in [('SPY', 'beta_spy'), ('URTH', 'beta_world')]:
                if m and m[key] is None:
                    warnings.append('Beta ' + label + ': Benchmarkdaten/Varianz nicht verfügbar')
            result.append(
                {
                    'symbol': sym,
                    'metrics': m,
                    'currency': cur,
                    'rf': rf,
                    'source': rec['source'] + ' / FRED',
                    'updated': rec['updated'],
                    'error': rec['error'] or (None if m else 'Weniger als 252 Tagesrenditen'),
                    'warnings': warnings,
                }
            )

        return {
            'rows': result,
            'correlation': correlation(valid),
            'benchmark_updates': {'SPY': spy_rec['updated'], 'URTH': world_rec['updated']},
            'rate_updates': {s: ma(s)['updated'] for s in ('DGS3MO', 'ECBDFR')},
        }

    @app.post('/api/refresh')
    def refresh(body: RefreshRequest | None = Body(default=None)):
        req = body or RefreshRequest()
        live_engine.trigger_refresh(req.kind)
        return {'ok': True, 'kind': req.kind}

    @app.post('/api/add')
    def add(body: AddRequest):
        sym = body.symbol.strip().upper()
        if not re.fullmatch(r'[A-Z0-9^=.-]{1,32}', sym):
            return {'ok': False, 'error': 'Ungültiges Tickerformat'}
        if any(t['symbol'] == sym for t in universe()):
            return {'ok': True, 'symbol': sym, 'existing': True}
        try:
            import yfinance as yf

            ticker = yf.Ticker(sym)
            hist = ticker.history(period='5d', auto_adjust=True)
            if hist.empty:
                raise ValueError('Ticker nicht bestätigt: keine Kurse')
            info = ticker.get_info()
            quote_type = info.get('quoteType')
            if quote_type not in ('EQUITY', 'ETF', 'INDEX', 'CURRENCY', 'CRYPTOCURRENCY', 'FUTURE'):
                raise ValueError('Nicht unterstützter Instrumenttyp: ' + str(quote_type))
            if quote_type == 'CRYPTOCURRENCY':
                region = 'CRYPTO'
            elif sym.endswith('.DE') or info.get('exchange') in ('GER', 'FRA'):
                region = 'DE'
            else:
                region = 'US'
            type_map = {
                'EQUITY': 'Aktie',
                'ETF': 'ETF',
                'INDEX': 'Index',
                'CURRENCY': 'Index',
                'CRYPTOCURRENCY': 'Krypto',
                'FUTURE': 'Rohstoff',
            }
            entry = {
                'symbol': sym,
                'name': info.get('longName') or info.get('shortName') or sym,
                'region': region,
                'type': type_map[quote_type],
            }
            if quote_type == 'EQUITY' and region == 'US' and info.get('country') not in ('United States', None):
                raise ValueError('Aktien außerhalb US/DE werden nicht unterstützt')
            config.add(entry)
            sync_universe()

            def _refresh_added():
                workers = [
                    threading.Thread(
                        target=jobs.run,
                        args=(kind,),
                        kwargs={'force': True, 'symbols': [sym]},
                        daemon=True,
                    )
                    for kind in ('prices', 'news', 'fundamentals')
                ]
                for w in workers:
                    w.start()
                for w in workers:
                    w.join()
                if run_live:
                    live_engine.poll_live_once()

            threading.Thread(target=_refresh_added, daemon=True).start()
            return {'ok': True, 'symbol': sym}
        except Exception as exc:
            return {'ok': False, 'error': error(exc)}

    @app.delete('/api/universe/{symbol}')
    def remove_universe_symbol(symbol: str):
        sym = symbol.strip().upper()
        if sym in CORE_SYMBOLS:
            raise HTTPException(
                400,
                'Kern-Referenztitel (SPY, URTH, EURUSD=X) können nicht entfernt werden',
            )
        if not config.remove(sym):
            raise HTTPException(404, 'Ticker nicht im Universum: ' + sym)
        sync_universe()
        return {'ok': True, 'symbol': sym}

    @app.get('/api/portfolio')
    def get_portfolio():
        return ext.portfolio(db)

    @app.post('/api/portfolio')
    def add_holding(body: HoldingRequest):
        t = item(body.symbol)
        if t['type'] not in ext.HOLDING_TYPES:
            raise HTTPException(400, 'Nur Aktien, ETFs, Krypto und Rohstoffe sind als Depotpositionen zulässig')
        with db.connect() as conn:
            conn.execute(
                'INSERT INTO holdings(symbol,quantity,cost_eur,created) VALUES (?,?,?,?)',
                (t['symbol'], body.quantity, body.cost_eur, now()),
            )
        return {'ok': True}

    @app.put('/api/portfolio/{holding_id}')
    def update_holding(holding_id: int, body: HoldingRequest):
        t = item(body.symbol)
        if t['type'] not in ext.HOLDING_TYPES:
            raise HTTPException(400, 'Nur Aktien, ETFs, Krypto und Rohstoffe sind als Depotpositionen zulässig')
        with db.connect() as conn:
            rowcount = conn.execute(
                'UPDATE holdings SET symbol=?,quantity=?,cost_eur=? WHERE id=?',
                (t['symbol'], body.quantity, body.cost_eur, holding_id),
            ).rowcount
            if not rowcount:
                raise HTTPException(404, 'Position nicht gefunden')
        return {'ok': True}

    @app.delete('/api/portfolio/{holding_id}')
    def delete_holding(holding_id: int):
        with db.connect() as conn:
            conn.execute('DELETE FROM holdings WHERE id=?', (holding_id,))
        return {'ok': True}

    @app.get('/api/screener')
    def screener():
        return ext.screen(db, universe(), price_series)

    @app.get('/api/alerts')
    def get_alerts():
        return ext.alert_view(db)

    @app.post('/api/alerts')
    def add_alert(body: AlertRequest):
        t = item(body.symbol)
        q = ext.quote(db, t['symbol'])
        if q['currency'] and q['currency'] != body.currency:
            raise HTTPException(400, 'Schwellenwährung stimmt nicht mit Kurswährung überein')
        with db.connect() as conn:
            conn.execute(
                'INSERT INTO alerts(symbol,direction,target,currency,created) VALUES (?,?,?,?,?)',
                (t['symbol'], body.direction, body.target, body.currency, now()),
            )
        ext.evaluate_alerts(db)
        return {'ok': True}

    @app.post('/api/alerts/{alert_id}/ack')
    def acknowledge_alert(alert_id: int):
        with db.connect() as conn:
            conn.execute(
                'UPDATE alerts SET acknowledged=? WHERE id=? AND triggered IS NOT NULL',
                (now(), alert_id),
            )
        return {'ok': True}

    @app.delete('/api/alerts/{alert_id}')
    def delete_alert(alert_id: int):
        with db.connect() as conn:
            conn.execute('DELETE FROM alerts WHERE id=?', (alert_id,))
        return {'ok': True}

    @app.get('/api/calendar')
    def calendar(days: int = 30):
        if not 1 <= days <= 90:
            raise HTTPException(400, 'Zeitraum muss zwischen 1 und 90 Tagen liegen')
        return ext.calendar_view(db, days)

    @app.get('/api/feed')
    def feed(
        category: Literal['for-you', 'movers', 'news', 'macro', 'portfolio', 'calendar', 'crypto', 'xstocks'] = 'for-you',
    ):
        return build_feed(
            db,
            universe(),
            live_engine.get_live_map(),
            category=category,
            crypto_service=crypto_svc if category in ('crypto', 'xstocks') else None,
            jupiter_client=jupiter if category in ('crypto', 'xstocks') else None,
        )

    @app.get('/api/ticker/{symbol}')
    def ticker_detail(symbol: str):
        t = item(symbol)
        try:
            detail = build_ticker_detail(db, t['symbol'], live_engine.get_live_map())
        except (KeyError, ValueError) as exc:
            raise HTTPException(404, str(exc)) from exc
        if detail is None:
            raise HTTPException(404, 'Ticker nicht im Universum: ' + symbol)
        return detail

    @app.get('/api/stream')
    async def stream(request: Request, once: bool = False):
        async def event_generator():
            hello_data = {
                'time': now(),
                'market_open': market_open(),
                'live_map': live_engine.get_live_map(),
                'alerts_unread': ext.alert_view(db)['unread'],
            }
            yield _sse_frame('hello', hello_data)
            if once:
                return

            loop = asyncio.get_running_loop()
            queue = live_engine.subscribe(loop)
            try:
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        msg = await asyncio.wait_for(queue.get(), timeout=15.0)
                        ev = msg.get('event', 'message')
                        data = msg.get('data', {})
                        yield _sse_frame(ev, data)
                    except asyncio.TimeoutError:
                        if await request.is_disconnected():
                            break
                        yield _sse_frame('heartbeat', {'time': now()})
            finally:
                live_engine.unsubscribe(loop, queue)

        return StreamingResponse(
            event_generator(),
            media_type='text/event-stream',
            headers={
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no',
            },
        )

    static_dir = ROOT / 'static'
    static_dir.mkdir(parents=True, exist_ok=True)
    app.mount('/static', StaticFiles(directory=static_dir), name='static')
    return app


app = create_app(
    db_path=os.environ.get('ATLAS_DB'),
    config_path=os.environ.get('ATLAS_NO_JOBS_CFG') or None,
    run_jobs=os.environ.get('ATLAS_NO_JOBS') != '1',
    run_live=os.environ.get('ATLAS_NO_JOBS') != '1',
)
