import shutil
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from atlas.app import create_app
from atlas.sources import SERIES
from atlas.store import BERLIN

ROOT = Path(__file__).resolve().parents[1]


def seed_series(db, symbol, closes, currency='USD', start=datetime(2025, 1, 1)):
    rows = []
    for idx, close in enumerate(closes):
        day = (start + timedelta(days=idx)).date().isoformat()
        rows.append({
            'date': day,
            'open': float(close) - 0.5,
            'close': float(close),
            'high': float(close) + 2.0,
            'low': float(close) - 2.0,
            'volume': 10000.0 + idx * 10.0,
        })
    db.put('prices', symbol, rows, 'Yahoo Finance · test fixture')
    db.put('instrument', symbol, {'currency': currency}, 'Yahoo Finance · test fixture')


def seed_macro(db, dgs2_val=4.10, dgs10_val=4.45):
    series_rows = {
        'DFF': [{'date': '2026-01-01', 'value': 4.33}],
        'DGS3MO': [{'date': '2026-01-01', 'value': 4.25}],
        'DGS2': [{'date': '2026-01-02', 'value': dgs2_val}],
        'DGS10': [{'date': '2026-01-02', 'value': dgs10_val}],
        'CPIAUCSL': [
            {'date': '2025-01-01', 'value': 310.0},
            {'date': '2026-01-01', 'value': 319.3},
        ],
        'UNRATE': [{'date': '2026-01-01', 'value': 4.1}],
        'ECBDFR': [{'date': '2026-01-01', 'value': 2.75}],
        'IRLTLT01DEM156N': [{'date': '2026-01-01', 'value': 2.45}],
        'CP0000EZ19M086NEST': [
            {'date': '2025-01-01', 'value': 124.0},
            {'date': '2026-01-01', 'value': 126.976},
        ],
        'LRHUTTTTDEM156S': [{'date': '2026-01-01', 'value': 3.5}],
    }
    for sid in SERIES:
        db.put('macro', sid, series_rows[sid], f'FRED · {sid}')


def seed_universe(db, tickers):
    n = 380
    base_curve = [100.0 + i * 0.25 + (1.5 if i % 4 == 0 else -0.5) for i in range(n)]
    urth_curve = [100.0 + i * 0.15 + (0.8 if i % 3 == 0 else -0.3) for i in range(n)]
    spy_curve = [450.0 + i * 0.40 + (1.2 if i % 5 == 0 else -0.4) for i in range(n)]
    dax_curve = [18000.0 + i * 12.0 for i in range(n)]
    vix_curve = [16.0 - (i % 5) * 0.2 for i in range(n)]
    fx_curve = [1.10 + (i % 7) * 0.002 for i in range(n)]

    for t in tickers:
        sym = t['symbol']
        if sym == 'URTH':
            seed_series(db, sym, urth_curve, currency='USD')
        elif sym == 'SPY':
            seed_series(db, sym, spy_curve, currency='USD')
        elif sym == '^GDAXI':
            seed_series(db, sym, dax_curve, currency='EUR')
        elif sym == '^VIX':
            seed_series(db, sym, vix_curve, currency='USD')
        elif sym == 'EURUSD=X':
            seed_series(db, sym, fx_curve, currency='USD')
        elif sym == 'NVDA':
            seed_series(db, sym, [140.0 + (i % 5) * 0.5 for i in range(n)], currency='USD')
        elif sym == 'AAPL':
            aapl_curve = list(base_curve)
            aapl_curve[-1] = aapl_curve[-2] * 1.032
            seed_series(db, sym, aapl_curve, currency='USD')
        elif sym == 'SAP.DE':
            sap_curve = [200.0 + i * 0.10 for i in range(n)]
            sap_curve[-1] = sap_curve[-2] * 0.975
            seed_series(db, sym, sap_curve, currency='EUR')
        else:
            cur = 'EUR' if t['region'] == 'DE' else 'USD'
            seed_series(db, sym, base_curve, currency=cur)

    seed_macro(db)
    today_iso = datetime.now(BERLIN).date().isoformat()
    db.put(
        'calendar',
        'BLS',
        [
            {
                'title': 'Employment Situation',
                'date': today_iso,
                'time': f'{today_iso}T14:30:00+01:00',
                'source': 'BLS',
                'url': 'https://www.bls.gov/schedule/',
            }
        ],
        'BLS',
    )


@pytest.fixture
def app_ctx(tmp_path):
    cfg_path = tmp_path / 'config.yaml'
    shutil.copy2(ROOT / 'config.yaml', cfg_path)
    db_path = tmp_path / 'test.sqlite3'
    app = create_app(db_path=db_path, config_path=cfg_path, run_jobs=False, run_live=False)
    seed_universe(app.state.db, app.state.config.read()['tickers'])
    with TestClient(app) as client:
        yield client, app, db_path, cfg_path
