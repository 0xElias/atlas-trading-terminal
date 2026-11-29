import math

import pandas as pd
import pytest

from atlas.risk import beta, correlation, metrics, returns

P = pd.Series([100 * math.exp(x) for x in [0, .01, -.01, .02, -.02]], index=pd.date_range('2024-01-01', periods=5))
B = pd.Series([100 * math.exp(x) for x in [0, .005, -.005, .01, -.01]], index=P.index)


def test_log_returns():
    assert returns(P).tolist() == pytest.approx([.01, -.02, .03, -.04])


def test_annual_return():
    assert metrics(P)['annual_return'] == pytest.approx(-1.26)


def test_volatility():
    assert metrics(P)['volatility'] == pytest.approx(math.sqrt(.0029 / 3 * 252))


def test_sharpe():
    assert metrics(P, .02)['sharpe'] == pytest.approx(-1.28 / math.sqrt(.0029 / 3 * 252))


def test_beta_both():
    m = metrics(P, spy=B, world=B)
    assert m['beta_spy'] == pytest.approx(2)
    assert m['beta_world'] == pytest.approx(2)


def test_beta_inner_join():
    r = returns(P)
    b = returns(B).iloc[1:]
    assert beta(r, b) == pytest.approx(2)


def test_drawdown():
    assert metrics(P)['max_drawdown'] == pytest.approx(math.exp(-.04) - 1)


def test_var():
    assert metrics(P)['var95'] == pytest.approx(-.037)


def test_correlation():
    c = correlation({'P': P, 'B': B})
    assert c['observations'] == 4
    assert c['values'][0][1] == pytest.approx(1)


def test_unavailable():
    assert metrics(P)['sharpe'] is None
    assert metrics(P.iloc[:1]) is None
