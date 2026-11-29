import pytest
import requests

from atlas.exchanges import (
    ExchangeAggregator,
    normalize_base_and_scale,
    normalize_symbol,
)


class _MockResponse:
    def __init__(self, payload, status_code: int = 200):
        self._payload = payload
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f'HTTP {self.status_code}')

    def json(self):
        return self._payload


def _install_mock_exchange_network(monkeypatch, agg: ExchangeAggregator, fail_hosts: set[str] | None = None):
    """Route agg.session.get / agg.session.post to deterministic offline exchange payloads."""
    fail_hosts = fail_hosts or set()

    def mock_get(url, params=None, headers=None, timeout=None):
        params = params or {}
        for host in fail_hosts:
            if host in url:
                raise requests.Timeout(f'Simulated timeout for {host}')

        # Binance Futures
        if 'fapi.binance.com/fapi/v1/ticker/24hr' in url:
            return _MockResponse([
                {'symbol': 'BTCUSDT', 'lastPrice': '60000.0', 'priceChangePercent': '2.0', 'quoteVolume': '10000000000'},
                {'symbol': 'ETHUSDT', 'lastPrice': '3000.0', 'priceChangePercent': '1.5', 'quoteVolume': '4000000000'},
                {'symbol': '1000PEPEUSDT', 'lastPrice': '0.0090', 'priceChangePercent': '5.0', 'quoteVolume': '500000000'},
            ])
        if 'fapi.binance.com/fapi/v1/premiumIndex' in url:
            return _MockResponse([
                {'symbol': 'BTCUSDT', 'lastFundingRate': '0.00010', 'markPrice': '60000.0'},   # 0.010% / 8h
                {'symbol': 'ETHUSDT', 'lastFundingRate': '0.00012', 'markPrice': '3000.0'},
                {'symbol': '1000PEPEUSDT', 'lastFundingRate': '0.00020', 'markPrice': '0.0090'},
            ])
        if 'fapi.binance.com/futures/data/globalLongShortAccountRatio' in url:
            return _MockResponse([
                {'symbol': params.get('symbol', 'BTCUSDT'), 'longShortRatio': '2.0000', 'longAccount': '0.6667', 'shortAccount': '0.3333'},
                {'symbol': params.get('symbol', 'BTCUSDT'), 'longShortRatio': '2.5000', 'longAccount': '0.7143', 'shortAccount': '0.2857'},
            ])

        # Bybit Linear
        if 'api.bybit.com/v5/market/tickers' in url:
            return _MockResponse({
                'retCode': 0,
                'result': {
                    'list': [
                        {
                            'symbol': 'BTCUSDT',
                            'lastPrice': '60030.0',
                            'bid1Price': '60027.0',
                            'ask1Price': '60033.0',  # spread = 6 / 60030 * 10000 = 0.9995 bps
                            'price24hPcnt': '0.021',
                            'turnover24h': '4000000000',
                            'openInterestValue': '4000000000',
                            'fundingRate': '0.00020',  # 0.020% / 8h
                            'fundingIntervalHour': '8',
                        },
                        {
                            'symbol': 'ETHUSDT',
                            'lastPrice': '3002.0',
                            'bid1Price': '3001.5',
                            'ask1Price': '3002.5',
                            'price24hPcnt': '0.016',
                            'turnover24h': '1500000000',
                            'openInterestValue': '1200000000',
                            'fundingRate': '0.00005',  # 4h interval -> 0.010% / 8h
                            'fundingIntervalHour': '4',
                        },
                    ],
                },
            })

        # OKX SWAP
        if 'okx.com/api/v5/market/tickers' in url:
            return _MockResponse({
                'code': '0',
                'data': [
                    {
                        'instId': 'BTC-USDT-SWAP',
                        'last': '60010.0',
                        'bidPx': '60009.0',
                        'askPx': '60011.0',
                        'open24h': '58833.3333',
                        'volCcy24h': '50000',  # 50000 * 60010 = 3,000,500,000 USD
                    },
                    {
                        'instId': 'PEPE-USDT-SWAP',
                        'last': '0.0000090',
                        'bidPx': '0.0000089',
                        'askPx': '0.0000091',
                        'open24h': '0.0000086',
                        'volCcy24h': '20000000000000',
                    },
                ],
            })
        if 'okx.com/api/v5/public/open-interest' in url:
            return _MockResponse({
                'code': '0',
                'data': [
                    {'instId': 'BTC-USDT-SWAP', 'oiUsd': '2000000000'},
                    {'instId': 'PEPE-USDT-SWAP', 'oiUsd': '80000000'},
                ],
            })
        if 'okx.com/api/v5/public/funding-rate' in url:
            inst = params.get('instId', '')
            if inst == 'BTC-USDT-SWAP':
                return _MockResponse({'code': '0', 'data': [{'instId': inst, 'fundingRate': '0.00005'}]})  # 0.005% / 8h
            return _MockResponse({'code': '0', 'data': [{'instId': inst, 'fundingRate': '0.00010'}]})

        # Bitget
        if 'api.bitget.com/api/v2/mix/market/tickers' in url:
            return _MockResponse({
                'code': '00000',
                'data': [
                    {
                        'symbol': 'BTCUSDT',
                        'lastPr': '60020.0',
                        'bidPr': '60019.0',
                        'askPr': '60021.0',
                        'usdtVolume': '2000000000',
                        'holdingAmount': '30000',  # 30000 * 60020 = 1,800,600,000
                        'change24h': '0.020',
                        'fundingRate': '0.00015',  # 0.015% / 8h
                    },
                ],
            })

        # Gate.io
        if 'api.gateio.ws/api/v4/futures/usdt/tickers' in url:
            return _MockResponse([
                {
                    'contract': 'BTC_USDT',
                    'last': '60015.0',
                    'mark_price': '60015.0',
                    'highest_bid': '60014.0',
                    'lowest_ask': '60016.0',
                    'volume_24h_settle': '1800000000',
                    'change_percentage': '1.95',
                    'total_size': '200000000',
                    'quanto_multiplier': '0.0001',  # 20000 BTC * 60015 = 1,200,300,000
                    'funding_rate': '0.00012',  # 0.012% / 8h
                },
            ])

        # Kraken Futures
        if 'futures.kraken.com/derivatives/api/v3/tickers' in url:
            return _MockResponse({
                'result': 'success',
                'tickers': [
                    {
                        'symbol': 'PF_XBTUSD',
                        'tag': 'perpetual',
                        'last': 60005.0,
                        'markPrice': 60005.0,
                        'bid': 60000.0,
                        'ask': 60010.0,
                        'volumeQuote': 400000000.0,
                        'openInterest': 2000.0,  # 2000 * 60005 = 120,010,000
                        'change24h': 1.9,
                        'relativeFundingRate': 0.00001,  # hourly -> * 8 * 100 = 0.008% / 8h
                    },
                ],
            })

        # Kraken Spot
        if 'api.kraken.com/0/public/Ticker' in url:
            return _MockResponse({
                'error': [],
                'result': {
                    'XXBTZUSD': {
                        'a': ['60012.0', '1', '1'],
                        'b': ['60008.0', '1', '1'],
                        'c': ['60010.0', '0.1'],
                        'v': ['2000.0', '2500.0'],
                        'o': '59000.0',
                    },
                },
            })

        # Coinbase Spot Ticker
        if 'api.exchange.coinbase.com/products/BTC-USD/ticker' in url:
            return _MockResponse({
                'price': '60120.0',  # +0.20% vs Binance 60000.0
                'bid': '60119.0',
                'ask': '60121.0',
                'volume': '5000.0',  # 5000 * 60120 = 300,600,000
            })
        if 'api.exchange.coinbase.com/products/' in url and '/ticker' in url:
            return _MockResponse({}, status_code=404)

        # Coinbase Candles (newest-first: [time, low, high, open, close, vol])
        if 'api.exchange.coinbase.com/products/BTC-USD/candles' in url:
            gran = params.get('granularity')
            if gran == 3600:
                return _MockResponse([
                    [1700010800, 60100.0, 60300.0, 60150.0, 60240.0, 120.0],
                    [1700007200, 60050.0, 60200.0, 60080.0, 60150.0, 110.0],
                    [1700003600, 60000.0, 60100.0, 60020.0, 60060.0, 100.0],
                    [1700000000, 59900.0, 60100.0, 59950.0, 60060.0, 90.0],
                ])
            return _MockResponse([
                [1700000900, 60050.0, 60150.0, 60060.0, 60120.0, 50.0],
                [1700000000, 59950.0, 60080.0, 59980.0, 60030.0, 40.0],
            ])

        # Deribit Perps
        if 'deribit.com/api/v2/public/ticker' in url:
            inst = params.get('instrument_name')
            if inst == 'BTC-PERPETUAL':
                return _MockResponse({
                    'result': {
                        'instrument_name': 'BTC-PERPETUAL',
                        'last_price': 60008.0,
                        'mark_price': 60008.0,
                        'best_bid_price': 60007.5,
                        'best_ask_price': 60008.5,
                        'open_interest': 800000000.0,
                        'funding_8h': 0.00002,  # 0.002% / 8h (lowest -> best long!)
                        'stats': {'volume_usd': 1500000000.0, 'price_change': 1.85},
                    },
                })
            if inst == 'ETH-PERPETUAL':
                return _MockResponse({
                    'result': {
                        'instrument_name': 'ETH-PERPETUAL',
                        'last_price': 3000.0,
                        'mark_price': 3000.0,
                        'best_bid_price': 2999.5,
                        'best_ask_price': 3000.5,
                        'open_interest': 300000000.0,
                        'funding_8h': 0.00008,
                        'stats': {'volume_usd': 600000000.0, 'price_change': 1.4},
                    },
                })

        # Deribit Options Book Summary
        if 'deribit.com/api/v2/public/get_book_summary_by_currency' in url:
            cur = params.get('currency')
            if cur == 'BTC':
                return _MockResponse({
                    'result': [
                        {'instrument_name': 'BTC-27MAR26-70000-C', 'open_interest': 1000.0, 'volume': 50.0, 'underlying_price': 60000.0},
                        {'instrument_name': 'BTC-27MAR26-80000-C', 'open_interest': 500.0, 'volume': 20.0, 'underlying_price': 60000.0},
                        {'instrument_name': 'BTC-27MAR26-50000-P', 'open_interest': 900.0, 'volume': 30.0, 'underlying_price': 60000.0},
                    ],
                })
            if cur == 'ETH':
                return _MockResponse({
                    'result': [
                        {'instrument_name': 'ETH-27MAR26-3500-C', 'open_interest': 4000.0, 'volume': 200.0, 'underlying_price': 3000.0},
                        {'instrument_name': 'ETH-27MAR26-2500-P', 'open_interest': 2000.0, 'volume': 100.0, 'underlying_price': 3000.0},
                    ],
                })

        # Deribit DVOL
        if 'deribit.com/api/v2/public/get_volatility_index_data' in url:
            cur = params.get('currency')
            t_end = 1_700_100_000_000
            t_24h = t_end - 86_400_000
            if cur == 'BTC':
                return _MockResponse({
                    'result': {
                        'data': [
                            [t_24h, 50.0, 51.0, 49.5, 50.5],
                            [t_end, 52.0, 53.5, 51.8, 53.0],
                        ],
                    },
                })
            return _MockResponse({
                'result': {
                    'data': [
                        [t_24h, 64.0, 65.0, 63.0, 64.0],
                        [t_end, 62.0, 63.0, 61.5, 62.5],
                    ],
                },
            })

        # DeFiLlama Stablecoins
        if 'stablecoins.llama.fi/stablecoins' in url:
            return _MockResponse({
                'peggedAssets': [
                    {
                        'symbol': 'USDT',
                        'name': 'Tether',
                        'circulating': {'peggedUSD': 140_000_000_000.0},
                        'circulatingPrevWeek': {'peggedUSD': 138_000_000_000.0},
                    },
                    {
                        'symbol': 'USDC',
                        'name': 'USD Coin',
                        'circulating': {'peggedUSD': 60_000_000_000.0},
                        'circulatingPrevWeek': {'peggedUSD': 58_000_000_000.0},
                    },
                ],
            })

        # DeFiLlama Chains TVL
        if 'api.llama.fi/v2/chains' in url:
            return _MockResponse([
                {'name': 'Ethereum', 'tvl': 60_000_000_000.0},
                {'name': 'Solana', 'tvl': 15_000_000_000.0},
                {'name': 'Arbitrum', 'tvl': 5_000_000_000.0},
                {'name': 'EmptyChain', 'tvl': 0},
            ])

        raise AssertionError(f'Unexpected GET URL in offline test: {url} params={params}')

    def mock_post(url, json=None, headers=None, timeout=None):
        for host in fail_hosts:
            if host in url:
                raise requests.Timeout(f'Simulated timeout for {host}')

        if 'api.hyperliquid.xyz/info' in url:
            return _MockResponse([
                {'universe': [{'name': 'BTC'}, {'name': 'kPEPE'}]},
                [
                    {
                        'markPx': '60025.0',
                        'oraclePx': '60020.0',
                        'prevDayPx': '58850.0',
                        'dayNtlVlm': '1200000000.0',
                        'openInterest': '15000.0',  # 15000 * 60020 = 900,300,000
                        'funding': '0.0000375',  # 1h -> * 8 * 100 = 0.030% / 8h (highest -> best short!)
                        'impactPxs': ['60022.0', '60028.0'],
                    },
                    {
                        'markPx': '0.0090',
                        'oraclePx': '0.0090',
                        'prevDayPx': '0.0085',
                        'dayNtlVlm': '250000000.0',
                        'openInterest': '5000000000.0',
                        'funding': '0.0000125',
                    },
                ],
            ])

        raise AssertionError(f'Unexpected POST URL in offline test: {url} body={json}')

    monkeypatch.setattr(agg.session, 'get', mock_get)
    monkeypatch.setattr(agg.session, 'post', mock_post)


