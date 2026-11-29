"""Crypto derivatives microstructure (Binance Futures/Spot + Hyperliquid), GeckoTerminal OHLCV, and F&G."""

import calendar
import logging
import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests
from requests.adapters import HTTPAdapter

from .helpers import price_series
from .jupiter import TOKENS_BY_SYMBOL, resolve_trade_token
from .sources import error, number
from .store import now

LOG = logging.getLogger('atlas.crypto')

BINANCE_FAPI = 'https://fapi.binance.com'
BINANCE_SPOT = 'https://api.binance.com'
HYPERLIQUID_API = 'https://api.hyperliquid.xyz/info'
GECKOTERMINAL_API = 'https://api.geckoterminal.com/api/v2'
COINGECKO_API = 'https://api.coingecko.com/api/v3'
ALT_FNG_API = 'https://api.alternative.me/fng/?limit=2'

CURATED_PERPS = [
    {'symbol': 'SOLUSDT', 'base': 'SOL', 'name': 'Solana Perp'},
    {'symbol': 'BTCUSDT', 'base': 'BTC', 'name': 'Bitcoin Perp'},
    {'symbol': 'ETHUSDT', 'base': 'ETH', 'name': 'Ethereum Perp'},
    {'symbol': 'XRPUSDT', 'base': 'XRP', 'name': 'XRP Perp'},
    {'symbol': 'BNBUSDT', 'base': 'BNB', 'name': 'BNB Perp'},
    {'symbol': 'DOGEUSDT', 'base': 'DOGE', 'name': 'Dogecoin Perp'},
    {'symbol': 'SUIUSDT', 'base': 'SUI', 'name': 'Sui Perp'},
    {'symbol': 'AVAXUSDT', 'base': 'AVAX', 'name': 'Avalanche Perp'},
    {'symbol': 'LINKUSDT', 'base': 'LINK', 'name': 'Chainlink Perp'},
    {'symbol': 'ADAUSDT', 'base': 'ADA', 'name': 'Cardano Perp'},
    {'symbol': 'JUPUSDT', 'base': 'JUP', 'name': 'Jupiter Perp'},
    {'symbol': 'WIFUSDT', 'base': 'WIF', 'name': 'dogwifhat Perp'},
    {'symbol': 'JTOUSDT', 'base': 'JTO', 'name': 'Jito Perp'},
    {'symbol': 'PYTHUSDT', 'base': 'PYTH', 'name': 'Pyth Perp'},
    {'symbol': 'RAYUSDT', 'base': 'RAY', 'name': 'Raydium Perp'},
    {'symbol': 'RENDERUSDT', 'base': 'RENDER', 'name': 'Render Perp'},
    {'symbol': '1000BONKUSDT', 'base': 'BONK', 'name': '1000BONK Perp'},
    {'symbol': 'NEARUSDT', 'base': 'NEAR', 'name': 'NEAR Perp'},
    {'symbol': 'ARBUSDT', 'base': 'ARB', 'name': 'Arbitrum Perp'},
    {'symbol': 'OPUSDT', 'base': 'OP', 'name': 'Optimism Perp'},
    {'symbol': 'INJUSDT', 'base': 'INJ', 'name': 'Injective Perp'},
    {'symbol': 'APTUSDT', 'base': 'APT', 'name': 'Aptos Perp'},
    {'symbol': 'LTCUSDT', 'base': 'LTC', 'name': 'Litecoin Perp'},
    {'symbol': 'HYPEUSDT', 'base': 'HYPE', 'name': 'Hyperliquid Perp'},
]
CURATED_PERP_MAP = {p['symbol']: p for p in CURATED_PERPS}

ALLOWED_INTERVALS = {
    '1m': {'oi_period': '5m', 'gt_tf': 'minute', 'gt_agg': 1},
    '5m': {'oi_period': '5m', 'gt_tf': 'minute', 'gt_agg': 5},
    '15m': {'oi_period': '15m', 'gt_tf': 'minute', 'gt_agg': 15},
    '1h': {'oi_period': '1h', 'gt_tf': 'hour', 'gt_agg': 1},
    '4h': {'oi_period': '4h', 'gt_tf': 'hour', 'gt_agg': 4},
    '1d': {'oi_period': '1d', 'gt_tf': 'day', 'gt_agg': 1},
}


