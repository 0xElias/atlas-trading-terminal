from types import SimpleNamespace

import pytest

from atlas.jupiter import (
    JUPITER_BASE,
    JUPITER_LITE_BASE,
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
    assert res['source'] == 'solana-rpc'
    syms = {b['symbol']: b for b in res['balances']}
    assert syms['SOL']['ui_amount'] == pytest.approx(2.5)
    assert syms['USDC']['program'] == 'spl'
    assert syms['NVDAx']['program'] == 'token2022'
    assert syms['NVDAx']['ui_amount'] == pytest.approx(3.5)
    assert res['total_usd'] == pytest.approx(2.5 * 70.0 + 500.0 + 3.5 * 150.0)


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


def test_jupiter_shield_ttl_cache(monkeypatch):
    jup = JupiterClient()
    custom_mint = 'RiskMint11111111111111111111111111111111111'
    calls = []

    def fake_get(url, params=None, headers=None, timeout=10):
        calls.append((url, params))
        return _MockResp({
            'warnings': {
                SOL_MINT: [],
                custom_mint: [{'type': 'NOT_VERIFIED', 'message': 'Unverified token', 'severity': 'warning'}],
            }
        })

    monkeypatch.setattr(jup.session, 'get', fake_get)
    res1 = jup.get_shield([SOL_MINT, custom_mint])
    assert res1['warnings'][SOL_MINT] == []
    assert len(res1['warnings'][custom_mint]) == 1
    assert res1['warnings'][custom_mint][0]['type'] == 'NOT_VERIFIED'
    assert len(calls) == 1

    # Second call within 60s TTL must hit cache
    res2 = jup.get_shield([custom_mint, SOL_MINT])
    assert res2['warnings'][custom_mint][0]['type'] == 'NOT_VERIFIED'
    assert len(calls) == 1


def test_dynamic_decimals_icons_and_quote_metadata(monkeypatch):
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
        if '/ultra/v1/order' in url:
            return _MockResp({
                'inAmount': '1000000000',
                'outAmount': '2000000000',
                'inUsdValue': 140.0,
                'outUsdValue': 5.0,
                'priceImpactPct': '0.05',
                'slippageBps': 50,
                'feeBps': 10,
                'prioritizationFeeLamports': 15000,
                'signatureFeeLamports': 5000,
                'rentFeeLamports': 2039280,
                'router': 'iris',
                'requestId': 'req-dyn',
                'routePlan': [{'percent': 100.0, 'swapInfo': {'label': 'Raydium'}}],
            })
        return _MockResp({})

    monkeypatch.setattr(jup.session, 'get', fake_get)
    hits = jup.search_tokens(dyn_mint)
    assert any(h['mint'] == dyn_mint and h['decimals'] == 9 for h in hits)
    assert jup.get_decimals(dyn_mint) == 9

    # Also ensure icon from _token_meta_cache flows to registry and quotes
    jup.search_tokens(SOL_MINT)
    reg = jup.get_registry_with_prices(category='crypto')
    sol_entry = next(x for x in reg if x['mint'] == SOL_MINT)
    assert sol_entry['icon'] == 'https://cdn.example/sol.png'

    quote = jup.get_quote(SOL_MINT, dyn_mint, 1_000_000_000)
    assert quote['in_symbol'] == 'SOL'
    assert quote['out_symbol'] == 'DYN9'
    assert quote['in_icon'] == 'https://cdn.example/sol.png'
    assert quote['out_icon'] == 'https://cdn.example/dyn9.png'
    assert quote['prioritization_fee_lamports'] == 15000
    assert quote['signature_fee_lamports'] == 5000
    assert quote['rent_fee_lamports'] == 2039280


def test_wallet_balances_fallback_to_jupiter_ultra_on_429(monkeypatch):
    jup = JupiterClient()
    nvdax_mint = TOKENS_BY_SYMBOL['NVDAX']['mint']
    wallet = '11111111111111111111111111111111'

    def fake_post(url, json=None, headers=None, timeout=12):
        return _MockResp({'error': 'Too Many Requests'}, status_code=429)

    def fake_get(url, params=None, headers=None, timeout=10):
        if f'/ultra/v1/holdings/{wallet}' in url:
            return _MockResp({
                'amount': '1500000000',
                'uiAmount': 1.5,
                'tokens': {
                    USDC_MINT: [{
                        'account': 'AccUSDC',
                        'amount': '250000000',
                        'uiAmount': 250.0,
                        'decimals': 6,
                        'programId': TOKEN_PROGRAM_LEGACY,
                    }],
                    nvdax_mint: [{
                        'account': 'AccNVDAx',
                        'amount': '200000000',
                        'uiAmount': 2.0,
                        'decimals': 8,
                        'programId': TOKEN_PROGRAM_2022,
                    }],
                },
            })
        if '/price/v3' in url:
            return _MockResp({
                SOL_MINT: {'usdPrice': 100.0, 'priceChange24h': 2.5},
                USDC_MINT: {'usdPrice': 1.0, 'priceChange24h': 0.0},
                nvdax_mint: {'usdPrice': 150.0, 'priceChange24h': 1.5},
            })
        return _MockResp({})

    monkeypatch.setattr(jup.session, 'post', fake_post)
    monkeypatch.setattr(jup.session, 'get', fake_get)

    res = jup.get_wallet_balances(wallet)
    assert res['source'] == 'jupiter-ultra'
    assert res['errors'] == []
    syms = {b['symbol']: b for b in res['balances']}
    assert syms['SOL']['program'] == 'native'
    assert syms['SOL']['ui_amount'] == pytest.approx(1.5)
    assert syms['USDC']['program'] == 'spl'
    assert syms['USDC']['ui_amount'] == pytest.approx(250.0)
    assert syms['NVDAx']['program'] == 'token2022'
    assert syms['NVDAx']['category'] == 'xstock'
    assert syms['NVDAx']['ui_amount'] == pytest.approx(2.0)
    assert 'icon' in syms['NVDAx']
    assert res['total_usd'] == pytest.approx(1.5 * 100.0 + 250.0 + 2.0 * 150.0)
