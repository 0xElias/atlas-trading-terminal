"""Real-time intraday polling and thread-safe SSE fan-out engine."""

import asyncio
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
import logging
import threading
from zoneinfo import ZoneInfo

import pandas as pd

from . import extensions as ext
from .helpers import market_open
from .sources import number
from .store import BERLIN, now

LOG = logging.getLogger('atlas.pulse.live')
_UTC = ZoneInfo('UTC')


def _extract_intraday_points(frame):
    """Extract Berlin-time HH:MM intraday close points and latest timestamp."""
    if frame is None or getattr(frame, 'empty', True) or 'Close' not in frame:
        return [], None
    points = []
    latest_ts = None
    for idx, row in frame.iterrows():
        close = number(row.get('Close'))
        if close is None or close <= 0:
            continue
        dt = idx.to_pydatetime() if hasattr(idx, 'to_pydatetime') else idx
        if not isinstance(dt, datetime):
            continue
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=_UTC)
        ts_berlin = dt.astimezone(BERLIN)
        points.append({'t': ts_berlin.strftime('%H:%M'), 'p': float(close)})
        latest_ts = ts_berlin
    return points, latest_ts


def _frame_for_symbol(data, symbol, single_symbol):
    """Select the symbol OHLCV frame from a yfinance download DataFrame."""
    if data is None or getattr(data, 'empty', True):
        return None
    if not isinstance(data.columns, pd.MultiIndex):
        return data if single_symbol else None
    lvl0 = data.columns.get_level_values(0)
    if symbol in lvl0:
        return data[symbol]
    lvl1 = data.columns.get_level_values(1)
    if symbol in lvl1:
        return data.xs(symbol, axis=1, level=1)
    return None


def _read_fast_info(symbol):
    """Fetch fast_info price, previous close, and currency for a symbol."""
    import yfinance as yf

    fi = yf.Ticker(symbol).fast_info
    last_price = number(fi.get('lastPrice') if hasattr(fi, 'get') else fi['last_price'])
    if last_price is None:
        try:
            last_price = number(fi['last_price'])
        except Exception:
            last_price = None
    prev_close = None
    try:
        prev_close = number(fi.get('previousClose') if hasattr(fi, 'get') else fi['previous_close'])
    except Exception:
        prev_close = None
    if prev_close is None:
        try:
            prev_close = number(fi['previous_close'])
        except Exception:
            prev_close = None
    currency = None
    try:
        currency = fi.get('currency') if hasattr(fi, 'get') else fi['currency']
    except Exception:
        try:
            currency = fi['currency']
        except Exception:
            currency = None
    return {
        'price': last_price if last_price is not None and last_price > 0 else None,
        'prev_close': prev_close if prev_close is not None and prev_close > 0 else None,
        'currency': str(currency) if currency else None,
    }


def _daily_prev_close(daily_rows, live, bar_date_iso):
    """Resolve the prior closing price without comparing a live day against itself."""
    if not daily_rows:
        return None
    latest_daily_date = daily_rows[-1].get('date')
    if live and bar_date_iso and latest_daily_date != bar_date_iso:
        return number(daily_rows[-1].get('close'))
    if len(daily_rows) >= 2:
        return number(daily_rows[-2].get('close'))
    return None


