from types import SimpleNamespace

import pytest

from atlas.jupiter import (
    JupiterClient,
    SOL_MINT,
    TOKENS_BY_MINT,
    TOKENS_BY_SYMBOL,
    TOKEN_PROGRAM_2022,
    TOKEN_PROGRAM_LEGACY,
    USDC_MINT,
    VERIFIED_TOKENS,
    resolve_trade_token,
)
from conftest import seed_series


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


def test_jupiter_quote_and_execute(monkeypatch):
    jup = JupiterClient()
    nvdax_mint = TOKENS_BY_SYMBOL['NVDAX']['mint']

    def fake_get(url, params=None, headers=None, timeout=10):
        assert params['inputMint'] == USDC_MINT
        assert params['outputMint'] == nvdax_mint
        assert params['amount'] == '100000000'
        return _MockResp({
            'inAmount': '100000000',
            'outAmount': '67560740',
            'inUsdValue': 99.98,
            'outUsdValue': 100.05,
            'priceImpactPct': '0.014',
            'slippageBps': 0,
            'feeBps': 10,
            'router': 'metis',
            'gasless': False,
            'requestId': 'req-123',
            'transaction': 'AAAA',
            'routePlan': [{'percent': 75.0, 'swapInfo': {'label': 'Whirlpool'}}, {'percent': 25.0, 'swapInfo': {'label': 'Meteora DLMM'}}],
        })

    def fake_post(url, json=None, headers=None, timeout=25):
        assert json['signedTransaction'] == 'SIGNED_TX'
        assert json['requestId'] == 'req-123'
        return _MockResp({'status': 'Success', 'signature': '5xTxSig'})

    monkeypatch.setattr(jup.session, 'get', fake_get)
    monkeypatch.setattr(jup.session, 'post', fake_post)

    q = jup.get_quote(USDC_MINT, nvdax_mint, 100_000_000, taker='11111111111111111111111111111111')
    assert q['in_amount_ui'] == pytest.approx(100.0)
    assert q['out_amount_ui'] == pytest.approx(0.67560740)
    assert q['route_labels'][0]['label'] == 'Whirlpool'
    assert q['request_id'] == 'req-123'

    ex = jup.execute_order('SIGNED_TX', 'req-123')
    assert ex['status'] == 'Success'
    assert ex['signature'] == '5xTxSig'


def test_wallet_balances_spl_and_token2022(monkeypatch):
    jup = JupiterClient()
    nvdax_mint = TOKENS_BY_SYMBOL['NVDAX']['mint']

    def fake_post(url, json=None, headers=None, timeout=12):
        method = json['method']
        if method == 'getBalance':
            return _MockResp({'result': {'value': 2_500_000_000}})
        if method == 'getParsedTokenAccountsByOwner':
            prog = json['params'][1]['programId']
            if prog == TOKEN_PROGRAM_LEGACY:
                return _MockResp({
                    'result': {
                        'value': [{
                            'account': {'data': {'parsed': {'info': {'mint': USDC_MINT, 'tokenAmount': {'uiAmount': 500.0, 'decimals': 6}}}}}
                        }]
                    }
                })
            if prog == TOKEN_PROGRAM_2022:
                return _MockResp({
                    'result': {
                        'value': [{
                            'account': {'data': {'parsed': {'info': {'mint': nvdax_mint, 'tokenAmount': {'uiAmount': 3.5, 'decimals': 8}}}}}
                        }]
                    }
                })
        return _MockResp({'result': {}})

    def fake_get(url, params=None, headers=None, timeout=10):
        return _MockResp({
            SOL_MINT: {'usdPrice': 70.0, 'priceChange24h': 1.0},
            USDC_MINT: {'usdPrice': 1.0, 'priceChange24h': 0.0},
            nvdax_mint: {'usdPrice': 150.0, 'priceChange24h': 2.0},
        })

    monkeypatch.setattr(jup.session, 'post', fake_post)
    monkeypatch.setattr(jup.session, 'get', fake_get)

    res = jup.get_wallet_balances('11111111111111111111111111111111')
    syms = {b['symbol']: b for b in res['balances']}
    assert syms['SOL']['ui_amount'] == pytest.approx(2.5)
    assert syms['USDC']['program'] == 'spl'
    assert syms['NVDAx']['program'] == 'token2022'
    assert syms['NVDAx']['ui_amount'] == pytest.approx(3.5)
    assert res['total_usd'] == pytest.approx(2.5 * 70.0 + 500.0 + 3.5 * 150.0)
