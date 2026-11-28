"""SEC EDGAR XBRL companyfacts and recent filings parsers."""

from collections import defaultdict
from datetime import date, timedelta

TAGS = {
    'revenue': [
        'RevenueFromContractWithCustomerExcludingAssessedTax',
        'Revenues',
        'SalesRevenueNet',
    ],
    'net': ['NetIncomeLoss', 'ProfitLoss'],
    'eps': ['EarningsPerShareDiluted'],
    'gross': ['GrossProfit'],
    'cost': ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold'],
}


def duration(x):
    """Return the inclusive-boundary day span of an XBRL fact, or -1 if invalid."""
    try:
        return (date.fromisoformat(x['end']) - date.fromisoformat(x['start'])).days
    except (KeyError, ValueError, TypeError):
        return -1


def quarter_values(facts, tags, unit='USD', eps=False):
    """Extract quarterly values and derive Q4 from annual minus Q1-Q3 when contiguous."""
    quarters = {}
    annual = {}
    for tag in tags:
        vals = facts.get(tag, {}).get('units', {}).get(unit, [])
        q = {}
        a = {}
        for x in sorted(vals, key=lambda item: item.get('filed', '')):
            if x.get('form') not in ('10-K', '10-Q', '10-K/A', '10-Q/A'):
                continue
            if not isinstance(x.get('val'), (int, float)):
                continue
            d = duration(x)
            if 75 <= d <= 105:
                q[x['end']] = dict(value=x['val'], start=x['start'], calculated=False)
            elif 350 <= d <= 380 and not eps:
                a[x['end']] = x
        for k, v in q.items():
            quarters.setdefault(k, v)
        for k, v in a.items():
            annual.setdefault(k, v)

    def days(a, b):
        return (date.fromisoformat(b) - date.fromisoformat(a)).days

    for end, x in sorted(annual.items()):
        if end in quarters:
            continue
        parts = [
            (k, v)
            for k, v in sorted(quarters.items())
            if x['start'] <= v['start'] and k < end
        ]
        if len(parts) != 3:
            continue
        if abs(days(x['start'], parts[0][1]['start'])) > 7:
            continue
        if any(not 0 <= days(parts[i][0], parts[i + 1][1]['start']) <= 7 for i in (0, 1)):
            continue
        if not 75 <= days(parts[-1][0], end) <= 105:
            continue
        quarters[end] = dict(
            value=x['val'] - sum(v['value'] for _, v in parts),
            start=(date.fromisoformat(parts[-1][0]) + timedelta(days=1)).isoformat(),
            calculated=True,
        )
    return quarters


def parse_companyfacts(raw):
    """Parse the 8 most recent quarters of income statement metrics from SEC companyfacts."""
    facts = raw.get('facts', {}).get('us-gaap', {})
    fields = {
        k: quarter_values(facts, tags, 'USD/shares' if k == 'eps' else 'USD', eps=k == 'eps')
        for k, tags in TAGS.items()
    }
    rows = []
    for d in sorted(set().union(*(v.keys() for v in fields.values())), reverse=True)[:8]:
        row = {'date': d, 'calculated': []}
        for k, v in fields.items():
            item = v.get(d)
            row[k] = item['value'] if item else None
            if item and item['calculated']:
                row['calculated'].append(k)
        if row['gross'] is None and row['revenue'] is not None and row['cost'] is not None:
            row['gross'] = row['revenue'] - row['cost']
            row['calculated'].append('gross')
        for key, numerator in [('gross_margin', 'gross'), ('net_margin', 'net')]:
            row[key] = (
                row[numerator] / row['revenue']
                if row[numerator] is not None and row['revenue']
                else None
            )
            if row[key] is not None:
                row['calculated'].append(key)
        rows.append(row)
    return rows


def parse_filings(raw, cik):
    """Extract up to 3 most recent 10-K, 10-Q, and 8-K filings per form type."""
    r = raw.get('filings', {}).get('recent', {})
    out = []
    counts = defaultdict(int)
    for form, d, acc, doc in zip(
        r.get('form', []),
        r.get('filingDate', []),
        r.get('accessionNumber', []),
        r.get('primaryDocument', []),
    ):
        if form not in ('10-K', '10-Q', '8-K') or counts[form] >= 3:
            continue
        counts[form] += 1
        out.append(
            dict(
                form=form,
                date=d,
                url=f'https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc.replace("-", "")}/{doc}',
            )
        )
    return out
