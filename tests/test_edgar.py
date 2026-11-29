import pytest

from atlas.edgar import parse_companyfacts, parse_filings, quarter_values


def fact(start, end, val, form='10-Q', filed='2025-03-01'):
    return dict(start=start, end=end, val=val, form=form, filed=filed)


def payload():
    v = [
        fact('2024-01-01', '2024-03-31', 10),
        fact('2024-04-01', '2024-06-30', 20),
        fact('2024-07-01', '2024-09-30', 30),
        fact('2024-01-01', '2024-06-30', 30),
        fact('2024-01-01', '2024-12-31', 100, '10-K'),
    ]
    return {
        'facts': {
            'us-gaap': {
                'Revenues': {'units': {'USD': v}},
                'CostOfRevenue': {'units': {'USD': [fact('2024-01-01', '2024-03-31', 6)]}},
                'NetIncomeLoss': {'units': {'USD': [fact('2024-01-01', '2024-03-31', 2)]}},
            }
        }
    }


def test_quarter_filter():
    f = payload()['facts']['us-gaap']
    v = quarter_values(f, ['Revenues'])
    assert v['2024-06-30']['value'] == 20
    assert len(v) == 4


def test_q4():
    r = parse_companyfacts(payload())
    assert r[0]['revenue'] == 40
    assert 'revenue' in r[0]['calculated']


def test_margin():
    r = parse_companyfacts(payload())[-1]
    assert r['gross_margin'] == pytest.approx(.4)
    assert r['net_margin'] == pytest.approx(.2)


def test_missing_q4():
    data = payload()
    data['facts']['us-gaap']['Revenues']['units']['USD'].pop(1)
    r = parse_companyfacts(data)
    assert not any(x['date'] == '2024-12-31' for x in r)


def test_filings():
    raw = {
        'filings': {
            'recent': {
                'form': ['10-K'],
                'filingDate': ['2025-01-01'],
                'accessionNumber': ['0001-25-0001'],
                'primaryDocument': ['a.htm'],
            }
        }
    }
    assert parse_filings(raw, '0000000001')[0]['url'] == 'https://www.sec.gov/Archives/edgar/data/1/0001250001/a.htm'
