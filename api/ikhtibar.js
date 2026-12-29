// خادم اختبار رياضيات أول ثانوي (/ikhtibar-1/): يستقبل الإجابات ويصححها ويعرض النتائج للمعلمة فقط.
// مفتاح الإجابات في متغير البيئة EXAM_ANSWERS في Vercel (الصيغة: النموذج ثم نقطتان ثم الأرقام) وليس في هذا المستودع العام: 0=أ 1=ب 2=جـ 3=د.
// النتائج في قاعدة Upstash نفسها، بالمفاتيح السابقة نفسها (thr1a:results و thr1b:results).
const crypto = require('crypto');
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOK = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const ADMIN = process.env.ADMIN_KEY || '';
const SALT = '041e9ad394dad5d562eff71de26719e5';
const HASH = '9e147b98be545bf8a0219e9a38fcaebc33ad19e3e0cb46930a99ea0da555fda3';
const KEYS = {};
for (const p of (process.env.EXAM_ANSWERS || '').split(';')) { const m = /^\s*(\w+):([0-3]+)\s*$/.exec(p); if (m) KEYS[m[1]] = m[2].split('').map(Number); }

async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + TOK }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
function isTeacher(p) {
  if (typeof p !== 'string' || !p || p.length > 100) return false;
  if (ADMIN && p === ADMIN) return true;
  const h = crypto.pbkdf2Sync(p, SALT, 200000, 32, 'sha256');
  return crypto.timingSafeEqual(h, Buffer.from(HASH, 'hex'));
}
// محاولة واحدة لكل طالبة: الاسم بعد توحيد كتابته يُحجز عند بدء الاختبار (thr1b:starts).
const norm = s => String(s || '').normalize('NFKC').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const cleanName = s => String(s || '').trim().replace(/\s+/g, ' ').slice(0, 60);
const okId = s => typeof s === 'string' && /^[a-z0-9-]{6,40}$/.test(s);

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!URL_ || !TOK) return res.status(500).json({ error: 'storage not configured' });
  let b;
  try { b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); } catch (e) { return res.status(400).json({ error: 'json' }); }
  const model = String(b.model || '');
  if (!Object.hasOwn(KEYS, model)) return res.status(500).json({ error: 'model not configured' });
  const KEY = KEYS[model], N = KEY.length, HK = 'th' + model + ':results', SK = 'th' + model + ':starts';
  try {
    if (b.op === 'start') {
      const name = cleanName(b.name), k = norm(name);
      if (k.length < 2 || !okId(b.sid)) return res.status(400).json({ error: 'name' });
      const vals = (await redis(['HVALS', HK])) || [];
      for (const v of vals) { let r; try { r = JSON.parse(v); } catch (e) { continue; } if (norm(r.name) === k) return res.status(409).json({ error: 'used' }); }
      const st = { sid: b.sid, name, cls: String(b.cls || '').trim().slice(0, 30), sec: String(b.sec || '').trim().slice(0, 20), at: new Date().toISOString() };
      if (!Number(await redis(['HSETNX', SK, k, JSON.stringify(st)]))) {
        const o = JSON.parse((await redis(['HGET', SK, k])) || '{}');
        if (o.sid !== b.sid) return res.status(409).json({ error: 'used' });
      }
      return res.json({ ok: true });
    }
    if (b.op === 'check') {
      // هل ما زالت محاولة هذا الجهاز مسجلة؟ تصبح false إذا سمحت المعلمة بمحاولة جديدة.
      const o = JSON.parse((await redis(['HGET', SK, norm(cleanName(b.name))])) || '{}');
      return res.json({ active: !!o.sid });
    }
    if (b.op === 'submit') {
      const name = cleanName(b.name);
      if (name.length < 2) return res.status(400).json({ error: 'name' });
      const raw = Array.isArray(b.answers) ? b.answers : [];
      const answers = Array.from({ length: N }, (_, i) => { const v = Number(raw[i]); return Number.isInteger(v) && v >= 0 && v < 4 ? v : -1; });
      const score = answers.reduce((n, v, i) => n + (v === KEY[i] ? 1 : 0), 0);
      const at = new Date(b.at);
      const rec = {
        name, cls: String(b.cls || '').trim().slice(0, 30), ...(b.sec ? { sec: String(b.sec).trim().slice(0, 20) } : {}), ...(b.auto ? { auto: true } : {}), answers, score, total: N,
        dur: Math.max(0, Math.min(86400, Math.round(Number(b.dur) || 0))),
        at: isNaN(at) ? new Date().toISOString() : at.toISOString(), receivedAt: new Date().toISOString()
      };
      // An optional client-made id keeps a retried submission from being stored twice (first one wins).
      const id = okId(b.sid) ? b.sid : Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
      if (!Number(await redis(['HSETNX', SK, norm(name), JSON.stringify({ sid: id, name, cls: rec.cls, sec: rec.sec || '', at: rec.at })]))) {
        const o = JSON.parse((await redis(['HGET', SK, norm(name)])) || '{}');
        if (o.sid !== id) return res.status(409).json({ error: 'used' });
      }
      await redis(['HSETNX', HK, id, JSON.stringify(rec)]);
      return res.json({ ok: true }); // لا تُرسل الدرجة إلى الطالبة
    }
    if (b.op === 'count') {
      // Public: number of distinct students who took this test (by name).
      const vals = (await redis(['HVALS', HK])) || [];
      const names = new Set();
      for (const v of vals) { try { names.add(String(JSON.parse(v).name || '').trim().replace(/\s+/g, ' ')); } catch (e) {} }
      names.delete('');
      return res.json({ count: names.size });
    }
    const fails = Number(await redis(['GET', 'th1:fails'])) || 0;
    if (fails >= 20) return res.status(429).json({ error: 'locked' });
    if (!isTeacher(b.pass)) {
      await redis(['INCR', 'th1:fails']);
      if (!fails) await redis(['EXPIRE', 'th1:fails', '900']);
      return res.status(401).json({ error: 'auth' });
    }
    if (b.op === 'list') {
      const arr = (await redis(['HGETALL', HK])) || [];
      const results = [];
      for (let i = 0; i < arr.length; i += 2) { try { results.push({ id: arr[i], ...JSON.parse(arr[i + 1]) }); } catch (e) {} }
      const done = new Set(results.map(r => norm(r.name))), sv = (await redis(['HGETALL', SK])) || [], open = [];
      for (let i = 0; i < sv.length; i += 2) { if (done.has(sv[i])) continue; try { const { sid, ...o } = JSON.parse(sv[i + 1]); open.push(o); } catch (e) {} }
      return res.json({ results, key: KEY, open });
    }
    if (b.op === 'delete') {
      if (!okId(b.id)) return res.status(400).json({ error: 'id' });
      const old = await redis(['HGET', HK, b.id]);
      await redis(['HDEL', HK, b.id]);
      if (old) { const k = norm(JSON.parse(old).name), o = JSON.parse((await redis(['HGET', SK, k])) || '{}'); if (o.sid === b.id) await redis(['HDEL', SK, k]); }
      return res.json({ ok: true });
    }
    if (b.op === 'release') {
      await redis(['HDEL', SK, norm(cleanName(b.name))]);
      return res.json({ ok: true });
    }
    return res.status(400).json({ error: 'op' });
  } catch (e) {
    return res.status(500).json({ error: 'server' });
  }
};
