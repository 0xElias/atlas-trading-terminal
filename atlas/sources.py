"""Data ingestion jobs, external provider clients, and FinBERT batch scoring."""

import hashlib
import io
import logging
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlparse

import pandas as pd
import requests
from requests.adapters import HTTPAdapter

from .edgar import parse_companyfacts, parse_filings
from .store import BERLIN

LOG = logging.getLogger('atlas')

SERIES = {
    'DFF': 'Fed-Zins',
    'DGS3MO': 'US 3M',
    'DGS2': 'US 2J',
    'DGS10': 'US 10J',
    'CPIAUCSL': 'Verbraucherpreise USA',
    'UNRATE': 'Arbeitslosigkeit USA',
    'ECBDFR': 'EZB-Einlagezins',
    'IRLTLT01DEM156N': 'Bund 10J',
    'CP0000EZ19M086NEST': 'HVPI Eurozone',
    'LRHUTTTTDEM156S': 'Arbeitslosigkeit DE',
}

_HTTP = requests.Session()
_HTTP_ADAPTER = HTTPAdapter(pool_connections=16, pool_maxsize=16)
_HTTP.mount('https://', _HTTP_ADAPTER)
_HTTP.mount('http://', _HTTP_ADAPTER)

_CIK_TTL_SECONDS = 7 * 86400


def number(v):
    """Convert v to a finite float, or return None."""
    try:
        val = float(v)
        return val if math.isfinite(val) else None
    except (ValueError, TypeError):
        return None


def error(e):
    """Format an exception concisely with its type name."""
    return f'{type(e).__name__}: {e}'


def safe_url(s):
    """Return s if it is an http/https URL, else None."""
    return s if isinstance(s, str) and urlparse(s).scheme in ('http', 'https') else None


def stamp(x):
    """Normalize a unix timestamp or date string into a Berlin ISO-8601 timestamp."""
    try:
        if isinstance(x, (int, float)):
            d = datetime.fromtimestamp(x, timezone.utc)
        else:
            try:
                d = datetime.fromisoformat(str(x).replace('Z', '+00:00'))
            except ValueError:
                d = parsedate_to_datetime(str(x))
        if not d.tzinfo:
            d = d.replace(tzinfo=timezone.utc)
        return d.astimezone(BERLIN).isoformat(timespec='seconds')
    except (ValueError, TypeError, OverflowError):
        return None


def price_rows(frame):
    """Convert an OHLCV DataFrame into a list of validated price dicts."""
    rows = []
    for d, r in frame.iterrows():
        p = number(r.get('Close'))
        if p is not None and p > 0:
            rows.append(
                dict(
                    date=d.date().isoformat(),
                    close=p,
                    open=number(r.get('Open')),
                    high=number(r.get('High')),
                    low=number(r.get('Low')),
                    volume=number(r.get('Volume')),
                )
            )
    return rows


def yahoo_news(raw):
    """Parse raw yfinance news payloads into normalized article dicts."""
    out = []
    for x in raw or []:
        c = x.get('content') or x
        if not isinstance(c, dict):
            continue
        p = c.get('provider') or {}
        p = p.get('displayName') if isinstance(p, dict) else p
        url = c.get('canonicalUrl') or c.get('clickThroughUrl') or c.get('link')
        if isinstance(url, dict):
            url = url.get('url')
        lang = str(c.get('language') or x.get('language') or '').lower()
        locale = str(c.get('locale') or x.get('locale') or '').lower()
        if lang.startswith('de') or locale.startswith('de'):
            lang = 'de'
        elif lang.startswith('en') or locale.startswith('en'):
            lang = 'en'
        else:
            lang = 'unknown'
        item = dict(
            title=c.get('title'),
            publisher=p or c.get('publisher'),
            date=stamp(c.get('pubDate') or c.get('providerPublishTime')),
            url=safe_url(url),
            source='Yahoo',
            lang=lang,
        )
        if item['title'] and item['date'] and item['url']:
            out.append(item)
    return out


