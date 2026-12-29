import { getStore } from '@netlify/blobs';
import { createHash } from 'node:crypto';

// Same owner password as the app; only its salted hash is stored here.
const OWNER = { s: '5ae1c07d93b4f2a8', h: '4ddf6afab68cb150107994601c973b6ac0f6e5e5740bcba0171d9bae1df30529' };
const isOwner = (pw) => createHash('sha256').update(OWNER.s + ':' + (pw || '')).digest('hex') === OWNER.h;
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const validId = (kind, id) => (kind === 't' && /^\d{7}$/.test(id)) || (kind === 's' && /^\d{12}$/.test(id));

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let fn, a;
  try { ({ fn, a } = await req.json()); } catch { return json({ error: 'bad request' }, 400); }
  const store = getStore({ name: 'ven-accounts', consistency: 'strong' });
  const read = (kind, id) => store.get(kind + '/' + id, { type: 'json' });
  const write = (kind, id, v) => store.setJSON(kind + '/' + id, v);

  if (fn === 'ven_owner_put' || fn === 'ven_owner_list') {
    if (!isOwner(a.p_pw)) return json({ error: 'not the owner' }, 403);
    if (fn === 'ven_owner_list') {
      const { blobs } = await store.list();
      return json(await Promise.all(blobs.map(async ({ key }) => {
        const [kind, id] = key.split('/');
        return { kind, id, rec: (await read(kind, id)).rec };
      })));
    }
    for (const r of a.p_rows) {
      if (!validId(r.kind, r.id)) continue;
      if (!a.p_overwrite && (await read(r.kind, r.id))) continue; // only add accounts never seen before
      await write(r.kind, r.id, { rec: r.rec }); // rec null = removed
    }
    return json(true);
  }

  if (!validId(a?.p_kind, a?.p_id)) return json({ error: 'bad id' }, 400);
  const acct = await read(a.p_kind, a.p_id);

  if (fn === 'ven_salt') {
    if (!acct) return json({ status: 'none' });
    if (!acct.rec) return json({ status: 'removed' });
    return json({ status: 'ok', salt: acct.rec.salt, alg: acct.rec.hash.slice(0, 2) });
  }
  if (fn === 'ven_login') {
    if (!acct?.rec) return json({ ok: false });
    if (acct.until > Date.now()) return json({ ok: false, locked: true });
    if (acct.rec.hash === a.p_hash) {
      if (acct.fails || acct.until) await write(a.p_kind, a.p_id, { rec: acct.rec });
      return json({ ok: true, rec: acct.rec });
    }
    const fails = (acct.fails || 0) + 1;
    await write(a.p_kind, a.p_id, fails >= 5 ? { rec: acct.rec, fails: 0, until: Date.now() + 30000 } : { rec: acct.rec, fails });
    return json({ ok: false });
  }
  if (fn === 'ven_change_password') {
    if (!acct?.rec || acct.rec.hash !== a.p_old) return json(false);
    await write(a.p_kind, a.p_id, { rec: { ...acct.rec, salt: a.p_salt, hash: a.p_new, mustChange: false, pwChanged: Date.now() } });
    return json(true);
  }
  return json({ error: 'unknown' }, 400);
};

export const config = { path: '/api/ven' };