def test_symbol_normalization():
    assert normalize_symbol('BTCUSDT') == 'BTC'
    assert normalize_symbol('BTC-USDT-SWAP') == 'BTC'
    assert normalize_symbol('PF_XBTUSD') == 'BTC'
    assert normalize_symbol('BTC_USDT') == 'BTC'
    assert normalize_symbol('BTC-PERPETUAL') == 'BTC'
    assert normalize_symbol('XXBTZUSD') == 'BTC'
    assert normalize_symbol('BTC-USD') == 'BTC'
    assert normalize_base_and_scale('1000PEPEUSDT') == ('PEPE', 1000.0)
    assert normalize_base_and_scale('1000BONKUSDT') == ('BONK', 1000.0)
    assert normalize_base_and_scale('kPEPE') == ('PEPE', 1000.0)
    assert normalize_base_and_scale('kBONK') == ('BONK', 1000.0)


def test_multi_venue_aggregation_and_funding_arb(monkeypatch):
    agg = ExchangeAggregator()
    _install_mock_exchange_network(monkeypatch, agg)

    data = agg.get_aggregated_markets()
    markets = data['markets']
    assert len(markets) == 3  # BTC, ETH, PEPE

    # Sorted descending by total 24h volume: BTC > ETH > PEPE
    assert [m['base'] for m in markets] == ['BTC', 'ETH', 'PEPE']

    btc = markets[0]
    assert btc['symbol'] == 'BTCUSDT'
    assert btc['name'] == 'Bitcoin'
    assert btc['venues_count'] == 8  # Binance, Bybit, OKX, HL, Bitget, Gate, Kraken, Deribit
    assert set(btc['venues'].keys()) == {
        'binance', 'bybit', 'okx', 'hyperliquid', 'bitget', 'gateio', 'kraken', 'deribit',
    }

    # Best long = lowest funding (Deribit 0.002%), best short = highest funding (Hyperliquid 0.030%)
    assert btc['funding_min_8h_pct'] == pytest.approx(0.002)
    assert btc['funding_max_8h_pct'] == pytest.approx(0.030)
    assert btc['best_long_venue'] == 'Deribit'
    assert btc['best_short_venue'] == 'Hyperliquid'
    assert btc['funding_spread_8h_pct'] == pytest.approx(0.028)
    assert btc['funding_arb_apr_pct'] == pytest.approx(0.028 * 3.0 * 365.0)

    # OI-weighted funding across venues with OI (Bybit, OKX, HL, Bitget, Gate, Kraken, Deribit)
    expected_num = (
        0.020 * 4_000_000_000.0
        + 0.005 * 2_000_000_000.0
        + 0.030 * 900_300_000.0
        + 0.015 * 1_800_600_000.0
        + 0.012 * 1_200_300_000.0
        + 0.008 * 120_010_000.0
        + 0.002 * 800_000_000.0
    )
    expected_den = (
        4_000_000_000.0
        + 2_000_000_000.0
        + 900_300_000.0
        + 1_800_600_000.0
        + 1_200_300_000.0
        + 120_010_000.0
        + 800_000_000.0
    )
    assert btc['total_oi_usd'] == pytest.approx(expected_den)
    assert btc['oi_weighted_funding_8h_pct'] == pytest.approx(expected_num / expected_den)

    # Coinbase premium vs Binance: (60120 - 60000) / 60000 * 100 = +0.20%
    assert btc['coinbase_premium_pct'] == pytest.approx(0.20)
    assert data['summary']['btc_coinbase_premium_pct'] == pytest.approx(0.20)
    assert data['summary']['active_venues'] == 9  # 8 perp + coinbase

    # PEPE price scaling aligns 1000PEPEUSDT (Binance), kPEPE (HL), PEPE-USDT-SWAP (OKX) to 0.0000090
    pepe = markets[2]
    assert pepe['price'] == pytest.approx(0.0000090)
    assert set(pepe['venues'].keys()) == {'binance', 'okx', 'hyperliquid'}

    # Venue status includes 10 live venues + 5 static Atlas feeds
    status = agg.get_venue_status()
    assert status['total_count'] == 15
    by_id = {v['id']: v for v in status['venues']}
    for static_name in ('Jupiter Price v3', 'GeckoTerminal', 'Yahoo Finance', 'FRED', 'SEC EDGAR'):
        assert any(v['name'] == static_name and v['status'] == 'ok' for v in status['venues'])
    assert by_id['binance']['status'] == 'ok'
    assert by_id['binance']['markets_count'] == 3
    assert by_id['hyperliquid']['status'] == 'ok'
    assert by_id['defillama']['status'] == 'idle'


