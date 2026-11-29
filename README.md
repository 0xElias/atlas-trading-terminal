# Atlas Terminal 3.0 (`atlas-pro`)

Unified Macro, Multi-Exchange Crypto Derivatives Microstructure & On-Chain Market Intelligence Terminal — combining **Overview**, multi-pane **Charts**, the **Macro & Fundamental Desk**, and **Atlas Pulse** live SSE feed in one FastAPI server.

## Views (`http://localhost:8000`)

- **`/` — Landing Page**: Obsidian dark interface with animated multi-strand `< A >` harmonic wave header and live telemetry KPIs (`/api/landing/stats`).
- **`/overview` — Institutional Overview**: Connected Data Venues strip, Live KPI strip (Crypto Market Cap, Fear & Greed Index, Tracked Markets, US 10Y–2Y Yield Spread), Multi-Exchange Live Markets Board (`Crypto Perps`, `xStocks 24/7`, `Equities & Macro`), Quantitative Signals, Deribit Volatility & Options (`BTC`/`ETH` DVOL & Put/Call OI), Stablecoin & DeFi Liquidity (`DeFiLlama`), and Macro Benchmarks.
- **`/charts` — Multi-Pane Market Charts**:
  - Synchronized **TradingView Lightweight Charts v5** canvas: Candlesticks, Aggregated Spot CVD vs. Perp CVD, Open Interest Candles, OI-Weighted 8h Funding Rate, and Coinbase Spot Premium / xStock Basis.
  - Side-by-side **Venues** comparison matrix (price, spread in bps, 24h volume, OI, 8h funding, funding arb APR, Binance Long/Short ratio), **Markets**, and **Signals** panels, plus live **Heatmap** and **Quick Price Alerts**.
- **`/terminal` — Macro & Fundamental Desk**: Command-line & F1–F10 workspace (`MKTS`, `QUOTE`, `FA`, `RISK`, `NEWS`, `ECO`, `PORT`, `SCAN`, `ALERT`, `CAL`) with connected data sources health, DeFi & Deribit macro liquidity panels, and EUR Portfolio tracking.
- **`/pulse` — Live SSE Market Feed**: Responsive Bento Grid & Focus feed with `Crypto`, `xStocks`, `Movers`, `News`, `Macro`, `Portfolio`, `Calendar`, and `Watchlist` filters, multi-venue derivatives & DeFi telemetry, Fear & Greed, and FinBERT sentiment.

## Data Sources & Multi-Exchange Venues

- **Crypto Derivatives & Spot**: Binance, Bybit, OKX, Hyperliquid, Bitget, Gate.io, Kraken, Coinbase
- **Options & Implied Volatility**: Deribit (`DVOL`, options OI & volume, Put/Call ratios)
- **DeFi & Stablecoin Liquidity**: DeFiLlama (global stablecoin supply & 7d net flows, protocol & chain TVL)
- **Solana On-Chain & Tokenized Equities (xStocks)**: Jupiter, GeckoTerminal
- **TradFi, Macro & Filings**: Yahoo Finance, FRED (US & Eurozone rates/inflation), SEC EDGAR

## Multi-Exchange API Endpoints

- `GET /api/exchanges/status` — Live health, latency, and market counts across all 15 connected venues and feeds.
- `GET /api/exchanges/markets?limit=35` — Aggregated multi-venue perp markets (median price, total OI, OI-weighted 8h funding, funding arb APR, Coinbase premium).
- `GET /api/exchanges/venues/{symbol}` — Full per-venue comparison matrix and Binance Long/Short positioning for a symbol.
- `GET /api/exchanges/options` — Deribit `BTC` and `ETH` DVOL, options OI, 24h volume, and Put/Call OI ratios.
- `GET /api/exchanges/defi` — Global stablecoin supply, 7-day flows, top stablecoins, and top chains by TVL.

## Quick Start

1. **Windows**: Double-click `start.bat` (or run `.\start.bat`).
2. **macOS / Linux**: Run `./start.sh`.
3. Open **http://localhost:8000**.

## Verification & Tests

```bash
# Offline unit & integration test suite
python -m pytest -q -m "not live"
```

*Disclaimer: Private market research and analytics interface. No investment advice.*
