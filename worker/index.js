import { createRemoteJWKSet, jwtVerify } from 'jose';
import assets from './generated-assets.mjs';
import { authorization, fail, first, fixedEqual, rows, run, secret, sha, throttle, validToken } from './runtime.js';
import { acceptScan, allowedFrame, developer, identifyPhone, issueQr, partnerApi, phoneLocation, profile, publicSession, seatPattern, validPhoneToken } from './platform.js';
import { cameraEndpoint, cameraFreshMs, cameraLimit, cameraSummary } from './camera.js';
import { grace, settlePhone, strictPhone } from './lifecycle.js';
import { portalAuth, portalLogout, portalPassword } from './portal-auth.js';

const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const questions = [
  { id: 'q1', prompt: 'Which action gives an account the best additional protection after setting a strong password?', options: ['Turn off updates', 'Enable multi-factor authentication', 'Share the password with a friend', 'Use the same password everywhere'], correct: 1 },
  { id: 'q2', prompt: 'What should you do before trusting a claim in a social media post?', options: ['Check who can see the post', 'Count the reactions', 'Verify it with reliable independent sources', 'Forward it for more opinions'], correct: 2 },
  { id: 'q3', prompt: 'What is the safest first step when you receive an unexpected message asking you to sign in?', options: ['Open the service using a known address', 'Click the link immediately', 'Reply with your account details', 'Download the attached instructions'], correct: 0 },
];
const phoneWindow = 4 * 60 * 60_000;
const nativePaths = new Set(['/companion/pair', '/companion/status', '/companion/events', '/companion/location']);
const expireValues = "state='expired',code=NULL,ticket=NULL,companion=NULL,ready=0,student=CASE WHEN partnerId IS NULL THEN NULL ELSE student END,subject=NULL,ip=NULL";
const expiryCheck = "UPDATE attempts SET " + expireValues + " WHERE (state='awaiting' AND MIN(expiresAt,COALESCE(phoneClaimExpires,expiresAt))<=?) OR (state='paired' AND codeExpires<=?)";
const find = (db, token) => first(db, 'SELECT * FROM attempts WHERE token=?', token);
const bytes = Object.fromEntries(Object.entries(assets).map(([key, asset]) => [key, Uint8Array.from(atob(asset.bytes), char => char.charCodeAt(0))]));
const baseHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js; style-src 'self' https://accounts.google.com/gsi/style; img-src 'self' data:; frame-src https://accounts.google.com/gsi/; connect-src 'self' https://accounts.google.com/gsi/ https://storage.googleapis.com/tfjs-models/savedmodel/ssd_mobilenet_v1/; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const json = (value, status = 200) => Response.json(value, { status, headers: baseHeaders });

function settings(env) {
  const { GOOGLE_CLIENT_ID: googleClientId = '', EXAMLINK_ROSTER: rosterJson } = env;
  const enabled = env.EXAMLINK_ENABLE_DEMO === '1';
  if (Boolean(googleClientId) !== Boolean(rosterJson)) fail(503, 'Google sign-in and the exam roster must be configured together.');
  return { demo:enabled && !googleClientId, enabled, googleClientId, roster: rosterJson ? JSON.parse(rosterJson) : {},
    roomName: env.EXAMLINK_ROOM || 'Hosted test room', examName: 'Digital Literacy · Sample Exam', androidApk: true };
}

async function readBody(req) {
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json') fail(415, 'Send a JSON request.');
  if (Number(req.headers.get('content-length')) > 16_384) fail(413, 'Request is too large.');
  const reader = req.body?.getReader();
  if (!reader) fail(400, 'Send a JSON object.');
  const decoder = new TextDecoder();
  let total = 0;
  let body = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > 16_384) {
      await reader.cancel();
      fail(413, 'Request is too large.');
    }
    body += decoder.decode(chunk.value, { stream: true });
  }
  try {
    const value = JSON.parse(body + decoder.decode());
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Invalid JSON receives the same response as an invalid shape. */ }
  fail(400, 'Send a valid JSON object.');
}

