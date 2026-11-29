"""Shared market-hours and time-series utilities used across Terminal, Pulse, and Signals."""

from datetime import date, datetime
from datetime import time as daytime
from zoneinfo import ZoneInfo

import pandas as pd

from .store import BERLIN


def market_open(now_dt=None):
    """Return True if either XETRA (Berlin) or NYSE/NASDAQ (New York) is open."""
    dt = now_dt or datetime.now(BERLIN)
    sessions = [
        (BERLIN, daytime(9, 0), daytime(17, 30)),
        (ZoneInfo('America/New_York'), daytime(9, 30), daytime(16, 0)),
    ]
    for zone, start, end in sessions:
        local = dt.astimezone(zone)
        if local.weekday() < 5 and start <= local.time() < end:
            return True
    return False


def price_series(rec):
    """Build a date-indexed float Series of closing prices from a store record."""
    rows = rec.get('data') or []
    if not rows:
        return pd.Series(dtype=float)
    return pd.Series(
        [r['close'] for r in rows],
        index=pd.to_datetime([r['date'] for r in rows]),
        dtype=float,
    ).sort_index()


def yoy(rows):
    """Compute year-over-year percentage change aligned by calendar month."""
    if not rows:
        return []
    parsed = {}
    for row in rows:
        raw_date = str(row['date'])
        dt = (
            date.fromisoformat(raw_date)
            if len(raw_date) == 10
            else datetime.fromisoformat(raw_date).date()
        )
        parsed[dt] = row['value']
    ordered = sorted(parsed.items(), key=lambda pair: pair[0])
    by_month = {(dt.year, dt.month): val for dt, val in ordered}
    out = []
    for dt, val in ordered:
        prev_val = by_month.get((dt.year - 1, dt.month))
        if prev_val not in (None, 0):
            out.append({'date': dt.isoformat(), 'value': (val / prev_val - 1) * 100})
    return out
