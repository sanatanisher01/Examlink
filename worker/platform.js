import QRCode from 'qrcode/lib/core/qrcode.js';
import svg from 'qrcode/lib/renderer/svg-tag.js';
import { fail, first, fixedEqual, hmac, rows, run, secret, sha, throttle, validToken } from './runtime.js';
import { cameraLimit, cameraSummary } from './camera.js';
import { connectionSummary, detectionSummary, evidenceColumns, grace, settlePartnerPhones, settlePhone, terminationSummary } from './lifecycle.js';
import { portalLoginAvailable, portalOwner } from './portal-auth.js';
import { classifyAiSite, customAiDomains } from './ai-sites.js';

export const seatPattern = /^[A-Z0-9][A-Z0-9-]{0,19}$/;
const qrWindow = 6_000;
const claimWindow = 8 * 60_000;
const browserCookieName = 'examlink-phone-v1';
const qrPattern = /^\/p\/([A-Za-z0-9_-]{32})\.(\d{13})\.([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{32})$/;
const phonePattern = /^([A-Za-z0-9_-]{32})\.(\d{13})\.([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{32})$/;
const apiKeyPattern = /^exl_[A-Za-z0-9_-]{32}$/;
const sessionPath = /^\/v1\/sessions\/([A-Za-z0-9_-]{32})(?:\/(complete|cancel|verify-phone|browser-detections))?$/;
const developerPath = /^\/developer\/apps\/([A-Za-z0-9_-]{32})\/(rotate|sessions|camera)$/;

function string(value, max, label) {
  const normalized = typeof value === 'string' && value.trim();
  if (!normalized || normalized.length > max || /[\u0000-\u001f\u007f]/.test(normalized)) fail(400, 'Enter a valid ' + label + '.');
  return normalized;
}

function hostOrigin(value) {
  if (typeof value !== 'string') fail(400, 'Use an HTTPS origin, for example https://exams.example.edu.');
  let origin;
  try { origin = new URL(value); } catch { fail(400, 'Use a valid HTTPS origin.'); }
  if (!origin || origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    fail(400, 'Use an HTTPS origin without a path, query or fragment.');
  }
  return origin.origin;
}

export function coverage(attempt, now) {
  if (['submitted','expired','submission_required','blocked'].includes(attempt.state)) return 'finished';
  if (attempt.companion) return attempt.ready && attempt.lastSeen > now - grace ? 'connected' : 'offline';
  if (attempt.phonePlatform && (attempt.policy === 'check_in' || ['ios','web'].includes(attempt.phonePlatform))) return 'check_in_only';
  return 'unpaired';
}

export function profile(attempt) {
  return attempt.partnerId ? { name:attempt.student, examLabel:attempt.examLabel, policy:attempt.policy } : null;
}

export function phoneLocation(attempt) {
  if (!attempt.phoneLocationStatus) return null;
  return { status:attempt.phoneLocationStatus,
    ...(attempt.phoneLocationStatus === 'shared' && { latitude:attempt.phoneLatitude, longitude:attempt.phoneLongitude,
      accuracyKm:attempt.phoneLocationAccuracyKm, capturedAt:attempt.phoneLocationAt, source:attempt.phoneLocationSource }) };
}

export function publicSession(attempt, now) {
  const waitingExpired = (attempt.state === 'awaiting' && Math.min(attempt.expiresAt, attempt.phoneClaimExpires ?? Infinity) <= now) || (attempt.state === 'paired' && attempt.codeExpires <= now);
  const state = waitingExpired ? 'expired' : attempt.state;
  const companion = coverage({ ...attempt, state }, now);
  const connection = connectionSummary({ ...attempt, state }, now);
  const termination = terminationSummary(attempt);
  const camera = cameraSummary({ ...attempt, state }, now);
  const aiDetections = detectionSummary(attempt);
  return {
    id:attempt.publicId, attemptId:attempt.externalAttempt, examId:attempt.externalExam, examLabel:attempt.examLabel,
    candidateName:attempt.student, seat:attempt.seat, state, companion, phonePlatform:attempt.phonePlatform,
    phoneLocation:phoneLocation(attempt), connection, termination, aiDetections, chatgpt:detectionSummary(attempt,true),
    camera,
    attention:state === 'blocked' ? 'camera_warning_limit' : termination?.reason || attempt.permissionFlag || (state === 'in_progress' && camera.enabled && !camera.ready ? 'camera_unavailable' :
      state === 'in_progress' && companion === 'offline' ? 'connection_lost' : null),
    createdAt:attempt.createdAt, startedAt:attempt.startedAt, completedAt:attempt.submittedAt,
    latestEventAt:Math.max(aiDetections.lastDetectedAt ?? 0, termination?.requestedAt ?? 0,
      attempt.phoneConnectedAt ?? 0, attempt.lastCameraWarningAt ?? 0, attempt.submittedAt ?? 0) || null,
  };
}

function appView(app) {
  return { id:app.id, name:app.name, origins:JSON.parse(app.origins), createdAt:app.createdAt, cameraWarningLimit:app.cameraWarningLimit ?? null };
}

export async function developer(req, env, path, body, now) {
  const db = env.DB;
  const owner = await portalOwner(req, db, now);
  if (path === '/developer' && req.method === 'GET') {
    const apps = owner ? await rows(db, 'SELECT * FROM partner_apps WHERE owner=? ORDER BY createdAt DESC', owner) : [];
    return { signedIn:Boolean(owner), passwordAuth:true, authUrl:portalLoginAvailable(env) ? '/auth/google' : null, apps:apps.map(appView) };
  }
  if (!owner) fail(401, 'Sign in to the developer workspace.');
  if (path === '/developer/apps' && req.method === 'POST') {
    await throttle(db, 'developer:' + owner, 12, now);
    const name = string(body.name, 80, 'application name');
    if (!Array.isArray(body.origins) || body.origins.length < 1 || body.origins.length > 10) fail(400, 'Add one to ten allowed HTTPS origins.');
    const origins = [...new Set(body.origins.map(hostOrigin))];
    const apiKey = 'exl_' + secret();
    const keyHash = await sha(apiKey);
    const app = await first(db, 'INSERT INTO partner_apps(id,owner,name,origins,apiDigest,createdAt) SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM partner_apps WHERE owner=?)<20 RETURNING *',
      secret(), owner, name, JSON.stringify(origins), keyHash, now, owner);
    if (!app) fail(409, 'This workspace already has twenty applications.');
    return { app:appView(app), apiKey };
  }
  const [, id, action] = developerPath.exec(path) || [];
  if (!id) fail(404, 'Developer endpoint not found.');
  const app = await first(db, 'SELECT * FROM partner_apps WHERE id=? AND owner=?', id, owner);
  if (!app) fail(404, 'Application not found.');
  if (action === 'camera' && req.method === 'POST') {
    if (!Object.hasOwn(body, 'warningLimit')) fail(400, 'Choose a warning limit or disable the camera.');
    const warningLimit = cameraLimit(body.warningLimit);
    const updated = await first(db, 'UPDATE partner_apps SET cameraWarningLimit=? WHERE id=? AND owner=? RETURNING *', warningLimit, id, owner);
    return { app:appView(updated) };
  }
  if (action === 'rotate' && req.method === 'POST') {
    await throttle(db, 'developer:' + owner, 12, now);
    const apiKey = 'exl_' + secret();
    await run(db, 'UPDATE partner_apps SET apiDigest=? WHERE id=? AND owner=?', await sha(apiKey), id, owner);
    return { app:appView(app), apiKey };
  }
  if (action === 'sessions' && req.method === 'GET') {
    await settlePartnerPhones(db,id,now);
    const sessions = await rows(db, `SELECT a.*,${evidenceColumns} FROM attempts a WHERE a.partnerId=? ORDER BY a.createdAt DESC LIMIT 100`, id);
    return { sessions:sessions.map(session => publicSession(session, now)) };
  }
  fail(404, 'Developer endpoint not found.');
}

async function partnerIdentity(req, db) {
  const key = req.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!key || !apiKeyPattern.test(key)) fail(401, 'Use a server-side ExamLink API key.');
  const app = await first(db, 'SELECT * FROM partner_apps WHERE apiDigest=?', await sha(key));
  if (!app) fail(401, 'Check your ExamLink API key.');
  return app;
}

async function desktopToken(env, id) {
  const key = env.EXAMLINK_PLATFORM_KEY;
  if (typeof key !== 'string' || key.length < 32) fail(503, 'The integration signing key is unavailable.');
  return hmac(key, 'examlink:desktop:' + id);
}

async function newSession(req, env, app, body, origin, now) {
  const db = env.DB;
  await throttle(db, 'partner:' + app.id, 160, now);
  const attemptId = string(body.attemptId, 120, 'attempt ID');
  const examId = string(body.examId, 120, 'exam ID');
  const examLabel = string(body.examLabel, 120, 'exam name');
  const originAllowed = hostOrigin(body.origin);
  if (!JSON.parse(app.origins).includes(originAllowed)) fail(403, 'Register the host origin in the developer workspace.');
  let verificationUrl = null;
  if (body.phoneVerificationUrl != null) {
    let url;
    try { url = new URL(string(body.phoneVerificationUrl, 500, 'phone verification URL')); }
    catch { fail(400, 'The optional phoneVerificationUrl must be a valid HTTPS URL.'); }
    if (url.origin !== originAllowed || url.username || url.password || url.search || url.hash) {
      fail(400, 'The phone verification URL must use your registered exam origin, with no credentials, query or fragment.');
    }
    verificationUrl = url.href;
  }
  const policy = body.policy ?? 'android_required';
  if (!['check_in','android_required'].includes(policy)) fail(400, 'Choose a supported coverage policy.');
  const explicitCamera = Object.hasOwn(body, 'cameraWarningLimit');
  const warningLimit = cameraLimit(explicitCamera ? body.cameraWarningLimit : app.cameraWarningLimit);
  const domains = JSON.stringify(customAiDomains(body.aiBrowserDomains));
  const candidate = body.candidate;
  const candidateId = string(candidate?.id, 120, 'candidate ID');
  const name = string(candidate?.name, 100, 'candidate name');
  const seat = string(candidate?.seat, 20, 'seat number').toUpperCase();
  if (!seatPattern.test(seat)) fail(400, 'Use letters, numbers or hyphens for the seat.');

  const publicId = secret();
  const token = await desktopToken(env, publicId);
  await run(db, 'INSERT OR IGNORE INTO attempts(token,pair,nonce,seat,createdAt,expiresAt,publicId,partnerId,externalAttempt,externalExam,externalCandidate,examLabel,hostOrigin,policy,student,phoneVerificationUrl,cameraWarningLimit,aiBrowserDomains) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    await sha(token), secret(), secret(), seat, now, now + 30 * 60_000, publicId, app.id, attemptId, examId, candidateId, examLabel, originAllowed, policy, name, verificationUrl, warningLimit,domains);
  const attempt = await first(db, 'SELECT * FROM attempts WHERE partnerId=? AND externalAttempt=?', app.id, attemptId);
  if (!attempt) fail(503, 'Could not create this session. Retry with the same attempt ID.');
  if (attempt.externalCandidate !== candidateId || attempt.externalExam !== examId || attempt.examLabel !== examLabel ||
      attempt.student !== name || attempt.seat !== seat || attempt.hostOrigin !== originAllowed || attempt.policy !== policy ||
      attempt.phoneVerificationUrl !== verificationUrl || (explicitCamera && attempt.cameraWarningLimit !== warningLimit) ||
      (Object.hasOwn(body,'aiBrowserDomains') && (attempt.aiBrowserDomains ?? '[]') !== domains)) {
    fail(409, 'This attempt ID is already assigned to a different session.');
  }
  const state = publicSession(attempt, now);
  return { id:attempt.publicId, state:state.state, camera:state.camera, embedUrl:origin + '/embed/' + attempt.publicId + '#' + await desktopToken(env, attempt.publicId) };
}

export async function partnerApi(req, env, path, body, origin, now) {
  const app = await partnerIdentity(req, env.DB);
  if (path === '/v1/sessions' && req.method === 'POST') return newSession(req, env, app, body, origin, now);
  const db = env.DB;
  if (path === '/v1/submission-requests' && req.method === 'GET') {
    await settlePartnerPhones(db,app.id,now);
    const requested = await rows(db, `SELECT a.*,${evidenceColumns} FROM attempts a WHERE a.partnerId=? AND a.state='submission_required' ORDER BY a.terminationAt,a.publicId LIMIT 100`, app.id);
    return { requests:requested.map(attempt => publicSession(attempt,now)) };
  }
  const [, id, action] = sessionPath.exec(path) || [];
  if (!id) fail(404, 'Session endpoint not found.');
  const attempt = await settlePhone(db,await first(db, 'SELECT * FROM attempts WHERE publicId=? AND partnerId=?', id, app.id),now);
  if (!attempt) fail(404, 'Session not found.');
  if (action === 'verify-phone' && req.method === 'POST') {
    if (!attempt.phoneVerificationUrl) fail(409, 'This session uses QR check-in without an extra phone login.');
    if (String(body.candidateId ?? '') !== attempt.externalCandidate) fail(403, 'The signed-in candidate does not match this exam session.');
    const proof = await phoneChallenge(attempt, body.phoneToken, now);
    const completion = await hmac(attempt.pair, 'examlink:phone-approval:' + proof.hash);
    const result = await run(db, "INSERT INTO verified_phone_challenges(challenge,attempt,returnDigest,expiresAt) SELECT ?,token,?,? FROM attempts WHERE token=? AND state='awaiting' AND expiresAt>? ON CONFLICT(challenge) DO UPDATE SET returnDigest=excluded.returnDigest",
      proof.hash, await sha(completion), proof.expiresAt, attempt.token, now);
    if (!result.meta.changes) fail(409, 'This exam session is no longer awaiting check-in.');
    return { verified:true, resumeUrl:origin + '/phone#' + body.phoneToken + '~' + completion };
  }
  if (action === 'complete' && req.method === 'POST') {
    if (attempt.state === 'blocked') fail(409, 'The session is blocked by its camera warning limit.');
    const receipt = body.submissionId == null ? null : string(body.submissionId,160,'host submission ID');
    if (attempt.state === 'submission_required' && !receipt) fail(409, 'Save the attempt in your exam portal and send its submission ID.');
    const update = await first(db, "UPDATE attempts SET state='submitted',submittedAt=?,ready=0,hostSubmissionId=? WHERE token=? AND (state='in_progress' OR (state='submission_required' AND ? IS NOT NULL)) RETURNING *",
      now,receipt,attempt.token,receipt);
    const latest = update || await first(db, 'SELECT * FROM attempts WHERE token=?', attempt.token);
    if (latest.state !== 'submitted') fail(409, 'The session cannot be confirmed. Reload its state and retry.');
    if (receipt && latest.hostSubmissionId && receipt !== latest.hostSubmissionId) fail(409, 'This session is already confirmed with a different submission ID.');
    return publicSession(latest,now);
  }
  if (action === 'browser-detections' && req.method === 'POST') {
    const eventId = string(body.eventId,120,'event ID');
    const {host,tool,reason} = classifyAiSite(body.hostname,JSON.parse(attempt.aiBrowserDomains ?? '[]'));
    if (attempt.state === 'in_progress') {
      await db.batch([
        db.prepare("INSERT OR IGNORE INTO browser_chatgpt_events(attempt,eventId,openedAt,hostname,tool) SELECT token,?,?,?,? FROM attempts WHERE token=? AND state='in_progress'").bind(eventId,now,host,tool,attempt.token),
        db.prepare("UPDATE attempts SET state='submission_required',terminationReason=?,terminationAt=?,ready=0 WHERE token=? AND state='in_progress' AND EXISTS(SELECT 1 FROM browser_chatgpt_events WHERE attempt=attempts.token AND eventId=? AND hostname=?)").bind(reason,now,attempt.token,eventId,host),
      ]);
    }
    const event = await first(db,'SELECT hostname,tool FROM browser_chatgpt_events WHERE attempt=? AND eventId=?',attempt.token,eventId);
    if (!event) fail(409, 'The exam is no longer collecting browser detections.');
    if (event.tool !== tool || (event.hostname != null && event.hostname !== host)) fail(409,'This event ID already belongs to another AI website.');
    const latest = await first(db,`SELECT a.*,${evidenceColumns} FROM attempts a WHERE token=?`,attempt.token);
    return {accepted:true,...publicSession(latest,now)};
  }
  if (action === 'cancel' && req.method === 'POST') {
    const update = await first(db, "UPDATE attempts SET state='expired',ready=0,ticket=NULL,code=NULL WHERE token=? AND state IN ('awaiting','paired') RETURNING *", attempt.token);
    if (!update && attempt.state !== 'expired') fail(409, 'Only a session that has not started can be cancelled.');
    return publicSession(update || attempt, now);
  }
  if (!action && req.method === 'GET') {
    const events = await rows(db, "SELECT openedAt AS at,'chatgpt_app_opened' AS type FROM chatgpt_events WHERE attempt=? ORDER BY openedAt DESC LIMIT 100", attempt.token);
    events.push(...await rows(db, "SELECT openedAt AS at,CASE WHEN tool='ChatGPT' THEN 'chatgpt_website_opened' ELSE 'ai_website_opened' END AS type,tool,hostname FROM browser_chatgpt_events WHERE attempt=? ORDER BY openedAt DESC LIMIT 100", attempt.token));
    events.push(...await rows(db, "SELECT at,'camera_phone_warning' AS type,warningNumber FROM camera_warnings WHERE attempt=? ORDER BY at DESC LIMIT 10", attempt.token));
    if (attempt.permissionFlag) events.push({ at:attempt.permissionAt, type:attempt.permissionFlag });
    if (attempt.checkedInAt) events.push({at:attempt.checkedInAt,type:'phone_checked_in'});
    if (attempt.phoneConnectedAt) events.push({at:attempt.phoneConnectedAt,type:'phone_connected'});
    if (attempt.phoneLostAt) events.push({at:attempt.phoneLostAt,type:'phone_disconnected'});
    if (attempt.terminationAt) events.push({at:attempt.terminationAt,type:'submission_requested',reason:attempt.terminationReason});
    if (attempt.hostSubmissionId) events.push({at:attempt.submittedAt,type:'host_submission_confirmed'});
    events.sort((left, right) => right.at - left.at);
    const details = await first(db,`SELECT a.*,${evidenceColumns} FROM attempts a WHERE token=?`,attempt.token);
    return { ...publicSession(details, now), events };
  }
  fail(404, 'Session endpoint not found.');
}

function qrDeadline(attempt, now) {
  return Math.min(attempt.expiresAt, attempt.createdAt + (Math.floor((now - attempt.createdAt) / qrWindow) + 1) * qrWindow);
}

export async function issueQr(attempt, origin, now) {
  if (attempt.state !== 'awaiting' || attempt.expiresAt <= now || attempt.phoneClaim) fail(409, 'This attempt is no longer waiting for a QR scan.');
  const deadline = qrDeadline(attempt, now);
  const salt = await hmac(attempt.pair, 'examlink:qr:' + attempt.publicId + ':' + deadline);
  const payload = attempt.publicId + '.' + deadline + '.' + salt;
  const pairUrl = origin + '/p/' + payload + '.' + await hmac(attempt.pair, payload);
  const qrDataUrl = 'data:image/svg+xml;base64,' + btoa(svg.render(QRCode.create(pairUrl, { errorCorrectionLevel:'M' }), { margin:4, width:240 }));
  return { pairUrl, qrDataUrl, qrExpiresAt:deadline, serverTime:now };
}

export async function acceptScan(req, db, path, now) {
  const match = qrPattern.exec(path);
  if (!match || req.method !== 'GET' || /prefetch/i.test((req.headers.get('Sec-Purpose') || '') + (req.headers.get('Purpose') || ''))) return null;
  const [, id, deadline, salt, signature] = match;
  if (+deadline <= now || +deadline > now + qrWindow) return null;
  const attempt = await first(db, "SELECT pair,expiresAt,createdAt FROM attempts WHERE publicId=? AND state='awaiting' AND expiresAt>? AND phoneClaim IS NULL", id, now);
  if (!attempt || +deadline !== qrDeadline(attempt, now) || !fixedEqual(await hmac(attempt.pair, id + '.' + deadline + '.' + salt), signature)) return null;
  const browserSecret = getBrowserSecret(req) || secret();
  const binding = await hmac(attempt.pair, 'examlink:phone-browser:' + browserSecret);
  const proof = id + '.' + Math.min(attempt.expiresAt, now + claimWindow) + '.' + secret() + '.' + binding;
  const token = proof + '.' + await hmac(attempt.pair, 'examlink:phone:' + proof);
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return { token, cookie:browserCookieName + '=' + browserSecret + '; Path=/; Max-Age=600; SameSite=Lax; HttpOnly' + secure };
}

function getBrowserSecret(req) {
  const item = (req.headers.get('Cookie') || '').split(';').map(value => value.trim()).find(value => value.startsWith(browserCookieName + '='));
  const value = item?.slice(browserCookieName.length + 1);
  return validToken(value) ? value : null;
}

export const validPhoneToken = token => typeof token === 'string' && (validToken(token) || phonePattern.test(token));

async function phoneChallenge(attempt, token, now) {
  const [match, id, deadline, nonce, binding, signature] = (typeof token === 'string' && phonePattern.exec(token)) || [];
  if (!match || id !== attempt.publicId || +deadline <= now || +deadline > attempt.expiresAt || attempt.state !== 'awaiting' || attempt.expiresAt <= now) {
    fail(409, 'This check-in has expired or is already complete. Scan the current exam QR.');
  }
  const signed = await hmac(attempt.pair, 'examlink:phone:' + [id,deadline,nonce,binding].join('.'));
  if (!fixedEqual(signed, signature)) fail(403, 'This is not a valid exam check-in link.');
  return { hash:await sha(token), expiresAt:+deadline, binding };
}

async function hasPhoneVerification(db, attempt, proof, completion, now) {
  return validToken(completion) && Boolean(await first(db, 'SELECT challenge FROM verified_phone_challenges WHERE challenge=? AND attempt=? AND returnDigest=? AND expiresAt>?', proof.hash, attempt.token, await sha(completion), now));
}

export async function identifyPhone(req, db, token, completion, now) {
  const match = typeof token === 'string' && phonePattern.exec(token);
  if (!match) fail(409, 'Open your phone camera and scan the current exam QR.');
  const attempt = await first(db, 'SELECT * FROM attempts WHERE publicId=?', match[1]);
  if (!attempt) fail(409, 'This exam session no longer exists.');
  const proof = await phoneChallenge(attempt, token, now);
  const browser = getBrowserSecret(req);
  if (!browser || !fixedEqual(await hmac(attempt.pair, 'examlink:phone-browser:' + browser), proof.binding)) {
    fail(403, 'Open check-in in the same phone browser that scanned the exam QR.');
  }
  if (attempt.phoneVerificationUrl) {
    const verify = new URL(attempt.phoneVerificationUrl);
    verify.searchParams.set('examlink_session', attempt.publicId);
    verify.searchParams.set('examlink_phone', token);
    return { attempt, proof, verified:await hasPhoneVerification(db, attempt, proof, completion, now), verificationUrl:verify.href };
  }
  return { attempt, proof, verified:true };
}

export async function allowedFrame(db, id) {
  if (!validToken(id)) return null;
  const row = await first(db, 'SELECT hostOrigin FROM attempts WHERE publicId=? AND partnerId IS NOT NULL', id);
  return row?.hostOrigin || null;
}
