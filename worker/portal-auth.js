import { createRemoteJWKSet, jwtVerify } from 'jose';
import { b64url, fail, first, fixedEqual, hmac, run, secret, sha, throttle, validToken } from './runtime.js';

const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const loginCookie = 'examlink-oauth';
const sessionCookie = 'examlink-admin';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const cookie = (name,value,maxAge) => `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`;
const cookieValue = (req,name) => (req.headers.get('Cookie') || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
const encoder = new TextEncoder();
const sessionSeconds = 12 * 60 * 60;

async function createPortalSession(db,owner,now) {
  const token = secret();
  await run(db,'INSERT INTO portal_sessions(token,owner,expiresAt) VALUES(?,?,?)',await sha(token),owner,now+sessionSeconds*1000);
  return cookie(sessionCookie,token,sessionSeconds);
}

async function digestPassword(password,salt) {
  const key = await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  const digest = await crypto.subtle.deriveBits({name:'PBKDF2',salt:encoder.encode(salt),iterations:600_000,hash:'SHA-256'},key,256);
  return b64url(new Uint8Array(digest));
}

export async function portalPassword(db, body, path, ip, now) {
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
  const password = body.password;
  if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(username) || typeof password !== 'string' || password.length < 12 || password.length > 128) {
    fail(400,'Use a username with 3–32 letters, numbers or hyphens and a password of 12–128 characters.');
  }
  const register = path === '/developer/register';
  await throttle(db,`portal:${register?'register':'login'}:${ip}`,register ? 6 : 18,now);
  await throttle(db,'portal-user:'+username,8,now);
  let owner;
  if (register) {
    owner = 'local:' + secret();
    const salt = secret();
    const result = await run(db,'INSERT OR IGNORE INTO portal_accounts(owner,username,salt,digest,createdAt) VALUES(?,?,?,?,?)',
      owner,username,salt,await digestPassword(password,salt),now);
    if (!result.meta.changes) fail(409,'That portal username is already in use.');
  } else {
    const account = await first(db,'SELECT owner,salt,digest FROM portal_accounts WHERE username=?',username);
    const supplied = await digestPassword(password,account?.salt || 'examlink-placeholder-salt');
    if (!account || !fixedEqual(supplied,account.digest)) fail(401,'Incorrect portal username or password.');
    owner = account.owner;
  }
  return Response.json({ok:true},{headers:{'Set-Cookie':await createPortalSession(db,owner,now),'Cache-Control':'no-store'}});
}

export function portalLoginAvailable(env) {
  return Boolean(env.EXAMLINK_GOOGLE_CLIENT_ID && env.EXAMLINK_GOOGLE_CLIENT_SECRET && env.EXAMLINK_PLATFORM_KEY?.length >= 32 && env.EXAMLINK_ORIGIN?.startsWith('https://'));
}

export async function portalOwner(req, db, now) {
  const token = cookieValue(req,sessionCookie);
  if (!validToken(token)) return null;
  return (await first(db, 'SELECT owner FROM portal_sessions WHERE token=? AND expiresAt>?', await sha(token), now))?.owner ?? null;
}

export async function portalAuth(req, env, origin) {
  const url = new URL(req.url);
  const redirect = (location,cookies=[]) => {
    const headers = new Headers({ Location:location, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer' });
    for (const value of cookies) headers.append('Set-Cookie',value);
    return new Response(null,{status:303,headers});
  };
  if (req.method !== 'GET') return new Response(null,{status:405,headers:{Allow:'GET'}});
  const rejected = () => redirect('/platform?auth=failed',[cookie(loginCookie,'',0)]);
  if (!portalLoginAvailable(env) || url.origin !== origin) return rejected();
  const back = origin + '/auth/google/callback';
  const clientId = env.EXAMLINK_GOOGLE_CLIENT_ID;
  const key = env.EXAMLINK_PLATFORM_KEY;
  if (url.pathname === '/auth/google') {
    const clientState = secret();
    const verifier = secret() + secret();
    const proof = [clientState,verifier,Date.now()+10*60_000].join('.');
    const commitment = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
    const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id:clientId, response_type:'code', scope:'openid email', redirect_uri:back,
      state:clientState, nonce:clientState, code_challenge:commitment, code_challenge_method:'S256', prompt:'select_account',
    });
    return redirect(authUrl,[cookie(loginCookie,proof+'.'+await hmac(key,'portal-oauth:'+proof),600)]);
  }
  if (url.pathname !== '/auth/google/callback') return new Response(null,{status:404});
  const match = /^([\w-]{32})\.([\w-]{64})\.(\d{13})\.([\w-]{32})$/.exec(cookieValue(req,loginCookie) || '');
  const code = url.searchParams.get('code');
  if (!match || !code || code.length > 2048 || +match[3] < Date.now() || !fixedEqual(match[1],url.searchParams.get('state'))) return rejected();
  if (!fixedEqual(await hmac(key,'portal-oauth:'+match.slice(1,4).join('.')),match[4])) return rejected();
  try {
    const tokenRes = await fetch(tokenEndpoint,{method:'POST',signal:AbortSignal.timeout(10_000),body:new URLSearchParams({
      code, client_id:clientId, client_secret:env.EXAMLINK_GOOGLE_CLIENT_SECRET, redirect_uri:back, grant_type:'authorization_code', code_verifier:match[2],
    })});
    if (!tokenRes.ok) return rejected();
    const {id_token} = await tokenRes.json();
    const {payload} = await jwtVerify(id_token,keys,{audience:clientId,issuer:['accounts.google.com','https://accounts.google.com'],algorithms:['RS256'],requiredClaims:['exp','iat','sub','nonce']});
    if (!fixedEqual(match[1],payload.nonce) || payload.email_verified !== true) return rejected();
    return redirect('/platform',[await createPortalSession(env.DB,'google:'+payload.sub,Date.now()),cookie(loginCookie,'',0)]);
  } catch {
    return rejected();
  }
}

export async function portalLogout(req, db) {
  const token = cookieValue(req,sessionCookie);
  if (validToken(token)) await run(db,'DELETE FROM portal_sessions WHERE token=?',await sha(token));
  return Response.json({ok:true},{headers:{'Set-Cookie':cookie(sessionCookie,'',0),'Cache-Control':'no-store'}});
}
