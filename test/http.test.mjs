import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { samples } from '../dist/fixtures.js';
import { createApp } from '../dist/server.js';

async function localApp(t, options = {}) {
  const server = createApp({
    apiKey: '',
    fetcher: () => assert.fail('unexpected upstream request'),
    ...options,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  return path => fetch(new URL(path, origin));
}

function lookup(mint, mode = 'demo', route = '/api/check') {
  return route + '?' + new URLSearchParams({ mint, mode });
}

function tokenInfo(mint) {
  return Response.json({
    data: { id: 'solana_' + mint, type: 'token', attributes: { address: mint, mint_authority: 'yes' } },
  });
}

test('home renders the sample, its source, and a usable Chinese lookup form', async t => {
  const get = await localApp(t);
  const response = await get('/');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  const html = await response.text();
  assert.match(html, /<form\b[^>]*action=["']\/["']/i);
  assert.match(html, /<input\b[^>]*name=["']mint["']/i);
  assert.match(html, /<(input|select)\b[^>]*name=["']mode["']/i);
  assert.match(html, /本地.*?(样本|演示)|演示.*?数据/);
  assert.ok(html.includes(samples[0].mint));
  assert.match(html, /43\.72/);
  assert.match(html, /增发权限/);

  const sampleLinks = [...html.matchAll(/href=["']([^"']+)["']/gi)]
    .map(match => new URL(match[1].replaceAll('&amp;', '&'), 'http://localhost'));
  const link = sampleLinks.find(url => url.searchParams.get('mint') === samples[1].mint);
  assert.ok(link, 'home has a direct link to the sparse fixture');
  assert.equal(link.searchParams.get('mode'), 'demo');
  const sparse = await get(link.pathname + link.search);
  assert.equal(sparse.status, 200);
  const sparseHtml = await sparse.text();
  assert.ok(sparseHtml.includes(samples[1].mint));
  assert.match(sparseHtml, /不可用/);
  assert.match(sparseHtml, /池列表为空/);

  const css = await get('/style.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
});

test('structured demo output preserves missing facts and never sends an upstream request', async t => {
  let calls = 0;
  const get = await localApp(t, { fetcher: () => { calls++; throw new Error('unexpected fetch'); } });
  const rich = await (await get(lookup(samples[0].mint))).json();
  assert.equal(rich.mode, 'demo');
  assert.equal(rich.mint, samples[0].mint);
  assert.ok(rich.items.some(item => item.label === '24 小时涨跌幅' && item.value.includes('-18.46')));
  assert.ok(rich.items.every(item => item.source.includes('本地样本')));
  const sparse = await (await get(lookup(samples[1].mint))).json();
  assert.equal(sparse.mode, 'demo');
  assert.ok(sparse.items.length > 0 && sparse.items.every(item => item.value === null));
  assert.equal(calls, 0);
});

test('invalid input, unknown demo address and missing live key produce distinct errors', async t => {
  const get = await localApp(t);
  for (const [path, status] of [
    [lookup('https://example.invalid'), 400],
    [lookup(''), 400],
    [lookup(samples[0].mint, 'other'), 400],
    [lookup('1'.repeat(32)), 404],
    [lookup(samples[0].mint, 'live'), 503],
  ]) {
    const response = await get(path);
    assert.equal(response.status, status, path);
    assert.match((await response.json()).error, /[\u4e00-\u9fff]/);
  }
  const invalidHtml = await get(lookup('<b>无效</b>', 'demo', '/'));
  assert.equal(invalidHtml.status, 400);
  assert.doesNotMatch(await invalidHtml.text(), /<b>无效<\/b>/);
});

test('live HTML and JSON share a 60-second cache with a mocked provider', async t => {
  let now = Date.UTC(2026, 7, 18);
  const calls = [];
  const mint = samples[0].mint;
  const get = await localApp(t, {
    apiKey: 'http-test-only',
    now: () => now,
    fetcher: async input => {
      const endpoint = new URL(input).pathname.split('/').pop();
      calls.push(endpoint);
      return endpoint === 'info' ? tokenInfo(mint) : Response.json({ data: [] });
    },
  });
  const html = await get(lookup(mint, 'live', '/'));
  assert.equal(html.status, 200);
  assert.match(await html.text(), /已保留/);
  assert.deepEqual(calls.slice().sort(), ['info', 'pools']);
  now += 59_000;
  const report = await (await get(lookup(mint, 'live'))).json();
  assert.equal(report.mode, 'live');
  assert.doesNotMatch(JSON.stringify(report), /http-test-only/);
  assert.equal(calls.length, 2);
  now += 1_001;
  assert.equal((await get(lookup(mint, 'live'))).status, 200);
  assert.equal(calls.length, 4);
});

test('Pro live lookups use only the Pro host and keep authentication failures private', async t => {
  const mint = samples[0].mint;
  const rejectedMint = samples[1].mint;
  const apiKey = 'pro-http-test-fixture';
  const calls = [];
  const get = await localApp(t, {
    apiTier: 'pro',
    apiKey,
    fetcher: async (input, options) => {
      const url = new URL(input);
      calls.push({ url, options });
      const segments = url.pathname.split('/');
      if (segments.at(-2) === rejectedMint) {
        return new Response(`upstream-auth-detail ${apiKey}`, { status: 401 });
      }
      return segments.at(-1) === 'info' ? tokenInfo(mint) : Response.json({ data: [] });
    },
  });

  const live = await get(lookup(mint, 'live'));
  assert.equal(live.status, 200);
  const report = await live.json();
  assert.equal(report.mint, mint);
  assert.equal(report.mode, 'live');
  assert.ok(report.items.some(item => item.label === '增发权限' && item.value === '已保留'));
  assert.ok(!JSON.stringify(report).includes(apiKey));

  const unauthorized = await get(lookup(rejectedMint, 'live'));
  assert.equal(unauthorized.status, 502);
  const { error } = await unauthorized.json();
  assert.match(error, /鉴权失败/);
  assert.doesNotMatch(error, /upstream-auth-detail|pro-http-test-fixture/);

  const base = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/';
  const expected = [mint, rejectedMint].flatMap(address =>
    ['info', 'pools?page=1'].map(endpoint => `${base}${address}/${endpoint}`));
  assert.deepEqual(calls.map(({ url }) => url.href).sort(), expected.sort());
  for (const { options } of calls) {
    assert.equal(options.method ?? 'GET', 'GET');
    assert.equal(options.redirect, 'error');
    const headers = new Headers(options.headers);
    assert.equal(headers.get('x-cg-pro-api-key'), apiKey);
    assert.equal(headers.has('x-cg-demo-api-key'), false);
    assert.equal(headers.has('authorization'), false);
  }
});

test('provider rate limit and timeout reach the client without leaking diagnostics', async t => {
  for (const [status, fetcher] of [
    [429, async () => new Response('upstream-private', { status: 429, headers: { 'Retry-After': '17' } })],
    [504, async () => { throw new DOMException('upstream-private', 'TimeoutError'); }],
  ]) {
    const get = await localApp(t, { apiKey: 'http-test-only', fetcher });
    const response = await get(lookup(samples[0].mint, 'live'));
    assert.equal(response.status, status);
    if (status === 429) assert.equal(response.headers.get('retry-after'), '17');
    const error = (await response.json()).error;
    assert.match(error, /[\u4e00-\u9fff]/);
    assert.doesNotMatch(error, /upstream-private|http-test-only/);
  }
});

test('partial upstream throttle preserves cached evidence while new mints wait for Retry-After', async t => {
  let now = Date.UTC(2026, 7, 18);
  let calls = 0;
  const first = samples[0].mint;
  const second = samples[1].mint;
  const get = await localApp(t, {
    apiKey: 'http-test-only',
    now: () => now,
    fetcher: async input => {
      calls++;
      const segments = new URL(input).pathname.split('/');
      const mint = segments.at(-2);
      if (segments.at(-1) === 'info') return tokenInfo(mint);
      if (mint === first) return new Response('', { status: 429, headers: { 'Retry-After': '7' } });
      return Response.json({ data: [] });
    },
  });
  const partial = await get(lookup(first, 'live'));
  assert.equal(partial.status, 200);
  const report = await partial.json();
  assert.ok(report.warnings.some(warning => warning.includes('限流')));
  assert.ok(report.items.some(item => item.label === '增发权限' && item.value === '已保留'));
  assert.ok(report.items.some(item => item.label === '单池流动性' && item.value === null));
  assert.equal(calls, 2);

  now += 2_000;
  const limited = await get(lookup(second, 'live'));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '5');
  const cached = await get(lookup(first, 'live'));
  assert.equal(cached.status, 200);
  assert.deepEqual(await cached.json(), report);
  assert.equal(calls, 2);

  now += 5_000;
  assert.equal((await get(lookup(second, 'live'))).status, 200);
  assert.equal(calls, 4);
});
