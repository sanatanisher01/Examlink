const encoder = new TextEncoder();
export const b64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const secret = () => b64url(crypto.getRandomValues(new Uint8Array(24)));
export const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{32}$/.test(value);
export const sha = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), byte => byte.toString(16).padStart(2,'0')).join('');
export const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export const first = (db, sql, ...args) => db.prepare(sql).bind(...args).first();
export const run = (db, sql, ...args) => db.prepare(sql).bind(...args).run();
export const rows = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;

export async function hmac(key, payload) {
  const imported = await crypto.subtle.importKey('raw', encoder.encode(key), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', imported, encoder.encode(payload))).slice(0, 24));
}

export function fixedEqual(left, right) {
  if (typeof right !== 'string' || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

export async function authorization(req) {
  const token = req.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!validToken(token)) fail(401, 'Open the correct session and try again.');
  return sha(token);
}

export async function throttle(db, key, max, now) {
  const slot = await first(db, 'INSERT INTO limits(key,until,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN limits.until<=? THEN 1 ELSE count+1 END, until=CASE WHEN limits.until<=? THEN excluded.until ELSE limits.until END RETURNING count', key, now + 60_000, now, now);
  if (slot.count > max) fail(429, 'Too many requests. Try again shortly.');
}
