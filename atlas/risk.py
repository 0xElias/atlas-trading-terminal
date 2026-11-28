"""Portfolio and single-asset risk metrics calculated from log returns."""

import numpy as np
import pandas as pd


def returns(prices):
    """Compute up to 252 trailing daily log returns from positive prices."""
    p = prices.sort_index().astype(float).dropna()
    return np.log(p.where(p > 0) / p.where(p > 0).shift(1)).dropna().tail(252)


def beta(r, b):
    """Compute OLS beta of asset returns `r` against benchmark returns `b`."""
    pair = pd.concat([r, b], axis=1, join='inner').dropna()
    if len(pair) < 2:
        return None
    v = pair.iloc[:, 1].var(ddof=1)
    return float(pair.iloc[:, 0].cov(pair.iloc[:, 1]) / v) if v > 0 else None


def metrics(prices, rf=None, spy=None, world=None):
    """Compute annualized return, volatility, Sharpe, betas, drawdown, and VaR95."""
    r = returns(prices)
    if len(r) < 2:
        return None
    p = prices.sort_index().dropna().tail(len(r) + 1)
    vol = float(r.std(ddof=1) * np.sqrt(252))
    ret = float(r.mean() * 252)
    return dict(
        volatility=vol,
        annual_return=ret,
        sharpe=(ret - rf) / vol if rf is not None and vol > 0 else None,
        beta_spy=beta(r, returns(spy)) if spy is not None else None,
        beta_world=beta(r, returns(world)) if world is not None else None,
        max_drawdown=float((p / p.cummax() - 1).min()),
        var95=float(r.quantile(0.05)),
        observations=len(r),
    )


def correlation(series):
    """Compute pairwise log-return correlation matrix across common dates."""
    if not series:
        return dict(symbols=[], values=[], observations=0)
    df = pd.concat({k: returns(v) for k, v in series.items()}, axis=1, join='inner').dropna()
    c = df.corr()
    return dict(
        symbols=list(c.columns),
        values=[
            [float(v) if np.isfinite(v) else None for v in row]
            for row in c.to_numpy()
        ],
        observations=len(df),
    )