def test_get_symbol_venues_spread_and_ls_ratio(monkeypatch):
    agg = ExchangeAggregator()
    _install_mock_exchange_network(monkeypatch, agg)

    res = agg.get_symbol_venues('BTC-USD')
    assert res['base'] == 'BTC'
    # 8 perp venues + Coinbase Spot + Kraken Spot = 10 rows
    assert res['summary']['venues_count'] == 10
    types = {v['venue']: v['type'] for v in res['venues']}
    assert types['Coinbase Spot'] == 'Spot'
    assert types['Kraken Spot'] == 'Spot'
    assert types['Binance'] == 'Perp'
    assert types['Deribit'] == 'Perp'

    # Check bid-ask spread_bps on Bybit: (60033 - 60027) / 60030 * 10000
    bybit_row = next(v for v in res['venues'] if v['venue_id'] == 'bybit')
    assert bybit_row['spread_bps'] == pytest.approx((6.0 / 60030.0) * 10000.0)

    # Check Binance L/S ratio (uses latest row in list)
    summary = res['summary']
    assert summary['binance_long_short_ratio'] == pytest.approx(2.5)
    assert summary['binance_long_pct'] == pytest.approx(71.43)
    assert summary['binance_short_pct'] == pytest.approx(28.57)
    assert summary['coinbase_premium_pct'] == pytest.approx(0.20)
    assert summary['max_spread_bps'] > 0
    assert summary['best_long_venue'] == 'Deribit'
    assert summary['best_short_venue'] == 'Hyperliquid'

    # Non-crypto symbol degrades cleanly to empty matrix
    equity = agg.get_symbol_venues('NVDAx')
    assert equity['base'] == 'NVDAX'
    assert equity['venues'] == []
    assert equity['summary']['venues_count'] == 0