class LiveEngine:
    """Thread-safe intraday quote poller and async SSE subscriber broadcaster."""

    def __init__(self, db, config, jobs, poll_interval=15.0):
        self.db = db
        self.config = config
        self.jobs = jobs
        self.poll_interval = float(poll_interval)
        self._lock = threading.Lock()
        self._live_quotes: dict[str, dict] = {}
        self._subscribers: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = set()
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._init_thread: threading.Thread | None = None
        self.last_tick: str | None = None

    def subscribe(self, loop) -> asyncio.Queue:
        """Register an event-loop queue for SSE events and wake the poll loop."""
        q = asyncio.Queue(maxsize=32)
        with self._lock:
            self._subscribers.add((loop, q))
        self._wake_event.set()
        return q

    def unsubscribe(self, loop, q):
        """Remove a subscriber queue cleanly."""
        with self._lock:
            self._subscribers.discard((loop, q))

    def publish(self, event: str, data: dict):
        """Thread-safely publish an event payload to all active subscriber queues."""
        with self._lock:
            subs = list(self._subscribers)
        payload = {'event': event, 'data': data}
        for loop, q in subs:
            if loop.is_closed():
                self.unsubscribe(loop, q)
                continue

            def _deliver(queue=q, msg=payload):
                if queue.full():
                    try:
                        queue.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                try:
                    queue.put_nowait(msg)
                except asyncio.QueueFull:
                    pass

            try:
                loop.call_soon_threadsafe(_deliver)
            except RuntimeError:
                self.unsubscribe(loop, q)

    def client_count(self) -> int:
        """Return the number of currently subscribed SSE clients."""
        with self._lock:
            return len(self._subscribers)

    def get_live_map(self) -> dict[str, dict]:
        """Return a shallow-safe copy of the latest live quote map."""
        with self._lock:
            return {
                sym: {**quote, 'intraday': list(quote.get('intraday') or [])}
                for sym, quote in self._live_quotes.items()
            }

    def poll_live_once(self) -> dict[str, dict]:
        """Fetch real 5m intraday quotes (with fast_info fallback), update alerts, and publish tick."""
        tickers = self.config.read()['tickers']
        symbols = [t['symbol'] for t in tickers]
        if not symbols:
            self.last_tick = now()
            return {}

        prices_map = self.db.get_many('prices', symbols, 'Yahoo Finance · yfinance')
        inst_map = self.db.get_many('instrument', symbols)

        intraday_by_sym = {}
        try:
            import yfinance as yf

            data = yf.download(
                symbols,
                period='1d',
                interval='5m',
                group_by='ticker',
                threads=True,
                progress=False,
                timeout=12,
            )
            single = len(symbols) == 1
            for sym in symbols:
                frame = _frame_for_symbol(data, sym, single)
                pts, latest_ts = _extract_intraday_points(frame)
                if pts:
                    intraday_by_sym[sym] = (pts, latest_ts)
        except Exception as exc:
            LOG.warning('Intraday yf.download fehlgeschlagen: %s', exc)

        missing_syms = [s for s in symbols if s not in intraday_by_sym]
        fast_by_sym = {}
        if missing_syms:
            with ThreadPoolExecutor(max_workers=8) as pool:
                futs = {pool.submit(_read_fast_info, sym): sym for sym in missing_syms}
                for fut in as_completed(futs):
                    sym = futs[fut]
                    try:
                        fast_by_sym[sym] = fut.result()
                    except Exception:
                        fast_by_sym[sym] = {}

        now_berlin = datetime.now(BERLIN)
        today_berlin = now_berlin.date()
        is_open = market_open(now_berlin)
        tick_stamp = now()
        updated_map = {}

        for sym in symbols:
            daily_rows = prices_map[sym].get('data') or []
            meta = inst_map[sym].get('data') or {}
            pts, latest_ts = intraday_by_sym.get(sym, ([], None))
            fast = fast_by_sym.get(sym, {})

            currency = meta.get('currency') or fast.get('currency')
            is_crypto_24_7 = sym.endswith('-USD')
            if pts and latest_ts is not None:
                price = pts[-1]['p']
                age_sec = (now_berlin - latest_ts).total_seconds()
                live = bool(is_crypto_24_7 or latest_ts.date() == today_berlin or (is_open and age_sec <= 6 * 3600))
                bar_date_iso = latest_ts.date().isoformat()
            elif fast.get('price') is not None:
                price = fast['price']
                live = bool(is_open or is_crypto_24_7)
                bar_date_iso = today_berlin.isoformat() if live else (
                    daily_rows[-1]['date'] if daily_rows else None
                )
            else:
                price = number(daily_rows[-1].get('close')) if daily_rows else None
                live = False
                bar_date_iso = daily_rows[-1]['date'] if daily_rows else None

            prev_close = _daily_prev_close(daily_rows, live, bar_date_iso)
            if prev_close is None:
                prev_close = fast.get('prev_close')

            change = (price - prev_close) if (price is not None and prev_close) else None
            change_pct = (
                (price / prev_close - 1.0) * 100.0
                if (price is not None and prev_close)
                else None
            )

            updated_map[sym] = {
                'symbol': sym,
                'price': price,
                'prev_close': prev_close,
                'change': change,
                'change_pct': change_pct,
                'currency': currency,
                'intraday': pts,
                'live': live,
                'date': bar_date_iso,
                'updated': tick_stamp,
            }

        with self._lock:
            self._live_quotes = {
                sym: {**quote, 'intraday': list(quote['intraday'])}
                for sym, quote in updated_map.items()
            }
        self.last_tick = tick_stamp

        try:
            ext.evaluate_alerts(self.db)
            alerts_unread = ext.alert_view(self.db)['unread']
        except Exception as exc:
            LOG.warning('Alert-Auswertung fehlgeschlagen: %s', exc)
            alerts_unread = 0

        self.publish(
            'tick',
            {
                'time': tick_stamp,
                'market_open': is_open,
                'quotes': list(updated_map.values()),
                'alerts_unread': alerts_unread,
            },
        )
        return updated_map

    def _run_initial_load(self):
        """Warm stale/missing SQLite caches on startup and notify connected clients."""
        try:
            cal_thread = threading.Thread(
                target=ext.refresh_calendar,
                kwargs={'db': self.db, 'force': False, 'max_age': 6 * 3600},
                daemon=True,
            )
            cal_thread.start()
            self.jobs.load(force=False, market_is_open=market_open())
            cal_thread.join(timeout=20.0)
            self.publish('feed_updated', {'kind': 'initial', 'time': now()})
        except Exception as exc:
            LOG.warning('Initialer Datenabruf fehlgeschlagen: %s', exc)

    def _poll_loop(self):
        """Background live polling loop adjusting cadence to connected SSE clients."""
        while not self._stop_event.is_set():
            try:
                self.poll_live_once()
            except Exception:
                LOG.exception('Live-Poll fehlgeschlagen')
            wait_seconds = self.poll_interval if self.client_count() > 0 else 60.0
            self._wake_event.wait(timeout=wait_seconds)
            self._wake_event.clear()

    def start(self):
        """Start background initial data warm-up and live polling threads."""
        self._stop_event.clear()
        self._wake_event.clear()
        if self._init_thread is None or not self._init_thread.is_alive():
            self._init_thread = threading.Thread(target=self._run_initial_load, daemon=True)
            self._init_thread.start()
        if self._thread is None or not self._thread.is_alive():
            self._thread = threading.Thread(target=self._poll_loop, daemon=True)
            self._thread.start()

    def stop(self):
        """Signal background polling to stop and wait briefly for thread exit."""
        self._stop_event.set()
        self._wake_event.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=2.0)

    def trigger_refresh(self, kind='all'):
        """Run a forced refresh in the background, poll live quotes, and notify SSE clients."""
        def _worker():
            try:
                if kind == 'all':
                    cal_thread = threading.Thread(
                        target=ext.refresh_calendar,
                        kwargs={'db': self.db, 'force': True},
                        daemon=True,
                    )
                    cal_thread.start()
                    self.jobs.load(force=True, market_is_open=market_open())
                    cal_thread.join(timeout=20.0)
                elif kind == 'calendar':
                    ext.refresh_calendar(self.db, force=True)
                else:
                    self.jobs.run(kind, force=True)
                self.poll_live_once()
                self.publish('feed_updated', {'kind': kind, 'time': now()})
            except Exception:
                LOG.exception('Refresh (%s) fehlgeschlagen', kind)

        thread = threading.Thread(target=_worker, daemon=True)
        thread.start()
        return thread
