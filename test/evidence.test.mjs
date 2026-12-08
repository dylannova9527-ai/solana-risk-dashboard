import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchLive, isMint, normalize, ProviderError } from '../dist/evidence.js';

// These deterministic 32-byte addresses exist only as identifiers for synthetic records.
const mint = '1'.repeat(31) + '2';
const pair = '1'.repeat(31) + '3';
const poolAddress = '1'.repeat(31) + '4';
const observed = '2026-01-15T00:00:00.000Z';
const demoKey = 'unit-test-only';

function token(address = mint) {
  return { data: {
    id: 'solana_' + address, type: 'token',
    attributes: {
      address, mint_authority: 'yes', freeze_authority: 'no',
      holders: {
        distribution_percentage: { top_10: '31.25' },
        last_updated: '2026-01-14T23:00:00Z',
      },
    },
  } };
}

function pool(base, quote, reserve = '1234.5', address = poolAddress) {
  return {
    type: 'pool', id: 'solana_' + address,
    attributes: {
      name: 'DEMO / PAIR', address, reserve_in_usd: reserve,
      pool_created_at: '2026-01-08T00:00:00Z',
      price_change_percentage: { h1: '0', h24: '-12.5' },
    },
    relationships: {
      base_token: { data: { type: 'token', id: 'solana_' + base } },
      quote_token: { data: { type: 'token', id: 'solana_' + quote } },
    },
  };
}

function row(items, label) {
  const item = items.find(item => item.label === label);
  assert.ok(item, 'missing evidence row: ' + label);
  return item;
}

test('accepts only base58 keys that decode to exactly 32 bytes, including leading zeros', () => {
  for (const key of [mint, '1'.repeat(32), 'So11111111111111111111111111111111111111112']) {
    assert.equal(isMint(key), true);
  }
  for (const key of ['', '1'.repeat(31), '1'.repeat(33), 'z'.repeat(44), '0'.repeat(32), 'https://example.invalid/', mint + '\n']) {
    assert.equal(isMint(key), false);
  }
});

test('reports matching token attributes and uses only one identified pool', () => {
  const data = [
    pool(pair, '1'.repeat(31) + '5', '90000', '1'.repeat(31) + '6'),
    pool(mint, pair),
    pool(mint, pair, '88888', '1'.repeat(31) + '7'),
  ];
  const items = normalize(mint, token(), { data }, observed);
  assert.equal(row(items, '增发权限').value, '已保留');
  assert.equal(row(items, '冻结权限').value, '已关闭');
  assert.match(row(items, '前十持仓占比').value, /31\.25/);
  assert.match(row(items, '单池流动性').value.replaceAll(',', ''), /1234/);
  assert.match(row(items, '池龄').value, /7/);
  assert.match(row(items, '24 小时涨跌幅').value, /-12\.5/);
  assert.match(row(items, '1 小时涨跌幅').value, /0/);
  assert.equal(row(items, '最大单一持仓占比').value, null);
  assert.equal(row(items, '7 日振幅').value, null);
  assert.ok(items.every(item => item.source && item.detail && !/评分|总分/.test(item.label)));
});

test('mismatched token and unrelated pool cannot supply evidence for the query', () => {
  const items = normalize(mint, token(pair), { data: [pool(pair, pair)] }, observed);
  assert.ok(items.every(item => item.value === null));
});

test('returns unknown for malformed fields and future pool time while preserving a real zero', () => {
  const info = token();
  Object.assign(info.data.attributes, { mint_authority: null, freeze_authority: 'unknown' });
  info.data.attributes.holders.distribution_percentage.top_10 = '103';
  const entry = pool(mint, pair, '0');
  Object.assign(entry.attributes, {
    pool_created_at: '2026-02-01T00:00:00Z', price_change_percentage: { h1: '', h24: null },
  });
  const items = normalize(mint, info, { data: [entry] }, observed);
  assert.match(row(items, '单池流动性').value, /0/);
  for (const label of ['增发权限', '冻结权限', '前十持仓占比', '池龄', '24 小时涨跌幅', '1 小时涨跌幅']) {
    assert.equal(row(items, label).value, null);
  }
});

test('a quote-side match supports pool reserve but does not attribute the base price movement to the mint', () => {
  const items = normalize(mint, token(), { data: [pool(pair, mint)] }, observed);
  assert.ok(row(items, '单池流动性').value);
  assert.equal(row(items, '24 小时涨跌幅').value, null);
  assert.equal(row(items, '1 小时涨跌幅').value, null);
});