def test_coinbase_premium_series_alignment(monkeypatch):
    agg = ExchangeAggregator()
    _install_mock_exchange_network(monkeypatch, agg)

    bn_15m = [
        {'time': 1700000000, 'close': 60000.0},
        {'time': 1700000900, 'close': 60000.0},
        {'time': 1700001800, 'close': 60050.0},  # not in Coinbase response -> omitted
    ]
    series = agg.get_coinbase_premium_series('BTCUSDT', '15m', bn_15m)
    assert len(series) == 2
    assert series[0]['time'] == 1700000000
    assert series[0]['value'] == pytest.approx((60030.0 - 60000.0) / 60000.0 * 100.0)
    assert series[1]['time'] == 1700000900
    assert series[1]['value'] == pytest.approx((60120.0 - 60000.0) / 60000.0 * 100.0)

    # 4h bar aligns with latest 1h Coinbase close in [ts, ts + 14400) -> ts + 10800 = 60240.0
    bn_4h = [{'time': 1700000000, 'close': 60000.0}]
    series_4h = agg.get_coinbase_premium_series('BTC-USD', '4h', bn_4h)
    assert len(series_4h) == 1
    assert series_4h[0]['value'] == pytest.approx((60240.0 - 60000.0) / 60000.0 * 100.0)

    # Unsupported pair returns []
    assert agg.get_coinbase_premium_series('NVDAx', '1h', bn_15m) == []

    # Graceful empty return on Coinbase error
    agg_err = ExchangeAggregator()
    _install_mock_exchange_network(monkeypatch, agg_err, fail_hosts={'exchange.coinbase.com'})
    assert agg_err.get_coinbase_premium_series('BTCUSDT', '15m', bn_15m) == []


