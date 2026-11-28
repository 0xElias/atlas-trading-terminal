import json
from pathlib import Path
import re

import pytest

from atlas import extensions as ext
from atlas.app import market_open, yoy
from conftest import ROOT, seed_series


_ANTI_FAKE_RE = re.compile(
    r'\b(?:' + 'ran' + 'dom' + r'|' + 'fak' + 'er' + r'|np\.' + 'ran' + 'dom' + r')\b',
    re.I,
)


def test_anti_fake():
    paths = [
        *ROOT.joinpath('atlas').rglob('*.py'),
        *ROOT.joinpath('static').rglob('*.js'),
        *ROOT.joinpath('static').rglob('*.html'),
    ]
    assert paths
    for p in paths:
        assert not _ANTI_FAKE_RE.search(p.read_text(encoding='utf-8')), p


def test_html_pages_serve_200(app_ctx):
    client, _, _, _ = app_ctx
    checks = [
        ('/', 'The leading macro &amp; crypto trading interface'),
        ('/trade', 'lightweight-charts'),
        ('/terminal', 'ATLAS <span class="muted">TERMINAL</span>'),
        ('/pulse', 'ATLAS <strong>PULSE</strong>'),
    ]
    for path, marker in checks:
        resp = client.get(path)
        assert resp.status_code == 200
        assert marker in resp.text

    for asset in ('/static/landing.js', '/static/trade.js', '/static/terminal.js', '/static/pulse.js'):
        r = client.get(asset)
        assert r.status_code == 200
        assert r.headers.get('cache-control') == 'no-cache'


def test_terminal_and_pulse_endpoints(app_ctx):
    client, app, _, _ = app_ctx
    db = app.state.db

    for ep in ('status', 'universe', 'markets', 'bootstrap', 'quote/AAPL', 'fundamentals/SPY', 'risk', 'news/AAPL', 'macro', 'screener', 'calendar?days=30', 'ticker/AAPL'):
        r = client.get('/api/' + ep)
        assert r.status_code == 200, ep

    for cat in ('for-you', 'movers', 'news', 'macro', 'portfolio', 'calendar', 'crypto', 'xstocks'):
        r = client.get(f'/api/feed?category={cat}')
        assert r.status_code == 200, cat

    # SSE without GZip compression
    sse = client.get('/api/stream?once=1', headers={'Accept-Encoding': 'gzip'})
    assert sse.status_code == 200
    assert sse.headers['content-type'].startswith('text/event-stream')
    assert sse.headers.get('content-encoding') != 'gzip'
    assert 'event: hello\n' in sse.text

    # Portfolio & Alerts CRUD
    seed_series(db, 'AAPL', [140.0, 150.0], currency='USD')
    seed_series(db, 'EURUSD=X', [1.20], currency='USD')
    assert client.post('/api/portfolio', json={'symbol': 'AAPL', 'quantity': 2, 'cost_eur': 200}).status_code == 200
    assert client.get('/api/portfolio').json()['value_eur'] == pytest.approx(250.0)
    assert client.post('/api/alerts', json={'symbol': 'AAPL', 'direction': 'above', 'target': 145.0, 'currency': 'USD'}).status_code == 200
    ext.evaluate_alerts(db)
    assert client.get('/api/alerts').json()['unread'] == 1


def test_landing_and_settings_endpoints(app_ctx, monkeypatch):
    client, app, _, _ = app_ctx
    monkeypatch.setattr(app.state.crypto, 'get_perp_markets', lambda: {'markets': [], 'total_binance_markets': 500, 'total_hyperliquid_markets': 200})
    monkeypatch.setattr(app.state.crypto, 'get_global_overview', lambda: {'total_market_cap_usd': 2.1e12, 'fear_greed_value': 42, 'fear_greed_label': 'Fear'})

    st = client.get('/api/landing/stats')
    assert st.status_code == 200
    j = st.json()
    assert j['tradeable_markets'] >= 700
    assert j['fear_greed_value'] == 42

    s_post = client.post('/api/jupiter/settings', json={'jupiter_api_key': 'secret123456', 'solana_rpc_url': 'https://api.mainnet-beta.solana.com'})
    assert s_post.status_code == 200
    assert s_post.json()['has_api_key'] is True
    assert s_post.json()['masked_api_key'] == 'secr…3456'

    assert market_open() in (True, False)
    assert yoy([{'date': '2024-01-01', 'value': 100}, {'date': '2025-01-01', 'value': 105}])[0]['value'] == pytest.approx(5.0)
