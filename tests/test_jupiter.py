import pytest
from conftest import seed_series

from atlas.jupiter import (
    JUPITER_BASE,
    JUPITER_LITE_BASE,
    SOL_MINT,
    TOKEN_PROGRAM_2022,
    TOKEN_PROGRAM_LEGACY,
    TOKENS_BY_SYMBOL,
    USDC_MINT,
    VERIFIED_TOKENS,
    JupiterClient,
    resolve_trade_token,
)


class _MockResp:
    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code
        self.text = str(payload)

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f'HTTP {self.status_code}')

    def json(self):
        return self._payload


def test_verified_registry_and_mapping():
    assert len(VERIFIED_TOKENS) == 30
    assert TOKENS_BY_SYMBOL['NVDAX']['token_program'] == TOKEN_PROGRAM_2022
    assert TOKENS_BY_SYMBOL['NVDAX']['decimals'] == 8
    assert TOKENS_BY_SYMBOL['SOL']['mint'] == SOL_MINT
    assert TOKENS_BY_SYMBOL['USDC']['mint'] == USDC_MINT
    assert resolve_trade_token('BTCUSDT')['symbol'] == 'cbBTC'
    assert resolve_trade_token('NVDA')['symbol'] == 'NVDAx'
    assert resolve_trade_token('GC=F')['symbol'] == 'GLDx'


def test_jupiter_prices_and_xstock_basis(app_ctx, monkeypatch):
    _, app, _, _ = app_ctx
    db = app.state.db
    seed_series(db, 'NVDA', [140.0, 145.0], currency='USD')

    jup = JupiterClient(config=app.state.config)
    nvdax_mint = TOKENS_BY_SYMBOL['NVDAX']['mint']

    def fake_get(url, params=None, headers=None, timeout=10):
        return _MockResp({
            nvdax_mint: {
                'usdPrice': 147.90,
                'liquidity': 2500000.0,
                'priceChange24h': 1.25,
                'decimals': 8,
                'blockId': 123,
            }
        })

    monkeypatch.setattr(jup.session, 'get', fake_get)
    reg = jup.get_registry_with_prices(db, category='xstock')
    nvda_entry = next(x for x in reg if x['symbol'] == 'NVDAx')
    assert nvda_entry['usd_price'] == pytest.approx(147.90)
    assert nvda_entry['underlying_price'] == pytest.approx(145.0)
    assert nvda_entry['basis_pct'] == pytest.approx((147.90 - 145.0) / 145.0 * 100.0)


def test_jupiter_lite_fallback_when_keyless(monkeypatch):
    jup = JupiterClient()
    calls = []

    def fake_get(url, params=None, headers=None, timeout=10):
        calls.append(url)
        if url.startswith(JUPITER_BASE):
            return _MockResp({'error': 'Unauthorized'}, status_code=401)
        return _MockResp({SOL_MINT: {'usdPrice': 142.5, 'decimals': 9}}, status_code=200)

    monkeypatch.delenv('JUPITER_API_KEY', raising=False)
    monkeypatch.setattr(jup.session, 'get', fake_get)
    prices = jup.get_prices([SOL_MINT])
    assert prices[SOL_MINT]['usd_price'] == pytest.approx(142.5)
    assert calls == [f'{JUPITER_BASE}/price/v3', f'{JUPITER_LITE_BASE}/price/v3']


def test_dynamic_decimals_and_icons_via_search(monkeypatch):
    jup = JupiterClient()
    dyn_mint = 'DynMint999999999999999999999999999999999999'
    assert jup.get_decimals(dyn_mint) == 6

    def fake_get(url, params=None, headers=None, timeout=10):
        if '/ultra/v1/search' in url:
            return _MockResp([
                {
                    'id': dyn_mint,
                    'symbol': 'DYN9',
                    'name': 'Dynamic Nine Token',
                    'decimals': 9,
                    'icon': 'https://cdn.example/dyn9.png',
                    'tokenProgram': TOKEN_PROGRAM_LEGACY,
                    'isVerified': True,
                    'usdPrice': 2.5,
                    'liquidity': 50000.0,
                },
                {
                    'id': SOL_MINT,
                    'symbol': 'SOL',
                    'name': 'Solana',
                    'decimals': 9,
                    'icon': 'https://cdn.example/sol.png',
                    'tokenProgram': TOKEN_PROGRAM_LEGACY,
                    'isVerified': True,
                    'usdPrice': 140.0,
                    'liquidity': 1000000.0,
                },
            ])
        if '/price/v3' in url:
            return _MockResp({SOL_MINT: {'usdPrice': 140.0, 'decimals': 9}})
        return _MockResp({})

    monkeypatch.setattr(jup.session, 'get', fake_get)
    hits = jup.search_tokens(dyn_mint)
    assert any(h['mint'] == dyn_mint and h['decimals'] == 9 for h in hits)
    assert jup.get_decimals(dyn_mint) == 9

    jup.search_tokens(SOL_MINT)
    reg = jup.get_registry_with_prices(category='crypto')
    sol_entry = next(x for x in reg if x['mint'] == SOL_MINT)
    assert sol_entry['icon'] == 'https://cdn.example/sol.png'
