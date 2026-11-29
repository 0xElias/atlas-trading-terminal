"""Multi-exchange derivatives, spot, options & DeFi liquidity aggregation engine.

Aggregates real-time keyless public market data across 10 venues:
Binance Futures, Bybit Linear, OKX SWAP, Hyperliquid, Bitget Futures,
Gate.io Perps, Kraken Futures & Spot, Coinbase Exchange Spot, Deribit
Perps/Options/DVOL, and DeFiLlama Stablecoins & Chains TVL.
"""

import logging
import re
import statistics
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests
from requests.adapters import HTTPAdapter

from .sources import error, number
from .store import now

LOG = logging.getLogger('atlas.exchanges')

# Public keyless API endpoints
BINANCE_FAPI_TICKER = 'https://fapi.binance.com/fapi/v1/ticker/24hr'
BINANCE_FAPI_PREMIUM = 'https://fapi.binance.com/fapi/v1/premiumIndex'
BINANCE_FAPI_LS_RATIO = 'https://fapi.binance.com/futures/data/globalLongShortAccountRatio'
BYBIT_TICKERS = 'https://api.bybit.com/v5/market/tickers'
OKX_TICKERS = 'https://www.okx.com/api/v5/market/tickers'
OKX_OI = 'https://www.okx.com/api/v5/public/open-interest'
OKX_FUNDING = 'https://www.okx.com/api/v5/public/funding-rate'
HYPERLIQUID_API = 'https://api.hyperliquid.xyz/info'
BITGET_TICKERS = 'https://api.bitget.com/api/v2/mix/market/tickers'
GATE_TICKERS = 'https://api.gateio.ws/api/v4/futures/usdt/tickers'
KRAKEN_FUTURES_TICKERS = 'https://futures.kraken.com/derivatives/api/v3/tickers'
KRAKEN_SPOT_TICKER = 'https://api.kraken.com/0/public/Ticker'
COINBASE_PRODUCT_URL = 'https://api.exchange.coinbase.com/products/{base}-USD/ticker'
COINBASE_CANDLES_URL = 'https://api.exchange.coinbase.com/products/{base}-USD/candles'
DERIBIT_TICKER = 'https://www.deribit.com/api/v2/public/ticker'
DERIBIT_BOOK_SUMMARY = 'https://www.deribit.com/api/v2/public/get_book_summary_by_currency'
DERIBIT_DVOL = 'https://www.deribit.com/api/v2/public/get_volatility_index_data'
DEFILLAMA_STABLES = 'https://stablecoins.llama.fi/stablecoins'
DEFILLAMA_CHAINS = 'https://api.llama.fi/v2/chains'

KRAKEN_SPOT_PAIRS = 'XBTUSD,ETHUSD,SOLUSD,XRPUSD,ADAUSD,LINKUSD,AVAXUSD,DOGEUSD'

