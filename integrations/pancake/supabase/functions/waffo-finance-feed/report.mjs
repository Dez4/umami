// Only this function has access to the merchant SDK. IDs are used in memory
// for pagination and joining stores, never returned in the statement.
const fromMonth = '2026-12';
const firstDay = `${fromMonth}-11`;
const zone = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const settlement = 'feeAmountSettlement settlementCurrency settlementAmount resourceDetailRefId';
const store = 'onetimeOrder { storeId } subscriptionOrder { storeId }';
const settled = `settlementInfo { ${settlement} paymentSuccessTime isFeeOnly }`;
const observed =
  'id testMode status createdAt amount {amount currency} pspAmountDetails {amount currency} ' +
  settled;
const definitions = {
  stores: ['', 'id prodEnabled website'],
  payments: [
    'filter:{status:{in:["succeeded","failed"]},createdAt:{gte:"2026-12-08T16:00:00.000Z"}}',
    observed +
      ' ' +
      store +
      ' snapshotAmountDetails {total currency taxAmount} additionalFeeSettlements { ' +
      settlement +
      ' } chargebacks { id }',
  ],
  refunds: [
    'filter:{status:{eq:"succeeded"},createdAt:{gte:"2026-12-10T16:00:00.000Z"}}',
    observed +
      ' payment {testMode status createdAt ' +
      store +
      ' snapshotAmountDetails {taxAmount} }',
  ],
  payoutTickets: ['', 'id status createdAt amount {amount currency}'],
};

async function list(read, name) {
  const [filter, fields] = definitions[name];
  const query =
    'query($offset:Int!) { total: ' +
    name +
    'Count' +
    (filter ? `(${filter})` : '') +
    ' rows: ' +
    name +
    '(limit:50 offset:$offset ' +
    filter +
    ') { ' +
    fields +
    ' } }';
  const seen = new Set();
  const items = [];
  let count;
  do {
    const { total, rows } = await read(query, { offset: items.length });
    if (
      !Number.isInteger(total) ||
      total < 0 ||
      total > 20000 ||
      !Array.isArray(rows) ||
      (count !== undefined && total !== count) ||
      (!rows.length && total > items.length)
    )
      throw new Error('Incomplete page');
    count = total;
    for (const row of rows) {
      if (!row.id || seen.has(row.id)) throw new Error('Inconsistent page');
      seen.add(row.id);
      items.push(row);
    }
  } while (items.length < count);
  if (items.length !== count) throw new Error('Unexpected count');
  return items;
}

// Money.amount is an integer string. PSP, snapshot and settlement amounts
// are decimal strings. Never substitute a local-currency fee for a USD fee.
function cents(raw, minor = false) {
  if (typeof raw !== 'string' || !(minor ? /^\d+$/ : /^-?\d+(?:\.\d{1,2}0*)?$/).test(raw))
    throw new Error('Invalid amount');
  const [whole, fraction = ''] = raw.replace(/^-/, '').split('.');
  const n = Number(whole + (minor ? '' : fraction.padEnd(2, '0').slice(0, 2)));
  if (!Number.isSafeInteger(n)) throw new Error('Invalid amount');
  return raw.startsWith('-') ? -n : n;
}
function localDate(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:\d\d)$/.test(value))
    throw new Error('Missing date');
  return zone.format(new Date(value));
}
function paidDay(p) {
  const stamp = p.settlementInfo?.paymentSuccessTime;
  if (!stamp) return localDate(p.createdAt);
  // The Waffo settlement file's wall clock is already in UTC+8.
  if (/^\d{4}-\d{2}-\d{2} \d\d:\d\d:\d\d$/.test(stamp)) return stamp.slice(0, 10);
  return localDate(stamp);
}
function amount(p) {
  const actual = p.pspAmountDetails;
  if (p.amount?.currency !== 'USD' || (actual && actual.currency !== 'USD')) return null;
  const gross = cents(p.amount.amount, true);
  if (actual && cents(actual.amount) !== gross) throw new Error('Conflicting gross');
  return gross;
}
function fee(info) {
  if (!info || info.feeAmountSettlement == null || info.settlementCurrency !== 'USD') return null;
  const n = cents(info.feeAmountSettlement);
  return n >= 0 ? n : null;
}

