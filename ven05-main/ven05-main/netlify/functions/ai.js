// VEN AI proxy: keeps the Google AI Studio key on the server (Netlify env var API_KEY).
// The browser sends the request here; this function adds the key and forwards it to Google.

const GOOGLE = 'https://generativelanguage.googleapis.com';
const MAX_BODY = 5 * 1024 * 1024;      // 5 MB
const RATE_LIMIT = 40;                 // requests per IP per minute (per function instance)
const hits = new Map();

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const fail = (status, message) => Response.json(
  { error: { code: status, message, status: 'VEN_PROXY' } },
  { status, headers: JSON_HEADERS },
);

function sameSite(request) {
  const src = request.headers.get('origin') || request.headers.get('referer');
  if (!src) return false;
  let host;
  try { host = new URL(src).host; } catch { return false; }
  const allowed = (process.env.ALLOWED_HOSTS || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  return host === new URL(request.url).host || allowed.includes(host);
}

function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 2000) hits.clear();
  return arr.length > RATE_LIMIT;
}

export default async (request, context) => {
  if (request.method !== 'POST') return fail(405, 'Use POST.');
  if (!sameSite(request)) return fail(403, 'This request did not come from VEN.');

  const siteKey = process.env.API_KEY;
  const key = siteKey || process.env.GEMINI_API_KEY;
  const base = siteKey ? GOOGLE : (process.env.GOOGLE_GEMINI_BASE_URL || GOOGLE);
  if (!key) return fail(500, 'The AI service is not configured.');

  const ip = context.ip || 'unknown';
  if (limited(ip)) return fail(429, 'Too many requests. Please wait a minute and try again.');

  let payload;
  try {
    const body = await request.text();
    if (Buffer.byteLength(body) > MAX_BODY) return fail(413, 'Request is too large.');
    payload = JSON.parse(body);
  } catch { return fail(400, 'Bad request.'); }
  if (!payload || typeof payload !== 'object') return fail(400, 'Bad request.');

  const path = String(payload.path || '');
  const isGenerate = /^models\/[A-Za-z0-9._-]+:generateContent$/.test(path);
  const isList = path === 'models';
  if (!isGenerate && !isList) return fail(400, 'This Google endpoint is not allowed.');

  try {
    const url = new URL(`${base.replace(/\/+$/, '')}/v1beta/${path}`);
    if (isList) {
      const pageSize = parseInt(payload.pageSize, 10);
      if (pageSize > 0 && pageSize <= 1000) url.searchParams.set('pageSize', pageSize);
    }

    const headers = { 'x-goog-api-key': key };
    let body;
    if (isGenerate) {
      headers['Content-Type'] = 'application/json';
      body = typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body || {});
    }
    const upstream = await fetch(url, { method: isGenerate ? 'POST' : 'GET', headers, body, redirect: 'error' });
    const text = await upstream.text();
    return new Response(text || null, { status: upstream.status, headers: JSON_HEADERS });
  } catch {
    return fail(502, 'Could not reach the AI service. Please try again.');
  }
};
