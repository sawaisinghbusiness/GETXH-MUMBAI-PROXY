import { timingSafeEqual } from 'node:crypto';

function authorized(value, expected) {
  if (typeof value !== 'string' || !expected) return false;
  const actual = Buffer.from(value);
  const secret = Buffer.from(expected);
  return actual.length === secret.length && timingSafeEqual(actual, secret);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const merchantToken = process.env.BHARATPE_MERCHANT_TOKEN;
  const serviceKey = process.env.GETXH_PROXY_KEY;
  if (!merchantToken || !serviceKey) return res.status(503).json({ error: 'Proxy unavailable' });
  if (!authorized(req.headers.authorization, 'Bearer ' + serviceKey)) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (req.query.token) return res.status(400).json({ error: 'Unsupported query field' });

  const target = new URL('https://payments-tesseract.bharatpe.in/api/v1/merchant/transactions');
  for (const [key, value] of Object.entries(req.query)) {
    if (!['page', 'size', 'startDate', 'endDate'].includes(key) ||
        typeof value !== 'string' || !/^[0-9T:.+Z-]{1,35}$/.test(value)) {
      return res.status(400).json({ error: 'Unsupported query field' });
    }
    if (key === 'size' && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 100)) {
      return res.status(400).json({ error: 'Invalid page size' });
    }
    target.searchParams.set(key, value);
  }

  try {
    const upstream = await fetch(target, {
      headers: { token: merchantToken, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!upstream.ok) return res.status(502).json({ error: 'Payment provider unavailable' });
    return res.json(await upstream.json());
  } catch {
    return res.status(502).json({ error: 'Payment provider unavailable' });
  }
}
