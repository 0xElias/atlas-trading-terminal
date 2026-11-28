import pytest

from atlas.crypto import (
    CryptoDataService,
    _align_oi_candles,
    _align_step_series,
    _build_cvd_candles,
    _dedup_sorted,
)
from atlas.jupiter import TOKENS_BY_SYMBOL
from conftest import seed_series


def test_cvd_and_alignment_math():
    klines = [
        [1000_000, '100', '102', '99', '101', '100', 0, '0', 10, '70', '0', '0'],  # delta = 2*70-100 = +40
        [1900_000, '101', '103', '100', '100', '80', 0, '0', 10, '20', '0', '0'],  # delta = 2*20-80 = -40
    ]
    candles, line = _build_cvd_candles(klines)
    assert len(candles) == 2
    assert candles[0]['open'] == pytest.approx(0.0)
    assert candles[0]['close'] == pytest.approx(40.0)
    assert candles[1]['open'] == pytest.approx(40.0)
    assert candles[1]['close'] == pytest.approx(0.0)
    assert line[1]['value'] == pytest.approx(0.0)

    oi_rows = [
        {'timestamp': 900_000, 'sumOpenInterest': '1000'},
        {'timestamp': 1900_000, 'sumOpenInterest': '1250'},
    ]
    oi = _align_oi_candles(oi_rows, [1000, 1900])
    assert oi[0]['close'] == pytest.approx(1000.0)
    assert oi[1]['open'] == pytest.approx(1000.0)
    assert oi[1]['close'] == pytest.approx(1250.0)

    stepped = _align_step_series([(900, 0.01), (1800, -0.02)], [1000, 1900])
    assert stepped[0]['value'] == pytest.approx(0.01)
    assert stepped[1]['value'] == pytest.approx(-0.02)

    deduped = _dedup_sorted([{'time': 200, 'v': 1}, {'time': 100, 'v': 2}, {'time': 200, 'v': 3}])
    assert [x['time'] for x in deduped] == [100, 200]
    assert deduped[1]['v'] == 3


def test_perp_chart_and_geckoterminal_reverse_order(app_ctx, monkeypatch):
    _, app, _, _ = app_ctx
    db = app.state.db
    seed_series(db, 'NVDA', [140.0, 145.0], currency='USD')
    svc = CryptoDataService()

    def fake_get_json(url, params=None, timeout=10.0):
        if 'fapi/v1/klines' in url:
            return [
                [1000_000, '70', '71', '69', '70.5', '100', 0, '0', 10, '60', '0', '0'],
                [1900_000, '70.5', '72', '70', '71.5', '150', 0, '0', 10, '90', '0', '0'],
            ]
        if 'api/v3/klines' in url:
            return [
                [1000_000, '70', '71', '69', '70.5', '50', 0, '0', 10, '30', '0', '0'],
                [1900_000, '70.5', '72', '70', '71.5', '60', 0, '0', 10, '40', '0', '0'],
            ]
        if 'openInterestHist' in url:
            return [{'timestamp': 1000_000, 'sumOpenInterest': '10000'}, {'timestamp': 1900_000, 'sumOpenInterest': '10500'}]
        if 'fundingRate' in url:
            return [{'fundingTime': 1000_000, 'fundingRate': '0.0001'}]
        if 'premiumIndexKlines' in url:
            return [[1000_000, '0', '0', '0', '-0.0005'], [1900_000, '0', '0', '0', '-0.0002']]
        if 'ticker/24hr' in url:
            return {'lastPrice': '71.5', 'priceChangePercent': '2.1', 'highPrice': '72', 'lowPrice': '69', 'quoteVolume': '50000000'}
        if 'premiumIndex' in url:
            return {'lastFundingRate': '0.00015', 'markPrice': '71.5', 'indexPrice': '71.55', 'nextFundingTime': 2000_000}
        if 'geckoterminal.com' in url and '/pools?' not in url and '/ohlcv/' in url:
            # Newest-first from GeckoTerminal
            return {'data': {'attributes': {'ohlcv_list': [[2000, 147, 149, 146, 148, 9000], [1000, 145, 147, 144, 147, 5000]]}}}
        if 'geckoterminal.com' in url:
            return {'data': [{'attributes': {'address': 'pool123', 'name': 'NVDAx / USDC'}}]}
        return {}

    monkeypatch.setattr(svc, '_get_json', fake_get_json)
    monkeypatch.setattr(svc, 'get_hyperliquid_ctx', lambda: {'SOL': {'open_interest_usd': 1e8, 'funding_8h_pct': 0.01}})

    perp = svc.get_perp_chart('SOLUSDT', '15m', 50)
    assert perp['asset_class'] == 'crypto_perp'
    assert len(perp['candles']) == 2
    assert len(perp['spot_cvd']) == 2
    assert len(perp['perp_cvd']) == 2
    assert len(perp['open_interest']) == 2
    assert len(perp['funding_rate']) == 2
    assert len(perp['premium']) == 2
    assert perp['stats']['funding_8h_pct'] == pytest.approx(0.015)

    xstock = svc.get_solana_token_chart(TOKENS_BY_SYMBOL['NVDAX'], '15m', 50, db=db)
    assert xstock['asset_class'] == 'xstock'
    assert [c['time'] for c in xstock['candles']] == [1000, 2000]
    assert xstock['stats']['basis_pct'] == pytest.approx((148.0 - 145.0) / 145.0 * 100.0)
