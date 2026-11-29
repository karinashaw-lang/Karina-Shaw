import * as webpush from 'web-push';
import type { Db, Queryable } from './db';

export interface PushPayload { title: string; body: string; url?: string; tag?: string }

export interface PushSender {
  publicKey: string;
  /** Returns false when the subscription is gone (404/410) and should be dropped. */
  send(sub: { endpoint: string; keys: unknown }, payload: PushPayload): Promise<boolean>;
}

/** VAPID keys from env, or generated once and stored in settings. */
export async function createPush(db: Db, env = process.env): Promise<PushSender> {
  let keys = env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
    ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
    : undefined;
  if (!keys) {
    const row = await db.query<{ value: { publicKey: string; privateKey: string } }>("select value from settings where key = 'vapid'");
    keys = row.rows[0]?.value;
    if (!keys) {
      keys = webpush.generateVAPIDKeys();
      await db.query("insert into settings (key, value) values ('vapid', $1) on conflict (key) do nothing", [JSON.stringify(keys)]);
      keys = (await db.query<{ value: typeof keys }>("select value from settings where key = 'vapid'")).rows[0].value!;
    }
  }
  const subject = env.VAPID_SUBJECT || 'mailto:ops@tally.invalid';
  const k = keys;
  return {
    publicKey: k.publicKey,
    async send(sub, payload) {
      try {
        await webpush.sendNotification(sub as webpush.PushSubscription, JSON.stringify(payload), {
          TTL: 15 * 60,
          vapidDetails: { subject, publicKey: k.publicKey, privateKey: k.privateKey },
          urgency: 'high',
        });
        return true;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) return false;
        console.warn('[push] send failed', code ?? (e as Error).message);
        return true;
      }
    },
  };
}

export async function sendTo(q: Queryable, push: PushSender, memberIds: string[], payload: PushPayload) {
  if (!memberIds.length) return 0;
  const subs = await q.query<{ endpoint: string; keys: unknown }>('select endpoint, keys from push_subs where member_id = any($1)', [memberIds]);
  let n = 0;
  for (const s of subs.rows) {
    const ok = await push.send({ endpoint: s.endpoint, keys: s.keys }, payload);
    if (ok) n++;
    else await q.query('delete from push_subs where endpoint = $1', [s.endpoint]);
  }
  return n;
}
