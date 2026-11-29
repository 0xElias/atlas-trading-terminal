from conftest import seed_macro, seed_series

from atlas.jupiter import TOKENS_BY_SYMBOL
from atlas.signals import generate_signals


def test_deterministic_signals_across_classes(app_ctx, monkeypatch):
    _, app, _, _ = app_ctx
    db = app.state.db
    seed_series(db, 'NVDA', [140.0, 145.0], currency='USD')
    seed_series(db, '^VIX', [20.0, 28.5], currency='USD')
    seed_macro(db, dgs2_val=4.1, dgs10_val=4.4)

    nvdax_mint = TOKENS_BY_SYMBOL['NVDAX']['mint']
    monkeypatch.setattr(
        app.state.jupiter,
        'get_registry_with_prices',
        lambda _db, category=None: [
            {
                'symbol': 'NVDAx',
                'name': 'NVIDIA xStock',
                'mint': nvdax_mint,
                'category': 'xstock',
                'underlying': 'NVDA',
                'underlying_price': 145.0,
                'underlying_date': '2026-01-02',
                'usd_price': 142.0,
                'basis_pct': -2.0689,
            }
        ],
    )
    monkeypatch.setattr(app.state.crypto, 'get_perp_markets', lambda: {'markets': []})
    monkeypatch.setattr(app.state.crypto, 'get_global_overview', lambda: {'fear_greed_value': 15, 'fear_greed_label': 'Extreme Fear'})

    # Synthesize a deterministic bullish Spot Absorption chart for SOLUSDT
    candles = [{'time': i, 'close': 100.0 - i * 0.1} for i in range(25)]
    spot_cvd = [{'time': i, 'open': i * 100.0, 'close': (i + 1) * 100.0} for i in range(25)]
    perp_cvd = [{'time': i, 'value': -i * 150.0} for i in range(25)]
    oi = [{'time': i, 'close': 1000.0 + i * 5.0} for i in range(25)]
    active_chart = {
        'symbol': 'SOLUSDT',
        'asset_class': 'crypto_perp',
        'candles': candles,
        'spot_cvd': spot_cvd,
        'perp_cvd': perp_cvd,
        'open_interest': oi,
        'stats': {'funding_8h_pct': -0.02},
    }

    res = generate_signals(db, app.state.crypto, app.state.jupiter, active_perp_chart=active_chart)
    ids = {s['id'] for s in res['signals']}
    assert 'cvd-abs-SOLUSDT' in ids
    assert 'crowd-short-SOLUSDT' in ids
    assert 'basis-NVDAx' in ids
    assert 'macro-vix-elevated' in ids
    assert 'crypto-fg-extreme-fear' in ids


def test_multi_exchange_signals_with_mocked_aggregator(app_ctx, monkeypatch):
    _, app, _, _ = app_ctx
    db = app.state.db

    monkeypatch.setattr(app.state.crypto, 'get_perp_chart', lambda *a, **kw: (_ for _ in ()).throw(RuntimeError('offline')))
    monkeypatch.setattr(app.state.crypto, 'get_perp_markets', lambda: {'markets': []})
    monkeypatch.setattr(app.state.crypto, 'get_global_overview', lambda: {})
    monkeypatch.setattr(app.state.jupiter, 'get_registry_with_prices', lambda *a, **kw: [])

    class _FakeAggregator:
        def get_aggregated_markets(self, limit=35):
            return {
                'markets': [
                    {
                        'symbol': 'BTCUSDT',
                        'base': 'BTC',
                        'funding_spread_8h_pct': 0.045,
                        'funding_arb_apr_pct': 49.275,
                        'best_long_venue': 'Hyperliquid',
                        'best_short_venue': 'Bybit',
                        'coinbase_premium_pct': 0.14,
                    },
                    {
                        'symbol': 'SOLUSDT',
                        'base': 'SOL',
                        'funding_spread_8h_pct': 0.028,
                        'funding_arb_apr_pct': 30.66,
                        'best_long_venue': 'OKX',
                        'best_short_venue': 'Binance',
                        'coinbase_premium_pct': -0.11,
                    },
                ],
                'summary': {},
            }

        def get_deribit_overview(self):
            return {
                'btc': {
                    'dvol': 68.4,
                    'dvol_change_24h': 6.2,
                    'put_call_oi_ratio': 0.58,
                },
                'eth': {'dvol': 72.1},
            }

    res = generate_signals(db, app.state.crypto, app.state.jupiter, exchange_agg=_FakeAggregator())
    by_id = {s['id']: s for s in res['signals']}

    assert 'arb-fr-BTCUSDT' in by_id
    assert by_id['arb-fr-BTCUSDT']['severity'] == 'high'
    assert by_id['arb-fr-BTCUSDT']['category'] == 'Funding Arb'
    assert by_id['arb-fr-BTCUSDT']['asset_class'] == 'Cross-Exchange Arb'
    assert by_id['arb-fr-BTCUSDT']['metric_label'] == 'Arb APR'
    assert '49.3%' in by_id['arb-fr-BTCUSDT']['metric_value']

    assert 'arb-fr-SOLUSDT' in by_id
    assert by_id['arb-fr-SOLUSDT']['severity'] == 'medium'

    assert 'cb-prem-BTCUSDT' in by_id
    assert by_id['cb-prem-BTCUSDT']['direction'] == 'LONG'
    assert by_id['cb-prem-BTCUSDT']['category'] == 'Coinbase Premium'
    assert by_id['cb-prem-BTCUSDT']['asset_class'] == 'Coinbase Spot'

    assert 'cb-prem-SOLUSDT' in by_id
    assert by_id['cb-prem-SOLUSDT']['direction'] == 'SHORT'

    assert 'deribit-dvol-btc' in by_id
    assert by_id['deribit-dvol-btc']['metric_label'] == 'BTC DVOL'
    assert by_id['deribit-dvol-btc']['asset_class'] == 'Deribit Options'
    assert by_id['deribit-dvol-btc']['category'] == 'Implied Volatility'