def google_news(name, lang, instrument_type='Aktie'):
    """Fetch and parse Google News RSS headlines for an instrument name and language."""
    import feedparser

    if instrument_type == 'Krypto':
        suffix = ' Krypto' if lang == 'de' else ' crypto'
    elif instrument_type == 'Rohstoff':
        suffix = ' Kurs' if lang == 'de' else ' price'
    else:
        suffix = ' Aktie' if lang == 'de' else ' stock'

    params = {
        'q': name + suffix,
        'hl': 'de' if lang == 'de' else 'en-US',
        'gl': 'DE' if lang == 'de' else 'US',
        'ceid': 'DE:de' if lang == 'de' else 'US:en',
    }
    r = _HTTP.get('https://news.google.com/rss/search', params=params, timeout=15)
    r.raise_for_status()
    feed = feedparser.parse(r.content)
    if feed.bozo and not feed.entries:
        raise ValueError(str(feed.bozo_exception))
    out = []
    for e in feed.entries:
        pub = e.get('source', {}).get('title')
        title = e.get('title', '')
        if pub and title.endswith(' - ' + pub):
            title = title[:-len(pub) - 3]
        elif ' - ' in title and not pub:
            title, pub = title.rsplit(' - ', 1)
        item = dict(
            title=title,
            publisher=pub,
            date=stamp(e.get('published')),
            url=safe_url(e.get('link')),
            source='Google News',
            lang=lang,
        )
        if item['title'] and item['date'] and item['url']:
            out.append(item)
    if not out:
        raise ValueError('Keine RSS-Schlagzeilen gefunden')
    return out


def dedupe(items):
    """Deduplicate news items by normalized title and URL, returning the 10 newest."""
    seen = set()
    urls = set()
    out = []
    for x in sorted(items, key=lambda v: v['date'], reverse=True):
        key = re.sub(r'[^\w]+', ' ', x['title'].casefold()).strip()
        if key in seen or x['url'] in urls:
            continue
        seen.add(key)
        urls.add(x['url'])
        out.append(x)
    return out[:10]


class SEC:
    """Rate-limited SEC EDGAR client with cached ticker-to-CIK mapping."""

    def __init__(self, email, store=None):
        if not email:
            LOG.warning(
                'SEC-Kontakt-E-Mail fehlt; bitte config.yaml bearbeiten. '
                'Generische Adresse wird verwendet.'
            )
        self.headers = {
            'User-Agent': 'Atlas Terminal private research ' + (email or 'contact@example.com'),
            'Accept-Encoding': 'gzip, deflate',
        }
        self.store = store
        self.session = requests.Session()
        self.session.headers.update(self.headers)
        self.lock = threading.Lock()
        self._map_lock = threading.Lock()
        self.last = 0.0
        self.mapping = None

    def get(self, url):
        """Perform a rate-limited JSON GET request against SEC EDGAR."""
        with self.lock:
            time.sleep(max(0.0, 0.21 - (time.monotonic() - self.last)))
            self.last = time.monotonic()
            r = self.session.get(url, timeout=20)
            r.raise_for_status()
            return r.json()

    def cik(self, symbol):
        """Resolve a ticker symbol to its 10-digit zero-padded SEC CIK."""
        with self._map_lock:
            if self.mapping is None:
                cached = None
                if self.store is not None:
                    rec = self.store.get('meta', 'sec_cik_map', 'SEC EDGAR')
                    if rec['error'] is None and isinstance(rec['data'], dict) and rec['updated']:
                        try:
                            age = (
                                datetime.now(BERLIN) - datetime.fromisoformat(rec['updated'])
                            ).total_seconds()
                            if age < _CIK_TTL_SECONDS:
                                cached = rec['data']
                        except ValueError:
                            cached = None
                if cached is not None:
                    self.mapping = cached
                else:
                    raw = self.get('https://www.sec.gov/files/company_tickers.json')
                    self.mapping = {
                        v['ticker'].upper(): str(v['cik_str']).zfill(10)
                        for v in raw.values()
                    }
                    if self.store is not None:
                        self.store.put('meta', 'sec_cik_map', self.mapping, 'SEC EDGAR')
        c = self.mapping.get(symbol.upper().replace('.', '-'))
        if not c:
            raise ValueError('Keine CIK-Zuordnung gefunden')
        return c


