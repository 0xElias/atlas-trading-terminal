# Atlas Terminal 3.0 (`atlas-pro`)

Unified Macro, Crypto Derivatives Microstructure & **Jupiter Exchange Ultra v1** Trading Terminal — combining the full **Atlas Terminal 2.0** research desk, **Atlas Pulse** live SSE feed, real-time crypto perpetual orderflow (Spot/Perp CVD, Open Interest, OI-Weighted Funding, Premium/Basis), **Backed Finance xStocks** (24/7 tokenized US stocks on Solana), quantitative signals, and live/paper swap execution in one FastAPI server.

## Views (`http://localhost:8000`)

- **`/` — Landing Page**: Obsidian dark interface with animated multi-strand `< A >` harmonic wave header and live telemetry KPIs (`/api/landing/stats`).
- **`/trade` — Pro Trading & Jupiter DEX Workspace**:
  - Multi-pane synchronized **TradingView Lightweight Charts v5** canvas: Candlesticks, Aggregated Spot CVD vs. Perp CVD, Open Interest Candles, OI-Weighted 8h Funding Rate, and Premium / Basis.
  - Supports **Crypto Perps** (`SOLUSDT`, `BTCUSDT`, `ETHUSDT`, ... via Binance Futures/Spot + Hyperliquid), **Tokenized Stocks / xStocks** (`NVDAx`, `AAPLx`, `TSLAx`, `SPYx`, `QQQx`, `GLDx`, ... via GeckoTerminal On-Chain OHLCV + TradFi Basis), and **TradFi / Commodities / Macro** (`AAPL`, `SAP.DE`, `GC=F`, `SPY`, ...).
  - Docked **Jupiter Ultra v1 Swap Ticket**:
    - **Paper Mode ($10,000 USDC)**: Simulated swaps priced at real live Jupiter Ultra v1 quotes with mark-to-market PnL, entry lines plotted on the chart, 1-click position closing, and trade blotter.
    - **Live Solana Wallet Mode**: Connect **Phantom**, **Solflare**, or **Backpack** (`@solana/web3.js` `VersionedTransaction` signing, supporting both legacy SPL & **Token-2022** xStocks balances) and execute swaps via `POST /api/jupiter/execute`.
  - **Quantitative Signals Engine (`/api/signals`)**: Deterministic CVD absorption/divergence, funding/OI crowding, xStock on-chain premium/discount basis, and macro/technical setups with 1-click ticket loading.
- **`/terminal` — Macro & Fundamental Desk**: Classic command-line & F1–F10 workspace (`MKTS`, `QUOTE`, `FA`, `RISK`, `NEWS`, `ECO`, `PORT`, `SCAN`, `ALERT`, `CAL`) extended with Commodities (`GC=F`, `SI=F`, `CL=F`), DXY, Crypto (`BTC-USD`, `ETH-USD`, `SOL-USD`), `TRADE ↗` shortcuts, and Jupiter Paper portfolio view.
- **`/pulse` — Live SSE Market Feed**: TikTok/Reels & Bento Grid vertical feed with `Crypto ⚡` & `xStocks 🪙` filters, Fear & Greed telemetry, FinBERT sentiment, and direct `Trade ⚡` links.

## Quick Start

1. **Windows**: Double-click `start.bat` (automatically reuses `..\atlas-terminal\.venv` if available, or creates `.venv`).
2. **macOS / Linux**: Run `./start.sh`.
3. Open **http://localhost:8000**.

## Jupiter Exchange API Configuration

- **Out of the Box (Keyless Free Tier)**: Works immediately without configuration (`~1 RPS` via `https://api.jup.ag/ultra/v1` and `/price/v3` with batched caching & rate-limiting).
- **Higher Rate Limits (Optional)**: Create a free developer key at [portal.jup.ag](https://portal.jup.ag) and enter it under **Settings** in `/trade` (or set `JUPITER_API_KEY` / `config.yaml`).

## Verification & Tests

```bash
# Offline unit & integration test suite
python -m pytest -q -m "not live"
```

*Disclaimer: Private research and trading interface. No investment advice. All live trades execute on-chain via your own connected Solana wallet.*
