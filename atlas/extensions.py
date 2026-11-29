"""Persistent private holdings, threshold alerts, and database-only screening."""

import math
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import requests

from .risk import returns
from .sources import error
from .store import BERLIN, now

HOLDING_TYPES = ('Aktie', 'ETF', 'Krypto', 'Rohstoff')

CALENDARS = {
    'BLS': (
        'https://www.bls.gov/schedule/news_release/bls.ics',
        'https://www.bls.gov/schedule/',
    ),
    'BEA': (
        'https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics',
        'https://www.bea.gov/news/schedule',
    ),
}

CALENDAR_LINKS = {
    'Fed': 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    'EZB': 'https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html',
    'Eurostat': 'https://ec.europa.eu/eurostat/en/news/euro-indicators/release-calendar',
    'FRED': 'https://fred.stlouisfed.org/releases/calendar?view=week',
}


def parse_ics(text, source):
    """Parse the explicit, non-recurring VEVENTs published by BLS/BEA."""
    if 'BEGIN:VCALENDAR' not in text or 'END:VCALENDAR' not in text:
        raise ValueError('Kein vollständiger iCalendar-Feed')
    text = re.sub(r'\r?\n[ \t]', '', text)
    tzmatch = re.search(r'^X-WR-TIMEZONE:([^\r\n]+)', text, re.M)
    default = ZoneInfo(tzmatch.group(1).strip()) if tzmatch else ZoneInfo('America/New_York')
    events = {}

    def decode(s):
        return re.sub(r'\\([nN,;\\])', lambda m: '\n' if m[1].lower() == 'n' else m[1], s)

    for block in re.findall(r'BEGIN:VEVENT\s*\n(.*?)END:VEVENT', text, re.S):
        p = {}
        for line in block.splitlines():
            if ':' in line:
                k, v = line.split(':', 1)
                p[k.split(';')[0].upper()] = (k, v.strip())
        if p.get('STATUS', ('', ''))[1].upper() == 'CANCELLED':
            continue
        if 'RRULE' in p:
            raise ValueError('Wiederkehrende Termine im Feed werden nicht automatisch extrapoliert')
        if not all(k in p for k in ('SUMMARY', 'DTSTART')):
            raise ValueError('Termin ohne Titel oder Startdatum')
        key, v = p['DTSTART']
        title = decode(p['SUMMARY'][1])
        day_only = bool(re.fullmatch(r'\d{8}', v))
        if day_only:
            dt = datetime.strptime(v, '%Y%m%d')
            date = dt.date().isoformat()
            when = None
        else:
            tz = re.search(r'TZID=([^;]+)', key)
            z = (
                timezone.utc
                if v.endswith('Z')
                else ZoneInfo(tz[1].strip('"'))
                if tz
                else default
            )
            raw = v.rstrip('Z')
            fmt = '%Y%m%dT%H%M%S' if len(raw) == 15 else '%Y%m%dT%H%M'
            dt = datetime.strptime(raw, fmt).replace(tzinfo=z).astimezone(BERLIN)
            date = dt.date().isoformat()
            when = dt.isoformat()
        events[(title, date, when)] = {
            'title': title,
            'date': date,
            'time': when,
            'source': source,
            'url': CALENDARS[source][1],
        }
    if not events:
        raise ValueError('Keine Termine im Feed')
    return sorted(events.values(), key=lambda x: (x['date'], x['time'] or '', x['title']))


def _is_calendar_fresh(db, source, max_age):
    rec = db.get('calendar', source, source)
    if rec['error'] is not None or rec['data'] is None or not rec['updated']:
        return False
    try:
        age = (datetime.now(BERLIN) - datetime.fromisoformat(rec['updated'])).total_seconds()
        return age < max_age
    except ValueError:
        return False