class Sentiment:
    """Lazy-loading FinBERT sentiment scorer with SQLite-backed batch cache."""

    def __init__(self, store):
        self.store = store
        self.model = None
        self.failure = None
        self._lock = threading.Lock()

    @staticmethod
    def _cache_key(title):
        return hashlib.sha256(('ProsusAI/finbert|' + title).encode()).hexdigest()

    def _ensure_model(self):
        with self._lock:
            if self.model is None and self.failure is None:
                try:
                    from transformers import pipeline

                    self.model = pipeline('text-classification', model='ProsusAI/finbert', device=-1)
                except Exception as e:
                    self.failure = error(e)
            return self.model

    def score_batch(self, items):
        """Score a sequence of news dicts, using SQLite cache before batch FinBERT inference."""
        if not items:
            return []
        out = [None] * len(items)
        en_indices = []
        en_keys = []
        for idx, item in enumerate(items):
            lang = item.get('lang')
            if lang != 'en':
                out[idx] = {
                    'error': (
                        'kein Score (FinBERT versteht nur Englisch)'
                        if lang == 'de'
                        else 'kein Score (Sprache nicht sicher Englisch)'
                    )
                }
            else:
                en_indices.append(idx)
                en_keys.append(self._cache_key(item['title']))

        if not en_indices:
            return out

        hits = self.store.scores_many(en_keys)
        uncached = []
        for idx, key in zip(en_indices, en_keys):
            if key in hits:
                out[idx] = hits[key]
            else:
                uncached.append((idx, key, items[idx]['title']))

        if not uncached:
            return out

        model = self._ensure_model()
        if model is None:
            err_payload = {'error': 'Sentiment nicht verfügbar: ' + str(self.failure)}
            for idx, _, _ in uncached:
                out[idx] = dict(err_payload)
            return out

        titles = [entry[2] for entry in uncached]
        try:
            results = model(titles, truncation=True, max_length=512, batch_size=16)
            for (idx, key, _), result in zip(uncached, results):
                label = result['label'].lower()
                value = {'positive': 1, 'neutral': 0, 'negative': -1}[label]
                scored = {
                    'label': label,
                    'confidence': float(result['score']),
                    'value': value,
                }
                self.store.cache_score(key, scored)
                out[idx] = scored
        except Exception as e:
            err_payload = {'error': 'Sentiment nicht verfügbar: ' + error(e)}
            for idx, _, _ in uncached:
                out[idx] = dict(err_payload)
        return out

    def score(self, item):
        """Score a single news item dict."""
        return self.score_batch([item])[0]