async function prune(db, now) {
  await db.batch([
    db.prepare("DELETE FROM attempts WHERE (partnerId IS NULL AND createdAt<=?) OR (partnerId IS NOT NULL AND state IN ('submitted','blocked','expired') AND COALESCE(submittedAt,createdAt)<=?) OR (partnerId IS NOT NULL AND state IN ('awaiting','paired') AND expiresAt<=?)").bind(now - 7 * 86_400_000,now - 30 * 86_400_000,now - 30 * 86_400_000),
    db.prepare('DELETE FROM staff_sessions WHERE expiresAt<=?').bind(now),
    db.prepare('DELETE FROM portal_sessions WHERE expiresAt<=?').bind(now),
    db.prepare('DELETE FROM limits WHERE until<=?').bind(now - 24 * 60 * 60_000),
    db.prepare('DELETE FROM verified_phone_challenges WHERE expiresAt<=?').bind(now),
  ]);
}

function view(attempt) {
  const { state, seat, expiresAt, codeExpires, score } = attempt;
  const now = Date.now();
  const details = publicSession(attempt, now);
  return { state, seat, expiresAt: state === 'paired' ? codeExpires : expiresAt, score,
    companion:details.companion, attention:details.attention, phonePlatform:attempt.phonePlatform, camera:details.camera,
    connection:details.connection, termination:details.termination,
    qrClaimed:state === 'awaiting' && attempt.phoneClaimExpires > now,
    ...(attempt.partnerId && { integration:{ id:attempt.publicId, examLabel:attempt.examLabel, candidateName:attempt.student, origin:attempt.hostOrigin, policy:attempt.policy } }),
    ...(!attempt.partnerId && ['in_progress','submission_required'].includes(state) && { questions: questions.map(({ id, prompt, options }) => ({ id, prompt, options })) }) };
}

function companionStatus(attempt, now) {
  const cutoff = attempt.startedAt && Math.min(strictPhone(attempt) ? now + grace : attempt.startedAt + phoneWindow, attempt.submittedAt || Infinity);
  const phase = ['expired','submission_required','blocked'].includes(attempt.state) || (cutoff && now > cutoff + grace) ? 'ended' :
    attempt.state === 'submitted' || (cutoff && now >= cutoff) ? 'finishing' :
    attempt.state === 'in_progress' ? 'active' : 'waiting';
  return { seat: attempt.seat, phase, startedAt: attempt.startedAt, cutoff, serverTime: now,
    locationShared:attempt.phoneLocationStatus === 'shared',
    ...(attempt.partnerId && {candidateName:attempt.student,examLabel:attempt.examLabel}) };
}

