"""Jupiter Price v3, token search, and verified xStocks/Crypto registry client."""

import logging
import os
import re
import threading
import time

import requests
from requests.adapters import HTTPAdapter

from .sources import error, number

LOG = logging.getLogger('atlas.jupiter')

JUPITER_BASE = 'https://api.jup.ag'
JUPITER_LITE_BASE = 'https://lite-api.jup.ag'
TOKEN_PROGRAM_LEGACY = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
TOKEN_PROGRAM_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'

USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
SOL_MINT = 'So11111111111111111111111111111111111111112'

# All 30 Solana SPL and Token-2022 mints verified against Jupiter Price v3 & Ultra Search.
VERIFIED_TOKENS = [
    # Stablecoins
    {
        'symbol': 'USDC',
        'name': 'USD Coin',
        'mint': USDC_MINT,
        'decimals': 6,
        'category': 'stable',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': None,
        'underlying': None,
        'verified': True,
    },
    {
        'symbol': 'USDT',
        'name': 'Tether USD',
        'mint': 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
        'decimals': 6,
        'category': 'stable',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': None,
        'underlying': None,
        'verified': True,
    },
    # Major Solana & Cross-Chain Crypto
    {
        'symbol': 'SOL',
        'name': 'Solana',
        'mint': SOL_MINT,
        'decimals': 9,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'SOLUSDT',
        'underlying': 'SOL-USD',
        'verified': True,
    },
    {
        'symbol': 'cbBTC',
        'name': 'Coinbase Wrapped BTC',
        'mint': 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij',
        'decimals': 8,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'BTCUSDT',
        'underlying': 'BTC-USD',
        'verified': True,
    },
    {
        'symbol': 'WBTC',
        'name': 'Wrapped Bitcoin (Wormhole)',
        'mint': '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh',
        'decimals': 8,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'BTCUSDT',
        'underlying': 'BTC-USD',
        'verified': True,
    },
    {
        'symbol': 'WETH',
        'name': 'Wrapped Ether (Wormhole)',
        'mint': '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs',
        'decimals': 8,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'ETHUSDT',
        'underlying': 'ETH-USD',
        'verified': True,
    },
    {
        'symbol': 'JUP',
        'name': 'Jupiter',
        'mint': 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
        'decimals': 6,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'JUPUSDT',
        'underlying': None,
        'verified': True,
    },
    {
        'symbol': 'JLP',
        'name': 'Jupiter Perps LP',
        'mint': '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4',
        'decimals': 6,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': None,
        'underlying': None,
        'verified': True,
    },
    {
        'symbol': 'JTO',
        'name': 'Jito',
        'mint': 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
        'decimals': 9,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'JTOUSDT',
        'underlying': None,
        'verified': True,
    },
    {
        'symbol': 'PYTH',
        'name': 'Pyth Network',
        'mint': 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
        'decimals': 6,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'PYTHUSDT',
        'underlying': None,
        'verified': True,
    },
    {
        'symbol': 'BONK',
        'name': 'Bonk',
        'mint': 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
        'decimals': 5,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': '1000BONKUSDT',
        'underlying': None,
        'verified': True,
    },
    {
        'symbol': 'RAY',
        'name': 'Raydium',
        'mint': '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
        'decimals': 6,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'RAYUSDT',
        'underlying': None,
        'verified': True,
    },
    {
        'symbol': 'RENDER',
        'name': 'Render Token',
        'mint': 'rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof',
        'decimals': 8,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'RENDERUSDT',
        'underlying': None,
        'verified': True,
    },
    {
        'symbol': 'WIF',
        'name': 'dogwifhat',
        'mint': 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
        'decimals': 6,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': 'WIFUSDT',
        'underlying': None,
        'verified': True,
    },
    {
        'symbol': 'HNT',
        'name': 'Helium',
        'mint': 'hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux',
        'decimals': 8,
        'category': 'crypto',
        'token_program': TOKEN_PROGRAM_LEGACY,
        'binance_symbol': None,
        'underlying': None,
        'verified': True,
    },
    # Tokenized Stocks & ETFs (Backed Finance xStocks — Solana Token-2022)
    {
        'symbol': 'NVDAx',
        'name': 'NVIDIA xStock',
        'mint': 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'NVDA',
        'verified': True,
    },
    {
        'symbol': 'AAPLx',
        'name': 'Apple xStock',
        'mint': 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'AAPL',
        'verified': True,
    },
    {
        'symbol': 'TSLAx',
        'name': 'Tesla xStock',
        'mint': 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'TSLA',
        'verified': True,
    },
    {
        'symbol': 'MSFTx',
        'name': 'Microsoft xStock',
        'mint': 'XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'MSFT',
        'verified': True,
    },
    {
        'symbol': 'AMZNx',
        'name': 'Amazon xStock',
        'mint': 'Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'AMZN',
        'verified': True,
    },
    {
        'symbol': 'GOOGLx',
        'name': 'Alphabet xStock',
        'mint': 'XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'GOOGL',
        'verified': True,
    },
    {
        'symbol': 'METAx',
        'name': 'Meta xStock',
        'mint': 'Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'META',
        'verified': True,
    },
    {
        'symbol': 'SPYx',
        'name': 'S&P 500 ETF xStock',
        'mint': 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'SPY',
        'verified': True,
    },
    {
        'symbol': 'QQQx',
        'name': 'Nasdaq 100 ETF xStock',
        'mint': 'Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'QQQ',
        'verified': True,
    },
    {
        'symbol': 'COINx',
        'name': 'Coinbase xStock',
        'mint': 'Xs7ZdzSHLU9ftNJsii5fCeJhoRWSC32SQGzGQtePxNu',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'COIN',
        'verified': True,
    },
    {
        'symbol': 'MSTRx',
        'name': 'MicroStrategy xStock',
        'mint': 'XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'MSTR',
        'verified': True,
    },
    {
        'symbol': 'GLDx',
        'name': 'SPDR Gold xStock',
        'mint': 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'GC=F',
        'verified': True,
    },
    {
        'symbol': 'CRCLx',
        'name': 'Circle xStock',
        'mint': 'XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'CRCL',
        'verified': True,
    },
    {
        'symbol': 'PLTRx',
        'name': 'Palantir xStock',
        'mint': 'XsoBhf2ufR8fTyNSjqfU71DYGaE6Z3SUGAidpzriAA4',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'PLTR',
        'verified': True,
    },
    {
        'symbol': 'HOODx',
        'name': 'Robinhood xStock',
        'mint': 'XsvNBAYkrDRNhA7wPHQfX3ZUXZyZLdnCQDfHZ56bzpg',
        'decimals': 8,
        'category': 'xstock',
        'token_program': TOKEN_PROGRAM_2022,
        'binance_symbol': None,
        'underlying': 'HOOD',
        'verified': True,
    },
]