def _build_cvd_candles(klines: list) -> tuple[list[dict], list[dict]]:
    """Compute cumulative volume delta candles and line points from Binance klines.

    Each kline: [openTimeMs, open, high, low, close, volume, closeTimeMs, quoteVol, trades, takerBuyBase, takerBuyQuote, ignore].
    """
    candles = []
    line = []
    running = 0.0
    for row in klines or []:
        if not isinstance(row, list) or len(row) < 10:
            continue
        ts = int(row[0] // 1000)
        vol = number(row[5]) or 0.0
        buy_vol = number(row[9])
        if buy_vol is None:
            continue
        delta = (2.0 * buy_vol) - vol
        prev = running
        running = prev + delta
        candles.append({
            'time': ts,
            'open': prev,
            'high': max(prev, running),
            'low': min(prev, running),
            'close': running,
            'delta': delta,
        })
        line.append({'time': ts, 'value': running})
    return candles, line


def _dedup_sorted(items: list[dict], time_key: str = 'time') -> list[dict]:
    """Sort series ascending by integer Unix timestamp and drop duplicate timestamps."""
    seen = {}
    for item in items:
        t = item.get(time_key)
        if t is None:
            continue
        seen[int(t)] = {**item, time_key: int(t)}
    return [seen[k] for k in sorted(seen.keys())]


def _align_oi_candles(oi_rows: list[dict], target_times: list[int]) -> list[dict]:
    """Align Binance OI history points to chart timestamps as open/close OI candles."""
    if not oi_rows or not target_times:
        return []
    parsed = []
    for r in oi_rows:
        ts_ms = r.get('timestamp')
        oi = number(r.get('sumOpenInterest'))
        if ts_ms is None or oi is None:
            continue
        parsed.append((int(ts_ms // 1000), oi))
    parsed.sort(key=lambda x: x[0])
    if not parsed:
        return []

    out = []
    idx = 0
    last_oi = parsed[0][1]
    prev_candle_close = last_oi
    for ts in target_times:
        while idx < len(parsed) and parsed[idx][0] <= ts:
            last_oi = parsed[idx][1]
            idx += 1
        out.append({
            'time': ts,
            'open': prev_candle_close,
            'high': max(prev_candle_close, last_oi),
            'low': min(prev_candle_close, last_oi),
            'close': last_oi,
        })
        prev_candle_close = last_oi
    return out


def _align_step_series(points: list[tuple[int, float]], target_times: list[int]) -> list[dict]:
    """Step-align sparse observations (e.g., 8h funding rates) onto candle timestamps."""
    if not points or not target_times:
        return []
    ordered = sorted(points, key=lambda x: x[0])
    out = []
    idx = 0
    current = ordered[0][1]
    for ts in target_times:
        while idx < len(ordered) and ordered[idx][0] <= ts:
            current = ordered[idx][1]
            idx += 1
        out.append({'time': ts, 'value': current})
    return out


class CryptoDataService:
    """Fetches and caches real-time crypto perps microstructure and Solana DEX OHLCV."""

    def __init__(self):
        self.session = requests.Session()
        adapter = HTTPAdapter(pool_connections=16, pool_maxsize=16)
        self.session.mount('https://', adapter)
        self.session.mount('http://', adapter)
        self._lock = threading.Lock()
        self._cache: dict[str, tuple[float, object]] = {}

    def _get_cached(self, key: str, ttl: float):
        now_ts = time.monotonic()
        with self._lock:
            hit = self._cache.get(key)
            if hit and (now_ts - hit[0]) < ttl:
                return hit[1]
        return None

    def _set_cached(self, key: str, value):
        with self._lock:
            self._cache[key] = (time.monotonic(), value)

    def _get_json(self, url: str, params=None, timeout: float = 10.0):
        resp = self.session.get(
            url,
            params=params,
            headers={'User-Agent': 'AtlasTerminal/3.0', 'Accept': 'application/json'},
            timeout=timeout,
        )
        resp.raise_for_status()
        return resp.json()

    def _post_json(self, url: str, body: dict, timeout: float = 10.0):
        resp = self.session.post(
            url,
            json=body,
            headers={'User-Agent': 'AtlasTerminal/3.0', 'Content-Type': 'application/json'},
            timeout=timeout,
        )
        resp.raise_for_status()
        return resp.json()

    def get_hyperliquid_ctx(self) -> dict[str, dict]:
        """Fetch Hyperliquid perp asset contexts (OI, hourly->8h funding, mark px, 24h vol)."""
        cached = self._get_cached('hl_ctx', 20.0)
        if cached is not None:
            return cached
        try:
            raw = self._post_json(HYPERLIQUID_API, {'type': 'metaAndAssetCtxs'})
            universe = (raw[0] or {}).get('universe') or []
            ctxs = raw[1] or []
            out = {}
            for meta, ctx in zip(universe, ctxs):
                coin = str(meta.get('name') or '').upper()
                if not coin:
                    continue
                oracle_px = number(ctx.get('oraclePx')) or number(ctx.get('markPx')) or 0.0
                oi_coins = number(ctx.get('openInterest')) or 0.0
                funding_1h = number(ctx.get('funding'))
                out[coin] = {
                    'coin': coin,
                    'mark_px': number(ctx.get('markPx')),
                    'oracle_px': oracle_px,
                    'funding_8h_pct': (funding_1h * 8.0 * 100.0) if funding_1h is not None else None,
                    'open_interest_coins': oi_coins,
                    'open_interest_usd': oi_coins * oracle_px if oracle_px > 0 else None,
                    'premium_pct': (number(ctx.get('premium')) or 0.0) * 100.0 if ctx.get('premium') is not None else None,
                    'day_vol_usd': number(ctx.get('dayNtlVlm')),
                }
            self._set_cached('hl_ctx', out)
            return out
        except Exception as exc:
            LOG.warning('Hyperliquid ctx fehlgeschlagen: %s', error(exc))
            return {}

    def get_global_overview(self) -> dict:
        """Fetch global crypto market cap, BTC dominance, and Fear & Greed Index."""
        cached = self._get_cached('global_overview', 60.0)
        if cached is not None:
            return cached

        out = {
            'total_market_cap_usd': None,
            'total_volume_24h_usd': None,
            'btc_dominance_pct': None,
            'eth_dominance_pct': None,
            'market_cap_change_24h_pct': None,
            'active_cryptocurrencies': None,
            'fear_greed_value': None,
            'fear_greed_label': None,
            'updated': now(),
        }

        def fetch_cg():
            d = (self._get_json(f'{COINGECKO_API}/global') or {}).get('data') or {}
            out['total_market_cap_usd'] = number((d.get('total_market_cap') or {}).get('usd'))
            out['total_volume_24h_usd'] = number((d.get('total_volume') or {}).get('usd'))
            out['btc_dominance_pct'] = number((d.get('market_cap_percentage') or {}).get('btc'))
            out['eth_dominance_pct'] = number((d.get('market_cap_percentage') or {}).get('eth'))
            out['market_cap_change_24h_pct'] = number(d.get('market_cap_change_percentage_24h_usd'))
            out['active_cryptocurrencies'] = d.get('active_cryptocurrencies')

        def fetch_fng():
            d = (self._get_json(ALT_FNG_API) or {}).get('data') or []
            if d:
                out['fear_greed_value'] = int(d[0].get('value'))
                out['fear_greed_label'] = d[0].get('value_classification')

        with ThreadPoolExecutor(max_workers=2) as pool:
            futs = [pool.submit(fetch_cg), pool.submit(fetch_fng)]
            for fut in as_completed(futs):
                try:
                    fut.result()
                except Exception as exc:
                    LOG.warning('Crypto Global Teilabruf fehlgeschlagen: %s', error(exc))

        self._set_cached('global_overview', out)
        return out

    def get_perp_markets(self) -> dict:
        """Return curated + high-volume crypto perpetuals merged across Binance and Hyperliquid."""
        cached = self._get_cached('perp_markets', 15.0)
        if cached is not None:
            return cached

        tickers_24h = []
        premium_map = {}
        errors = []

        def fetch_24h():
            return self._get_json(f'{BINANCE_FAPI}/fapi/v1/ticker/24hr')

        def fetch_premium():
            return self._get_json(f'{BINANCE_FAPI}/fapi/v1/premiumIndex')

        with ThreadPoolExecutor(max_workers=3) as pool:
            f24 = pool.submit(fetch_24h)
            fpr = pool.submit(fetch_premium)
            fhl = pool.submit(self.get_hyperliquid_ctx)
            try:
                tickers_24h = f24.result() or []
            except Exception as exc:
                errors.append('Binance 24h: ' + error(exc))
            try:
                for row in fpr.result() or []:
                    premium_map[row['symbol']] = row
            except Exception as exc:
                errors.append('Binance Premium: ' + error(exc))
            hl_map = fhl.result()

        by_sym = {row['symbol']: row for row in tickers_24h if isinstance(row, dict) and 'symbol' in row}
        selected = []
        seen = set()

        for entry in CURATED_PERPS:
            sym = entry['symbol']
            if sym in by_sym:
                selected.append((entry, by_sym[sym]))
                seen.add(sym)

        usdt_sorted = sorted(
            [
                r for r in tickers_24h
                if isinstance(r, dict)
                and str(r.get('symbol', '')).endswith('USDT')
                and r['symbol'] not in seen
            ],
            key=lambda x: number(x.get('quoteVolume')) or 0.0,
            reverse=True,
        )[:12]
        for r in usdt_sorted:
            sym = r['symbol']
            base = sym[:-4].removeprefix('1000')
            selected.append(({'symbol': sym, 'base': base, 'name': f'{base} Perp'}, r))

        rows = []
        for meta, row in selected:
            sym = meta['symbol']
            base = meta['base']
            prem = premium_map.get(sym, {})
            hl = hl_map.get(base, {})
            price = number(row.get('lastPrice'))
            chg_pct = number(row.get('priceChangePercent'))
            vol_usd = number(row.get('quoteVolume'))
            binance_funding = number(prem.get('lastFundingRate'))
            funding_8h_pct = binance_funding * 100.0 if binance_funding is not None else hl.get('funding_8h_pct')
            hl_funding = hl.get('funding_8h_pct')
            mark_px = number(prem.get('markPrice')) or price
            index_px = number(prem.get('indexPrice'))
            basis_pct = ((mark_px - index_px) / index_px * 100.0) if (mark_px and index_px) else hl.get('premium_pct')
            jup_tok = resolve_trade_token(sym)
            rows.append({
                'symbol': sym,
                'base': base,
                'name': meta['name'],
                'price': price,
                'change_24h_pct': chg_pct,
                'high_24h': number(row.get('highPrice')),
                'low_24h': number(row.get('lowPrice')),
                'volume_24h_usd': vol_usd,
                'funding_8h_pct': funding_8h_pct,
                'hl_funding_8h_pct': hl_funding,
                'hl_oi_usd': hl.get('open_interest_usd'),
                'basis_pct': basis_pct,
                'next_funding_time': prem.get('nextFundingTime'),
                'jupiter_symbol': jup_tok['symbol'],
                'jupiter_mint': jup_tok['mint'],
            })

        result = {
            'markets': rows,
            'total_binance_markets': len([r for r in tickers_24h if str(r.get('symbol', '')).endswith('USDT')]),
            'total_hyperliquid_markets': len(hl_map),
            'errors': errors,
            'updated': now(),
        }
        self._set_cached('perp_markets', result)
        return result

    def get_perp_chart(self, symbol: str, interval: str = '15m', limit: int = 200) -> dict:
        """Build 5-pane Velo-style crypto perp microstructure chart payload."""
        sym = symbol.strip().upper()
        if not sym.endswith('USDT'):
            sym = f'{sym}USDT'
        iv = interval if interval in ALLOWED_INTERVALS else '15m'
        lim = max(30, min(500, int(limit)))
        cache_key = f'perp_chart:{sym}:{iv}:{lim}'
        cached = self._get_cached(cache_key, 15.0)
        if cached is not None:
            return cached

        oi_period = ALLOWED_INTERVALS[iv]['oi_period']
        spot_sym = sym.removeprefix('1000') if sym.startswith('1000') else sym
        base = spot_sym[:-4]

        futures_klines = []
        spot_klines = []
        oi_hist = []
        funding_hist = []
        prem_klines = []
        ticker_24h = {}
        premium_now = {}

        def _f_klines():
            return self._get_json(f'{BINANCE_FAPI}/fapi/v1/klines', {'symbol': sym, 'interval': iv, 'limit': lim})

        def _s_klines():
            return self._get_json(f'{BINANCE_SPOT}/api/v3/klines', {'symbol': spot_sym, 'interval': iv, 'limit': lim})

        def _oi():
            return self._get_json(f'{BINANCE_FAPI}/futures/data/openInterestHist', {'symbol': sym, 'period': oi_period, 'limit': min(500, lim)})

        def _funding():
            return self._get_json(f'{BINANCE_FAPI}/fapi/v1/fundingRate', {'symbol': sym, 'limit': 120})

        def _prem_klines():
            return self._get_json(f'{BINANCE_FAPI}/fapi/v1/premiumIndexKlines', {'symbol': sym, 'interval': iv, 'limit': lim})

        def _t24():
            return self._get_json(f'{BINANCE_FAPI}/fapi/v1/ticker/24hr', {'symbol': sym})

        def _pnow():
            return self._get_json(f'{BINANCE_FAPI}/fapi/v1/premiumIndex', {'symbol': sym})

        with ThreadPoolExecutor(max_workers=8) as pool:
            futs = {
                'fk': pool.submit(_f_klines),
                'sk': pool.submit(_s_klines),
                'oi': pool.submit(_oi),
                'fr': pool.submit(_funding),
                'pk': pool.submit(_prem_klines),
                't24': pool.submit(_t24),
                'pn': pool.submit(_pnow),
                'hl': pool.submit(self.get_hyperliquid_ctx),
            }
            results = {}
            for k, fut in futs.items():
                try:
                    results[k] = fut.result()
                except Exception as exc:
                    results[k] = None
                    LOG.debug('Perp chart %s part %s: %s', sym, k, error(exc))

        futures_klines = results['fk'] or []
        if not futures_klines:
            raise ValueError(f'Keine Futures-Kursdaten für {sym} von Binance verfügbar')

        spot_klines = results['sk'] or []
        oi_hist = results['oi'] or []
        funding_hist = results['fr'] or []
        prem_klines = results['pk'] or []
        ticker_24h = results['t24'] or {}
        premium_now = results['pn'] or {}
        hl_map = results['hl'] or {}
        hl = hl_map.get(base, {})

        candles = []
        volumes = []
        for row in futures_klines:
            ts = int(row[0] // 1000)
            o, h, l, c, v = number(row[1]), number(row[2]), number(row[3]), number(row[4]), number(row[5])
            if None in (o, h, l, c):
                continue
            candles.append({'time': ts, 'open': o, 'high': h, 'low': l, 'close': c})
            volumes.append({
                'time': ts,
                'value': v or 0.0,
                'color': 'rgba(241, 245, 249, 0.35)' if c >= o else 'rgba(100, 116, 139, 0.35)',
            })
        candles = _dedup_sorted(candles)
        volumes = _dedup_sorted(volumes)
        target_times = [c['time'] for c in candles]

        _, perp_cvd_raw = _build_cvd_candles(futures_klines)
        perp_cvd = _dedup_sorted(perp_cvd_raw)

        spot_cvd_raw, _ = _build_cvd_candles(spot_klines)
        spot_cvd = _dedup_sorted(spot_cvd_raw)

        oi_candles = _align_oi_candles(oi_hist, target_times)

        funding_pts = []
        for row in funding_hist:
            ft = row.get('fundingTime')
            fr = number(row.get('fundingRate'))
            if ft is not None and fr is not None:
                funding_pts.append((int(ft // 1000), fr * 100.0))
        live_fr = number(premium_now.get('lastFundingRate'))
        if live_fr is not None and target_times:
            funding_pts.append((target_times[-1], live_fr * 100.0))
        funding_series = _align_step_series(funding_pts, target_times)

        premium_series = []
        for row in prem_klines:
            ts = int(row[0] // 1000)
            c_val = number(row[4])
            if c_val is not None:
                pct_val = c_val * 100.0
                premium_series.append({
                    'time': ts,
                    'value': pct_val,
                    'color': 'rgba(148, 163, 184, 0.72)' if pct_val < 0 else 'rgba(59, 130, 246, 0.72)',
                })
        premium_series = _dedup_sorted(premium_series)

        last_price = number(ticker_24h.get('lastPrice')) or candles[-1]['close']
        latest_oi_coins = oi_candles[-1]['close'] if oi_candles else None
        latest_oi_usd = (latest_oi_coins * last_price) if (latest_oi_coins is not None and last_price) else None
        funding_8h_pct = (live_fr * 100.0) if live_fr is not None else (funding_series[-1]['value'] if funding_series else None)
        annualized_funding = funding_8h_pct * 3.0 * 365.0 if funding_8h_pct is not None else None
        mark_px = number(premium_now.get('markPrice'))
        index_px = number(premium_now.get('indexPrice'))
        prem_pct = ((mark_px - index_px) / index_px * 100.0) if (mark_px and index_px) else (premium_series[-1]['value'] if premium_series else None)

        spot_cvd_delta = (spot_cvd[-1]['close'] - spot_cvd[max(0, len(spot_cvd) - 20)]['open']) if len(spot_cvd) >= 2 else None
        perp_cvd_delta = (perp_cvd[-1]['value'] - perp_cvd[max(0, len(perp_cvd) - 20)]['value']) if len(perp_cvd) >= 2 else None

        jup_tok = resolve_trade_token(sym)
        payload = {
            'symbol': sym,
            'display_symbol': sym,
            'name': CURATED_PERP_MAP.get(sym, {}).get('name', f'{base} Perpetual'),
            'asset_class': 'crypto_perp',
            'exchange': 'Binance-Futures · Hyperliquid',
            'interval': iv,
            'currency': 'USD',
            'candles': candles,
            'volume': volumes,
            'spot_cvd': spot_cvd,
            'perp_cvd': perp_cvd,
            'open_interest': oi_candles,
            'funding_rate': funding_series,
            'premium': premium_series,
            'stats': {
                'last_price': last_price,
                'change_24h_pct': number(ticker_24h.get('priceChangePercent')),
                'high_24h': number(ticker_24h.get('highPrice')),
                'low_24h': number(ticker_24h.get('lowPrice')),
                'volume_24h_usd': number(ticker_24h.get('quoteVolume')),
                'oi_coins': latest_oi_coins,
                'oi_usd': latest_oi_usd,
                'funding_8h_pct': funding_8h_pct,
                'annualized_funding_pct': annualized_funding,
                'next_funding_time': premium_now.get('nextFundingTime'),
                'premium_pct': prem_pct,
                'hl_oi_usd': hl.get('open_interest_usd'),
                'hl_funding_8h_pct': hl.get('funding_8h_pct'),
                'spot_cvd_delta': spot_cvd_delta,
                'perp_cvd_delta': perp_cvd_delta,
                'jupiter_token': jup_tok,
            },
            'updated': now(),
        }
        self._set_cached(cache_key, payload)
        return payload

    def _top_solana_pool(self, mint: str) -> tuple[str, str]:
        cache_key = f'gt_pool:{mint}'
        cached = self._get_cached(cache_key, 3600.0)
        if cached is not None:
            return cached
        data = self._get_json(f'{GECKOTERMINAL_API}/networks/solana/tokens/{mint}/pools', {'page': 1})
        pools = data.get('data') or []
        if not pools:
            raise ValueError(f'Kein Solana DEX-Pool für {mint} gefunden')
        attrs = pools[0].get('attributes') or {}
        pool_addr = attrs.get('address')
        pool_name = attrs.get('name') or 'Solana DEX'
        if not pool_addr:
            raise ValueError(f'Pool-Adresse fehlt für {mint}')
        res = (pool_addr, pool_name)
        self._set_cached(cache_key, res)
        return res

    def get_solana_token_chart(
        self,
        token_entry: dict,
        interval: str = '15m',
        limit: int = 200,
        db=None,
        jupiter_client=None,
    ) -> dict:
        """Fetch live Solana on-chain OHLCV from GeckoTerminal + xStock TradFi basis series."""
        iv = interval if interval in ALLOWED_INTERVALS else '15m'
        lim = max(20, min(300, int(limit)))
        mint = token_entry['mint']
        cache_key = f'sol_chart:{mint}:{iv}:{lim}'
        cached = self._get_cached(cache_key, 25.0)
        if cached is not None:
            return cached

        pool_addr, pool_name = self._top_solana_pool(mint)
        gt_tf = ALLOWED_INTERVALS[iv]['gt_tf']
        gt_agg = ALLOWED_INTERVALS[iv]['gt_agg']
        raw = self._get_json(
            f'{GECKOTERMINAL_API}/networks/solana/pools/{pool_addr}/ohlcv/{gt_tf}',
            {'aggregate': gt_agg, 'limit': lim, 'currency': 'usd'},
        )
        ohlcv_list = ((raw.get('data') or {}).get('attributes') or {}).get('ohlcv_list') or []
        if not ohlcv_list:
            raise ValueError(f'Keine On-Chain OHLCV-Daten für {token_entry["symbol"]}')

        candles = []
        volumes = []
        for row in ohlcv_list:
            if not isinstance(row, list) or len(row) < 6:
                continue
            ts = int(row[0])
            o, h, l, c, v = number(row[1]), number(row[2]), number(row[3]), number(row[4]), number(row[5])
            if None in (o, h, l, c):
                continue
            candles.append({'time': ts, 'open': o, 'high': h, 'low': l, 'close': c})
            volumes.append({
                'time': ts,
                'value': v or 0.0,
                'color': 'rgba(241, 245, 249, 0.38)' if c >= o else 'rgba(100, 116, 139, 0.38)',
            })
        candles = _dedup_sorted(candles)
        volumes = _dedup_sorted(volumes)

        u_sym = token_entry.get('underlying')
        u_price = None
        u_date = None
        basis_series = []
        if db is not None and u_sym:
            rec = db.get('prices', u_sym)
            rows = rec.get('data') or []
            if rows and not rec.get('error'):
                u_price = number(rows[-1].get('close'))
                u_date = rows[-1].get('date')
                if u_price and u_price > 0:
                    basis_series = [
                        {
                            'time': c['time'],
                            'value': ((c['close'] - u_price) / u_price) * 100.0,
                        }
                        for c in candles
                    ]

        jup_px = None
        jup_chg = None
        jup_liq = None
        if jupiter_client is not None:
            p = jupiter_client.get_prices([mint]).get(mint, {})
            jup_px = p.get('usd_price')
            jup_chg = p.get('change_24h')
            jup_liq = p.get('liquidity')

        last_price = jup_px or candles[-1]['close']
        basis_pct = ((last_price - u_price) / u_price * 100.0) if (last_price and u_price and u_price > 0) else None
        change_pct = jup_chg
        if change_pct is None and len(candles) >= 2 and candles[0]['close'] > 0:
            change_pct = ((candles[-1]['close'] / candles[0]['close']) - 1.0) * 100.0

        payload = {
            'symbol': token_entry['symbol'],
            'display_symbol': token_entry['symbol'],
            'name': token_entry['name'],
            'asset_class': 'xstock' if token_entry['category'] == 'xstock' else 'solana_token',
            'exchange': f'Solana On-Chain · {pool_name}',
            'interval': iv,
            'currency': 'USD',
            'candles': candles,
            'volume': volumes,
            'basis_series': basis_series,
            'underlying_symbol': u_sym,
            'underlying_price': u_price,
            'underlying_date': u_date,
            'stats': {
                'last_price': last_price,
                'change_24h_pct': change_pct,
                'high_24h': max((c['high'] for c in candles[-96:]), default=None),
                'low_24h': min((c['low'] for c in candles[-96:]), default=None),
                'volume_24h_usd': sum((v['value'] for v in volumes[-96:]), 0.0),
                'liquidity_usd': jup_liq,
                'basis_pct': basis_pct,
                'underlying_price': u_price,
                'underlying_symbol': u_sym,
                'jupiter_token': token_entry,
            },
            'updated': now(),
        }
        self._set_cached(cache_key, payload)
        return payload

    def get_tradfi_chart(self, symbol: str, db, interval: str = '1d', live_quote: dict | None = None) -> dict:
        """Build multi-pane chart payload from SQLite TradFi daily OHLCV + MA50/MA200."""
        sym = symbol.strip().upper()
        universe = (db.get('config', 'universe') or {}).get('data') or []
        meta = next((t for t in universe if t['symbol'] == sym), None)
        if not meta:
            raise ValueError(f'Symbol {sym} nicht gefunden')

        price_rec = db.get('prices', sym, 'Yahoo Finance · yfinance')
        inst_rec = db.get('instrument', sym, 'Yahoo Finance')
        rows = price_rec.get('data') or []
        if not rows or price_rec.get('error'):
            raise ValueError(price_rec.get('error') or f'Keine Kursdaten für {sym}')

        p_s = price_series(price_rec)
        ma50_vals = p_s.rolling(50).mean().to_numpy()
        ma200_vals = p_s.rolling(200).mean().to_numpy()

        candles = []
        volumes = []
        ma50 = []
        ma200 = []
        prev_close = None
        for idx, row in enumerate(rows):
            dt_str = row.get('date')
            close = number(row.get('close'))
            if not dt_str or close is None:
                continue
            ts = int(calendar.timegm(time.strptime(dt_str[:10], '%Y-%m-%d')))
            o = number(row.get('open')) or prev_close or close
            h = number(row.get('high')) or max(o, close)
            l = number(row.get('low')) or min(o, close)
            v = number(row.get('volume')) or 0.0
            candles.append({'time': ts, 'open': o, 'high': h, 'low': l, 'close': close})
            volumes.append({
                'time': ts,
                'value': v,
                'color': 'rgba(241, 245, 249, 0.38)' if close >= o else 'rgba(100, 116, 139, 0.38)',
            })
            if idx < len(ma50_vals) and math.isfinite(float(ma50_vals[idx])):
                ma50.append({'time': ts, 'value': float(ma50_vals[idx])})
            if idx < len(ma200_vals) and math.isfinite(float(ma200_vals[idx])):
                ma200.append({'time': ts, 'value': float(ma200_vals[idx])})
            prev_close = close

        candles = _dedup_sorted(candles)
        volumes = _dedup_sorted(volumes)
        last_px = (live_quote or {}).get('price') or candles[-1]['close']
        prev_px = candles[-2]['close'] if len(candles) >= 2 else None
        chg_pct = (live_quote or {}).get('change_pct')
        if chg_pct is None and prev_px:
            chg_pct = ((last_px / prev_px) - 1.0) * 100.0
        cur = (inst_rec.get('data') or {}).get('currency') or 'USD'

        jup_tok = resolve_trade_token(sym) if sym in TOKENS_BY_SYMBOL or sym in (
            'NVDA', 'AAPL', 'TSLA', 'MSFT', 'AMZN', 'GOOGL', 'META', 'SPY', 'QQQ', 'GC=F', 'BTC-USD', 'ETH-USD', 'SOL-USD'
        ) else None

        return {
            'symbol': sym,
            'display_symbol': sym,
            'name': meta['name'],
            'asset_class': 'tradfi',
            'exchange': f'Yahoo Finance · {meta["region"]} {meta["type"]}',
            'interval': '1d',
            'currency': cur,
            'candles': candles,
            'volume': volumes,
            'ma50': _dedup_sorted(ma50),
            'ma200': _dedup_sorted(ma200),
            'stats': {
                'last_price': last_px,
                'change_24h_pct': chg_pct,
                'high_24h': max((c['high'] for c in candles[-252:]), default=None),
                'low_24h': min((c['low'] for c in candles[-252:]), default=None),
                'volume_24h_usd': candles[-1]['close'] * (volumes[-1]['value'] if volumes else 0.0),
                'jupiter_token': jup_tok,
            },
            'updated': now(),
        }

    def get_heatmap_data(self, db, jupiter_client) -> dict:
        """Assemble combined Crypto Perps + xStocks heatmap items."""
        perps = self.get_perp_markets().get('markets') or []
        xstocks = jupiter_client.get_registry_with_prices(db, category='xstock')
        return {
            'perps': perps[:24],
            'xstocks': xstocks,
            'updated': now(),
        }
