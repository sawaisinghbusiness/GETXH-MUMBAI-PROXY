import { timingSafeEqual } from 'node:crypto';

function authorized(value, expected) {
  if (typeof value !== 'string' || !expected) return false;
  const actual = Buffer.from(value);
  const secret = Buffer.from(expected);
  return actual.length === secret.length && timingSafeEqual(actual, secret);
}

// Inspect the complete provider response without returning values or dynamic keys.
function referenceSummary(body) {
  const fields = new Set(['tr', 'tn', 'txnRef', 'merchantOrderId', 'merchantTransactionId',
    'merchantReferenceId', 'transactionReference', 'txnReference', 'orderId',
    'payerVpa', 'payerUpiId', 'payerHandle', 'remarks', 'note', 'description']);
  function scan(root) {
    const present = new Set();
    let checkout = false, note = false;
    function visit(value) {
      if (typeof value === 'string') {
        checkout ||= /GX[A-F0-9]{30}/i.test(value);
        note ||= /GETXH[A-F0-9]{6}/i.test(value);
      } else if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          if (fields.has(key) && child != null && child !== '') present.add(key);
          visit(key);
          visit(child);
        }
      }
    }
    visit(root);
    return { checkout, note, fields: [...present].sort() };
  }
  const { transactions, ...metadata } = body.data;
  return { count: transactions.length, receipts: scan(transactions),
    outsideReceipts: scan({ ...body, data: metadata }) };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const merchantToken = process.env.BHARATPE_MERCHANT_TOKEN;
  const serviceKey = process.env.GETXH_PROXY_KEY;
  const merchantId = process.env.BHARATPE_MERCHANT_ID?.trim();
  if (!merchantToken || !serviceKey || !merchantId || !/^\d+$/.test(merchantId)) {
    return res.status(503).json({ error: 'Proxy unavailable' });
  }
  if (!authorized(req.headers.authorization, 'Bearer ' + serviceKey)) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  // Keep the caller's four-field API separate from the provider's merchant API.
  // The merchant account and payment type are fixed by the service.
  const { page, size, startDate, endDate } = req.query;
  const valid = (value, pattern) => typeof value === 'string' && pattern.test(value);
  if (Object.keys(req.query).length !== 4 ||
      !valid(page, /^\d{1,4}$/) || !valid(size, /^\d{1,3}$/) || +size < 1 || +size > 100 ||
      !valid(startDate, /^\d{13}$/) || !valid(endDate, /^\d{13}$/) ||
      +endDate <= +startDate || +endDate - +startDate > 86400000) {
    return res.status(400).json({ error: 'Invalid transaction query' });
  }

  const target = new URL('https://payments-tesseract.bharatpe.in/api/v1/merchant/transactions');
  target.search = new URLSearchParams({
    module: 'PAYMENT_QR', merchantId, sDate: startDate, eDate: endDate,
    pageSize: size, pageCount: page, isFromOtDashboard: '1'
  }).toString();

  try {
    const upstream = await fetch(target, {
      headers: { token: merchantToken, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!upstream.ok) return res.status(502).json({ error: 'Payment provider unavailable' });
    const body = await upstream.json();
    if (body?.status !== true || !Array.isArray(body.data?.transactions)) {
      return res.status(502).json({ error: 'Invalid payment provider response' });
    }
    if (process.env.VERCEL_ENV === 'preview' && req.headers['x-getxh-inspect'] === 'references') {
      return res.json(referenceSummary(body));
    }
    return res.json({ status: true, data: { transactions: body.data.transactions } });
  } catch {
    return res.status(502).json({ error: 'Payment provider unavailable' });
  }
}