def test_deribit_overview_dvol_and_put_call(monkeypatch):
    agg = ExchangeAggregator()
    _install_mock_exchange_network(monkeypatch, agg)

    ov = agg.get_deribit_overview()
    btc = ov['btc']
    eth = ov['eth']

    assert btc['dvol'] == pytest.approx(53.0)
    assert btc['dvol_change_24h'] == pytest.approx(2.5)
    assert btc['perp_price'] == pytest.approx(60008.0)
    assert btc['funding_8h_pct'] == pytest.approx(0.002)
    assert btc['calls_oi'] == pytest.approx(1500.0)
    assert btc['puts_oi'] == pytest.approx(900.0)
    assert btc['put_call_oi_ratio'] == pytest.approx(900.0 / 1500.0)
    assert btc['options_oi_usd'] == pytest.approx(2400.0 * 60008.0)
    assert btc['options_volume_24h_usd'] == pytest.approx(100.0 * 60000.0)

    assert eth['dvol'] == pytest.approx(62.5)
    assert eth['dvol_change_24h'] == pytest.approx(-1.5)
    assert eth['put_call_oi_ratio'] == pytest.approx(2000.0 / 4000.0)
    assert eth['options_oi_usd'] == pytest.approx(6000.0 * 3000.0)
    assert ov['total_options_oi_usd'] == pytest.approx(btc['options_oi_usd'] + eth['options_oi_usd'])