class Jobs:
    """Background data collection coordinator for prices, news, fundamentals, and macro."""

    def __init__(self, store, config):
        self.store = store
        self.config = config
        self.status_lock = threading.Lock()
        self.locks = {
            k: threading.Lock()
            for k in ('prices', 'news', 'fundamentals', 'macro')
        }
        self.sentiment = Sentiment(store)
        self.sec = SEC(config.read().get('sec_email'), store)
        self.initial = False

    def progress(self, kind, done, total):
        """Record job progress for kind in the store."""
        self.store.put('progress', kind, dict(done=done, total=total), 'Atlas Terminal')

    def _is_fresh(self, kind, key, max_age):
        """Return True if a stored record is error-free, non-null, and younger than max_age."""
        rec = self.store.get(kind, key)
        if rec['error'] is not None or rec['data'] is None or not rec['updated']:
            return False
        try:
            age = (datetime.now(BERLIN) - datetime.fromisoformat(rec['updated'])).total_seconds()
            return age < max_age
        except ValueError:
            return False

    def run(self, kind, *, force=True, symbols=None, max_age=None):
        """Run a single job kind under its concurrency lock."""
        with self.locks[kind]:
            try:
                fn = getattr(self, kind)
                if kind == 'macro':
                    fn(force=force, max_age=max_age)
                else:
                    fn(symbols=symbols, force=force, max_age=max_age)
            except Exception as e:
                LOG.exception('%s fehlgeschlagen', kind)
                self.store.put('progress', kind, None, 'Atlas Terminal', error(e))

    def load(self, force=False, market_is_open=None):
        """Run all four collection jobs in parallel with optional TTL skipping."""
        self.initial = True
        ticker_count = len(self.config.read()['tickers'])
        for k in self.locks:
            self.progress(k, 0, len(SERIES) if k == 'macro' else ticker_count)

        ttls = {
            'prices': (900 if market_is_open else 7200) if not force else None,
            'news': 1800 if not force else None,
            'fundamentals': 43200 if not force else None,
            'macro': 21600 if not force else None,
        }
        workers = [
            threading.Thread(
                target=self.run,
                args=(k,),
                kwargs={'force': force, 'max_age': ttls[k]},
                daemon=True,
            )
            for k in self.locks
        ]
        for t in workers:
            t.start()
        for t in workers:
            t.join()
        self.initial = False
        self.store.put('progress', 'initial', {'complete': True}, 'Atlas Terminal')

    def _filter_tickers(self, symbols):
        tickers = self.config.read()['tickers']
        if symbols is None:
            return tickers
        target = {s.upper() for s in symbols}
        return [t for t in tickers if t['symbol'].upper() in target]

    def prices(self, symbols=None, force=True, max_age=None):
        """Download daily adjusted prices and missing currency metadata via yfinance."""
        tickers = self._filter_tickers(symbols)
        all_symbols = [x['symbol'] for x in tickers]
        total = len(all_symbols)
        self.progress('prices', 0, total)
        if total == 0:
            return

        if not force and max_age:
            pending = {s for s in all_symbols if not self._is_fresh('prices', s, max_age)}
            done = total - len(pending)
            if done:
                self.progress('prices', done, total)
            if not pending:
                return
        else:
            pending = set(all_symbols)
            done = 0

        failures = {}
        inst_map = self.store.get_many('instrument', sorted(pending))

        def lookup_currency(sym, meta_data):
            import yfinance as yf

            meta = dict(meta_data)
            try:
                currency = yf.Ticker(sym).fast_info['currency']
                if currency:
                    meta['currency'] = str(currency)
                    meta.pop('currency_error', None)
            except Exception as e:
                meta['currency_error'] = error(e)
            return sym, meta

        for attempt in range(3):
            if not pending:
                break
            try:
                import yfinance as yf

                data = yf.download(
                    sorted(pending),
                    period='5y',
                    interval='1d',
                    auto_adjust=True,
                    group_by='ticker',
                    threads=True,
                    progress=False,
                    timeout=15,
                )
                ready = {}
                need_currency = {}
                for s in sorted(pending):
                    try:
                        frame = data[s] if isinstance(data.columns, pd.MultiIndex) else data
                        rows = price_rows(frame)
                        if not rows:
                            raise ValueError(
                                'Keine adjustierten Schlusskurse von Yahoo Finance erhalten'
                            )
                        meta = dict(inst_map.get(s, {}).get('data') or {})
                        if meta.get('currency'):
                            ready[s] = rows
                        else:
                            need_currency[s] = (rows, meta)
                    except Exception as e:
                        failures[s] = error(e)

                for s, rows in ready.items():
                    self.store.put('prices', s, rows, 'Yahoo Finance · yfinance')
                    pending.discard(s)
                    done += 1
                    self.progress('prices', done, total)

                if need_currency:
                    with ThreadPoolExecutor(max_workers=8) as pool:
                        futs = {
                            pool.submit(lookup_currency, s, meta): (s, rows)
                            for s, (rows, meta) in need_currency.items()
                        }
                        for fut in as_completed(futs):
                            s, rows = futs[fut]
                            _, meta = fut.result()
                            self.store.put('instrument', s, meta, 'Yahoo Finance')
                            inst_map[s] = {'data': meta}
                            self.store.put('prices', s, rows, 'Yahoo Finance · yfinance')
                            pending.discard(s)
                            done += 1
                            self.progress('prices', done, total)
            except Exception as e:
                for s in pending:
                    failures[s] = error(e)
            if pending and attempt < 2:
                time.sleep(2 ** attempt)

        for s in sorted(pending):
            self.store.put(
                'prices',
                s,
                None,
                'Yahoo Finance · yfinance',
                failures.get(s, 'Kein Kurs erhalten'),
            )
            done += 1
            self.progress('prices', done, total)

    def news(self, symbols=None, force=True, max_age=None):
        """Fetch Yahoo/Google News RSS in parallel and score English titles in batch."""
        items = self._filter_tickers(symbols)
        total = len(items)
        self.progress('news', 0, total)
        self.sentiment.failure = None
        if total == 0:
            return

        if not force and max_age:
            stale = [t for t in items if not self._is_fresh('news', t['symbol'], max_age)]
            done = total - len(stale)
            if done:
                self.progress('news', done, total)
            if not stale:
                return
        else:
            stale = items
            done = 0

        def fetch_ticker_news(ticker):
            sym = ticker['symbol']
            collected = []
            errors = []
            try:
                import yfinance as yf

                y = yahoo_news(yf.Ticker(sym).news)
                if not y:
                    raise ValueError('Keine Yahoo-Schlagzeilen')
                collected += y
            except Exception as e:
                errors.append('Yahoo: ' + error(e))
            for lang in (['en', 'de'] if ticker['region'] == 'DE' else ['en']):
                try:
                    collected += google_news(ticker['name'], lang, ticker.get('type', 'Aktie'))
                except Exception as e:
                    errors.append('Google News ' + lang.upper() + ': ' + error(e))
            return sym, dedupe(collected), errors

        fetched = []
        with ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(fetch_ticker_news, t) for t in stale]
            for fut in as_completed(futs):
                fetched.append(fut.result())

        flat_items = [row for _, rows, _ in fetched for row in rows]
        scores = self.sentiment.score_batch(flat_items)
        offset = 0
        for sym, rows, errors in fetched:
            count = len(rows)
            for row, sc in zip(rows, scores[offset:offset + count]):
                row['sentiment'] = sc
            offset += count
            self.store.put(
                'news',
                sym,
                rows or None,
                'Yahoo Finance / Google News RSS / FinBERT',
                '; '.join(errors) or None,
            )
            done += 1
            self.progress('news', done, total)

    def fundamentals(self, symbols=None, force=True, max_age=None):
        """Fetch US (SEC EDGAR) and DE (yfinance) quarterly fundamentals."""
        items = self._filter_tickers(symbols)
        total = len(items)
        self.progress('fundamentals', 0, total)
        if total == 0:
            return

        if not force and max_age:
            stale = [t for t in items if not self._is_fresh('fundamentals', t['symbol'], max_age)]
            done = total - len(stale)
            if done:
                self.progress('fundamentals', done, total)
            if not stale:
                return
        else:
            stale = items
            done = 0

        progress_lock = threading.Lock()

        def advance():
            nonlocal done
            with progress_lock:
                done += 1
                self.progress('fundamentals', done, total)

        us_equities = []
        de_equities = []
        for t in stale:
            if t['type'] != 'Aktie':
                self.store.put('fundamentals', t['symbol'], {'applicable': False}, 'Nicht anwendbar')
                advance()
            elif t['region'] == 'US':
                us_equities.append(t)
            else:
                de_equities.append(t)

        def fetch_us(ticker):
            s = ticker['symbol']
            result = {'applicable': True, 'quarters': None, 'filings': None}
            errors = []
            try:
                cik = self.sec.cik(s)
                try:
                    result['quarters'] = parse_companyfacts(
                        self.sec.get(f'https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json')
                    )
                    if not result['quarters']:
                        raise ValueError('Keine Quartalswerte')
                except Exception as e:
                    errors.append('Companyfacts: ' + error(e))
                try:
                    result['filings'] = parse_filings(
                        self.sec.get(f'https://data.sec.gov/submissions/CIK{cik}.json'), cik
                    )
                    if not result['filings']:
                        raise ValueError('Keine Meldungen')
                except Exception as e:
                    errors.append('Submissions: ' + error(e))
            except Exception as e:
                errors.append(error(e))
            self.store.put('fundamentals', s, result, 'SEC EDGAR', '; '.join(errors) or None)
            advance()

        def fetch_de(ticker):
            import yfinance as yf

            s = ticker['symbol']
            result = {'applicable': True, 'quarters': None, 'filings': None}
            errors = []
            try:
                f = yf.Ticker(s).quarterly_income_stmt
                if f.empty:
                    raise ValueError('Keine Quartalsabschlüsse')
                rows = []
                for d in sorted(f.columns, reverse=True)[:8]:
                    col = f[d]
                    row = {
                        'date': d.date().isoformat(),
                        'revenue': number(col.get('Total Revenue')),
                        'net': number(col.get('Net Income')),
                        'eps': number(col.get('Diluted EPS')),
                        'gross': number(col.get('Gross Profit')),
                        'calculated': [],
                    }
                    for k, n in [('gross_margin', 'gross'), ('net_margin', 'net')]:
                        row[k] = row[n] / row['revenue'] if row[n] is not None and row['revenue'] else None
                        if row[k] is not None:
                            row['calculated'].append(k)
                    rows.append(row)
                result['quarters'] = rows
            except Exception as e:
                errors.append(error(e))
            self.store.put('fundamentals', s, result, 'Yahoo Finance', '; '.join(errors) or None)
            advance()

        def run_us_queue():
            for t in us_equities:
                fetch_us(t)

        with ThreadPoolExecutor(max_workers=4) as pool:
            futs = [pool.submit(fetch_de, t) for t in de_equities]
            if us_equities:
                run_us_queue()
            for fut in as_completed(futs):
                fut.result()

    def macro(self, force=True, max_age=None):
        """Fetch FRED macro series in parallel for the trailing 15-year window."""
        series_keys = list(SERIES)
        total = len(series_keys)
        self.progress('macro', 0, total)

        if not force and max_age:
            stale = [s for s in series_keys if not self._is_fresh('macro', s, max_age)]
            done = total - len(stale)
            if done:
                self.progress('macro', done, total)
            if not stale:
                return
        else:
            stale = series_keys
            done = 0

        cosd = (date.today() - timedelta(days=365 * 15)).isoformat()
        progress_lock = threading.Lock()

        def fetch_series(s):
            nonlocal done
            try:
                r = _HTTP.get(
                    'https://fred.stlouisfed.org/graph/fredgraph.csv',
                    params={'id': s, 'cosd': cosd},
                    timeout=15,
                )
                r.raise_for_status()
                f = pd.read_csv(io.StringIO(r.text))
                d = pd.to_datetime(f.iloc[:, 0], errors='coerce')
                v = pd.to_numeric(f[s], errors='coerce')
                rows = [
                    dict(date=a.date().isoformat(), value=float(b))
                    for a, b in zip(d, v)
                    if pd.notna(a) and number(b) is not None
                ]
                if not rows:
                    raise ValueError('Keine FRED-Beobachtungen')
                self.store.put('macro', s, rows, 'FRED · ' + s)
            except Exception as e:
                msg = error(e)
                LOG.warning('FRED %s fehlgeschlagen: %s', s, msg)
                self.store.put('macro', s, None, 'FRED · ' + s, msg)
            with progress_lock:
                done += 1
                self.progress('macro', done, total)

        with ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(fetch_series, s) for s in stale]
            for fut in as_completed(futs):
                fut.result()
