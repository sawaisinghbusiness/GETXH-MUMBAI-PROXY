import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/transactions.js';

const query = { page: '0', size: '100', startDate: '1797872000000', endDate: '1797872180000' };
const headers = { authorization: 'Bearer dummy-key' };
const receipt = { type: 'PAYMENT_RECV', status: 'SUCCESS', amount: 5, paymentTimestamp: 1797872010000,
  bankReferenceNo: '000000000005', txnRef: 'GX' + 'A'.repeat(30) };

async function request(t, req = {}, upstream = Response.json({ status: true, data: { transactions: [receipt] } })) {
  process.env.BHARATPE_MERCHANT_ID = '123456';
  process.env.BHARATPE_MERCHANT_TOKEN = 'dummy-merchant';
  process.env.GETXH_PROXY_KEY = 'dummy-key';
  const send = t.mock.method(globalThis, 'fetch', async () => upstream);
  const res = {
    code: 200,
    setHeader(key, value) { assert.equal(key, 'Cache-Control'); assert.equal(value, 'no-store'); },
    status(code) { this.code = code; return this; },
    json(data) { this.data = data; }
  };
  await handler({ method: 'GET', headers, query, ...req }, res);
  return { ...res, calls: send.mock.calls };
}

test('authenticated ₹5 lookup translates the backend request into the merchant contract', async t => {
  const { calls, code, data } = await request(t);
  assert.equal(code, 200);
  assert.deepEqual(data.data.transactions, [receipt]);
  assert.equal(calls.length, 1);
  const [url, opts] = calls[0].arguments;
  assert.equal(url.origin, 'https://payments-tesseract.bharatpe.in');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    module: 'PAYMENT_QR', merchantId: '123456', sDate: query.startDate, eDate: query.endDate,
    pageSize: '100', pageCount: '0', isFromOtDashboard: '1',
  });
  assert.equal(opts.redirect, 'error');
  assert.deepEqual(opts.headers, { token: 'dummy-merchant', accept: 'application/json' });
});

for (const [name, req, code] of [
  ['missing authentication', { headers: {} }, 401],
  ['wrong key', { headers: { authorization: 'Bearer not-a-key' } }, 401],
  ['merchant override', { query: { ...query, merchantId: '100' } }, 400],
  ['empty range', { query: { ...query, startDate: query.endDate } }, 400],
  ['oversized range', { query: { ...query, endDate: '1797972000000' } }, 400],
  ['oversized page', { query: { ...query, size: '101' } }, 400],
  ['missing field', { query: { page: '0' } }, 400],
  ['repeated size', { query: { ...query, size: ['2', '4'] } }, 400],
]) test(name, async t => {
  const result = await request(t, req);
  assert.equal(result.code, code);
  assert.equal(result.calls.length, 0);
});

for (const [name, response] of [
  ['upstream unavailable', new Response('upstream failure', { status: 503 })],
  ['invalid payload', Response.json({ status: true, data: {} })],
  ['provider error', Response.json({ status: false, data: { transactions: [] } })],
]) test(name, async t => {
  const result = await request(t, {}, response);
  assert.equal(result.code, 502);
  assert(!result.data.data);
});

const inspect = { headers: { ...headers, 'x-getxh-inspect': 'references' } };
test('preview scans metadata and receipts separately without leaking raw fields', async t => {
  process.env.VERCEL_ENV = 'preview';
  const response = Response.json({ status: true, data: { transactions: [receipt],
    extra: [{ merchantOrderId: 'private', privateKey: 'GETXHABCDEF' }] } });
  const result = await request(t, inspect, response);
  assert.deepEqual(result.data, { count: 1,
    receipts: { checkout: true, note: false, fields: ['txnRef'] },
    outsideReceipts: { checkout: false, note: true, fields: ['merchantOrderId'] } });
});
test('production ignores inspection header', async t => {
  process.env.VERCEL_ENV = 'production';
  assert.deepEqual((await request(t, inspect)).data, { status: true, data: { transactions: [receipt] } });
});
test('preview requires authentication', async t => {
  process.env.VERCEL_ENV = 'preview';
  const result = await request(t, { headers: { 'x-getxh-inspect': 'references' } });
  assert.equal(result.code, 401);
  assert.equal(result.calls.length, 0);
});
