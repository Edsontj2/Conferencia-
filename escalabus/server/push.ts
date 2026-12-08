import type { Express, Request } from 'express';
import webpush from 'web-push';
import { z } from 'zod';
import type { Database, Q } from './db.js';
import { nowIso } from './db.js';
import { buildNotices, employeeNotices, type Notice } from './notifications.js';

const SUBJECT = 'https://conferencia-nu.vercel.app';

/** Chaves VAPID do servidor: geradas uma vez e guardadas no banco. */
async function keys(q: Q): Promise<{ publicKey: string; privateKey: string }> {
  const [k] = await q<{ public_key: string; private_key: string }>('SELECT public_key, private_key FROM push_keys WHERE id = 1');
  if (k) return { publicKey: k.public_key, privateKey: k.private_key };
  const g = webpush.generateVAPIDKeys();
  await q('INSERT INTO push_keys (id, public_key, private_key) VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING', [g.publicKey, g.privateKey]);
  return keys(q);
}

interface Payload { title: string; body: string; url: string; tag: string }

async function sendToAll(q: Q, payload: Payload, userId?: number): Promise<number> {
  const k = await keys(q);
  const subs = await q<{ endpoint: string; p256dh: string; auth: string }>(
    userId == null ? 'SELECT endpoint, p256dh, auth FROM push_subscriptions' : 'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?', userId == null ? [] : [userId]);
  let ok = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload),
        { vapidDetails: { subject: SUBJECT, publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 24 * 3600, urgency: 'normal' });
      ok++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await q('DELETE FROM push_subscriptions WHERE endpoint = ?', [s.endpoint]);
    }
  }
  return ok;
}

const brToday = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const worth = (n: Notice) => n.level !== 'info' || n.id.startsWith('emp-novo-');

/**
 * Envia por push os avisos novos (cada aviso uma vez só). Vários avisos novos viram uma notificação só.
 * Chamado pela rotina diária e quando algo importante acontece (ex.: funcionário se cadastra no app).
 */
export async function sendPendingPush(db: Database): Promise<{ sent: number; notices: number }> {
  return db.tx('real', async (q) => {
    const [{ n }] = await q<{ n: number }>('SELECT COUNT(*) AS n FROM push_subscriptions');
    if (!Number(n)) return { sent: 0, notices: 0 };
    const today = brToday();
    const list = [...await buildNotices(q, today), ...await employeeNotices(q, today)].filter(worth);
    const sent = new Set((await q<{ id: string }>('SELECT id FROM push_sent')).map((r) => r.id));
    const fresh = list.filter((x) => !sent.has(x.id));
    if (!fresh.length) return { sent: 0, notices: 0 };
    const payload: Payload = fresh.length === 1
      ? { title: fresh[0].title, body: fresh[0].text, url: fresh[0].to, tag: fresh[0].id }
      : { title: `EscalaBus: ${fresh.length} avisos`, body: fresh.slice(0, 4).map((x) => `• ${x.title}`).join('\n') + (fresh.length > 4 ? '\n…' : ''), url: '/', tag: `resumo-${today}` };
    const ok = await sendToAll(q, payload);
    const now = nowIso();
    for (const x of fresh) await q('INSERT INTO push_sent (id, sent_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING', [x.id, now]);
    await q('DELETE FROM push_sent WHERE sent_at < ?', [new Date(Date.now() - 60 * 86400_000).toISOString()]);
    return { sent: ok, notices: fresh.length };
  });
}

export function registerPushRoutes(app: Express, db: Database, userId: (req: Request) => number, parse: <T>(s: z.ZodType<T>, d: unknown) => T) {
  const real = <T>(fn: (q: Q) => Promise<T>) => db.tx('real', fn);
  app.get('/api/push/key', async (_req, res) => { res.json({ publicKey: (await real(keys)).publicKey }); });
  app.post('/api/push/subscribe', async (req, res) => {
    const b = parse(z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }), req.body);
    const fresh = await real(async (q) => {
      const [ex] = await q('SELECT 1 FROM push_subscriptions WHERE endpoint = ?', [b.endpoint]);
      await q(`INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_id, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_id = EXCLUDED.user_id`, [b.endpoint, b.keys.p256dh, b.keys.auth, userId(req), nowIso()]);
      return !ex;
    });
    res.json({ ok: true, fresh });
  });
  app.post('/api/push/unsubscribe', async (req, res) => {
    const b = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
    await real((q) => q('DELETE FROM push_subscriptions WHERE endpoint = ?', [b.endpoint]));
    res.json({ ok: true });
  });
  app.post('/api/push/test', async (req, res) => {
    const sent = await real((q) => sendToAll(q, { title: 'EscalaBus', body: 'Alertas ativados neste aparelho. ✅', url: '/', tag: 'teste' }, userId(req)));
    res.json({ sent });
  });
}
