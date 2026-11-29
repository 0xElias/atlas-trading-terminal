import re

import pytest
from conftest import ROOT, seed_series

from atlas import extensions as ext
from atlas.app import market_open, yoy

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
    landing = client.get('/')
    assert landing.status_code == 200
    assert 'The leading macro &amp; crypto trading interface' in landing.text
    assert 'href="/overview"' in landing.text

    shell_pages = [
        ('/overview', 'Institutional Overview'),
        ('/app', 'Institutional Overview'),
        ('/charts', 'lightweight-charts'),
        ('/trade', 'lightweight-charts'),
        ('/terminal', 'ATLAS <span class="muted">TERMINAL</span>'),
        ('/pulse', 'ATLAS <strong>PULSE</strong>'),
    ]
    for path, marker in shell_pages:
        resp = client.get(path)
        assert resp.status_code == 200, path
        assert marker in resp.text, path
        for shell_asset in ('atlas-shell.css', 'atlas-shell.js'):
            assert shell_asset in resp.text, f'{path} missing {shell_asset}'

    fav = client.get('/favicon.ico')
    assert fav.status_code == 200
    assert 'image/svg+xml' in fav.headers.get('content-type', '')

    static_assets = (
        '/static/atlas-shell.css',
        '/static/atlas-shell.js',
        '/static/landing.js',
        '/static/overview.js',
        '/static/charts.js',
        '/static/terminal.js',
        '/static/pulse.js',
    )
    for asset in static_assets:
        r = client.get(asset)
        assert r.status_code == 200, asset
        assert r.headers.get('cache-control') == 'no-cache', asset


def test_no_trade_or_wallet_ui_remnants():
    paths = [
        *ROOT.joinpath('static').rglob('*.html'),
        *ROOT.joinpath('static').rglob('*.js'),
    ]
    assert paths
    forbidden = (
        'PAPER $10K',
        'Execute Paper Swap',
        'JUPITER PAPER-KONTO',
        'atlas-wallet',
        'Connect Solana Wallet',
        'AtlasWallet',
    )
    for p in paths:
        content = p.read_text(encoding='utf-8')
        for marker in forbidden:
            assert marker not in content, f'{p} contains {marker}'


def test_terminal_and_pulse_endpoints(app_ctx, monkeypatch):
    client, app, _, _ = app_ctx
    db = app.state.db

    monkeypatch.setattr(app.state.crypto, 'get_global_overview', lambda: {'total_market_cap_usd': 2.0e12})
    monkeypatch.setattr(app.state.crypto, 'get_perp_markets', lambda: {'markets': []})
    monkeypatch.setattr(app.state.jupiter, 'get_registry_with_prices', lambda *a, **kw: [])
    monkeypatch.setattr(app.state.exchanges, 'get_deribit_overview', lambda: {'btc': {'dvol': 52.0}})
    monkeypatch.setattr(app.state.exchanges, 'get_defi_liquidity', lambda: {'total_defi_tvl_usd': 65e9})
    monkeypatch.setattr(app.state.exchanges, 'get_aggregated_markets', lambda limit=35: {'markets': [], 'summary': {'active_venues': 15}})
    monkeypatch.setattr(app.state.exchanges, 'get_venue_status', lambda: {'venues': [], 'active_count': 15, 'total_count': 15})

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


def test_landing_and_stats_endpoints(app_ctx, monkeypatch):
    client, app, _, _ = app_ctx
    monkeypatch.setattr(app.state.crypto, 'get_perp_markets', lambda: {'markets': [], 'total_binance_markets': 500, 'total_hyperliquid_markets': 200})
    monkeypatch.setattr(app.state.crypto, 'get_global_overview', lambda: {'total_market_cap_usd': 2.1e12, 'fear_greed_value': 42, 'fear_greed_label': 'Fear'})
    monkeypatch.setattr(app.state.exchanges, 'get_venue_status', lambda: {'venues': [], 'active_count': 15, 'total_count': 15})

    st = client.get('/api/landing/stats')
    assert st.status_code == 200
    j = st.json()
    assert j['tradeable_markets'] >= 700
    assert j['fear_greed_value'] == 42
    assert j['active_venues'] == 15

    assert market_open() in (True, False)
    assert yoy([{'date': '2024-01-01', 'value': 100}, {'date': '2025-01-01', 'value': 105}])[0]['value'] == pytest.approx(5.0)