COINBASE_SUPPORTED_BASES = (
    'BTC',
    'ETH',
    'SOL',
    'XRP',
    'ADA',
    'LINK',
    'AVAX',
    'DOGE',
    'SUI',
    'ARB',
    'OP',
    'NEAR',
    'LTC',
    'BCH',
    'APT',
    'UNI',
    'AAVE',
)
COINBASE_SUPPORTED_SET = frozenset(COINBASE_SUPPORTED_BASES)
COINBASE_AGG_BASES = ('BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'SUI', 'LTC')

COINBASE_GRANULARITY = {
    '1m': 60,
    '5m': 300,
    '15m': 900,
    '1h': 3600,
    '4h': 3600,
    '6h': 21600,
    '1d': 86400,
}

BASE_NAMES = {
    'BTC': 'Bitcoin',
    'ETH': 'Ethereum',
    'SOL': 'Solana',
    'XRP': 'XRP',
    'BNB': 'BNB',
    'DOGE': 'Dogecoin',
    'SUI': 'Sui',
    'AVAX': 'Avalanche',
    'LINK': 'Chainlink',
    'ADA': 'Cardano',
    'PEPE': 'Pepe',
    'BONK': 'Bonk',
    'SHIB': 'Shiba Inu',
    'WIF': 'dogwifhat',
    'JUP': 'Jupiter',
    'JTO': 'Jito',
    'PYTH': 'Pyth Network',
    'RAY': 'Raydium',
    'RENDER': 'Render',
    'NEAR': 'NEAR Protocol',
    'ARB': 'Arbitrum',
    'OP': 'Optimism',
    'INJ': 'Injective',
    'APT': 'Aptos',
    'LTC': 'Litecoin',
    'BCH': 'Bitcoin Cash',
    'HYPE': 'Hyperliquid',
    'AAVE': 'Aave',
    'UNI': 'Uniswap',
    'TRX': 'TRON',
    'TON': 'Toncoin',
    'DOT': 'Polkadot',
    'ATOM': 'Cosmos',
    'FIL': 'Filecoin',
    'TIA': 'Celestia',
    'SEI': 'Sei',
    'TAO': 'Bittensor',
    'FET': 'Fetch.ai',
    'ENA': 'Ethena',
    'ONDO': 'Ondo',
    'PENDLE': 'Pendle',
    'WLD': 'Worldcoin',
    'ORDI': 'ORDI',
    'TRUMP': 'TRUMP',
    'PAXG': 'PAX Gold',
    'XAU': 'Gold',
    'XAG': 'Silver',
}

# Venue metadata registry (10 live connectors + 5 existing Atlas feeds)
LIVE_VENUE_DEFS = (
    ('binance', 'Binance Futures', 'CEX Perps'),
    ('bybit', 'Bybit Linear', 'CEX Perps'),
    ('okx', 'OKX SWAP', 'CEX Perps'),
    ('hyperliquid', 'Hyperliquid', 'DEX Perps'),
    ('bitget', 'Bitget Futures', 'CEX Perps'),
    ('gateio', 'Gate.io Perps', 'CEX Perps'),
    ('kraken', 'Kraken Futures & Spot', 'CEX Perps & Spot'),
    ('coinbase', 'Coinbase Spot', 'US Spot'),
    ('deribit', 'Deribit Options & Perps', 'Options & Vol'),
    ('defillama', 'DeFiLlama', 'DeFi & Liquidity'),
)

STATIC_ATLAS_FEEDS = (
    ('jupiter', 'Jupiter Price v3', 'Solana DEX'),
    ('geckoterminal', 'GeckoTerminal', 'On-Chain OHLCV'),
    ('yahoo', 'Yahoo Finance', 'Equities & Macro'),
    ('fred', 'FRED', 'Macro Series'),
    ('edgar', 'SEC EDGAR', 'Filings & Fundamentals'),
)

PERP_VENUE_DISPLAY = {
    'binance': 'Binance',
    'bybit': 'Bybit',
    'okx': 'OKX',
    'hyperliquid': 'Hyperliquid',
    'bitget': 'Bitget',
    'gateio': 'Gate.io',
    'kraken': 'Kraken',
    'deribit': 'Deribit',
}

_BASE_ALIASES = {
    'XBT': 'BTC',
    'XXBT': 'BTC',
    'XDG': 'DOGE',
    'XXDG': 'DOGE',
    'XETH': 'ETH',
    'XXRP': 'XRP',
    'XLTC': 'LTC',
    'XXLM': 'XLM',
    'XSOL': 'SOL',
    'ZUSD': 'USD',
}

_KRAKEN_SPOT_MAP = {
    'XXBTZUSD': 'BTC',
    'XBTUSD': 'BTC',
    'XETHZUSD': 'ETH',
    'ETHUSD': 'ETH',
    'SOLUSD': 'SOL',
    'XXRPZUSD': 'XRP',
    'XRPUSD': 'XRP',
    'ADAUSD': 'ADA',
    'LINKUSD': 'LINK',
    'AVAXUSD': 'AVAX',
    'XDGUSD': 'DOGE',
    'DOGEUSD': 'DOGE',
}

_MULT_PREFIX_RE = re.compile(r'^(1000000|10000|1000|100)([A-Z][A-Z0-9]+)$')
_HL_KILO_RE = re.compile(r'^k([A-Z][A-Z0-9]+)$')


def normalize_base_and_scale(raw_symbol: str) -> tuple[str, float]:
    """Normalize any venue instrument or query ticker to (BASE, unit_scale).

    Examples:
      - 'BTCUSDT' -> ('BTC', 1.0)
      - '1000PEPEUSDT' -> ('PEPE', 1000.0)
      - 'kBONK' -> ('BONK', 1000.0)
      - 'BTC-USDT-SWAP' -> ('BTC', 1.0)
      - 'PF_XBTUSD' -> ('BTC', 1.0)
      - 'BTC_USDT' -> ('BTC', 1.0)
      - 'BTC-PERPETUAL' -> ('BTC', 1.0)
      - 'BTC-USD' -> ('BTC', 1.0)
    """
    text = str(raw_symbol or '').strip()
    if not text:
        return '', 1.0

    # Handle Hyperliquid lowercase 'k' prefix before uppercasing (e.g. 'kPEPE', 'kBONK')
    hl_kilo = _HL_KILO_RE.match(text)
    if hl_kilo:
        base = hl_kilo.group(1).upper()
        return _BASE_ALIASES.get(base, base), 1000.0

    s = text.upper()
    if s in _KRAKEN_SPOT_MAP:
        return _KRAKEN_SPOT_MAP[s], 1.0

    # Kraken Futures prefixes (PF_XBTUSD, PI_XBTUSD)
    if s.startswith(('PF_', 'PI_')):
        s = s[3:]

    # Strip common venue suffixes
    for suffix in (
        '-USDT-SWAP',
        '-USD-SWAP',
        '-USDC-SWAP',
        '-PERPETUAL',
        '-PERP',
        '_USDT',
        '_USDC',
        '_USD',
        '-USDT',
        '-USDC',
        '-USD',
        '/USDT',
        '/USDC',
        '/USD',
    ):
        if s.endswith(suffix) and len(s) > len(suffix):
            s = s[: -len(suffix)]
            break
    else:
        for suffix in ('USDT', 'USDC', 'USD'):
            if s.endswith(suffix) and len(s) > len(suffix) + 1:
                s = s[: -len(suffix)]
                break

    scale = 1.0
    m = _MULT_PREFIX_RE.match(s)
    if m:
        scale = float(int(m.group(1)))
        s = m.group(2)

    s = _BASE_ALIASES.get(s, s)
    return s, scale


def normalize_symbol(raw_symbol: str) -> str:
    """Return canonical uppercase base asset ticker (e.g. 'BTC', 'PEPE', 'BONK')."""
    base, _ = normalize_base_and_scale(raw_symbol)
    return base


def _funding_apr(funding_8h_pct: float | None) -> float | None:
    if funding_8h_pct is None:
        return None
    return funding_8h_pct * 3.0 * 365.0


def _bid_ask_spread_bps(bid: float | None, ask: float | None) -> float | None:
    if bid is None or ask is None or bid <= 0 or ask <= 0 or ask < bid:
        return None
    mid = 0.5 * (bid + ask)
    if mid <= 0:
        return None
    return ((ask - bid) / mid) * 10000.0


def _compute_funding_metrics(perp_rows: list[dict]) -> dict:
    """Compute OI-weighted funding, funding arb spread, and best long/short venues."""
    funded = [r for r in perp_rows if r.get('funding_8h_pct') is not None]
    if not funded:
        return {
            'oi_weighted_funding_8h_pct': None,
            'funding_min_8h_pct': None,
            'funding_max_8h_pct': None,
            'funding_spread_8h_pct': None,
            'funding_arb_apr_pct': None,
            'best_long_venue': None,
            'best_short_venue': None,
        }

    weighted_num = 0.0
    weighted_den = 0.0
    for r in funded:
        oi = r.get('oi_usd')
        if oi is not None and oi > 0:
            weighted_num += r['funding_8h_pct'] * oi
            weighted_den += oi

    if weighted_den > 0:
        oi_weighted = weighted_num / weighted_den
    else:
        oi_weighted = sum(r['funding_8h_pct'] for r in funded) / len(funded)

    min_row = min(funded, key=lambda r: r['funding_8h_pct'])
    max_row = max(funded, key=lambda r: r['funding_8h_pct'])
    f_min = min_row['funding_8h_pct']
    f_max = max_row['funding_8h_pct']
    spread = (f_max - f_min) if len(funded) >= 2 else 0.0
    arb_apr = spread * 3.0 * 365.0

    return {
        'oi_weighted_funding_8h_pct': oi_weighted,
        'funding_min_8h_pct': f_min,
        'funding_max_8h_pct': f_max,
        'funding_spread_8h_pct': spread,
        'funding_arb_apr_pct': arb_apr,
        'best_long_venue': min_row['venue'],
        'best_short_venue': max_row['venue'],
    }


class ExchangeAggregator:
    """Thread-safe multi-exchange & institutional market data aggregation engine."""

    def __init__(self, timeout: float = 8.0):
        self.timeout = float(timeout)
        self.session = requests.Session()
        adapter = HTTPAdapter(pool_connections=32, pool_maxsize=32)
        self.session.mount('https://', adapter)
        self.session.mount('http://', adapter)
        self._lock = threading.Lock()
        # key -> (monotonic_ts, iso_ts, value)
        self._cache: dict[str, tuple[float, str, object]] = {}
        self._venue_health: dict[str, dict] = {
            vid: {
                'id': vid,
                'name': name,
                'category': cat,
                'status': 'idle',
                'latency_ms': None,
                'markets_count': 0,
                'updated': None,
                'error': None,
            }
            for vid, name, cat in LIVE_VENUE_DEFS
        }

    # --- Caching & Venue Health Utilities ---

    def _get_cached(self, key: str, ttl: float):
        now_mono = time.monotonic()
        with self._lock:
            entry = self._cache.get(key)
            if entry and (now_mono - entry[0]) < ttl:
                return entry[2]
        return None

    def _get_stale(self, key: str):
        with self._lock:
            entry = self._cache.get(key)
            return entry[2] if entry else None

    def _set_cached(self, key: str, value):
        with self._lock:
            self._cache[key] = (time.monotonic(), now(), value)

    def _record_venue(
        self,
        venue_id: str,
        status: str,
        latency_ms: float | None = None,
        markets_count: int | None = None,
        err: str | None = None,
    ):
        ts = now()
        with self._lock:
            rec = self._venue_health.get(venue_id)
            if rec is None:
                return
            rec['status'] = status
            if latency_ms is not None:
                rec['latency_ms'] = round(latency_ms, 1)
            if markets_count is not None:
                rec['markets_count'] = int(markets_count)
            rec['updated'] = ts
            rec['error'] = err

    def _get_json(self, url: str, params=None, timeout: float | None = None):
        resp = self.session.get(
            url,
            params=params,
            headers={'User-Agent': 'AtlasTerminal/3.0', 'Accept': 'application/json'},
            timeout=timeout or self.timeout,
        )
        resp.raise_for_status()
        return resp.json()

    def _post_json(self, url: str, body: dict, timeout: float | None = None):
        resp = self.session.post(
            url,
            json=body,
            headers={'User-Agent': 'AtlasTerminal/3.0', 'Content-Type': 'application/json'},
            timeout=timeout or self.timeout,
        )
        resp.raise_for_status()
        return resp.json()

    # --- Per-Venue Connectors ---

    def _fetch_binance(self) -> dict[str, dict]:
        """Fetch Binance USDT-M Futures tickers + premiumIndex funding rates."""
        cache_key = 'venue:binance'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                f_tick = pool.submit(self._get_json, BINANCE_FAPI_TICKER)
                f_prem = pool.submit(self._get_json, BINANCE_FAPI_PREMIUM)
                tickers = f_tick.result() or []
                premiums = f_prem.result() or []

            prem_map = {}
            for p in premiums:
                if isinstance(p, dict) and p.get('symbol'):
                    prem_map[str(p['symbol']).upper()] = p

            out: dict[str, dict] = {}
            for row in tickers:
                if not isinstance(row, dict):
                    continue
                sym = str(row.get('symbol') or '').upper()
                if not sym.endswith('USDT') or '_' in sym:
                    continue
                base, scale = normalize_base_and_scale(sym)
                if not base:
                    continue
                raw_price = number(row.get('lastPrice'))
                if raw_price is None or raw_price <= 0:
                    continue
                price = raw_price / scale
                vol_usd = number(row.get('quoteVolume')) or 0.0
                change_pct = number(row.get('priceChangePercent'))

                prem = prem_map.get(sym, {})
                fr = number(prem.get('lastFundingRate'))
                funding_8h_pct = (fr * 100.0) if fr is not None else None
                oi_raw = number(row.get('openInterest'))
                oi_usd = (oi_raw * raw_price) if (oi_raw is not None and oi_raw > 0) else None

                # Keep highest-volume contract if duplicate normalized base exists
                prev = out.get(base)
                if prev and (prev.get('volume_24h_usd') or 0.0) >= vol_usd:
                    continue

                out[base] = {
                    'venue': 'Binance',
                    'venue_id': 'binance',
                    'type': 'Perp',
                    'instrument': sym,
                    'price': price,
                    'bid': None,
                    'ask': None,
                    'spread_bps': None,
                    'change_24h_pct': change_pct,
                    'volume_24h_usd': vol_usd,
                    'oi_usd': oi_usd,
                    'funding_8h_pct': funding_8h_pct,
                    'funding_apr_pct': _funding_apr(funding_8h_pct),
                }

            latency = (time.perf_counter() - t0) * 1000.0
            self._set_cached(cache_key, out)
            self._record_venue('binance', 'ok', latency, len(out), None)
            return out
        except Exception as exc:
            err_msg = error(exc)
            LOG.warning('Binance Futures fetch failed: %s', err_msg)
            stale = self._get_stale(cache_key)
            if stale is not None:
                self._record_venue('binance', 'degraded', (time.perf_counter() - t0) * 1000.0, len(stale), err_msg)
                return stale
            self._record_venue('binance', 'error', (time.perf_counter() - t0) * 1000.0, 0, err_msg)
            return {}

    def _fetch_binance_ls_ratio(self, binance_symbol: str) -> dict | None:
        """Fetch Binance Futures global Long/Short account ratio for a symbol."""
        sym = str(binance_symbol or '').upper()
        if not sym:
            return None
        cache_key = f'binance:ls:{sym}'
        cached = self._get_cached(cache_key, 45.0)
        if cached is not None:
            return cached
        try:
            rows = self._get_json(
                BINANCE_FAPI_LS_RATIO,
                params={'symbol': sym, 'period': '15m', 'limit': 5},
            )
            if not isinstance(rows, list) or not rows:
                return None
            latest = rows[-1]
            ratio = number(latest.get('longShortRatio'))
            long_acc = number(latest.get('longAccount'))
            short_acc = number(latest.get('shortAccount'))
            result = {
                'ratio': ratio,
                'long_pct': (long_acc * 100.0) if long_acc is not None else None,
                'short_pct': (short_acc * 100.0) if short_acc is not None else None,
            }
            self._set_cached(cache_key, result)
            return result
        except Exception as exc:
            LOG.warning('Binance L/S ratio failed for %s: %s', sym, error(exc))
            return self._get_stale(cache_key)

    def _fetch_bybit(self) -> dict[str, dict]:
        """Fetch Bybit Linear Perps tickers (price, bid/ask, OI USD, funding, 24h vol)."""
        cache_key = 'venue:bybit'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        try:
            payload = self._get_json(BYBIT_TICKERS, params={'category': 'linear'})
            rows = ((payload or {}).get('result') or {}).get('list') or []
            out: dict[str, dict] = {}
            for row in rows:
                if not isinstance(row, dict):
                    continue
                sym = str(row.get('symbol') or '').upper()
                if not sym.endswith('USDT') or '-' in sym:
                    continue
                base, scale = normalize_base_and_scale(sym)
                if not base:
                    continue
                raw_price = number(row.get('lastPrice')) or number(row.get('markPrice'))
                if raw_price is None or raw_price <= 0:
                    continue
                price = raw_price / scale
                bid_raw = number(row.get('bid1Price'))
                ask_raw = number(row.get('ask1Price'))
                bid = (bid_raw / scale) if (bid_raw is not None and bid_raw > 0) else None
                ask = (ask_raw / scale) if (ask_raw is not None and ask_raw > 0) else None
                vol_usd = number(row.get('turnover24h')) or 0.0
                oi_usd = number(row.get('openInterestValue'))
                chg_raw = number(row.get('price24hPcnt'))
                change_pct = (chg_raw * 100.0) if chg_raw is not None else None

                fr = number(row.get('fundingRate'))
                interval_h = number(row.get('fundingIntervalHour')) or 8.0
                if interval_h <= 0:
                    interval_h = 8.0
                funding_8h_pct = (fr * (8.0 / interval_h) * 100.0) if fr is not None else None

                prev = out.get(base)
                if prev and (prev.get('volume_24h_usd') or 0.0) >= vol_usd:
                    continue

                out[base] = {
                    'venue': 'Bybit',
                    'venue_id': 'bybit',
                    'type': 'Perp',
                    'instrument': sym,
                    'price': price,
                    'bid': bid,
                    'ask': ask,
                    'spread_bps': _bid_ask_spread_bps(bid, ask),
                    'change_24h_pct': change_pct,
                    'volume_24h_usd': vol_usd,
                    'oi_usd': oi_usd,
                    'funding_8h_pct': funding_8h_pct,
                    'funding_apr_pct': _funding_apr(funding_8h_pct),
                }

            latency = (time.perf_counter() - t0) * 1000.0
            self._set_cached(cache_key, out)
            self._record_venue('bybit', 'ok', latency, len(out), None)
            return out
        except Exception as exc:
            err_msg = error(exc)
            LOG.warning('Bybit Linear fetch failed: %s', err_msg)
            stale = self._get_stale(cache_key)
            if stale is not None:
                self._record_venue('bybit', 'degraded', (time.perf_counter() - t0) * 1000.0, len(stale), err_msg)
                return stale
            self._record_venue('bybit', 'error', (time.perf_counter() - t0) * 1000.0, 0, err_msg)
            return {}

    def _fetch_okx_funding_one(self, inst_id: str) -> float | None:
        """Fetch OKX 8h-normalized funding rate (%) for a single SWAP instrument."""
        cache_key = f'okx:funding:{inst_id}'
        cached = self._get_cached(cache_key, 45.0)
        if cached is not None:
            return cached
        try:
            payload = self._get_json(OKX_FUNDING, params={'instId': inst_id})
            rows = (payload or {}).get('data') or []
            if not rows:
                return None
            row = rows[0]
            fr = number(row.get('fundingRate'))
            if fr is None:
                return None
            ft = number(row.get('fundingTime'))
            nft = number(row.get('nextFundingTime'))
            interval_h = 8.0
            if ft and nft and nft > ft:
                hours = (nft - ft) / 3_600_000.0
                if 0.5 <= hours <= 24.0:
                    interval_h = hours
            val = fr * (8.0 / interval_h) * 100.0
            self._set_cached(cache_key, val)
            return val
        except Exception as exc:
            LOG.debug('OKX funding fetch failed for %s: %s', inst_id, error(exc))
            return self._get_stale(cache_key)

    def _fetch_okx(self) -> dict[str, dict]:
        """Fetch OKX SWAP tickers + open-interest."""
        cache_key = 'venue:okx'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                f_tick = pool.submit(self._get_json, OKX_TICKERS, {'instType': 'SWAP'})
                f_oi = pool.submit(self._get_json, OKX_OI, {'instType': 'SWAP'})
                tick_payload = f_tick.result() or {}
                oi_payload = f_oi.result() or {}

            oi_map: dict[str, float] = {}
            for row in oi_payload.get('data') or []:
                if not isinstance(row, dict):
                    continue
                inst = str(row.get('instId') or '').upper()
                oi_usd = number(row.get('oiUsd'))
                if inst and oi_usd is not None:
                    oi_map[inst] = oi_usd

            out: dict[str, dict] = {}
            for row in tick_payload.get('data') or []:
                if not isinstance(row, dict):
                    continue
                inst = str(row.get('instId') or '').upper()
                if not inst.endswith('-USDT-SWAP'):
                    continue
                base, scale = normalize_base_and_scale(inst)
                if not base:
                    continue
                raw_price = number(row.get('last'))
                if raw_price is None or raw_price <= 0:
                    continue
                price = raw_price / scale
                bid_raw = number(row.get('bidPx'))
                ask_raw = number(row.get('askPx'))
                bid = (bid_raw / scale) if (bid_raw is not None and bid_raw > 0) else None
                ask = (ask_raw / scale) if (ask_raw is not None and ask_raw > 0) else None
                open24 = number(row.get('open24h'))
                change_pct = ((raw_price - open24) / open24 * 100.0) if (open24 and open24 > 0) else None

                vol_ccy = number(row.get('volCcy24h'))
                vol_usd = (vol_ccy * raw_price) if (vol_ccy is not None and vol_ccy >= 0) else 0.0
                oi_usd = oi_map.get(inst)

                out[base] = {
                    'venue': 'OKX',
                    'venue_id': 'okx',
                    'type': 'Perp',
                    'instrument': inst,
                    'price': price,
                    'bid': bid,
                    'ask': ask,
                    'spread_bps': _bid_ask_spread_bps(bid, ask),
                    'change_24h_pct': change_pct,
                    'volume_24h_usd': vol_usd,
                    'oi_usd': oi_usd,
                    'funding_8h_pct': None,
                    'funding_apr_pct': None,
                }

            latency = (time.perf_counter() - t0) * 1000.0
            self._set_cached(cache_key, out)
            self._record_venue('okx', 'ok', latency, len(out), None)
            return out
        except Exception as exc:
            err_msg = error(exc)
            LOG.warning('OKX SWAP fetch failed: %s', err_msg)
            stale = self._get_stale(cache_key)
            if stale is not None:
                self._record_venue('okx', 'degraded', (time.perf_counter() - t0) * 1000.0, len(stale), err_msg)
                return stale
            self._record_venue('okx', 'error', (time.perf_counter() - t0) * 1000.0, 0, err_msg)
            return {}

    def _enrich_okx_funding(self, okx_map: dict[str, dict], bases: list[str]) -> None:
        """Concurrently populate OKX funding rates for selected bases."""
        targets = [b for b in bases if b in okx_map and okx_map[b].get('funding_8h_pct') is None]
        if not targets:
            return
        with ThreadPoolExecutor(max_workers=min(8, len(targets))) as pool:
            futures = {pool.submit(self._fetch_okx_funding_one, okx_map[b]['instrument']): b for b in targets}
            for fut in as_completed(futures):
                b = futures[fut]
                try:
                    rate = fut.result()
                except Exception:
                    rate = None
                if rate is not None:
                    okx_map[b]['funding_8h_pct'] = rate
                    okx_map[b]['funding_apr_pct'] = _funding_apr(rate)

    def _fetch_hyperliquid(self) -> dict[str, dict]:
        """Fetch Hyperliquid perps via metaAndAssetCtxs."""
        cache_key = 'venue:hyperliquid'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        try:
            raw = self._post_json(HYPERLIQUID_API, {'type': 'metaAndAssetCtxs'})
            universe = (raw[0] or {}).get('universe') or [] if isinstance(raw, list) and len(raw) >= 2 else []
            ctxs = raw[1] or [] if isinstance(raw, list) and len(raw) >= 2 else []

            out: dict[str, dict] = {}
            for meta, ctx in zip(universe, ctxs):
                if not isinstance(meta, dict) or not isinstance(ctx, dict):
                    continue
                coin = str(meta.get('name') or '').strip()
                if not coin:
                    continue
                base, scale = normalize_base_and_scale(coin)
                if not base:
                    continue
                raw_price = number(ctx.get('markPx')) or number(ctx.get('midPx')) or number(ctx.get('oraclePx'))
                if raw_price is None or raw_price <= 0:
                    continue
                price = raw_price / scale
                oracle_px = number(ctx.get('oraclePx')) or raw_price

                impact = ctx.get('impactPxs')
                bid = ask = None
                if isinstance(impact, list) and len(impact) >= 2:
                    b_raw = number(impact[0])
                    a_raw = number(impact[1])
                    if b_raw is not None and b_raw > 0:
                        bid = b_raw / scale
                    if a_raw is not None and a_raw > 0:
                        ask = a_raw / scale

                prev_day = number(ctx.get('prevDayPx'))
                change_pct = ((raw_price - prev_day) / prev_day * 100.0) if (prev_day and prev_day > 0) else None
                vol_usd = number(ctx.get('dayNtlVlm')) or 0.0
                oi_coins = number(ctx.get('openInterest'))
                oi_usd = (oi_coins * oracle_px) if (oi_coins is not None and oi_coins >= 0 and oracle_px > 0) else None
                fr_1h = number(ctx.get('funding'))
                funding_8h_pct = (fr_1h * 8.0 * 100.0) if fr_1h is not None else None

                out[base] = {
                    'venue': 'Hyperliquid',
                    'venue_id': 'hyperliquid',
                    'type': 'Perp',
                    'instrument': f'{coin}-USD',
                    'price': price,
                    'bid': bid,
                    'ask': ask,
                    'spread_bps': _bid_ask_spread_bps(bid, ask),
                    'change_24h_pct': change_pct,
                    'volume_24h_usd': vol_usd,
                    'oi_usd': oi_usd,
                    'funding_8h_pct': funding_8h_pct,
                    'funding_apr_pct': _funding_apr(funding_8h_pct),
                }

            latency = (time.perf_counter() - t0) * 1000.0
            self._set_cached(cache_key, out)
            self._record_venue('hyperliquid', 'ok', latency, len(out), None)
            return out
        except Exception as exc:
            err_msg = error(exc)
            LOG.warning('Hyperliquid fetch failed: %s', err_msg)
            stale = self._get_stale(cache_key)
            if stale is not None:
                self._record_venue('hyperliquid', 'degraded', (time.perf_counter() - t0) * 1000.0, len(stale), err_msg)
                return stale
            self._record_venue('hyperliquid', 'error', (time.perf_counter() - t0) * 1000.0, 0, err_msg)
            return {}

    def _fetch_bitget(self) -> dict[str, dict]:
        """Fetch Bitget USDT-Futures tickers."""
        cache_key = 'venue:bitget'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        try:
            payload = self._get_json(BITGET_TICKERS, params={'productType': 'USDT-FUTURES'})
            rows = (payload or {}).get('data') or []
            out: dict[str, dict] = {}
            for row in rows:
                if not isinstance(row, dict):
                    continue
                sym = str(row.get('symbol') or '').upper()
                if not sym.endswith('USDT'):
                    continue
                base, scale = normalize_base_and_scale(sym)
                if not base:
                    continue
                raw_price = number(row.get('lastPr')) or number(row.get('markPrice'))
                if raw_price is None or raw_price <= 0:
                    continue
                price = raw_price / scale
                bid_raw = number(row.get('bidPr'))
                ask_raw = number(row.get('askPr'))
                bid = (bid_raw / scale) if (bid_raw is not None and bid_raw > 0) else None
                ask = (ask_raw / scale) if (ask_raw is not None and ask_raw > 0) else None
                vol_usd = number(row.get('usdtVolume')) or number(row.get('quoteVolume')) or 0.0
                holding = number(row.get('holdingAmount'))
                oi_usd = (holding * raw_price) if (holding is not None and holding >= 0) else None
                chg_raw = number(row.get('change24h'))
                change_pct = (chg_raw * 100.0) if chg_raw is not None else None
                fr = number(row.get('fundingRate'))
                funding_8h_pct = (fr * 100.0) if fr is not None else None

                prev = out.get(base)
                if prev and (prev.get('volume_24h_usd') or 0.0) >= vol_usd:
                    continue

                out[base] = {
                    'venue': 'Bitget',
                    'venue_id': 'bitget',
                    'type': 'Perp',
                    'instrument': sym,
                    'price': price,
                    'bid': bid,
                    'ask': ask,
                    'spread_bps': _bid_ask_spread_bps(bid, ask),
                    'change_24h_pct': change_pct,
                    'volume_24h_usd': vol_usd,
                    'oi_usd': oi_usd,
                    'funding_8h_pct': funding_8h_pct,
                    'funding_apr_pct': _funding_apr(funding_8h_pct),
                }

            latency = (time.perf_counter() - t0) * 1000.0
            self._set_cached(cache_key, out)
            self._record_venue('bitget', 'ok', latency, len(out), None)
            return out
        except Exception as exc:
            err_msg = error(exc)
            LOG.warning('Bitget fetch failed: %s', err_msg)
            stale = self._get_stale(cache_key)
            if stale is not None:
                self._record_venue('bitget', 'degraded', (time.perf_counter() - t0) * 1000.0, len(stale), err_msg)
                return stale
            self._record_venue('bitget', 'error', (time.perf_counter() - t0) * 1000.0, 0, err_msg)
            return {}

    def _fetch_gateio(self) -> dict[str, dict]:
        """Fetch Gate.io USDT Perpetual tickers."""
        cache_key = 'venue:gateio'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        try:
            rows = self._get_json(GATE_TICKERS) or []
            out: dict[str, dict] = {}
            for row in rows:
                if not isinstance(row, dict):
                    continue
                contract = str(row.get('contract') or '').upper()
                if not contract.endswith('_USDT'):
                    continue
                base, scale = normalize_base_and_scale(contract)
                if not base:
                    continue
                raw_price = number(row.get('last')) or number(row.get('mark_price'))
                if raw_price is None or raw_price <= 0:
                    continue
                price = raw_price / scale
                bid_raw = number(row.get('highest_bid'))
                ask_raw = number(row.get('lowest_ask'))
                bid = (bid_raw / scale) if (bid_raw is not None and bid_raw > 0) else None
                ask = (ask_raw / scale) if (ask_raw is not None and ask_raw > 0) else None
                vol_usd = number(row.get('volume_24h_settle')) or number(row.get('volume_24h_quote')) or 0.0
                change_pct = number(row.get('change_percentage'))

                total_size = number(row.get('total_size'))
                quanto = number(row.get('quanto_multiplier'))
                mark_px = number(row.get('mark_price')) or raw_price
                if total_size is not None and quanto is not None and quanto > 0:
                    oi_usd = total_size * quanto * mark_px
                else:
                    oi_usd = None

                fr = number(row.get('funding_rate'))
                if fr is None:
                    fr = number(row.get('funding_rate_indicative'))
                funding_8h_pct = (fr * 100.0) if fr is not None else None

                prev = out.get(base)
                if prev and (prev.get('volume_24h_usd') or 0.0) >= vol_usd:
                    continue

                out[base] = {
                    'venue': 'Gate.io',
                    'venue_id': 'gateio',
                    'type': 'Perp',
                    'instrument': contract,
                    'price': price,
                    'bid': bid,
                    'ask': ask,
                    'spread_bps': _bid_ask_spread_bps(bid, ask),
                    'change_24h_pct': change_pct,
                    'volume_24h_usd': vol_usd,
                    'oi_usd': oi_usd,
                    'funding_8h_pct': funding_8h_pct,
                    'funding_apr_pct': _funding_apr(funding_8h_pct),
                }

            latency = (time.perf_counter() - t0) * 1000.0
            self._set_cached(cache_key, out)
            self._record_venue('gateio', 'ok', latency, len(out), None)
            return out
        except Exception as exc:
            err_msg = error(exc)
            LOG.warning('Gate.io fetch failed: %s', err_msg)
            stale = self._get_stale(cache_key)
            if stale is not None:
                self._record_venue('gateio', 'degraded', (time.perf_counter() - t0) * 1000.0, len(stale), err_msg)
                return stale
            self._record_venue('gateio', 'error', (time.perf_counter() - t0) * 1000.0, 0, err_msg)
            return {}

    def _fetch_kraken(self) -> tuple[dict[str, dict], dict[str, dict]]:
        """Fetch Kraken Futures perpetuals and Kraken Spot USD tickers."""
        cache_key = 'venue:kraken'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        perps: dict[str, dict] = {}
        spots: dict[str, dict] = {}
        errors: list[str] = []

        def _get_futures():
            return self._get_json(KRAKEN_FUTURES_TICKERS)

        def _get_spot():
            return self._get_json(KRAKEN_SPOT_TICKER, params={'pair': KRAKEN_SPOT_PAIRS})

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_fut = pool.submit(_get_futures)
            f_spt = pool.submit(_get_spot)
            try:
                fut_payload = f_fut.result() or {}
                for row in fut_payload.get('tickers') or []:
                    if not isinstance(row, dict):
                        continue
                    sym = str(row.get('symbol') or '').upper()
                    tag = str(row.get('tag') or '').lower()
                    if tag != 'perpetual' and not sym.startswith(('PF_', 'PI_')):
                        continue
                    if not sym.endswith('USD'):
                        continue
                    # Prefer linear PF_ contracts over inverse PI_ contracts
                    is_linear = sym.startswith('PF_')
                    base, scale = normalize_base_and_scale(sym)
                    if not base:
                        continue
                    if base in perps and not is_linear:
                        continue

                    raw_price = number(row.get('last')) or number(row.get('markPrice'))
                    if raw_price is None or raw_price <= 0:
                        continue
                    price = raw_price / scale
                    mark_px = number(row.get('markPrice')) or raw_price
                    bid_raw = number(row.get('bid'))
                    ask_raw = number(row.get('ask'))
                    bid = (bid_raw / scale) if (bid_raw is not None and bid_raw > 0) else None
                    ask = (ask_raw / scale) if (ask_raw is not None and ask_raw > 0) else None

                    vol_quote = number(row.get('volumeQuote'))
                    vol_24h = number(row.get('vol24h'))
                    if vol_quote is not None:
                        vol_usd = vol_quote
                    elif vol_24h is not None:
                        vol_usd = vol_24h if not is_linear else (vol_24h * raw_price)
                    else:
                        vol_usd = 0.0

                    oi_raw = number(row.get('openInterest'))
                    if oi_raw is not None and oi_raw >= 0:
                        oi_usd = (oi_raw * mark_px) if is_linear else oi_raw
                    else:
                        oi_usd = None

                    change_pct = number(row.get('change24h'))
                    if change_pct is None:
                        open24 = number(row.get('open24h'))
                        if open24 and open24 > 0:
                            change_pct = (raw_price - open24) / open24 * 100.0

                    # Kraken relativeFundingRate is hourly decimal; fundingRate is USD/hr
                    rel_fr = number(row.get('relativeFundingRate'))
                    if rel_fr is not None:
                        funding_8h_pct = rel_fr * 8.0 * 100.0
                    else:
                        abs_fr = number(row.get('fundingRate'))
                        if abs_fr is not None and mark_px > 0:
                            if abs(abs_fr) > 0.01:
                                funding_8h_pct = (abs_fr / mark_px) * 8.0 * 100.0
                            else:
                                funding_8h_pct = abs_fr * 8.0 * 100.0
                        else:
                            funding_8h_pct = None

                    perps[base] = {
                        'venue': 'Kraken',
                        'venue_id': 'kraken',
                        'type': 'Perp',
                        'instrument': sym,
                        'price': price,
                        'bid': bid,
                        'ask': ask,
                        'spread_bps': _bid_ask_spread_bps(bid, ask),
                        'change_24h_pct': change_pct,
                        'volume_24h_usd': vol_usd,
                        'oi_usd': oi_usd,
                        'funding_8h_pct': funding_8h_pct,
                        'funding_apr_pct': _funding_apr(funding_8h_pct),
                    }
            except Exception as exc:
                errors.append(f'Futures: {error(exc)}')

            try:
                spt_payload = f_spt.result() or {}
                result_map = spt_payload.get('result') or {}
                for pair_key, row in result_map.items():
                    if not isinstance(row, dict):
                        continue
                    base = normalize_symbol(pair_key)
                    if not base:
                        continue
                    last_arr = row.get('c') or []
                    bid_arr = row.get('b') or []
                    ask_arr = row.get('a') or []
                    vol_arr = row.get('v') or []
                    price = number(last_arr[0]) if last_arr else None
                    if price is None or price <= 0:
                        continue
                    bid = number(bid_arr[0]) if bid_arr else None
                    ask = number(ask_arr[0]) if ask_arr else None
                    open_px = number(row.get('o'))
                    change_pct = ((price - open_px) / open_px * 100.0) if (open_px and open_px > 0) else None
                    vol_base = number(vol_arr[1]) if len(vol_arr) > 1 else (number(vol_arr[0]) if vol_arr else None)
                    vol_usd = (vol_base * price) if (vol_base is not None and vol_base >= 0) else None

                    spots[base] = {
                        'venue': 'Kraken Spot',
                        'venue_id': 'kraken_spot',
                        'type': 'Spot',
                        'instrument': pair_key,
                        'price': price,
                        'bid': bid,
                        'ask': ask,
                        'spread_bps': _bid_ask_spread_bps(bid, ask),
                        'change_24h_pct': change_pct,
                        'volume_24h_usd': vol_usd,
                        'oi_usd': None,
                        'funding_8h_pct': None,
                        'funding_apr_pct': None,
                    }
            except Exception as exc:
                errors.append(f'Spot: {error(exc)}')

        latency = (time.perf_counter() - t0) * 1000.0
        total_mkts = len(perps) + len(spots)
        if total_mkts > 0:
            result = (perps, spots)
            self._set_cached(cache_key, result)
            status = 'degraded' if errors else 'ok'
            self._record_venue('kraken', status, latency, total_mkts, '; '.join(errors) or None)
            return result

        err_msg = '; '.join(errors) or 'No Kraken data returned'
        LOG.warning('Kraken fetch failed: %s', err_msg)
        stale = self._get_stale(cache_key)
        if stale is not None:
            self._record_venue('kraken', 'degraded', latency, len(stale[0]) + len(stale[1]), err_msg)
            return stale
        self._record_venue('kraken', 'error', latency, 0, err_msg)
        return {}, {}

    def _fetch_coinbase_ticker(self, base: str) -> dict | None:
        """Fetch Coinbase Exchange USD spot ticker for a single supported base."""
        b = normalize_symbol(base)
        if b not in COINBASE_SUPPORTED_SET:
            return None
        cache_key = f'coinbase:ticker:{b}'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        try:
            row = self._get_json(COINBASE_PRODUCT_URL.format(base=b))
            if not isinstance(row, dict):
                return None
            price = number(row.get('price'))
            if price is None or price <= 0:
                return None
            bid = number(row.get('bid'))
            ask = number(row.get('ask'))
            vol_base = number(row.get('volume'))
            vol_usd = (vol_base * price) if (vol_base is not None and vol_base >= 0) else None
            out = {
                'venue': 'Coinbase Spot',
                'venue_id': 'coinbase',
                'type': 'Spot',
                'instrument': f'{b}-USD',
                'price': price,
                'bid': bid,
                'ask': ask,
                'spread_bps': _bid_ask_spread_bps(bid, ask),
                'change_24h_pct': None,
                'volume_24h_usd': vol_usd,
                'oi_usd': None,
                'funding_8h_pct': None,
                'funding_apr_pct': None,
            }
            self._set_cached(cache_key, out)
            self._record_venue('coinbase', 'ok', (time.perf_counter() - t0) * 1000.0, None, None)
            return out
        except Exception as exc:
            LOG.debug('Coinbase ticker failed for %s: %s', b, error(exc))
            stale = self._get_stale(cache_key)
            if stale is not None:
                return stale
            self._record_venue('coinbase', 'degraded', (time.perf_counter() - t0) * 1000.0, None, error(exc))
            return None

    def _fetch_coinbase_batch(self, bases: tuple[str, ...] = COINBASE_AGG_BASES) -> dict[str, dict]:
        """Concurrently fetch Coinbase USD spot tickers for major bases."""
        t0 = time.perf_counter()
        out: dict[str, dict] = {}
        with ThreadPoolExecutor(max_workers=min(8, len(bases))) as pool:
            futs = {pool.submit(self._fetch_coinbase_ticker, b): b for b in bases}
            for fut in as_completed(futs):
                b = futs[fut]
                try:
                    rec = fut.result()
                except Exception:
                    rec = None
                if rec:
                    out[b] = rec
        latency = (time.perf_counter() - t0) * 1000.0
        if out:
            status = 'ok' if len(out) >= max(1, len(bases) // 2) else 'degraded'
            self._record_venue('coinbase', status, latency, len(out), None)
        else:
            self._record_venue('coinbase', 'error', latency, 0, 'No Coinbase tickers available')
        return out

    def _fetch_deribit_perps(self) -> dict[str, dict]:
        """Fetch Deribit BTC-PERPETUAL and ETH-PERPETUAL tickers."""
        cache_key = 'venue:deribit_perps'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        out: dict[str, dict] = {}
        errors: list[str] = []

        def _one(currency: str):
            inst = f'{currency}-PERPETUAL'
            payload = self._get_json(DERIBIT_TICKER, params={'instrument_name': inst})
            return currency, inst, (payload or {}).get('result') or {}

        with ThreadPoolExecutor(max_workers=2) as pool:
            futs = [pool.submit(_one, c) for c in ('BTC', 'ETH')]
            for fut in as_completed(futs):
                try:
                    currency, inst, res = fut.result()
                    if not isinstance(res, dict) or not res:
                        continue
                    price = number(res.get('last_price')) or number(res.get('mark_price'))
                    if price is None or price <= 0:
                        continue
                    bid = number(res.get('best_bid_price'))
                    ask = number(res.get('best_ask_price'))
                    stats = res.get('stats') or {}
                    vol_usd = number(stats.get('volume_usd'))
                    if vol_usd is None:
                        vol_base = number(stats.get('volume'))
                        vol_usd = (vol_base * price) if vol_base is not None else 0.0
                    change_pct = number(stats.get('price_change'))
                    oi_usd = number(res.get('open_interest'))
                    fr_8h = number(res.get('funding_8h'))
                    funding_8h_pct = (fr_8h * 100.0) if fr_8h is not None else None
                    out[currency] = {
                        'venue': 'Deribit',
                        'venue_id': 'deribit',
                        'type': 'Perp',
                        'instrument': inst,
                        'price': price,
                        'bid': bid,
                        'ask': ask,
                        'spread_bps': _bid_ask_spread_bps(bid, ask),
                        'change_24h_pct': change_pct,
                        'volume_24h_usd': vol_usd,
                        'oi_usd': oi_usd,
                        'funding_8h_pct': funding_8h_pct,
                        'funding_apr_pct': _funding_apr(funding_8h_pct),
                    }
                except Exception as exc:
                    errors.append(error(exc))

        latency = (time.perf_counter() - t0) * 1000.0
        if out:
            self._set_cached(cache_key, out)
            self._record_venue('deribit', 'ok' if not errors else 'degraded', latency, len(out), '; '.join(errors) or None)
            return out

        err_msg = '; '.join(errors) or 'No Deribit perp data'
        stale = self._get_stale(cache_key)
        if stale is not None:
            self._record_venue('deribit', 'degraded', latency, len(stale), err_msg)
            return stale
        self._record_venue('deribit', 'error', latency, 0, err_msg)
        return {}

    # --- Public API Methods ---

    def get_venue_status(self) -> dict:
        """Return health, latency, and coverage for all 10 live venues + 5 Atlas feeds."""
        ts = now()
        venues: list[dict] = []
        with self._lock:
            for vid, _, _ in LIVE_VENUE_DEFS:
                venues.append(dict(self._venue_health[vid]))

        for fid, name, cat in STATIC_ATLAS_FEEDS:
            venues.append({
                'id': fid,
                'name': name,
                'category': cat,
                'status': 'ok',
                'latency_ms': None,
                'markets_count': 0,
                'updated': ts,
                'error': None,
            })

        active_count = sum(1 for v in venues if v['status'] in ('ok', 'degraded'))
        return {
            'venues': venues,
            'active_count': active_count,
            'total_count': len(venues),
            'updated': ts,
        }

    def _fetch_all_perp_and_spot(self) -> dict:
        """Concurrently pull all perp venues + Kraken Spot + Coinbase major spot tickers."""
        with ThreadPoolExecutor(max_workers=9) as pool:
            f_bn = pool.submit(self._fetch_binance)
            f_by = pool.submit(self._fetch_bybit)
            f_okx = pool.submit(self._fetch_okx)
            f_hl = pool.submit(self._fetch_hyperliquid)
            f_bg = pool.submit(self._fetch_bitget)
            f_gt = pool.submit(self._fetch_gateio)
            f_kr = pool.submit(self._fetch_kraken)
            f_db = pool.submit(self._fetch_deribit_perps)
            f_cb = pool.submit(self._fetch_coinbase_batch)

            kraken_perps, kraken_spots = f_kr.result()
            return {
                'perps': {
                    'binance': f_bn.result(),
                    'bybit': f_by.result(),
                    'okx': f_okx.result(),
                    'hyperliquid': f_hl.result(),
                    'bitget': f_bg.result(),
                    'gateio': f_gt.result(),
                    'kraken': kraken_perps,
                    'deribit': f_db.result(),
                },
                'kraken_spots': kraken_spots,
                'coinbase_spots': f_cb.result(),
            }

    def get_aggregated_markets(self, limit: int = 35) -> dict:
        """Aggregate top perp markets across all venues sorted by 24h volume."""
        snap = self._fetch_all_perp_and_spot()
        perp_maps: dict[str, dict[str, dict]] = snap['perps']
        cb_spots: dict[str, dict] = snap['coinbase_spots']

        # Discover all normalized bases across perp venues
        by_base: dict[str, dict[str, dict]] = {}
        venues_used: list[str] = []
        for vid, vmap in perp_maps.items():
            if vmap:
                venues_used.append(vid)
            for base, rec in vmap.items():
                by_base.setdefault(base, {})[vid] = rec

        if cb_spots and 'coinbase' not in venues_used:
            venues_used.append('coinbase')

        # Pre-rank bases by total 24h volume so we can enrich OKX funding on top markets
        ranked_bases = sorted(
            by_base.keys(),
            key=lambda b: sum((r.get('volume_24h_usd') or 0.0) for r in by_base[b].values()),
            reverse=True,
        )
        okx_map = perp_maps.get('okx') or {}
        if okx_map and ranked_bases:
            self._enrich_okx_funding(okx_map, ranked_bases[:20])

        total_vol_all = 0.0
        total_oi_all = 0.0
        rows: list[dict] = []

        for base in ranked_bases:
            vdict = by_base[base]
            vlist = list(vdict.values())
            prices = [r['price'] for r in vlist if r.get('price') is not None and r['price'] > 0]
            if not prices:
                continue
            median_px = statistics.median(prices)
            changes = [r['change_24h_pct'] for r in vlist if r.get('change_24h_pct') is not None]
            change_24h = statistics.median(changes) if changes else None

            vol_sum = sum((r.get('volume_24h_usd') or 0.0) for r in vlist)
            oi_sum = sum((r.get('oi_usd') or 0.0) for r in vlist)
            total_vol_all += vol_sum
            total_oi_all += oi_sum

            f_metrics = _compute_funding_metrics(vlist)

            # Coinbase Premium vs Binance (fallback to median perp price)
            cb_rec = cb_spots.get(base)
            cb_prem = None
            if cb_rec and cb_rec.get('price'):
                ref_px = (vdict.get('binance') or {}).get('price') or median_px
                if ref_px and ref_px > 0:
                    cb_prem = ((cb_rec['price'] - ref_px) / ref_px) * 100.0

            compact_venues = {}
            for vid, r in vdict.items():
                compact_venues[vid] = {
                    'venue': r['venue'],
                    'instrument': r['instrument'],
                    'price': r['price'],
                    'change_24h_pct': r['change_24h_pct'],
                    'volume_24h_usd': r['volume_24h_usd'],
                    'oi_usd': r['oi_usd'],
                    'funding_8h_pct': r['funding_8h_pct'],
                    'funding_apr_pct': r['funding_apr_pct'],
                    'spread_bps': r['spread_bps'],
                }

            rows.append({
                'symbol': f'{base}USDT',
                'base': base,
                'name': BASE_NAMES.get(base, base),
                'price': median_px,
                'change_24h_pct': change_24h,
                'total_volume_24h_usd': vol_sum,
                'total_oi_usd': oi_sum,
                'oi_weighted_funding_8h_pct': f_metrics['oi_weighted_funding_8h_pct'],
                'funding_min_8h_pct': f_metrics['funding_min_8h_pct'],
                'funding_max_8h_pct': f_metrics['funding_max_8h_pct'],
                'funding_spread_8h_pct': f_metrics['funding_spread_8h_pct'],
                'funding_arb_apr_pct': f_metrics['funding_arb_apr_pct'],
                'best_long_venue': f_metrics['best_long_venue'],
                'best_short_venue': f_metrics['best_short_venue'],
                'coinbase_premium_pct': cb_prem,
                'venues_count': len(vdict),
                'venues': compact_venues,
            })

        btc_row = next((r for r in rows if r['base'] == 'BTC'), None)
        btc_cb_prem = btc_row['coinbase_premium_pct'] if btc_row else None

        return {
            'markets': rows[: max(1, int(limit))],
            'summary': {
                'total_volume_24h_usd': total_vol_all,
                'total_oi_usd': total_oi_all,
                'active_venues': len(venues_used),
                'venues_used': venues_used,
                'btc_coinbase_premium_pct': btc_cb_prem,
            },
            'updated': now(),
        }

    def get_symbol_venues(self, symbol: str) -> dict:
        """Build a side-by-side multi-venue matrix for any symbol across Perps and Spot."""
        base = normalize_symbol(symbol)
        if not base:
            return {
                'symbol': str(symbol or '').upper(),
                'base': '',
                'venues': [],
                'summary': {
                    'median_price': None,
                    'max_spread_bps': None,
                    'total_volume_24h_usd': 0.0,
                    'total_oi_usd': 0.0,
                    'oi_weighted_funding_8h_pct': None,
                    'funding_spread_8h_pct': None,
                    'funding_arb_apr_pct': None,
                    'best_long_venue': None,
                    'best_short_venue': None,
                    'coinbase_premium_pct': None,
                    'binance_long_short_ratio': None,
                    'binance_long_pct': None,
                    'binance_short_pct': None,
                    'venues_count': 0,
                },
                'updated': now(),
            }

        with ThreadPoolExecutor(max_workers=10) as pool:
            f_bn = pool.submit(self._fetch_binance)
            f_by = pool.submit(self._fetch_bybit)
            f_okx = pool.submit(self._fetch_okx)
            f_hl = pool.submit(self._fetch_hyperliquid)
            f_bg = pool.submit(self._fetch_bitget)
            f_gt = pool.submit(self._fetch_gateio)
            f_kr = pool.submit(self._fetch_kraken)
            f_db = pool.submit(self._fetch_deribit_perps) if base in ('BTC', 'ETH') else None
            f_cb = pool.submit(self._fetch_coinbase_ticker, base) if base in COINBASE_SUPPORTED_SET else None

            bn_map = f_bn.result()
            by_map = f_by.result()
            okx_map = f_okx.result()
            hl_map = f_hl.result()
            bg_map = f_bg.result()
            gt_map = f_gt.result()
            kr_perps, kr_spots = f_kr.result()
            db_map = f_db.result() if f_db else {}
            cb_rec = f_cb.result() if f_cb else None

        # Enrich OKX funding & Binance L/S ratio in parallel for this specific symbol
        bn_rec = bn_map.get(base)
        okx_rec = dict(okx_map[base]) if base in okx_map else None
        ls_data = None

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_ls = pool.submit(self._fetch_binance_ls_ratio, bn_rec['instrument']) if bn_rec else None
            f_okx_fr = (
                pool.submit(self._fetch_okx_funding_one, okx_rec['instrument'])
                if (okx_rec and okx_rec.get('funding_8h_pct') is None)
                else None
            )
            if f_ls:
                ls_data = f_ls.result()
            if f_okx_fr:
                fr_val = f_okx_fr.result()
                if fr_val is not None:
                    okx_rec['funding_8h_pct'] = fr_val
                    okx_rec['funding_apr_pct'] = _funding_apr(fr_val)

        perp_rows: list[dict] = []
        for rec in (
            bn_rec,
            by_map.get(base),
            okx_rec,
            hl_map.get(base),
            bg_map.get(base),
            gt_map.get(base),
            kr_perps.get(base),
            db_map.get(base),
        ):
            if rec:
                perp_rows.append(dict(rec))

        spot_rows: list[dict] = []
        if cb_rec:
            spot_rows.append(dict(cb_rec))
        if base in kr_spots:
            spot_rows.append(dict(kr_spots[base]))

        all_rows = perp_rows + spot_rows
        # Sort by 24h volume descending (putting Perps first if tied)
        all_rows.sort(key=lambda r: (r.get('volume_24h_usd') or 0.0, r['type'] == 'Perp'), reverse=True)

        prices = [r['price'] for r in all_rows if r.get('price') is not None and r['price'] > 0]
        median_px = statistics.median(prices) if prices else None

        if len(prices) >= 2 and median_px and median_px > 0:
            max_spread_bps = ((max(prices) - min(prices)) / median_px) * 10000.0
        else:
            row_spreads = [r['spread_bps'] for r in all_rows if r.get('spread_bps') is not None]
            max_spread_bps = max(row_spreads) if row_spreads else None

        f_metrics = _compute_funding_metrics(perp_rows)

        cb_prem = None
        if cb_rec and cb_rec.get('price'):
            ref_px = (bn_rec or {}).get('price') or median_px
            if ref_px and ref_px > 0:
                cb_prem = ((cb_rec['price'] - ref_px) / ref_px) * 100.0

        return {
            'symbol': str(symbol or '').upper(),
            'base': base,
            'venues': all_rows,
            'summary': {
                'median_price': median_px,
                'max_spread_bps': max_spread_bps,
                'total_volume_24h_usd': sum((r.get('volume_24h_usd') or 0.0) for r in all_rows),
                'total_oi_usd': sum((r.get('oi_usd') or 0.0) for r in perp_rows),
                'oi_weighted_funding_8h_pct': f_metrics['oi_weighted_funding_8h_pct'],
                'funding_spread_8h_pct': f_metrics['funding_spread_8h_pct'],
                'funding_arb_apr_pct': f_metrics['funding_arb_apr_pct'],
                'best_long_venue': f_metrics['best_long_venue'],
                'best_short_venue': f_metrics['best_short_venue'],
                'coinbase_premium_pct': cb_prem,
                'binance_long_short_ratio': ls_data['ratio'] if ls_data else None,
                'binance_long_pct': ls_data['long_pct'] if ls_data else None,
                'binance_short_pct': ls_data['short_pct'] if ls_data else None,
                'venues_count': len(all_rows),
            },
            'updated': now(),
        }

    def get_coinbase_premium_series(
        self,
        symbol: str,
        interval: str,
        binance_candles: list[dict],
    ) -> list[dict]:
        """Compute aligned Coinbase USD Spot vs Binance premium (%) time series."""
        if not binance_candles:
            return []
        base = normalize_symbol(symbol)
        if base not in COINBASE_SUPPORTED_SET:
            return []

        iv = str(interval or '1h').lower()
        granularity = COINBASE_GRANULARITY.get(iv)
        if granularity is None:
            return []

        cache_key = f'coinbase:candles:{base}:{granularity}'
        cb_rows = self._get_cached(cache_key, 30.0)
        if cb_rows is None:
            t0 = time.perf_counter()
            try:
                raw = self._get_json(
                    COINBASE_CANDLES_URL.format(base=base),
                    params={'granularity': granularity},
                )
                if not isinstance(raw, list):
                    return []
                cb_rows = raw
                self._set_cached(cache_key, cb_rows)
                self._record_venue('coinbase', 'ok', (time.perf_counter() - t0) * 1000.0, None, None)
            except Exception as exc:
                LOG.warning('Coinbase candles failed for %s (%s): %s', base, iv, error(exc))
                cb_rows = self._get_stale(cache_key)
                if cb_rows is None:
                    return []

        # Coinbase rows: [time, low, high, open, close, volume]
        cb_by_ts: dict[int, float] = {}
        for row in cb_rows:
            if not isinstance(row, list) or len(row) < 5:
                continue
            ts = number(row[0])
            close_px = number(row[4])
            if ts is not None and close_px is not None and close_px > 0:
                cb_by_ts[int(ts)] = close_px

        if not cb_by_ts:
            return []

        aligned: dict[int, float] = {}
        for candle in binance_candles:
            if not isinstance(candle, dict):
                continue
            ts_raw = candle.get('time')
            bn_close = number(candle.get('close'))
            if ts_raw is None or bn_close is None or bn_close <= 0:
                continue
            ts = int(ts_raw)
            if iv == '4h':
                # Use the last 1h Coinbase close within the 4h candle [ts, ts + 14400)
                cb_close = (
                    cb_by_ts.get(ts + 10800)
                    or cb_by_ts.get(ts + 7200)
                    or cb_by_ts.get(ts + 3600)
                    or cb_by_ts.get(ts)
                )
            else:
                cb_close = cb_by_ts.get(ts)

            if cb_close is not None and cb_close > 0:
                aligned[ts] = ((cb_close - bn_close) / bn_close) * 100.0

        return [{'time': ts, 'value': aligned[ts]} for ts in sorted(aligned.keys())]

    def _fetch_deribit_asset_overview(self, currency: str, perp_map: dict[str, dict]) -> dict:
        """Fetch Deribit DVOL + options OI/volume/put-call ratio for BTC or ETH."""
        now_ms = int(time.time() * 1000)
        start_ms = now_ms - (48 * 3600 * 1000)

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_opt = pool.submit(
                self._get_json,
                DERIBIT_BOOK_SUMMARY,
                {'currency': currency, 'kind': 'option'},
            )
            f_dvol = pool.submit(
                self._get_json,
                DERIBIT_DVOL,
                {
                    'currency': currency,
                    'start_timestamp': start_ms,
                    'end_timestamp': now_ms,
                    'resolution': 3600,
                },
            )
            try:
                opt_payload = f_opt.result() or {}
            except Exception as exc:
                LOG.warning('Deribit %s options fetch failed: %s', currency, error(exc))
                opt_payload = None
            try:
                dvol_payload = f_dvol.result() or {}
            except Exception as exc:
                LOG.warning('Deribit %s DVOL fetch failed: %s', currency, error(exc))
                dvol_payload = None

        perp = perp_map.get(currency) or {}
        perp_price = perp.get('price')
        funding_8h_pct = perp.get('funding_8h_pct')

        # Parse DVOL
        dvol = None
        dvol_change_24h = None
        if isinstance(dvol_payload, dict):
            series = ((dvol_payload.get('result') or {}).get('data')) or []
            parsed_dvol = []
            for pt in series:
                if isinstance(pt, list) and len(pt) >= 5:
                    t_ms = number(pt[0])
                    close_v = number(pt[4])
                    if t_ms is not None and close_v is not None:
                        parsed_dvol.append((int(t_ms), close_v))
            parsed_dvol.sort(key=lambda x: x[0])
            if parsed_dvol:
                latest_ts, latest_val = parsed_dvol[-1]
                dvol = latest_val
                target_prev = latest_ts - 86_400_000
                earlier = [p for p in parsed_dvol[:-1] if p[0] <= target_prev + 3_600_000]
                if earlier:
                    prev_pt = min(earlier, key=lambda p: abs(p[0] - target_prev))
                    dvol_change_24h = latest_val - prev_pt[1]
                elif len(parsed_dvol) >= 2:
                    dvol_change_24h = latest_val - parsed_dvol[0][1]

        # Parse Options Book Summary
        calls_oi = None
        puts_oi = None
        options_oi_usd = None
        options_volume_24h_usd = None
        put_call_oi_ratio = None
        if isinstance(opt_payload, dict) and isinstance(opt_payload.get('result'), list):
            opt_rows = opt_payload['result']
            c_oi = 0.0
            p_oi = 0.0
            vol_usd = 0.0
            fallback_spot = perp_price
            for row in opt_rows:
                if not isinstance(row, dict):
                    continue
                inst = str(row.get('instrument_name') or '').upper()
                oi = number(row.get('open_interest')) or 0.0
                vol = number(row.get('volume')) or 0.0
                under_px = number(row.get('underlying_price')) or number(row.get('estimated_delivery_price')) or fallback_spot
                if fallback_spot is None and under_px and under_px > 0:
                    fallback_spot = under_px
                if inst.endswith('-C'):
                    c_oi += oi
                elif inst.endswith('-P'):
                    p_oi += oi
                if vol > 0 and under_px and under_px > 0:
                    vol_usd += vol * under_px
                else:
                    v_u = number(row.get('volume_usd'))
                    if v_u and v_u > 0:
                        vol_usd += v_u

            calls_oi = c_oi
            puts_oi = p_oi
            put_call_oi_ratio = (p_oi / c_oi) if c_oi > 0 else None
            spot_ref = perp_price or fallback_spot
            if spot_ref and spot_ref > 0:
                options_oi_usd = (c_oi + p_oi) * spot_ref
            options_volume_24h_usd = vol_usd

        return {
            'dvol': dvol,
            'dvol_change_24h': dvol_change_24h,
            'perp_price': perp_price,
            'funding_8h_pct': funding_8h_pct,
            'options_oi_usd': options_oi_usd,
            'options_volume_24h_usd': options_volume_24h_usd,
            'put_call_oi_ratio': put_call_oi_ratio,
            'calls_oi': calls_oi,
            'puts_oi': puts_oi,
        }

    def get_deribit_overview(self) -> dict:
        """Fetch Deribit BTC & ETH DVOL, perps, options OI, volume, and Put/Call OI ratio."""
        cache_key = 'overview:deribit'
        cached = self._get_cached(cache_key, 60.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        perp_map = self._fetch_deribit_perps()
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_btc = pool.submit(self._fetch_deribit_asset_overview, 'BTC', perp_map)
            f_eth = pool.submit(self._fetch_deribit_asset_overview, 'ETH', perp_map)
            btc = f_btc.result()
            eth = f_eth.result()

        total_oi_usd = (btc.get('options_oi_usd') or 0.0) + (eth.get('options_oi_usd') or 0.0)
        has_data = any(
            v is not None
            for section in (btc, eth)
            for v in (section.get('dvol'), section.get('perp_price'), section.get('options_oi_usd'))
        )
        latency = (time.perf_counter() - t0) * 1000.0

        if has_data:
            result = {
                'btc': btc,
                'eth': eth,
                'total_options_oi_usd': total_oi_usd,
                'updated': now(),
            }
            self._set_cached(cache_key, result)
            self._record_venue('deribit', 'ok', latency, len(perp_map) + 2, None)
            return result

        stale = self._get_stale(cache_key)
        if stale is not None:
            self._record_venue('deribit', 'degraded', latency, None, 'Deribit overview refresh failed')
            return stale

        self._record_venue('deribit', 'error', latency, 0, 'Deribit overview unavailable')
        return {
            'btc': btc,
            'eth': eth,
            'total_options_oi_usd': 0.0,
            'updated': now(),
        }

    def get_defi_liquidity(self) -> dict:
        """Fetch DeFiLlama global stablecoin supply, 7d net flow, and top chains TVL."""
        cache_key = 'overview:defillama'
        cached = self._get_cached(cache_key, 60.0)
        if cached is not None:
            return cached

        t0 = time.perf_counter()
        errors: list[str] = []
        stables_payload = None
        chains_payload = None

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_st = pool.submit(self._get_json, DEFILLAMA_STABLES, {'includePrices': 'false'})
            f_ch = pool.submit(self._get_json, DEFILLAMA_CHAINS)
            try:
                stables_payload = f_st.result()
            except Exception as exc:
                errors.append(f'Stablecoins: {error(exc)}')
            try:
                chains_payload = f_ch.result()
            except Exception as exc:
                errors.append(f'Chains: {error(exc)}')

        stablecoins_list: list[dict] = []
        total_mcap = 0.0
        total_prev_week = 0.0

        if isinstance(stables_payload, dict):
            assets = stables_payload.get('peggedAssets') or []
            parsed_stables = []
            for asset in assets:
                if not isinstance(asset, dict):
                    continue
                circ = asset.get('circulating') or {}
                mcap = number(circ.get('peggedUSD'))
                if mcap is None or mcap <= 0:
                    continue
                prev_w = number((asset.get('circulatingPrevWeek') or {}).get('peggedUSD'))
                total_mcap += mcap
                if prev_w is not None and prev_w > 0:
                    total_prev_week += prev_w
                chg_7d = ((mcap - prev_w) / prev_w * 100.0) if (prev_w and prev_w > 0) else None
                parsed_stables.append({
                    'symbol': str(asset.get('symbol') or '').upper(),
                    'name': str(asset.get('name') or ''),
                    'mcap_usd': mcap,
                    'change_7d_pct': chg_7d,
                })

            parsed_stables.sort(key=lambda x: x['mcap_usd'], reverse=True)
            for item in parsed_stables[:12]:
                item['share_pct'] = (item['mcap_usd'] / total_mcap * 100.0) if total_mcap > 0 else 0.0
                stablecoins_list.append(item)

        change_7d_usd = (total_mcap - total_prev_week) if total_prev_week > 0 else 0.0
        change_7d_pct = ((change_7d_usd / total_prev_week) * 100.0) if total_prev_week > 0 else None

        total_tvl = 0.0
        top_chains: list[dict] = []
        if isinstance(chains_payload, list):
            parsed_chains = []
            for ch in chains_payload:
                if not isinstance(ch, dict):
                    continue
                tvl = number(ch.get('tvl'))
                name = str(ch.get('name') or '').strip()
                if not name or tvl is None or tvl <= 0:
                    continue
                total_tvl += tvl
                parsed_chains.append({'name': name, 'tvl_usd': tvl})

            parsed_chains.sort(key=lambda x: x['tvl_usd'], reverse=True)
            for item in parsed_chains[:12]:
                item['share_pct'] = (item['tvl_usd'] / total_tvl * 100.0) if total_tvl > 0 else 0.0
                top_chains.append(item)

        latency = (time.perf_counter() - t0) * 1000.0
        if stablecoins_list or top_chains:
            result = {
                'total_stablecoin_mcap_usd': total_mcap,
                'stablecoin_change_7d_usd': change_7d_usd,
                'stablecoin_change_7d_pct': change_7d_pct,
                'stablecoins': stablecoins_list,
                'total_defi_tvl_usd': total_tvl,
                'top_chains': top_chains,
                'updated': now(),
            }
            self._set_cached(cache_key, result)
            status = 'degraded' if errors else 'ok'
            self._record_venue(
                'defillama',
                status,
                latency,
                len(stablecoins_list) + len(top_chains),
                '; '.join(errors) or None,
            )
            return result

        err_msg = '; '.join(errors) or 'DeFiLlama unavailable'
        LOG.warning('DeFiLlama fetch failed: %s', err_msg)
        stale = self._get_stale(cache_key)
        if stale is not None:
            self._record_venue('defillama', 'degraded', latency, None, err_msg)
            return stale

        self._record_venue('defillama', 'error', latency, 0, err_msg)
        return {
            'total_stablecoin_mcap_usd': 0.0,
            'stablecoin_change_7d_usd': 0.0,
            'stablecoin_change_7d_pct': None,
            'stablecoins': [],
            'total_defi_tvl_usd': 0.0,
            'top_chains': [],
            'updated': now(),
        }