def test_defi_liquidity_stables_and_chains(monkeypatch):
    agg = ExchangeAggregator()
    _install_mock_exchange_network(monkeypatch, agg)

    liq = agg.get_defi_liquidity()
    assert liq['total_stablecoin_mcap_usd'] == pytest.approx(200_000_000_000.0)
    assert liq['stablecoin_change_7d_usd'] == pytest.approx(4_000_000_000.0)
    assert liq['stablecoin_change_7d_pct'] == pytest.approx(4_000_000_000.0 / 196_000_000_000.0 * 100.0)
    assert len(liq['stablecoins']) == 2
    assert liq['stablecoins'][0]['symbol'] == 'USDT'
    assert liq['stablecoins'][0]['share_pct'] == pytest.approx(70.0)
    assert liq['stablecoins'][1]['symbol'] == 'USDC'
    assert liq['stablecoins'][1]['share_pct'] == pytest.approx(30.0)

    assert liq['total_defi_tvl_usd'] == pytest.approx(80_000_000_000.0)
    assert len(liq['top_chains']) == 3  # EmptyChain (tvl=0) excluded
    assert liq['top_chains'][0]['name'] == 'Ethereum'
    assert liq['top_chains'][0]['share_pct'] == pytest.approx(75.0)
    assert liq['top_chains'][1]['name'] == 'Solana'
    assert liq['top_chains'][1]['share_pct'] == pytest.approx(18.75)


def test_graceful_degradation_and_stale_fallback(monkeypatch):
    # Scenario A: 3 venues fail from the start -> surviving venues still aggregate cleanly
    agg = ExchangeAggregator()
    _install_mock_exchange_network(
        monkeypatch,
        agg,
        fail_hosts={'api.bybit.com', 'api.gateio.ws', 'api.hyperliquid.xyz'},
    )

    data = agg.get_aggregated_markets()
    btc = next(m for m in data['markets'] if m['base'] == 'BTC')
    assert 'binance' in btc['venues']
    assert 'okx' in btc['venues']
    assert 'bybit' not in btc['venues']
    assert 'gateio' not in btc['venues']
    assert 'hyperliquid' not in btc['venues']

    status = {v['id']: v for v in agg.get_venue_status()['venues']}
    assert status['bybit']['status'] == 'error'
    assert status['gateio']['status'] == 'error'
    assert status['hyperliquid']['status'] == 'error'
    assert status['binance']['status'] == 'ok'

    # Scenario B: Binance succeeds, cache expires, then Binance fails -> serves stale cache & marks 'degraded'
    agg2 = ExchangeAggregator()
    _install_mock_exchange_network(monkeypatch, agg2)
    first = agg2._fetch_binance()
    assert 'BTC' in first

    # Expire cache timestamp manually
    with agg2._lock:
        _, iso, val = agg2._cache['venue:binance']
        agg2._cache['venue:binance'] = (0.0, iso, val)

    _install_mock_exchange_network(monkeypatch, agg2, fail_hosts={'fapi.binance.com'})
    second = agg2._fetch_binance()
    assert 'BTC' in second
    status2 = {v['id']: v for v in agg2.get_venue_status()['venues']}
    assert status2['binance']['status'] == 'degraded'
    assert status2['binance']['error']
