"""Paper trading engine (real Jupiter Ultra quotes) and live Solana trade journal."""

from .jupiter import TOKENS_BY_MINT, USDC_MINT
from .sources import number
from .store import now

DEFAULT_STARTING_USDC = 10000.0


def initialize_trading(db):
    """Ensure paper_balances and trades tables exist and seed $10k paper USDC if empty."""
    with db.connect() as c:
        c.executescript(
            '''
            CREATE TABLE IF NOT EXISTS paper_balances (
                mint TEXT PRIMARY KEY,
                symbol TEXT NOT NULL,
                amount REAL NOT NULL,
                avg_cost_usd REAL NOT NULL,
                updated TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS trades (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                mode TEXT NOT NULL,
                side TEXT NOT NULL,
                input_mint TEXT NOT NULL,
                input_symbol TEXT NOT NULL,
                input_amount REAL NOT NULL,
                output_mint TEXT NOT NULL,
                output_symbol TEXT NOT NULL,
                output_amount REAL NOT NULL,
                usd_value REAL,
                price_impact_pct REAL,
                fee_bps INTEGER,
                route TEXT,
                tx_signature TEXT,
                wallet TEXT,
                note TEXT,
                created TEXT NOT NULL
            );
            '''
        )
        cnt = c.execute('SELECT COUNT(*) FROM paper_balances').fetchone()[0]
        if cnt == 0:
            c.execute(
                'INSERT INTO paper_balances(mint, symbol, amount, avg_cost_usd, updated) VALUES (?,?,?,?,?)',
                (USDC_MINT, 'USDC', DEFAULT_STARTING_USDC, 1.0, now()),
            )


def _fetch_balances(db) -> list[dict]:
    with db.connect() as c:
        cur = c.execute(
            'SELECT mint, symbol, amount, avg_cost_usd, updated FROM paper_balances ORDER BY symbol'
        )
        cols = [col[0] for col in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]


def get_paper_account(db, jupiter_client) -> dict:
    """Compute mark-to-market paper portfolio equity, cash, positions, and unrealized PnL."""
    initialize_trading(db)
    rows = [r for r in _fetch_balances(db) if r['amount'] > 1e-10]
    mints = [r['mint'] for r in rows]
    prices = jupiter_client.get_prices(mints) if mints else {}

    positions = []
    cash_usdc = 0.0
    total_equity = 0.0
    total_cost_basis = 0.0

    for r in rows:
        mint = r['mint']
        sym = r['symbol']
        amt = float(r['amount'])
        avg_cost = float(r['avg_cost_usd'])
        px_info = prices.get(mint, {})
        live_px = px_info.get('usd_price')
        if mint == USDC_MINT and live_px is None:
            live_px = 1.0
        usd_val = amt * live_px if live_px is not None else amt * avg_cost
        cost_usd = amt * avg_cost
        pnl_usd = (live_px - avg_cost) * amt if (live_px is not None and mint != USDC_MINT) else 0.0
        pnl_pct = ((live_px / avg_cost - 1.0) * 100.0) if (live_px is not None and avg_cost > 0 and mint != USDC_MINT) else 0.0

        total_equity += usd_val
        total_cost_basis += cost_usd
        if mint == USDC_MINT:
            cash_usdc = amt

        positions.append({
            'mint': mint,
            'symbol': sym,
            'name': (TOKENS_BY_MINT.get(mint) or {}).get('name', sym),
            'category': (TOKENS_BY_MINT.get(mint) or {}).get('category', 'crypto'),
            'amount': amt,
            'avg_cost_usd': avg_cost,
            'live_price_usd': live_px,
            'usd_value': usd_val,
            'pnl_usd': pnl_usd,
            'pnl_pct': pnl_pct,
            'change_24h': px_info.get('change_24h'),
            'updated': r['updated'],
        })

    for pos in positions:
        pos['weight_pct'] = (pos['usd_value'] / total_equity * 100.0) if total_equity > 0 else 0.0

    positions.sort(key=lambda x: (x['mint'] == USDC_MINT, -x['usd_value']))
    total_pnl = total_equity - DEFAULT_STARTING_USDC
    total_pnl_pct = (total_pnl / DEFAULT_STARTING_USDC) * 100.0

    return {
        'mode': 'paper',
        'starting_equity_usd': DEFAULT_STARTING_USDC,
        'equity_usd': total_equity,
        'cash_usdc': cash_usdc,
        'total_pnl_usd': total_pnl,
        'total_pnl_pct': total_pnl_pct,
        'positions': positions,
        'updated': now(),
    }


