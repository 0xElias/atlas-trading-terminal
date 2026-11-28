"""SQLite persistence with thread-local connections, read caches, and YAML config."""

import copy
import json
import os
import re
import sqlite3
import threading
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml

ROOT = Path(__file__).resolve().parents[1]
BERLIN = ZoneInfo('Europe/Berlin')
_MISSING_ERROR = 'Noch kein Datenabruf abgeschlossen'


def now():
    """Return the current Berlin timestamp in ISO-8601 seconds format."""
    return datetime.now(BERLIN).isoformat(timespec='seconds')


def _copy_record(rec):
    """Return a shallow-safe copy of a cached record dict."""
    data = rec['data']
    if isinstance(data, dict):
        data = dict(data)
    elif isinstance(data, list):
        data = list(data)
    return {
        'data': data,
        'updated': rec['updated'],
        'source': rec['source'],
        'error': rec['error'],
    }


def _copy_score(value):
    """Return a shallow-safe copy of a cached sentiment score."""
    return dict(value) if isinstance(value, dict) else value


class Store:
    """Thread-safe SQLite backing store with thread-local connections and memory caches."""

    def __init__(self, path):
        self.path = str(path)
        self._local = threading.local()
        self._conns = set()
        self._conns_lock = threading.Lock()
        self._generation = 0
        self._cache = {}
        self._scores_cache = {}
        self._cache_lock = threading.Lock()
        with self.connect() as c:
            c.executescript(
                '''
                CREATE TABLE IF NOT EXISTS records (
                    kind TEXT,
                    key TEXT,
                    payload TEXT,
                    updated TEXT,
                    source TEXT,
                    error TEXT,
                    PRIMARY KEY (kind, key)
                );
                CREATE TABLE IF NOT EXISTS scores (
                    key TEXT PRIMARY KEY,
                    payload TEXT
                );
                '''
            )

    def connect(self):
        """Return the current thread's SQLite connection, creating it on first use."""
        gen = self._generation
        conn = getattr(self._local, 'conn', None)
        conn_gen = getattr(self._local, 'gen', -1)
        if conn is not None and conn_gen == gen:
            return conn
        conn = sqlite3.connect(self.path, timeout=30, check_same_thread=False)
        for pragma in (
            'PRAGMA busy_timeout=30000',
            'PRAGMA journal_mode=WAL',
            'PRAGMA synchronous=NORMAL',
            'PRAGMA temp_store=MEMORY',
            'PRAGMA cache_size=-16000',
        ):
            conn.execute(pragma)
        with self._conns_lock:
            self._conns.add(conn)
            current_gen = self._generation
        self._local.conn = conn
        self._local.gen = current_gen
        return conn

    def close(self):
        """Close and clear all tracked SQLite connections."""
        with self._conns_lock:
            self._generation += 1
            conns = list(self._conns)
            self._conns.clear()
        for conn in conns:
            try:
                conn.close()
            except sqlite3.Error:
                pass
        if hasattr(self._local, 'conn'):
            delattr(self._local, 'conn')
        if hasattr(self._local, 'gen'):
            delattr(self._local, 'gen')

    def invalidate(self):
        """Clear all in-memory read caches."""
        with self._cache_lock:
            self._cache.clear()
            self._scores_cache.clear()

    def put(self, kind, key, data, source, error=None):
        """Persist a record to SQLite and update the in-memory cache."""
        updated = now()
        payload = json.dumps(data, ensure_ascii=False, allow_nan=False)
        with self.connect() as c:
            c.execute(
                'INSERT OR REPLACE INTO records VALUES (?, ?, ?, ?, ?, ?)',
                (kind, key, payload, updated, source, error),
            )
        rec = {
            'data': json.loads(payload),
            'updated': updated,
            'source': source,
            'error': error,
        }
        with self._cache_lock:
            self._cache[(kind, key)] = rec

    def get(self, kind, key, source=''):
        """Fetch a record from memory cache or SQLite, returning a safe copy."""
        with self._cache_lock:
            hit = self._cache.get((kind, key))
            if hit is not None:
                return _copy_record(hit)
        with self.connect() as c:
            row = c.execute(
                'SELECT payload, updated, source, error FROM records WHERE kind=? AND key=?',
                (kind, key),
            ).fetchone()
        if not row:
            return dict(data=None, updated=None, source=source, error=_MISSING_ERROR)
        rec = {
            'data': json.loads(row[0]),
            'updated': row[1],
            'source': row[2],
            'error': row[3],
        }
        with self._cache_lock:
            self._cache[(kind, key)] = rec
            return _copy_record(rec)

    def get_many(self, kind, keys, default_source=''):
        """Fetch multiple records of a kind using cache first and batched SQLite lookups."""
        ordered = list(dict.fromkeys(keys))
        if not ordered:
            return {}
        out = {}
        missing = []
        with self._cache_lock:
            for key in ordered:
                hit = self._cache.get((kind, key))
                if hit is not None:
                    out[key] = _copy_record(hit)
                else:
                    missing.append(key)
        if missing:
            fetched = {}
            with self.connect() as c:
                for start in range(0, len(missing), 500):
                    chunk = missing[start:start + 500]
                    placeholders = ','.join('?' for _ in chunk)
                    rows = c.execute(
                        f'SELECT key, payload, updated, source, error FROM records '
                        f'WHERE kind=? AND key IN ({placeholders})',
                        (kind, *chunk),
                    ).fetchall()
                    for k, payload, updated, src, err in rows:
                        fetched[k] = {
                            'data': json.loads(payload),
                            'updated': updated,
                            'source': src,
                            'error': err,
                        }
            if fetched:
                with self._cache_lock:
                    for k, rec in fetched.items():
                        self._cache[(kind, k)] = rec
                        out[k] = _copy_record(rec)
        for key in ordered:
            if key not in out:
                out[key] = dict(
                    data=None,
                    updated=None,
                    source=default_source,
                    error=_MISSING_ERROR,
                )
        return out

    def score(self, key):
        """Return a cached FinBERT score dict for key, or None if absent."""
        with self._cache_lock:
            hit = self._scores_cache.get(key)
            if hit is not None:
                return _copy_score(hit)
        with self.connect() as c:
            row = c.execute('SELECT payload FROM scores WHERE key=?', (key,)).fetchone()
        if not row:
            return None
        val = json.loads(row[0])
        with self._cache_lock:
            self._scores_cache[key] = val
            return _copy_score(val)

    def scores_many(self, keys):
        """Fetch multiple cached FinBERT scores in batch."""
        ordered = list(dict.fromkeys(keys))
        if not ordered:
            return {}
        out = {}
        missing = []
        with self._cache_lock:
            for key in ordered:
                hit = self._scores_cache.get(key)
                if hit is not None:
                    out[key] = _copy_score(hit)
                else:
                    missing.append(key)
        if missing:
            fetched = {}
            with self.connect() as c:
                for start in range(0, len(missing), 500):
                    chunk = missing[start:start + 500]
                    placeholders = ','.join('?' for _ in chunk)
                    rows = c.execute(
                        f'SELECT key, payload FROM scores WHERE key IN ({placeholders})',
                        chunk,
                    ).fetchall()
                    for k, payload in rows:
                        fetched[k] = json.loads(payload)
            if fetched:
                with self._cache_lock:
                    for k, val in fetched.items():
                        self._scores_cache[k] = val
                        out[k] = _copy_score(val)
        return out

    def cache_score(self, key, value):
        """Persist a FinBERT score dict and update the in-memory score cache."""
        payload = json.dumps(value, allow_nan=False)
        with self.connect() as c:
            c.execute('INSERT OR REPLACE INTO scores VALUES (?, ?)', (key, payload))
        with self._cache_lock:
            self._scores_cache[key] = json.loads(payload)