async function companion(db, req, path, body, now, ip) {
  const credential = await authorization(req);
  if (path === '/companion/pair') {
    if (!validToken(body.ticket)) fail(400, 'Use the Android pairing link from phone check-in.');
    await throttle(db, 'cp:' + ip, 90, now);
    const attempt = await first(db, "UPDATE attempts SET companion=? WHERE ticket=? AND codeExpires>? AND (companion IS NULL OR companion=?) AND state IN ('paired','in_progress') RETURNING *", credential, await sha(body.ticket), now, credential);
    if (!attempt) fail(409, 'This Android pairing link has expired or was already used.');
    return companionStatus(attempt, now);
  }
  const attempt = await settlePhone(db,await first(db, 'SELECT * FROM attempts WHERE companion=?', credential),now);
  if (!attempt) fail(401, 'Companion pairing expired.');
  await throttle(db, 'companion:' + credential, 120, now);
  if (attempt.state === 'paired' && attempt.codeExpires <= now) return { ...companionStatus(attempt, now), phase: 'ended' };
  const status = companionStatus(attempt, now);
  if (path === '/companion/location') {
    if (!attempt.ready || !['waiting','active'].includes(status.phase)) fail(409, 'This phone is not connected to an active check-in.');
    const location = oneTimeLocation({ ...body, status:'shared' }, now);
    const updated = await run(db, "UPDATE attempts SET phoneLocationStatus=?,phoneLatitude=?,phoneLongitude=?,phoneLocationAccuracyKm=?,phoneLocationAt=?,phoneLocationSource='android_companion' WHERE token=? AND companion=? AND ready=1 AND state IN ('paired','in_progress') AND COALESCE(phoneLocationStatus,'')<>'shared'", ...location, attempt.token, credential);
    if (!updated.meta.changes && attempt.phoneLocationStatus !== 'shared') fail(409, 'This phone location is already recorded or the session has ended.');
    return { shared:true };
  }
  if (path === '/companion/status') {
    if (typeof body.ready !== 'boolean') fail(400, 'Send the current monitoring status.');
    const protocol = body.protocol === 2 ? 2 : 1;
    if (body.ready && attempt.policy === 'android_required' && protocol !== 2) fail(409, 'Install the current ExamLink Android companion before continuing.');
    if (body.reason && !['usage_access_revoked','notification_permission_revoked'].includes(body.reason)) fail(400, 'Unknown permission status.');
    if (!body.ready && status.phase === 'active' && (strictPhone(attempt) || body.reason)) {
      const updated = await first(db, "UPDATE attempts SET state='submission_required',terminationReason=?,terminationAt=?,phoneLostAt=?,permissionFlag=?,permissionAt=?,ready=0 WHERE state='in_progress' AND token=? AND companion=? AND ready=1 RETURNING *",
        body.reason || 'companion_disconnected',now,now,body.reason || null,body.reason ? now : null,attempt.token,credential);
      if (updated) return companionStatus(updated, now);
    }
    const updated = await first(db, "UPDATE attempts SET ready=?,lastSeen=CASE WHEN ? THEN ? ELSE lastSeen END,phoneConnectedAt=CASE WHEN ? THEN COALESCE(phoneConnectedAt,?) ELSE phoneConnectedAt END,companionProtocol=? WHERE token=? AND companion=? AND state IN ('paired','in_progress') RETURNING *",
      Number(body.ready),Number(body.ready),now,Number(body.ready),now,protocol,attempt.token,credential);
    return companionStatus(updated || await find(db,attempt.token),now);
  }

  const times = body.openedAt;
  if (!Array.isArray(times) || !times.length || times.length > 50 || !times.every(Number.isSafeInteger)) fail(400, 'Send one to fifty event timestamps.');
  const running = attempt.ready && status.phase === 'active';
  const finishing = attempt.state === 'submitted' && status.phase === 'finishing' && Boolean(attempt.phoneConnectedAt);
  if (!running && !finishing) fail(409, 'This session is no longer collecting phone events.');
  const valid = [...new Set(times)].filter(time => time >= attempt.startedAt && time <= Math.min(now + 1500, status.cutoff));
  if (!valid.length) return { accepted: 0 };
  const inserts = valid.map(time => db.prepare("INSERT OR IGNORE INTO chatgpt_events(attempt,openedAt) SELECT token,? FROM attempts WHERE token=? AND companion=? AND startedAt<=? AND ((state='in_progress' AND ready=1) OR (state='submitted' AND phoneConnectedAt IS NOT NULL AND submittedAt>=? AND submittedAt>?))").bind(time,attempt.token,credential,time,time,now-grace));
  const results = await db.batch([...inserts,db.prepare("UPDATE attempts SET state='submission_required',terminationReason='chatgpt_app_opened',terminationAt=?,ready=0 WHERE token=? AND companion=? AND partnerId IS NOT NULL AND state='in_progress' AND EXISTS(SELECT 1 FROM chatgpt_events WHERE attempt=attempts.token)").bind(now,attempt.token,credential)]);
  return { accepted: results.slice(0,inserts.length).reduce((total,result)=>total+result.meta.changes,0) };
}

async function identity(config, body, attempt) {
  if (config.demo) {
    return { student: 'Demo candidate', subject: null };
  }
  if (typeof body.credential !== 'string') fail(400, 'Sign in with Google to continue.');
  let claims;
  try {
    const result = await jwtVerify(body.credential, googleKeys, {
      audience: config.googleClientId, issuer: ['accounts.google.com', 'https://accounts.google.com'],
      algorithms: ['RS256'], requiredClaims: ['exp','iat','nonce','sub'],
    });
    claims = result.payload;
  } catch { fail(401, 'Google sign-in could not be verified. Try again.'); }
  if (claims.nonce !== attempt.nonce || claims.email_verified !== true) fail(401, 'Google sign-in could not be verified for this QR.');
  const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
  if (email !== String(config.roster[attempt.seat]).toLowerCase() || (!claims.hd && !email.endsWith('@gmail.com'))) {
    fail(403, 'Use the Google account assigned to this seat.');
  }
  return { student: claims.email, subject: await sha(claims.sub) };
}

function shortAddress(ip) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip.replace(/\.\d+$/, '.×');
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + ':…';
  return null;
}