def test_exchange_endpoints_and_chart_enrichment(app_ctx, monkeypatch):
    client, app, _, _ = app_ctx
    ex = app.state.exchanges

    monkeypatch.setattr(ex, 'get_venue_status', lambda: {
        'venues': [{'id': 'binance', 'name': 'Binance Futures', 'status': 'ok'}],
        'active_count': 15,
        'total_count': 15,
        'updated': '2026-11-29T12:00:00',
    })
    monkeypatch.setattr(ex, 'get_aggregated_markets', lambda limit=35: {
        'markets': [{'symbol': 'BTCUSDT', 'base': 'BTC', 'price': 95000.0, 'venues_count': 8}][:limit],
        'summary': {'total_volume_24h_usd': 70e9, 'total_oi_usd': 38e9, 'active_venues': 15},
        'updated': '2026-11-29T12:00:00',
    })
    monkeypatch.setattr(ex, 'get_symbol_venues', lambda symbol: {
        'symbol': symbol.upper(),
        'base': 'BTC',
        'venues': [{'venue': 'Binance', 'venue_id': 'binance', 'type': 'Perp', 'price': 95000.0}],
        'summary': {'median_price': 95005.0, 'venues_count': 8, 'coinbase_premium_pct': 0.05},
        'updated': '2026-11-29T12:00:00',
    })
    monkeypatch.setattr(ex, 'get_deribit_overview', lambda: {
        'btc': {'dvol': 53.2, 'options_oi_usd': 18e9},
        'eth': {'dvol': 61.0, 'options_oi_usd': 4e9},
        'total_options_oi_usd': 22e9,
        'updated': '2026-11-29T12:00:00',
    })
    monkeypatch.setattr(ex, 'get_defi_liquidity', lambda: {
        'total_stablecoin_mcap_usd': 280e9,
        'total_defi_tvl_usd': 68e9,
        'stablecoins': [],
        'top_chains': [],
        'updated': '2026-11-29T12:00:00',
    })
    monkeypatch.setattr(ex, 'get_coinbase_premium_series', lambda sym, iv, candles: [
        {'time': 1700000000, 'value': 0.042},
    ])
    monkeypatch.setattr(app.state.crypto, 'get_perp_chart', lambda sym, iv='15m', lim=200: {
        'symbol': sym,
        'asset_class': 'crypto_perp',
        'exchange': 'Binance-Futures · Hyperliquid',
        'interval': iv,
        'candles': [{'time': 1700000000, 'open': 94900.0, 'high': 95100.0, 'low': 94850.0, 'close': 95000.0}],
    })

    r_status = client.get('/api/exchanges/status')
    assert r_status.status_code == 200
    assert r_status.json()['active_count'] == 15

    r_mkts = client.get('/api/exchanges/markets?limit=10')
    assert r_mkts.status_code == 200
    assert r_mkts.json()['markets'][0]['symbol'] == 'BTCUSDT'
    assert r_mkts.json()['summary']['total_oi_usd'] == pytest.approx(38e9)

    r_ven = client.get('/api/exchanges/venues/BTCUSDT')
    assert r_ven.status_code == 200
    assert r_ven.json()['symbol'] == 'BTCUSDT'
    assert r_ven.json()['summary']['venues_count'] == 8

    r_opt = client.get('/api/exchanges/options')
    assert r_opt.status_code == 200
    assert r_opt.json()['btc']['dvol'] == pytest.approx(53.2)

    r_defi = client.get('/api/exchanges/defi')
    assert r_defi.status_code == 200
    assert r_defi.json()['total_stablecoin_mcap_usd'] == pytest.approx(280e9)

    r_chart = client.get('/api/crypto/chart/BTCUSDT?interval=1h&limit=30')
    assert r_chart.status_code == 200
    chart = r_chart.json()
    assert chart['coinbase_premium'] == [{'time': 1700000000, 'value': 0.042}]
    assert chart['exchange_summary']['venues_count'] == 8
    assert chart['exchange'] == 'Multi-Exchange · Binance + Bybit + OKX + Hyperliquid'

    monkeypatch.setattr(app.state.crypto, 'get_global_overview', lambda: {})
    monkeypatch.setattr(app.state.crypto, 'get_perp_markets', lambda: {'markets': []})
    monkeypatch.setattr(app.state.jupiter, 'get_registry_with_prices', lambda *a, **kw: [])
    r_feed = client.get('/api/feed?category=crypto')
    assert r_feed.status_code == 200
    pulse_card = r_feed.json()['cards'][0]
    assert pulse_card['type'] == 'crypto_pulse'
    assert pulse_card['deribit']['btc']['dvol'] == pytest.approx(53.2)
    assert pulse_card['defi']['total_defi_tvl_usd'] == pytest.approx(68e9)
    assert pulse_card['venues_active'] == 15