def _symbol_for_mint(mint: str, fallback: str = '') -> str:
    tok = TOKENS_BY_MINT.get(mint)
    if tok:
        return tok['symbol']
    return fallback or mint[:6]


def execute_paper_swap(
    db,
    jupiter_client,
    input_mint: str,
    output_mint: str,
    ui_amount: float,
    input_symbol: str = '',
    output_symbol: str = '',
    note: str = '',
) -> dict:
    """Execute a simulated swap priced by live Jupiter Ultra v1 (with price/v3 fallback)."""
    initialize_trading(db)
    if ui_amount <= 0:
        raise ValueError('Menge muss positiv sein')
    if input_mint == output_mint:
        raise ValueError('Input- und Output-Token sind identisch')

    in_sym = _symbol_for_mint(input_mint, input_symbol)
    out_sym = _symbol_for_mint(output_mint, output_symbol)
    in_dec = jupiter_client.get_decimals(input_mint)
    raw_amt = int(round(ui_amount * (10 ** in_dec)))
    if raw_amt <= 0:
        raise ValueError('Betrag unter minimaler Token-Genauigkeit')

    with db.connect() as c:
        row = c.execute(
            'SELECT amount, avg_cost_usd FROM paper_balances WHERE mint=?',
            (input_mint,),
        ).fetchone()
    avail = float(row[0]) if row else 0.0
    if avail + 1e-12 < ui_amount:
        raise ValueError(f'Nicht genug {in_sym} im Paper-Konto (verfügbar: {avail:.6f})')

    quote_source = 'Jupiter Ultra v1'
    try:
        q = jupiter_client.get_quote(input_mint, output_mint, raw_amt)
        out_ui = q['out_amount_ui']
        in_usd = q.get('in_usd')
        out_usd = q.get('out_usd')
        impact = q.get('price_impact_pct')
        fee_bps = q.get('fee_bps')
        route_str = ' → '.join(r['label'] for r in q.get('route_labels') or []) or q.get('router', 'ultra')
    except Exception as quote_exc:
        prices = jupiter_client.get_prices([input_mint, output_mint])
        in_px = (prices.get(input_mint) or {}).get('usd_price')
        out_px = (prices.get(output_mint) or {}).get('usd_price')
        if input_mint == USDC_MINT and in_px is None:
            in_px = 1.0
        if output_mint == USDC_MINT and out_px is None:
            out_px = 1.0
        if not in_px or not out_px:
            raise ValueError(f'Kein Live-Quote verfügbar: {quote_exc}') from quote_exc
        in_usd = ui_amount * in_px
        out_usd = in_usd
        out_ui = in_usd / out_px
        impact = 0.0
        fee_bps = 0
        route_str = 'Jupiter Price v3 Fallback'
        quote_source = 'Jupiter Price v3'

    if out_usd is None and output_mint == USDC_MINT:
        out_usd = out_ui
    if in_usd is None and input_mint == USDC_MINT:
        in_usd = ui_amount
    trade_usd = out_usd or in_usd

    out_unit_cost = (trade_usd / out_ui) if (trade_usd and out_ui > 0) else 1.0
    if output_mint == USDC_MINT:
        out_unit_cost = 1.0

    side = 'BUY' if input_mint == USDC_MINT else ('SELL' if output_mint == USDC_MINT else 'SWAP')
    ts = now()

    with db.connect() as c:
        new_in_amt = max(0.0, avail - ui_amount)
        if new_in_amt <= 1e-10:
            c.execute('DELETE FROM paper_balances WHERE mint=?', (input_mint,))
        else:
            c.execute(
                'UPDATE paper_balances SET amount=?, updated=? WHERE mint=?',
                (new_in_amt, ts, input_mint),
            )

        out_row = c.execute(
            'SELECT amount, avg_cost_usd FROM paper_balances WHERE mint=?',
            (output_mint,),
        ).fetchone()
        if out_row:
            old_amt, old_cost = float(out_row[0]), float(out_row[1])
            total_amt = old_amt + out_ui
            blended_cost = ((old_amt * old_cost) + (out_ui * out_unit_cost)) / total_amt if total_amt > 0 else out_unit_cost
            if output_mint == USDC_MINT:
                blended_cost = 1.0
            c.execute(
                'UPDATE paper_balances SET symbol=?, amount=?, avg_cost_usd=?, updated=? WHERE mint=?',
                (out_sym, total_amt, blended_cost, ts, output_mint),
            )
        else:
            c.execute(
                'INSERT INTO paper_balances(mint, symbol, amount, avg_cost_usd, updated) VALUES (?,?,?,?,?)',
                (output_mint, out_sym, out_ui, out_unit_cost, ts),
            )

        cur = c.execute(
            '''
            INSERT INTO trades(
                mode, side, input_mint, input_symbol, input_amount,
                output_mint, output_symbol, output_amount, usd_value,
                price_impact_pct, fee_bps, route, tx_signature, wallet, note, created
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ''',
            (
                'paper', side, input_mint, in_sym, ui_amount,
                output_mint, out_sym, out_ui, trade_usd,
                impact, fee_bps, route_str, None, 'PAPER-SIM', note or quote_source, ts,
            ),
        )
        trade_id = cur.lastrowid

    return {
        'ok': True,
        'trade': {
            'id': trade_id,
            'mode': 'paper',
            'side': side,
            'input_symbol': in_sym,
            'input_amount': ui_amount,
            'output_symbol': out_sym,
            'output_amount': out_ui,
            'usd_value': trade_usd,
            'price_impact_pct': impact,
            'fee_bps': fee_bps,
            'route': route_str,
            'created': ts,
        },
        'account': get_paper_account(db, jupiter_client),
    }