def refresh_calendar(db, force=True, max_age=None):
    """Fetch stale or missing economic release calendars in parallel."""
    stale = [
        (source, url)
        for source, (url, _) in CALENDARS.items()
        if force or not max_age or not _is_calendar_fresh(db, source, max_age)
    ]
    if not stale:
        return

    def fetch(source, url):
        try:
            r = requests.get(
                url,
                timeout=15,
                headers={
                    'User-Agent': 'Atlas Terminal private calendar/3.0',
                    'Accept': 'text/calendar, */*',
                },
            )
            r.raise_for_status()
            db.put('calendar', source, parse_ics(r.text, source), source)
        except Exception as e:
            db.put('calendar', source, None, source, error(e))

    with ThreadPoolExecutor(max_workers=2) as pool:
        futs = [pool.submit(fetch, source, url) for source, url in stale]
        for fut in as_completed(futs):
            fut.result()


def calendar_view(db, days):
    """Return calendar events within the next `days` days alongside source metadata."""
    today = datetime.now(BERLIN).date()
    end = today + timedelta(days=days - 1)
    records = {}
    events = []
    for s in CALENDARS:
        rec = db.get('calendar', s, s)
        records[s] = {k: v for k, v in rec.items() if k != 'data'}
        events.extend(
            x
            for x in rec['data'] or []
            if today.isoformat() <= x['date'] <= end.isoformat()
        )
    return {
        'events': sorted(events, key=lambda x: (x['date'], x['time'] or '', x['title'])),
        'sources': records,
        'links': CALENDAR_LINKS,
        'start': today.isoformat(),
        'end': end.isoformat(),
    }


def initialize(db):
    """Ensure portfolio holdings and alert tables exist."""
    with db.connect() as c:
        c.executescript(
            '''
            CREATE TABLE IF NOT EXISTS holdings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL,
                quantity REAL NOT NULL,
                cost_eur REAL NOT NULL,
                created TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS alerts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL,
                direction TEXT NOT NULL,
                target REAL NOT NULL,
                currency TEXT NOT NULL,
                created TEXT NOT NULL,
                triggered TEXT,
                trigger_price REAL,
                trigger_date TEXT,
                acknowledged TEXT
            );
            '''
        )


def rows(db, table):
    """Return all rows from `holdings` or `alerts` ordered by id."""
    if table not in ('holdings', 'alerts'):
        raise ValueError('Tabelle')
    with db.connect() as c:
        cur = c.execute('SELECT * FROM ' + table + ' ORDER BY id')
        cols = [col[0] for col in cur.description]
        return [dict(zip(cols, row)) for row in cur.fetchall()]


def _quote_from_records(price_rec, inst_rec):
    p = (price_rec['data'] or [])[-1:]
    meta = inst_rec['data'] or {}
    return {
        'price': p[0]['close'] if p and not price_rec['error'] else None,
        'date': p[0]['date'] if p else None,
        'currency': meta.get('currency'),
        'updated': price_rec['updated'],
        'source': price_rec['source'],
        'error': price_rec['error'] or (None if p else 'Kein Kurs'),
    }


def quote(db, s):
    """Return the latest stored quote and currency metadata for symbol `s`."""
    return _quote_from_records(
        db.get('prices', s, 'Yahoo Finance · yfinance'),
        db.get('instrument', s),
    )


def portfolio(db):
    """Compute EUR portfolio valuation, unrealized P&L, and weights from stored quotes."""
    holdings = rows(db, 'holdings')
    syms = ['EURUSD=X'] + [h['symbol'] for h in holdings]
    prices_map = db.get_many('prices', syms, 'Yahoo Finance · yfinance')
    inst_map = db.get_many('instrument', syms)
    fx = _quote_from_records(prices_map['EURUSD=X'], inst_map['EURUSD=X'])

    out = []
    for h in holdings:
        s = h['symbol']
        q = _quote_from_records(prices_map[s], inst_map[s])
        if q['currency'] == 'EUR':
            rate = 1
        elif q['currency'] == 'USD' and fx['price'] and fx['price'] > 0:
            rate = 1 / fx['price']
        else:
            rate = None
        value = h['quantity'] * q['price'] * rate if q['price'] is not None and rate is not None else None
        cost = h['cost_eur']
        gain = value - cost if value is not None else None
        val_err = q['error'] or ('Währung oder EUR/USD nicht verfügbar' if rate is None else None)
        out.append(
            {
                **h,
                **q,
                'value_eur': value,
                'gain_eur': gain,
                'gain_pct': gain / cost * 100 if gain is not None and cost > 0 else None,
                'valuation_error': val_err,
            }
        )

    cost = sum(x['cost_eur'] for x in out)
    complete = all(x['value_eur'] is not None for x in out)
    value = sum(x['value_eur'] for x in out) if complete else None
    for h in out:
        h['weight_pct'] = (
            h['value_eur'] / value * 100 if value and h['value_eur'] is not None else None
        )
    return {
        'holdings': out,
        'cost_eur': cost,
        'value_eur': value,
        'gain_eur': value - cost if value is not None else None,
        'gain_pct': (value - cost) / cost * 100 if value is not None and cost else None,
        'complete': complete,
        'fx': fx,
    }


