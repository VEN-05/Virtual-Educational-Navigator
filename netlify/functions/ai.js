// VEN AI proxy: keeps the Google AI Studio key on the server (Netlify env var API_KEY).
// The browser sends the request here; this function adds the key and forwards it to Google.

const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta/';
const MAX_BODY = 5 * 1024 * 1024;      // 5 MB
const RATE_LIMIT = 40;                 // requests per IP per minute (per function instance)
const hits = new Map();

const json = (status, obj) => ({
  statusCode: status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(obj),
});
const fail = (status, message) => json(status, { error: { code: status, message, status: 'VEN_PROXY' } });

function sameSite(event) {
  const h = event.headers || {};
  const src = h.origin || h.referer || '';
  if (!src) return false;
  let host;
  try { host = new URL(src).host; } catch (e) { return false; }
  const allowed = (process.env.ALLOWED_HOSTS || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  return host === h.host || allowed.includes(host);
}

function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 2000) hits.clear();
  return arr.length > RATE_LIMIT;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return fail(405, 'Use POST.');
  if (!sameSite(event)) return fail(403, 'This request did not come from VEN.');

  const key = process.env.API_KEY || process.env.GEMINI_API_KEY;
  if (!key) return fail(500, 'The server key is not set. Add API_KEY in Netlify and redeploy.');

  const h = event.headers || {};
  const ip = h['x-nf-client-connection-ip'] || h['x-forwarded-for'] || 'unknown';
  if (limited(ip)) return fail(429, 'Too many requests. Please wait a minute and try again.');

  if ((event.body || '').length > MAX_BODY) return fail(413, 'Request is too large.');

  let req;
  try {
    req = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body);
  } catch (e) { return fail(400, 'Bad request.'); }

  const path = String(req.path || '');
  const isGenerate = /^models\/[A-Za-z0-9._-]+:generateContent$/.test(path);
  const isList = path === 'models';
  if (!isGenerate && !isList) return fail(400, 'This Google endpoint is not allowed.');

  let url = GOOGLE + path + '?key=' + encodeURIComponent(key);
  if (isList) {
    const n = parseInt(req.pageSize, 10);
    if (n > 0 && n <= 1000) url += '&pageSize=' + n;
  }

  try {
    const r = await fetch(url, isGenerate ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}),
    } : { method: 'GET' });
    const text = await r.text();
    return {
      statusCode: r.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: text,
    };
  } catch (e) {
    return fail(502, 'Could not reach the AI service. Please try again.');
  }
};