def reset_paper_account(db, jupiter_client, starting_usdc: float = DEFAULT_STARTING_USDC) -> dict:
    """Reset paper balances back to starting USDC."""
    initialize_trading(db)
    ts = now()
    with db.connect() as c:
        c.execute('DELETE FROM paper_balances')
        c.execute(
            'INSERT INTO paper_balances(mint, symbol, amount, avg_cost_usd, updated) VALUES (?,?,?,?,?)',
            (USDC_MINT, 'USDC', float(starting_usdc), 1.0, ts),
        )
    return get_paper_account(db, jupiter_client)


def log_live_trade(db, payload: dict) -> dict:
    """Record a signed/executed live Solana Jupiter swap in the trade journal."""
    initialize_trading(db)
    in_mint = str(payload.get('input_mint') or '')
    out_mint = str(payload.get('output_mint') or '')
    in_amt = number(payload.get('input_amount')) or 0.0
    out_amt = number(payload.get('output_amount')) or 0.0
    if not in_mint or not out_mint or in_amt <= 0:
        raise ValueError('Ungültige Live-Trade-Parameter')
    in_sym = _symbol_for_mint(in_mint, str(payload.get('input_symbol') or ''))
    out_sym = _symbol_for_mint(out_mint, str(payload.get('output_symbol') or ''))
    side = 'BUY' if in_mint == USDC_MINT else ('SELL' if out_mint == USDC_MINT else 'SWAP')
    ts = now()
    with db.connect() as c:
        cur = c.execute(
            '''
            INSERT INTO trades(
                mode, side, input_mint, input_symbol, input_amount,
                output_mint, output_symbol, output_amount, usd_value,
                price_impact_pct, fee_bps, route, tx_signature, wallet, note, created
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ''',
            (
                'live', side, in_mint, in_sym, in_amt,
                out_mint, out_sym, out_amt, number(payload.get('usd_value')),
                number(payload.get('price_impact_pct')), payload.get('fee_bps'),
                str(payload.get('route') or 'Jupiter Ultra'),
                payload.get('tx_signature'), payload.get('wallet'),
                payload.get('note'), ts,
            ),
        )
        trade_id = cur.lastrowid
    return {'ok': True, 'id': trade_id, 'created': ts}


def list_trades(db, mode: str = 'all', limit: int = 50) -> list[dict]:
    """Return recent paper and/or live trades ordered newest first."""
    initialize_trading(db)
    lim = max(1, min(200, int(limit)))
    with db.connect() as c:
        if mode in ('paper', 'live'):
            cur = c.execute(
                'SELECT * FROM trades WHERE mode=? ORDER BY id DESC LIMIT ?',
                (mode, lim),
            )
        else:
            cur = c.execute('SELECT * FROM trades ORDER BY id DESC LIMIT ?', (lim,))
        cols = [col[0] for col in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]
