import pytest

from atlas.jupiter import TOKENS_BY_SYMBOL, USDC_MINT
from atlas.trading import (
    DEFAULT_STARTING_USDC,
    execute_paper_swap,
    get_paper_account,
    list_trades,
    log_live_trade,
    reset_paper_account,
)


def test_paper_trading_lifecycle(app_ctx, monkeypatch):
    _, app, _, _ = app_ctx
    db = app.state.db
    jup = app.state.jupiter
    nvdax = TOKENS_BY_SYMBOL['NVDAX']['mint']

    monkeypatch.setattr(
        jup,
        'get_prices',
        lambda mints: {
            USDC_MINT: {'usd_price': 1.0, 'change_24h': 0.0},
            nvdax: {'usd_price': 155.0, 'change_24h': 3.3},
        },
    )

    acct0 = get_paper_account(db, jup)
    assert acct0['equity_usd'] == pytest.approx(DEFAULT_STARTING_USDC)
    assert acct0['cash_usdc'] == pytest.approx(DEFAULT_STARTING_USDC)

    # Buy $1,500 USDC -> 10 NVDAx ($150/sh fill)
    monkeypatch.setattr(
        jup,
        'get_quote',
        lambda in_m, out_m, amt, taker=None: {
            'in_amount_ui': 1500.0,
            'out_amount_ui': 10.0,
            'in_usd': 1500.0,
            'out_usd': 1500.0,
            'price_impact_pct': 0.02,
            'fee_bps': 10,
            'router': 'metis',
            'route_labels': [{'label': 'Whirlpool', 'percent': 100}],
        },
    )

    fill = execute_paper_swap(db, jup, USDC_MINT, nvdax, 1500.0)
    assert fill['ok'] is True
    assert fill['trade']['side'] == 'BUY'
    assert fill['trade']['output_amount'] == pytest.approx(10.0)

    # Live price is $155 -> 10 NVDAx = $1550 (+$50 unrealized PnL), Cash = $8500 -> Equity = $10050
    acct1 = fill['account']
    assert acct1['cash_usdc'] == pytest.approx(8500.0)
    assert acct1['equity_usd'] == pytest.approx(10050.0)
    assert acct1['total_pnl_usd'] == pytest.approx(50.0)

    # Insufficient balance rejected
    with pytest.raises(ValueError, match='Nicht genug'):
        execute_paper_swap(db, jup, USDC_MINT, nvdax, 50000.0)

    # Log live swap
    log_res = log_live_trade(db, {
        'input_mint': USDC_MINT,
        'output_mint': nvdax,
        'input_amount': 100.0,
        'output_amount': 0.66,
        'usd_value': 100.0,
        'tx_signature': 'sig_live_1',
        'wallet': 'WalletABC',
    })
    assert log_res['ok'] is True
    trades = list_trades(db)
    assert len(trades) == 2
    assert trades[0]['mode'] == 'live'
    assert trades[1]['mode'] == 'paper'

    # Reset paper account
    acct_reset = reset_paper_account(db, jup)
    assert acct_reset['cash_usdc'] == pytest.approx(DEFAULT_STARTING_USDC)
    assert len(acct_reset['positions']) == 1