TOKENS_BY_MINT = {t['mint']: t for t in VERIFIED_TOKENS}
TOKENS_BY_SYMBOL = {t['symbol'].upper(): t for t in VERIFIED_TOKENS}

SYMBOL_TO_JUPITER_MAP = {
    'SOLUSDT': 'SOL',
    'SOL-USD': 'SOL',
    'BTCUSDT': 'cbBTC',
    'BTC-USD': 'cbBTC',
    'ETHUSDT': 'WETH',
    'ETH-USD': 'WETH',
    'JUPUSDT': 'JUP',
    'JTOUSDT': 'JTO',
    'PYTHUSDT': 'PYTH',
    '1000BONKUSDT': 'BONK',
    'RAYUSDT': 'RAY',
    'RENDERUSDT': 'RENDER',
    'WIFUSDT': 'WIF',
    'NVDA': 'NVDAx',
    'AAPL': 'AAPLx',
    'TSLA': 'TSLAx',
    'MSFT': 'MSFTx',
    'AMZN': 'AMZNx',
    'GOOGL': 'GOOGLx',
    'META': 'METAx',
    'SPY': 'SPYx',
    'QQQ': 'QQQx',
    'GC=F': 'GLDx',
    'GLD': 'GLDx',
    'COIN': 'COINx',
    'MSTR': 'MSTRx',
    'PLTR': 'PLTRx',
    'HOOD': 'HOODx',
    'CRCL': 'CRCLx',
}