class Config:
    """Thread-safe YAML configuration reader/writer with stat-keyed caching."""

    def __init__(self, path=ROOT / 'config.yaml'):
        self.path = Path(path)
        self.lock = threading.RLock()
        self._cached = None
        self._cached_stat = None

    def _stat_key(self):
        st = self.path.stat()
        return (st.st_mtime_ns, st.st_size)

    def _write_atomic(self, text, parsed):
        temp = self.path.with_suffix('.tmp')
        temp.write_text(text, encoding='utf-8')
        os.replace(temp, self.path)
        self._cached = copy.deepcopy(parsed)
        self._cached_stat = self._stat_key()

    def read(self):
        """Read config.yaml, returning a cached copy while file stat is unchanged."""
        with self.lock:
            stat_key = self._stat_key()
            if self._cached is not None and self._cached_stat == stat_key:
                return copy.deepcopy(self._cached)
            parsed = yaml.safe_load(self.path.read_text(encoding='utf-8'))
            self._cached = copy.deepcopy(parsed)
            self._cached_stat = stat_key
            return copy.deepcopy(parsed)

    def update_field(self, key, value):
        """Atomically update a top-level scalar field in config.yaml while preserving formatting."""
        with self.lock:
            current = self.read()
            raw = self.path.read_text(encoding='utf-8')
            dumped_val = yaml.safe_dump({key: value}, allow_unicode=True, sort_keys=False).strip()
            pattern = re.compile(rf'^{re.escape(key)}\s*:.*$', re.M)
            if pattern.search(raw):
                data = pattern.sub(lambda _: dumped_val, raw, count=1)
            else:
                lines = raw.splitlines(keepends=True)
                idx = next((i for i, ln in enumerate(lines) if ln.startswith('tickers:')), len(lines))
                lines.insert(idx, dumped_val + '\n')
                data = ''.join(lines)
            try:
                parsed = yaml.safe_load(data)
                if parsed.get(key) != value:
                    raise ValueError('Konfigurationsstruktur')
            except Exception:
                parsed = copy.deepcopy(current)
                parsed[key] = value
                data = '# SEC-Kontakt-E-Mail bitte eintragen.\n' + yaml.safe_dump(
                    parsed, allow_unicode=True, sort_keys=False
                )
            self._write_atomic(data, parsed)
            return True

    def add(self, item):
        """Atomically append a ticker entry to config.yaml if not already present."""
        with self.lock:
            current = self.read()
            if any(t['symbol'] == item['symbol'] for t in current['tickers']):
                return False
            line = yaml.safe_dump(
                item,
                allow_unicode=True,
                default_flow_style=True,
                sort_keys=False,
                width=10000,
            ).strip()
            data = self.path.read_text(encoding='utf-8').rstrip() + '\n  - ' + line + '\n'
            try:
                parsed = yaml.safe_load(data)
                if parsed['tickers'][-1] != item:
                    raise ValueError('Konfigurationsstruktur')
            except Exception:
                parsed = copy.deepcopy(current)
                parsed['tickers'].append(item)
                data = '# SEC-Kontakt-E-Mail bitte eintragen.\n' + yaml.safe_dump(
                    parsed, allow_unicode=True, sort_keys=False
                )
            self._write_atomic(data, parsed)
            return True

    def remove(self, symbol):
        """Atomically remove a ticker matching symbol.upper() from config.yaml."""
        target = symbol.strip().upper()
        with self.lock:
            current = self.read()
            if not any(t['symbol'].upper() == target for t in current['tickers']):
                return False
            raw = self.path.read_text(encoding='utf-8')
            pattern = re.compile(
                rf'^\s*-\s*\{{[^}}]*\bsymbol\s*:\s*[\'"]?{re.escape(target)}[\'"]?\s*(?:,|\}})',
                re.IGNORECASE,
            )
            lines = raw.splitlines(keepends=True)
            filtered = [ln for ln in lines if not pattern.match(ln)]
            data = ''.join(filtered)
            try:
                if len(filtered) == len(lines):
                    raise ValueError('Mehrzeiliger Eintrag')
                parsed = yaml.safe_load(data)
                expected = [t for t in current['tickers'] if t['symbol'].upper() != target]
                if parsed.get('tickers') != expected:
                    raise ValueError('Konfigurationsstruktur')
            except Exception:
                parsed = copy.deepcopy(current)
                parsed['tickers'] = [
                    t for t in parsed['tickers'] if t['symbol'].upper() != target
                ]
                data = '# SEC-Kontakt-E-Mail bitte eintragen.\n' + yaml.safe_dump(
                    parsed, allow_unicode=True, sort_keys=False
                )
            self._write_atomic(data, parsed)
            return True