test('partial upstream failure preserves independent evidence and reports a safe warning', async () => {
  const requests = [];
  const report = await fetchLive(mint, demoKey, async (input, options) => {
    const url = new URL(input);
    requests.push(url);
    assert.equal(url.origin, 'https://api.coingecko.com');
    assert.equal(new Headers(options.headers).get('x-cg-demo-api-key'), demoKey);
    assert.equal(options.redirect, 'error');
    assert.equal(options.method ?? 'GET', 'GET');
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(!url.href.includes(demoKey));
    if (url.pathname.endsWith('/info')) return Response.json(token());
    return new Response('private upstream error body', { status: 503 });
  });
  assert.deepEqual(requests.map(url => url.pathname).sort(), ['info', 'pools'].map(endpoint =>
    '/api/v3/onchain/networks/solana/tokens/' + mint + '/' + endpoint));
  assert.equal(report.mode, 'live');
  assert.equal(row(report.items, '增发权限').value, '已保留');
  assert.equal(row(report.items, '单池流动性').value, null);
  assert.ok(report.warnings.length);
  assert.doesNotMatch(JSON.stringify(report), /private upstream error body|unit-test-only/);
});

for (const [label, response, expected] of [
  ['unknown mint', () => new Response('', { status: 404 }), 404],
  ['upstream throttle', () => new Response('', { status: 429, headers: { 'retry-after': '17' } }), 429],
  ['network timeout', () => { throw new DOMException('private diagnostic', 'TimeoutError'); }, 504],
  ['unreadable payload', () => new Response('<html>private diagnostic</html>'), 502],
]) {
  test('handles ' + label + ' without exposing upstream diagnostics', async () => {
    await assert.rejects(fetchLive(mint, demoKey, async () => response()), err => {
      assert.ok(err instanceof ProviderError);
      assert.equal(err.status, expected);
      if (expected === 429) assert.equal(err.retryAfter, 17);
      assert.doesNotMatch(err.message, /private diagnostic|unit-test-only/);
      return true;
    });
  });
}

test('a malformed address never reaches the upstream transport', async () => {
  let requestCount = 0;
  await assert.rejects(fetchLive('https://example.invalid/', demoKey, async () => { requestCount++; }));
  assert.equal(requestCount, 0);
});

test('a rate-limited endpoint pauses new upstream work even when the other endpoint succeeds', async () => {
  const delays = [];
  const report = await fetchLive(mint, demoKey, async (url) => url.endsWith('/info')
    ? Response.json(token())
    : new Response('', { status: 429, headers: { 'Retry-After': '25' } }),
  seconds => delays.push(seconds));
  assert.deepEqual(delays, [25]);
  assert.match(report.warnings.join(' '), /限流/);
  assert.equal(row(report.items, '增发权限').value, '已保留');
});

test('an underflowed nonzero measurement stays unavailable', () => {
  const items = normalize(mint, token(), { data: [pool(mint, pair, '1e-500')] }, observed);
  assert.equal(row(items, '单池流动性').value, null);
});

test('holder snapshot dated after the observation supplies no concentration evidence', () => {
  const info = token();
  info.data.attributes.holders.last_updated = '2026-01-16T12:00:00Z';
  const items = normalize(mint, info, { data: [] }, observed);
  assert.equal(row(items, '前十持仓占比').value, null);
  assert.equal(row(items, '增发权限').value, '已保留');
});

test('two well-formed but mismatched provider responses fail the request', async () => {
  const info = token();
  info.data.id = 'solana_' + pair;
  const entry = pool(mint, pair);
  entry.id = 'solana_' + mint;
  const fetcher = async url => Response.json(new URL(url).pathname.endsWith('/info') ? info : { data: [entry] });
  await assert.rejects(fetchLive(mint, demoKey, fetcher), { name: 'ProviderError', status: 502 });
});

test('missing server credentials never trigger an upstream request', async () => {
  let requestCount = 0;
  const fetcher = async () => { requestCount++; };
  await assert.rejects(fetchLive(mint, ' ', fetcher), { name: 'ProviderError', status: 503 });
  assert.equal(requestCount, 0);
});

test('an unindexed token and an empty pool list give a not-found response', async () => {
  const fetcher = async url => new URL(url).pathname.endsWith('/info')
    ? new Response(null, { status: 404 }) : Response.json({ data: [] });
  await assert.rejects(fetchLive(mint, demoKey, fetcher), { name: 'ProviderError', status: 404 });
});