export async function collect(read) {
  const [stores, payments, refunds, payouts] = await Promise.all(
    Object.keys(definitions).map(n => list(read, n)),
  );
  const domains = new Map();
  for (const shop of stores) {
    if (!shop.prodEnabled || !shop.website) continue;
    const url = new URL(shop.website);
    if (url.protocol === 'https:' || url.protocol === 'http:')
      domains.set(shop.id, url.hostname.replace(/^www\./, ''));
  }
  if (!domains.size) throw new Error('No live stores');
  const result = { fromMonth, sales: [], refunds: [], extraFees: [], payouts: [] };
  const warnings = new Set();
  function flag(day, code) {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - 10);
    warnings.add(`${date.toISOString().slice(0, 7)}:${code}`);
  }
  function site(p, day) {
    const domain = domains.get(p.onetimeOrder?.storeId ?? p.subscriptionOrder?.storeId);
    if (!domain) flag(day, 'UNMATCHED');
    return domain;
  }
  for (const p of payments) {
    if (p.testMode !== false || !['succeeded', 'failed'].includes(p.status))
      throw new Error('Wrong payment scope');
    const day = paidDay(p);
    if (day < firstDay) continue;
    const info = p.settlementInfo;
    const extras = [...(p.additionalFeeSettlements ?? [])];
    if (p.chargebacks?.length) flag(day, 'DISPUTE');
    if (
      p.status === 'failed' &&
      info &&
      !extras.some(
        item => info.resourceDetailRefId && item.resourceDetailRefId === info.resourceDetailRefId,
      )
    )
      extras.push(info);
    if (p.status === 'failed' && !extras.length) continue;
    const domain = site(p, day);
    if (!domain) continue;
    for (const cost of extras) {
      const value = fee(cost);
      if (value == null) flag(day, 'FEE');
      else if (value > 0) result.extraFees.push({ domain, day, amount: value });
    }
    if (p.status === 'failed') continue;
    const gross = amount(p);
    if (gross === null) {
      flag(day, 'CURRENCY');
      continue;
    }
    if (gross === 0) continue;
    const expected = p.snapshotAmountDetails;
    const tax =
      expected?.currency === 'USD' &&
      expected?.taxAmount != null &&
      expected?.total != null &&
      cents(expected.total) === gross
        ? cents(expected.taxAmount)
        : null;
    if (tax == null || tax < 0 || tax > gross) flag(day, 'TAX');
    let cost = fee(info);
    if (info && (info.isFeeOnly || cost == null)) {
      cost = null;
      flag(day, 'FEE');
    }
    if (
      cost != null &&
      tax != null &&
      info.settlementAmount != null &&
      cents(info.settlementAmount) !== gross - tax - cost
    )
      flag(day, 'FEE');
    result.sales.push({
      day,
      ...(day === localDate(p.createdAt) ? {} : { createdDay: localDate(p.createdAt) }),
      domain,
      amount: gross,
      fee: cost,
      tax: tax >= 0 && tax <= gross ? tax : null,
    });
  }
  for (const r of refunds) {
    const p = r.payment;
    if (
      r.testMode !== false ||
      r.status !== 'succeeded' ||
      !p ||
      p.testMode !== false ||
      p.status !== 'succeeded'
    )
      throw new Error('Wrong refund scope');
    const day = localDate(r.createdAt);
    if (day < firstDay) continue;
    const domain = site(p, day);
    if (!domain) continue;
    const gross = amount(r);
    if (gross == null) {
      flag(day, 'CURRENCY');
      continue;
    }
    if (!gross) continue;
    // Transactions before the first live Umami period are outside this ledger.
    if (localDate(p.createdAt) < '2026-11-11') {
      flag(day, 'REFUND');
      continue;
    }
    const info = r.settlementInfo;
    const cost = fee(info);
    let deduction = gross;
    if (info?.settlementAmount != null && cost != null) {
      const debited = -cents(info.settlementAmount) - cost;
      const tax = p.snapshotAmountDetails?.taxAmount;
      if (
        debited > 0 &&
        debited <= gross &&
        (debited === gross || (tax != null && gross - debited <= cents(tax)))
      ) {
        deduction = debited;
      } else flag(day, 'REFUND');
    } else if (cost == null) flag(day, 'REFUND');
    result.refunds.push({
      domain,
      day,
      amount: deduction,
      fee: cost,
      ...(gross === deduction ? {} : { gross }),
    });
  }
  for (const row of payouts) {
    const day = localDate(row.createdAt);
    if (day < firstDay || ['rejected', 'failed'].includes(row.status)) continue;
    if (row.status !== 'succeeded') {
      flag(day, 'PAYOUT');
      continue;
    }
    const gross = amount(row);
    if (gross === null) {
      flag(day, 'CURRENCY');
      continue;
    }
    // PayoutTicket exposes the request amount, not the bank's final debit.
    // Null delegates calculation to the tariff and keeps the result labelled.
    result.payouts.push({ day, amount: gross, fee: null });
  }
  return { ...result, asOf: new Date().toISOString(), warnings: [...warnings].sort() };
}