function oneTimeLocation(value, now) {
  if (value == null) return ['skipped', null, null, null, null];
  const { status, latitude, longitude, accuracy } = value;
  if (['denied','unavailable','skipped'].includes(status)) return [status, null, null, null, null];
  if (status !== 'shared' || ![latitude,longitude,accuracy].every(Number.isFinite) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || accuracy < 0 || accuracy > 1_000_000) {
    fail(400, 'The one-time phone location was invalid. Retry or continue without location.');
  }
  return ['shared', Number(latitude.toFixed(2)), Number(longitude.toFixed(2)), Math.ceil((accuracy + 800) / 1000), now];
}

async function endpoint(req, env, path, origin, ctx) {
  const now = Date.now();
  const db = env.DB;
  const ip = req.headers.get('CF-Connecting-IP') || 'unavailable';
  const method = req.method;
  if (path === '/developer' || path.startsWith('/developer/')) return developer(req, env, path, method === 'POST' ? await readBody(req) : null, now);
  if (path.startsWith('/v1/')) {
    const result = await partnerApi(req, env, path, method === 'POST' ? await readBody(req) : null, origin, now);
    if (path === '/v1/sessions' && method === 'POST') ctx.waitUntil(prune(db, now).catch(() => {}));
    return result;
  }
  const config = settings(env);
  if (!config.enabled && (path === '/attempts' || path.startsWith('/proctor/'))) fail(404,'Open ExamLink through your exam portal.');
  if (method === 'GET' && path === '/config') {
    const { roster, ...publicConfig } = config;
    return publicConfig;
  }

  if (method === 'GET' && path === '/proctor/attempts') {
    if (!await first(db, 'SELECT token FROM staff_sessions WHERE token=? AND expiresAt>?', await authorization(req), now)) {
      fail(401, 'Sign in to the proctor dashboard.');
    }
    await run(db, expiryCheck, now, now);
    const [attempts, chatgptEvents] = await Promise.all([
      rows(db, "SELECT seat,student,ip,state,checkedInAt,startedAt,submittedAt,hiddenCount,score,permissionFlag,permissionAt,phoneLocationStatus,phoneLatitude,phoneLongitude,phoneLocationAccuracyKm,phoneLocationAt,phoneLocationSource,cameraWarningLimit,cameraLastSeen,cameraWarnings,lastCameraWarningAt,CASE WHEN state IN ('submitted','submission_required','blocked') OR startedAt<=? THEN 'finished' WHEN companion IS NULL OR state='expired' THEN 'unpaired' WHEN ready=1 AND lastSeen>? THEN 'connected' ELSE 'offline' END AS companion FROM attempts WHERE partnerId IS NULL ORDER BY createdAt DESC LIMIT 500", now - phoneWindow, now - grace),
      rows(db, 'SELECT a.seat,e.openedAt FROM chatgpt_events e JOIN attempts a ON a.token=e.attempt WHERE a.partnerId IS NULL ORDER BY e.openedAt DESC LIMIT 100'),
    ]);
    return { attempts:attempts.map(attempt => ({ ...attempt, phoneLocation:phoneLocation(attempt), camera:cameraSummary(attempt,now) })), chatgptEvents };
  }

  if (method === 'GET' && path === '/attempt') {
    const hash = await authorization(req);
    const row = await settlePhone(db,await find(db,hash),now);
    if (!row) fail(404, 'Exam session not found.');
    const expired = publicSession(row, now).state === 'expired';
    return view(expired ? { ...row, state: 'expired' } : row);
  }

  if (method !== 'POST') fail(404, 'Page not found.');
  const body = await readBody(req);
  if (path === '/camera/ready' || path === '/camera/warning') return cameraEndpoint(req, db, path, body, now);
  if (nativePaths.has(path)) return companion(db, req, path, body, now, ip);

  if (path === '/attempt/qr') {
    const hash = await authorization(req);
    const attempt = await find(db, hash);
    if (!attempt?.publicId) fail(404, 'Create a new exam session to get a QR code.');
    await throttle(db, 'qr:' + hash, 60, now);
    return issueQr(attempt, origin, now);
  }

  if (path === '/proctor/login') {
    await throttle(db, 'login:' + ip, 10, now);
    const password = env.EXAMLINK_PROCTOR_PASSWORD;
    if (!password) fail(503, 'The proctor password has not been configured.');
    if (typeof body.password !== 'string') fail(401, 'Incorrect proctor password.');
    const [stored, supplied] = await Promise.all([sha(password), sha(body.password)]);
    if (!fixedEqual(stored, supplied)) fail(401, 'Incorrect proctor password.');
    const token = secret();
    await run(db, 'INSERT INTO staff_sessions(token,expiresAt) VALUES(?,?)', await sha(token), now + 8 * 60 * 60_000);
    ctx.waitUntil(prune(db, now).catch(() => {}));
    return { token };
  }
  if (path === '/proctor/logout') {
    await run(db, 'DELETE FROM staff_sessions WHERE token=?', await authorization(req));
    return { ok: true };
  }
  if (path === '/attempts') {
    await throttle(db, 'exam:' + ip, 90, now);
    const warningLimit = cameraLimit(body.cameraWarningLimit);
    const seat = typeof body.seat === 'string' ? body.seat.trim().toUpperCase() : '';
    if (!seatPattern.test(seat) || (!config.demo && !Object.hasOwn(config.roster, seat))) fail(400, 'Enter a valid assigned seat or roll number.');
    await run(db, expiryCheck, now, now);
    if (await first(db, "SELECT token FROM attempts WHERE seat=? AND partnerId IS NULL AND state IN ('paired','in_progress','submission_required','submitted','blocked')", seat)) {
      fail(409, 'This seat already has a connected exam session.');
    }
    const token = secret();
    const pair = secret();
    const publicId = secret();
    const expiresAt = now + 10 * 60_000;
    const [hash, pairHash] = await Promise.all([sha(token), sha(pair)]);
    await run(db, 'INSERT INTO attempts(token,pair,seat,nonce,createdAt,expiresAt,publicId,cameraWarningLimit) VALUES(?,?,?,?,?,?,?,?)', hash, pairHash, seat, secret(), now, expiresAt, publicId, warningLimit);
    const qr = await issueQr({ publicId, pair:pairHash, expiresAt, createdAt:now, state:'awaiting' }, origin, now);
    return { ...qr, token, expiresAt, camera:cameraSummary({ cameraWarningLimit:warningLimit, state:'awaiting' }, now) };
  }

  if (path === '/phone/status') {
    if (!validPhoneToken(body.token)) fail(400, 'Open the QR link from your exam screen.');
    const hash = await sha(body.token);
    const attempt = await first(db, 'SELECT * FROM attempts WHERE phoneClaim=? OR (pair=? AND publicId IS NULL)', hash, hash);
    if (!attempt) fail(404, 'This phone session has ended.');
    return { state:publicSession(await settlePhone(db,attempt,now),now).state };
  }

  if (path === '/phone/session' || path === '/phone/check-in') {
    const { attempt, proof, verified, verificationUrl } = await identifyPhone(req, db, body.token, body.completion, now);
    if (path === '/phone/session') {
      if (!verified) return { verified:false, verificationUrl };
      return { verified:true, accountVerified:Boolean(attempt.phoneVerificationUrl), nonce:attempt.nonce, seat:attempt.seat, expiresAt:proof.expiresAt, hostedProfile:profile(attempt) };
    }
    if (!verified) fail(403, 'Verify on your phone with the candidate account used to start this exam.');
    await throttle(db, 'phone:' + proof.hash, 10, now);
    const platform = ['android','ios','web'].includes(body.platform) ? body.platform : 'web';
    if (attempt.policy === 'android_required' && platform !== 'android') fail(409, 'This exam requires the Android companion.');
    const who = attempt.partnerId ? {student:attempt.student,subject:null} : await identity(config, body, attempt);
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6,'0');
    const ticket = secret();
    const [codeHash, ticketHash] = await Promise.all([sha(attempt.token + ':' + code), sha(ticket)]);
    const pairedAt = Date.now();
    const expiresAt = pairedAt + 5 * 60_000;
    const location = oneTimeLocation(body.location, pairedAt);
    await run(db, expiryCheck, pairedAt, pairedAt);
    const updated = await run(db, "UPDATE OR IGNORE attempts SET state='paired',student=?,subject=?,ip=?,checkedInAt=?,code=?,codeExpires=?,ticket=?,phonePlatform=?,phoneClaim=?,phoneClaimExpires=?,phoneLocationStatus=?,phoneLatitude=?,phoneLongitude=?,phoneLocationAccuracyKm=?,phoneLocationAt=?,phoneLocationSource=? WHERE token=? AND state='awaiting' AND phoneClaim IS NULL AND expiresAt>? AND ?>?",
      who.student, who.subject, attempt.partnerId ? null : config.demo ? shortAddress(ip) : ip, pairedAt, codeHash, expiresAt, ticketHash, platform, proof.hash, proof.expiresAt, ...location, location[0] === 'shared' ? 'phone_browser' : null, attempt.token, pairedAt, proof.expiresAt, pairedAt);
    if (!updated.meta.changes) fail(409, 'This QR link has expired, or the seat already has a connected exam session.');
    const installUrl = 'examlink://pair?' + new URLSearchParams({ origin, ticket });
    return { code, expiresAt, installUrl, hostedProfile:profile(attempt), phoneStatusToken:body.token, locationStatus:location[0] };
  }

  if (!['/unlock','/visibility','/submit','/cancel'].includes(path)) fail(404, 'Page not found.');
  const hash = await authorization(req);
  const attempt = await settlePhone(db,await find(db,hash),now);
  if (!attempt) fail(404, 'Exam session not found.');
  if (path === '/cancel') {
    if (attempt.partnerId) fail(403, 'Ask the exam website to cancel this session.');
    const result = await run(db, "UPDATE attempts SET " + expireValues + " WHERE token=? AND state IN ('awaiting','paired','expired')", hash);
    if (!result.meta.changes) fail(409, 'This exam already started. Reload to continue.');
    return { ok:true };
  }
  if (path === '/unlock') {
    if (attempt.state === 'in_progress') return view(attempt);
    if (attempt.state !== 'paired' || attempt.codeExpires <= now) fail(409, 'Complete phone check-in first. If the code expired, start a new pairing.');
    if (attempt.cameraWarningLimit && !cameraSummary(attempt,now).ready) fail(409, 'Enable the camera and wait for the phone detector to be ready.');
    if (attempt.policy === 'android_required' && !(attempt.phonePlatform === 'android' && attempt.companion && attempt.companionProtocol === 2 && attempt.ready && attempt.lastSeen > now - grace)) fail(409, 'Connect the current Android companion with Usage Access enabled before unlocking.');
    if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) fail(400, 'Enter the six-digit code.');
    const code = await sha(hash + ':' + body.code);
    if (code !== attempt.code) {
      const updated = await first(db, "UPDATE attempts SET failures=failures+1 WHERE token=? AND state='paired' AND failures<5 RETURNING failures", hash);
      if (!updated || updated.failures >= 5) {
        await run(db, "UPDATE attempts SET " + expireValues + " WHERE token=? AND state='paired' AND failures>=5", hash);
        fail(409, 'Too many incorrect codes. Start a new pairing.');
      }
      fail(400, 'Incorrect code. Check the code on your phone.');
    }
    const updated = await first(db, "UPDATE attempts SET state='in_progress',code=NULL,startedAt=? WHERE token=? AND state='paired' AND codeExpires>? AND code=? AND failures<5 AND (cameraWarningLimit IS NULL OR cameraLastSeen>?) AND (policy<>'android_required' OR (phonePlatform='android' AND companion IS NOT NULL AND companionProtocol=2 AND ready=1 AND lastSeen>?)) RETURNING *", now, hash, now, code, now - cameraFreshMs, now - grace);
    if (!updated) {
      const current = await find(db, hash);
      if (current?.state === 'in_progress') return view(current);
      fail(409, 'This code has expired or was locked. Start a new pairing.');
    }
    return view(updated);
  }
  if (path === '/submit' && attempt.partnerId) fail(403, 'Send the quiz submission to its exam website.');
  if (path === '/submit' && attempt.state === 'submitted') return view(attempt);
  if (attempt.state === 'blocked') fail(409, 'The exam is blocked by its camera warning limit.');
  if (!['in_progress','submission_required'].includes(attempt.state)) fail(409, 'This exam is not in progress.');
  if (path === '/visibility') {
    if (typeof body.hidden !== 'boolean') fail(400, 'Invalid visibility state.');
    const hidden = Number(body.hidden);
    await run(db, "UPDATE attempts SET lastHidden=?,hiddenCount=hiddenCount+? WHERE token=? AND state='in_progress' AND lastHidden<>?", hidden, hidden, hash, hidden);
    return { ok:true };
  }
  const answers = body.answers;
  const validAnswer = ({ id, options }) => Number.isInteger(answers?.[id]) && answers[id] >= 0 && answers[id] < options.length;
  if (attempt.state === 'in_progress' && !questions.every(validAnswer)) fail(400, 'Answer all questions before submitting.');
  const submitted = Object.fromEntries(questions.filter(validAnswer).map(({ id }) => [id, answers[id]]));
  const score = questions.reduce((total, { id, correct }) => total + Number(submitted[id] === correct), 0);
  const updated = await first(db, "UPDATE attempts SET state='submitted',submittedAt=?,score=?,answers=?,ready=0 WHERE token=? AND state IN ('in_progress','submission_required') RETURNING *", now, score, JSON.stringify(submitted), hash);
  return view(updated || await find(db, hash));
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const origin = env.EXAMLINK_ORIGIN || url.origin;
    const path = url.pathname;
    if (path.startsWith('/auth/')) return portalAuth(req,env,origin);
    if (env.EXAMLINK_ENABLE_DEMO !== '1' && (path === '/' || path === '/exam')) return Response.redirect(origin + '/platform',302);
    if (path.startsWith('/api/')) {
      try {
        const apiPath = path.slice(4);
        const suppliedOrigin = req.headers.get('Origin');
        const serverCaller = nativePaths.has(apiPath) || apiPath.startsWith('/v1/');
        if (req.method === 'POST' && suppliedOrigin !== origin && !(suppliedOrigin === null && serverCaller)) {
          fail(403, 'Open ExamLink directly to continue.');
        }
        if (apiPath === '/developer/logout' && req.method === 'POST') return portalLogout(req,env.DB);
        if (req.method === 'POST' && ['/developer/login','/developer/register'].includes(apiPath)) {
          return await portalPassword(env.DB,await readBody(req),apiPath,req.headers.get('CF-Connecting-IP') || 'unavailable',Date.now());
        }
        return json(await endpoint(req, env, apiPath, origin, ctx));
      } catch (error) {
        if (!error.status) console.error('ExamLink handler:', error.message);
        return json({ error:error.status ? error.message : 'ExamLink could not complete the request.' }, error.status || 500);
      }
    }

    if (path.startsWith('/p/')) {
      try {
        const claim = await acceptScan(req, env.DB, path, Date.now());
        const headers = {...baseHeaders,Location:claim ? '/phone#' + claim.token : '/phone?scan=expired'};
        if (claim) headers['Set-Cookie'] = claim.cookie;
        return new Response(null, { status:302, headers });
      } catch (error) {
        console.error('ExamLink QR:', error.message);
        return json({ error:'Could not check this QR code.' }, 503);
      }
    }

    let frameOrigin;
    if (path.startsWith('/embed/')) {
      frameOrigin = await allowedFrame(env.DB, path.slice('/embed/'.length));
      if (!frameOrigin) return json({ error:'Exam session not found.' },404);
    }
    const assetPath = ['/exam','/phone','/platform'].includes(path) || frameOrigin ? '/' : path;
    const asset = assets[assetPath];
    if (!['GET','HEAD'].includes(req.method) || !asset || !Object.hasOwn(assets,assetPath)) return json({ error:'Page not found.' },404);
    const headers = { ...baseHeaders, 'Content-Type':asset.type, 'Content-Length':String(bytes[assetPath].byteLength) };
    if (path === '/phone') {
      headers['Referrer-Policy'] = 'no-referrer';
      headers['Permissions-Policy'] = 'geolocation=(self)';
    }
    if (frameOrigin) headers['Content-Security-Policy'] = headers['Content-Security-Policy'].replace("frame-ancestors 'none'", 'frame-ancestors ' + frameOrigin);
    if (frameOrigin || path === '/exam') headers['Permissions-Policy'] = 'camera=(self), microphone=()';
    if (assetPath.endsWith('.apk')) headers['Content-Disposition'] = 'attachment; filename="ExamLink-Android.apk"';
    return new Response(req.method === 'HEAD' ? null : bytes[assetPath], { headers });
  },
};