for _tok in VERIFIED_TOKENS:
    SYMBOL_TO_JUPITER_MAP[_tok['symbol'].upper()] = _tok['symbol']


def resolve_trade_token(symbol: str) -> dict:
    """Resolve any chart, TradFi, or Binance symbol to a tradeable Jupiter token entry."""
    sym = str(symbol or '').strip().upper()
    if sym in TOKENS_BY_SYMBOL and sym not in ('USDC', 'USDT'):
        return TOKENS_BY_SYMBOL[sym]
    mapped = SYMBOL_TO_JUPITER_MAP.get(sym)
    if mapped and mapped.upper() in TOKENS_BY_SYMBOL:
        tok = TOKENS_BY_SYMBOL[mapped.upper()]
        if tok['mint'] != USDC_MINT:
            return tok
    if sym.endswith('USDT') and sym[:-4] in TOKENS_BY_SYMBOL:
        return TOKENS_BY_SYMBOL[sym[:-4]]
    return TOKENS_BY_SYMBOL['SOL']


class JupiterClient:
    """Thread-safe Jupiter Ultra v1 & Price v3 client with keyless rate-limiting and TTL caches."""

    def __init__(self, config=None):
        self.config = config
        self.session = requests.Session()
        adapter = HTTPAdapter(pool_connections=8, pool_maxsize=8)
        self.session.mount('https://', adapter)
        self.session.mount('http://', adapter)
        self._rate_lock = threading.Lock()
        self._last_req_ts = 0.0
        self._cache_lock = threading.Lock()
        self._price_cache: dict[str, tuple[float, dict]] = {}
        self._search_cache: dict[str, tuple[float, list]] = {}
        self._token_meta_cache: dict[str, dict] = {
            t['mint']: {
                'mint': t['mint'],
                'symbol': t['symbol'],
                'name': t['name'],
                'decimals': int(t['decimals']),
                'icon': t.get('icon'),
                'token_program': t.get('token_program', TOKEN_PROGRAM_LEGACY),
                'verified': bool(t.get('verified', True)),
                'category': t.get('category', 'crypto'),
            }
            for t in VERIFIED_TOKENS
        }

    def get_api_key(self, override: str | None = None) -> str:
        if override and override.strip():
            return override.strip()
        env_key = os.environ.get('JUPITER_API_KEY', '').strip()
        if env_key:
            return env_key
        if self.config is not None:
            try:
                cfg_key = str(self.config.read().get('jupiter_api_key') or '').strip()
                if cfg_key:
                    return cfg_key
            except Exception:
                pass
        return ''

    def _headers(self, api_key: str) -> dict:
        hdrs = {'User-Agent': 'AtlasTerminal/3.0', 'Accept': 'application/json'}
        if api_key:
            hdrs['x-api-key'] = api_key
        return hdrs

    def _gate(self, api_key: str):
        min_gap = 0.15 if api_key else 1.05
        with self._rate_lock:
            elapsed = time.monotonic() - self._last_req_ts
            if elapsed < min_gap:
                time.sleep(min_gap - elapsed)
            self._last_req_ts = time.monotonic()

    def _jup_get(self, path: str, params: dict | None = None, api_key: str = '', timeout: int = 10):
        """GET Jupiter endpoint on api.jup.ag, falling back to lite-api.jup.ag when keyless."""
        self._gate(api_key)
        resp = self.session.get(
            f'{JUPITER_BASE}{path}',
            params=params,
            headers=self._headers(api_key),
            timeout=timeout,
        )
        if not api_key and getattr(resp, 'status_code', None) in (401, 403, 429):
            self._gate(api_key)
            resp = self.session.get(
                f'{JUPITER_LITE_BASE}{path}',
                params=params,
                headers=self._headers(api_key),
                timeout=timeout,
            )
        return resp

    def _cache_token_meta_locked(self, mint: str, **fields):
        """Merge non-None token metadata into _token_meta_cache (caller holds _cache_lock)."""
        if not mint:
            return
        entry = dict(self._token_meta_cache.get(mint) or {'mint': mint})
        for key in ('decimals', 'symbol', 'name', 'icon', 'token_program', 'verified', 'category'):
            val = fields.get(key)
            if val is not None:
                if key == 'decimals':
                    entry[key] = int(val)
                elif key == 'verified':
                    entry[key] = bool(val)
                else:
                    entry[key] = val
        self._token_meta_cache[mint] = entry

    def get_prices(self, mints: list[str], ttl: float = 15.0) -> dict[str, dict]:
        """Fetch batched USD prices from Jupiter Price v3 with 15s cache and stale fallback."""
        ordered = list(dict.fromkeys(m for m in mints if m))
        if not ordered:
            return {}

        now_ts = time.monotonic()
        result: dict[str, dict] = {}
        missing: list[str] = []
        stale: dict[str, dict] = {}

        with self._cache_lock:
            for m in ordered:
                entry = self._price_cache.get(m)
                if entry is not None:
                    ts, payload = entry
                    if (now_ts - ts) < ttl:
                        result[m] = dict(payload)
                    else:
                        stale[m] = dict(payload)
                        missing.append(m)
                else:
                    missing.append(m)

        if not missing:
            return result

        api_key = self.get_api_key()
        for start in range(0, len(missing), 50):
            chunk = missing[start:start + 50]
            try:
                resp = self._jup_get(
                    '/price/v3',
                    params={'ids': ','.join(chunk)},
                    api_key=api_key,
                    timeout=10,
                )
                resp.raise_for_status()
                raw = resp.json() or {}
                stamp_ts = time.monotonic()
                with self._cache_lock:
                    for m in chunk:
                        item = raw.get(m)
                        if isinstance(item, dict) and item.get('usdPrice') is not None:
                            dec = item.get('decimals')
                            parsed = {
                                'mint': m,
                                'usd_price': number(item.get('usdPrice')),
                                'liquidity': number(item.get('liquidity')),
                                'change_24h': number(item.get('priceChange24h')),
                                'decimals': dec,
                                'block_id': item.get('blockId'),
                            }
                            self._price_cache[m] = (stamp_ts, parsed)
                            self._cache_token_meta_locked(
                                m,
                                decimals=int(dec) if dec is not None else None,
                                symbol=item.get('symbol'),
                                name=item.get('name'),
                                icon=item.get('icon'),
                                token_program=item.get('tokenProgram'),
                                verified=item.get('isVerified') if 'isVerified' in item else None,
                            )
                            result[m] = dict(parsed)
                        elif m in stale:
                            result[m] = {**stale[m], 'stale': True}
            except Exception as exc:
                LOG.warning('Jupiter price/v3 fehlgeschlagen: %s', error(exc))
                for m in chunk:
                    if m in stale:
                        result[m] = {**stale[m], 'stale': True}
        return result

    def _underlying_closes(self, db) -> dict[str, dict]:
        if db is None:
            return {}
        underlyings = list({t['underlying'] for t in VERIFIED_TOKENS if t.get('underlying')})
        if not underlyings:
            return {}
        prices_map = db.get_many('prices', underlyings, 'Yahoo Finance · yfinance')
        out = {}
        for sym, rec in prices_map.items():
            rows = rec.get('data') or []
            if rows and not rec.get('error'):
                out[sym] = {
                    'close': number(rows[-1].get('close')),
                    'date': rows[-1].get('date'),
                }
        return out

    def get_registry_with_prices(self, db=None, category: str | None = None) -> list[dict]:
        """Return verified Jupiter tokens enriched with live USD prices, cached icons, and xStock basis."""
        tokens = [
            t for t in VERIFIED_TOKENS
            if category is None or t['category'] == category
        ]
        prices = self.get_prices([t['mint'] for t in tokens])
        underlyings = self._underlying_closes(db)
        with self._cache_lock:
            icons = {
                t['mint']: (self._token_meta_cache.get(t['mint']) or {}).get('icon')
                for t in tokens
            }

        enriched = []
        for tok in tokens:
            p = prices.get(tok['mint'], {})
            usd_price = p.get('usd_price')
            u_sym = tok.get('underlying')
            u_data = underlyings.get(u_sym, {}) if u_sym else {}
            u_price = u_data.get('close')
            basis_pct = None
            if tok['category'] == 'xstock' and usd_price and u_price and u_price > 0:
                basis_pct = ((usd_price - u_price) / u_price) * 100.0
            enriched.append({
                **tok,
                'icon': icons.get(tok['mint']) or tok.get('icon'),
                'usd_price': usd_price,
                'liquidity': p.get('liquidity'),
                'change_24h': p.get('change_24h'),
                'underlying_price': u_price,
                'underlying_date': u_data.get('date'),
                'basis_pct': basis_pct,
                'stale': bool(p.get('stale', False)),
            })
        return enriched

    def search_tokens(self, query: str) -> list[dict]:
        """Search verified local tokens first, falling back to Jupiter Ultra search."""
        q = str(query or '').strip()
        if not q:
            with self._cache_lock:
                return [
                    {**t, 'icon': (self._token_meta_cache.get(t['mint']) or {}).get('icon') or t.get('icon')}
                    for t in VERIFIED_TOKENS
                ]

        ql = q.lower()
        local_hits = [
            dict(t) for t in VERIFIED_TOKENS
            if ql in t['symbol'].lower() or ql in t['name'].lower() or q == t['mint']
        ]
        with self._cache_lock:
            for t in local_hits:
                meta = self._token_meta_cache.get(t['mint'])
                if meta and meta.get('icon') and not t.get('icon'):
                    t['icon'] = meta['icon']

        is_mint_addr = bool(re.fullmatch(r'[1-9A-HJ-NP-Za-km-z]{32,44}', q))
        if local_hits and not is_mint_addr and len(local_hits) >= 2:
            return local_hits

        now_ts = time.monotonic()
        with self._cache_lock:
            cached = self._search_cache.get(ql)
            if cached and (now_ts - cached[0]) < 60.0:
                remote = cached[1]
            else:
                remote = None

        if remote is None:
            api_key = self.get_api_key()
            remote = []
            try:
                resp = self._jup_get(
                    '/ultra/v1/search',
                    params={'query': q},
                    api_key=api_key,
                    timeout=10,
                )
                resp.raise_for_status()
                raw = resp.json() or []
                for item in raw[:15]:
                    mint = item.get('id')
                    if not mint:
                        continue
                    dec = int(item['decimals']) if item.get('decimals') is not None else 6
                    verified = bool(item.get('isVerified'))
                    sym = item.get('symbol') or mint[:6]
                    cat = 'xstock' if str(sym).endswith('x') and verified else 'crypto'
                    remote.append({
                        'symbol': sym,
                        'name': item.get('name') or sym or mint[:8],
                        'mint': mint,
                        'decimals': dec,
                        'category': cat,
                        'token_program': item.get('tokenProgram') or TOKEN_PROGRAM_LEGACY,
                        'binance_symbol': None,
                        'underlying': None,
                        'verified': verified,
                        'usd_price': number(item.get('usdPrice')),
                        'liquidity': number(item.get('liquidity')),
                        'icon': item.get('icon'),
                    })
                with self._cache_lock:
                    for tok in remote:
                        self._cache_token_meta_locked(
                            tok['mint'],
                            decimals=tok.get('decimals'),
                            symbol=tok.get('symbol'),
                            name=tok.get('name'),
                            icon=tok.get('icon'),
                            token_program=tok.get('token_program'),
                            verified=tok.get('verified'),
                            category=tok.get('category'),
                        )
                    self._search_cache[ql] = (time.monotonic(), remote)
            except Exception as exc:
                LOG.warning('Jupiter search fehlgeschlagen: %s', error(exc))

        seen_mints = {t['mint'] for t in local_hits}
        merged = list(local_hits)
        for item in remote:
            if item['mint'] not in seen_mints:
                merged.append(item)
                seen_mints.add(item['mint'])
        return merged

    def get_decimals(self, mint: str) -> int:
        tok = TOKENS_BY_MINT.get(mint)
        if tok:
            return int(tok['decimals'])
        with self._cache_lock:
            meta = self._token_meta_cache.get(mint)
            if meta and meta.get('decimals') is not None:
                return int(meta['decimals'])
        return 6

