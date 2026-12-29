import { getStore } from '@netlify/blobs';
export const config = { path: '/api/sync' };
const J = (o, s = 200) => Response.json(o, { status: s });

async function who(req, a) {
  const call = async (fn, args) => {
    const r = await fetch(new URL('/api/ven', req.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fn, a: args }) });
    return r.ok ? r.json() : null;
  };
  if (a?.opw) return Array.isArray(await call('ven_owner_list', { p_pw: a.opw })) ? { role: 'o', id: 'owner' } : null;
  if (!['t', 's'].includes(a?.kind)) return null;
  const r = await call('ven_login', { p_kind: a.kind, p_id: a.id, p_hash: a.hash });
  return r?.ok ? { role: a.kind, id: String(a.id) } : null;
}
const mine = (x, id) => x.pub !== false && (x.to === 'all' || (x.to || []).includes(id));

export default async req => {
  if (req.method !== 'POST') return J({ error: 'POST only' }, 405);
  const b = await req.json(), u = await who(req, b.auth);
  if (!u) return J({ error: 'Please sign in again.' }, 401);
  const db = getStore({ name: 'ven-sync', consistency: 'strong' });
  const get = k => db.get(k, { type: 'json' });
  const put = (k, v) => db.setJSON(k, v);
  const all = async p => Promise.all((await db.list({ prefix: p })).blobs.map(x => get(x.key)));
  const staff = u.role !== 's';
  const P = (await get('portal')) || { at: 0, data: null };

  if (b.op === 'pull') {
    if (!P.data) return J({ at: 0, data: null });
    const d = structuredClone(P.data);
    d.results = {};
    for (const r of await all('res/')) if (staff || r.l === u.id) (d.results[r.e] ||= {})[r.l] = r.r;
    if (!staff) {
      for (const k of ['slides', 'exams', 'certs']) d[k] = (d[k] || []).filter(x => mine(x, u.id));
      d.exams.forEach(e => e.q.forEach(q => delete q.a));
      d.grades = d.grades?.[u.id] ? { [u.id]: d.grades[u.id] } : {};
    }
    return J({ at: P.at, data: d });
  }
  if (b.op === 'push' && staff) {
    if (P.at && b.base !== P.at) return J({ error: 'conflict' }, 409);
    const at = Date.now();
    await put('portal', { at, data: { ...b.data, results: {} } });
    return J({ at });
  }
  if (b.op === 'submit' && u.role === 's') {
    const e = P.data?.exams.find(x => x.id === b.exam && mine(x, u.id));
    if (!e) return J({ error: 'Exam not available.' }, 404);
    const k = `res/${e.id}/${u.id}`, old = await get(k);
    if (old) return J(old.r);
    const r = { score: e.q.filter((q, i) => b.answers[i] === q.a).length, total: e.q.length, at: Date.now() };
    await put(k, { e: e.id, l: u.id, r, answers: b.answers });
    return J(r);
  }
  if (b.op === 'fileput' && staff) { await put('file/' + b.id, b.file); return J({ ok: 1 }); }
  if (b.op === 'fileget') {
    const s = P.data?.slides.find(x => x.id === b.id);
    if (!s || (!staff && !mine(s, u.id))) return J({ error: 'Not allowed' }, 403);
    return J({ file: await get('file/' + b.id) });
  }
  // Uploaded work and lesson plans. Nothing is deleted, for record retention.
  const see = x => u.role === 'o' || x.by === u.id || (u.role === 't' && x.type === 'work');
  if (b.op === 'items') return J((await all('item/')).filter(see));
  if (b.op === 'add') {
    const type = staff ? 'plan' : 'work', id = crypto.randomUUID(), at = Date.now();
    await put('doc/' + id, b.file);
    await put('item/' + id, { id, type, by: u.id, title: String(b.title).slice(0, 120), name: b.name, log: [{ at, by: u.id, action: 'Submitted' }] });
    return J({ ok: 1 });
  }
  const it = await get('item/' + b.id);
  if (!it || !see(it)) return J({ error: 'Not found' }, 404);
  if (b.op === 'open') return J({ file: await get('doc/' + it.id), name: it.name });
  if (b.op === 'review' && (u.role === 'o' || (it.type === 'work' && staff))) {
    it.log.push({ at: Date.now(), by: u.id, action: b.action, note: String(b.note).slice(0, 2000) });
    await put('item/' + it.id, it);
    return J({ ok: 1 });
  }
  return J({ error: 'Not allowed' }, 403);
};