def evaluate_alerts(db):
    """Trigger any un-triggered price alerts whose currency and threshold match."""
    alerts = [a for a in rows(db, 'alerts') if not a['triggered']]
    if not alerts:
        return
    syms = [a['symbol'] for a in alerts]
    prices_map = db.get_many('prices', syms, 'Yahoo Finance · yfinance')
    inst_map = db.get_many('instrument', syms)
    for a in alerts:
        s = a['symbol']
        q = _quote_from_records(prices_map[s], inst_map[s])
        p = q['price']
        if p is None or q['currency'] != a['currency']:
            continue
        if p >= a['target'] if a['direction'] == 'above' else p <= a['target']:
            with db.connect() as c:
                c.execute(
                    'UPDATE alerts SET triggered=?, trigger_price=?, trigger_date=? '
                    'WHERE id=? AND triggered IS NULL',
                    (now(), p, q['date'], a['id']),
                )


def alert_view(db):
    """Return all alerts enriched with latest quotes and unread count."""
    alerts = rows(db, 'alerts')
    syms = [a['symbol'] for a in alerts]
    prices_map = db.get_many('prices', syms, 'Yahoo Finance · yfinance')
    inst_map = db.get_many('instrument', syms)
    result = []
    for a in alerts:
        s = a['symbol']
        q = _quote_from_records(prices_map[s], inst_map[s])
        err = q['error'] or (
            'Kurswährung fehlt oder stimmt nicht überein' if q['currency'] != a['currency'] else None
        )
        result.append({**a, 'quote': q, 'error': err})
    return {
        'alerts': result,
        'unread': sum(bool(a['triggered'] and not a['acknowledged']) for a in result),
    }


def screen(db, universe, price_series):
    """Screen the configured universe using batched SQLite reads only."""
    syms = [t['symbol'] for t in universe]
    prices_map = db.get_many('prices', syms, 'Yahoo Finance · yfinance')
    inst_map = db.get_many('instrument', syms)
    fund_map = db.get_many('fundamentals', syms)

    out = []
    for t in universe:
        s = t['symbol']
        price_rec = prices_map[s]
        q = _quote_from_records(price_rec, inst_map[s])
        p = price_series(price_rec)
        ret = returns(p)
        f = fund_map[s]
        quarters = (f['data'] or {}).get('quarters') or []
        latest = quarters[0] if quarters else {}

        def perf(k):
            return float((p.iloc[-1] / p.iloc[-k - 1] - 1) * 100) if len(p) > k and not q['error'] else None

        day = perf(1)
        ma = p.tail(200).mean() if len(p) >= 200 and not q['error'] else None
        vol = (
            float(ret.std(ddof=1) * math.sqrt(252) * 100)
            if len(ret) == 252 and not q['error']
            else None
        )
        out.append(
            {
                **t,
                **q,
                'day': day,
                'month': perf(21),
                'year': perf(252),
                'volatility': vol,
                'ma200_pct': float((p.iloc[-1] / ma - 1) * 100) if ma else None,
                'net_margin': (
                    latest.get('net_margin') * 100
                    if latest.get('net_margin') is not None and not f['error']
                    else None
                ),
                'gross_margin': (
                    latest.get('gross_margin') * 100
                    if latest.get('gross_margin') is not None and not f['error']
                    else None
                ),
                'fund_source': f['source'],
                'fund_updated': f['updated'],
                'fund_date': latest.get('date'),
                'fund_error': f['error'],
            }
        )
    return {'rows': out, 'source': 'Yahoo Finance · SEC EDGAR', 'time': now()}
