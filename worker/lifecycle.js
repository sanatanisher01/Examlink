import { first, run } from './runtime.js';

export const grace = 20_000;
export const warningAfter = 10_000;
export const strictPhone = attempt => attempt.policy === 'android_required';
const open = new Set(['awaiting','paired','in_progress']);

const stale = "policy='android_required' AND state='in_progress' AND COALESCE(lastSeen,startedAt)<=?";
const timeout = "state='submission_required',ready=0,terminationReason='companion_timeout',phoneLostAt=COALESCE(lastSeen,startedAt)+?,terminationAt=COALESCE(lastSeen,startedAt)+?";

export async function settlePhone(db, attempt, now) {
  if (!attempt || !strictPhone(attempt) || attempt.state !== 'in_progress' || (attempt.lastSeen ?? attempt.startedAt) > now - grace) return attempt;
  return await first(db, `UPDATE attempts SET ${timeout} WHERE token=? AND ${stale} RETURNING *`, grace, grace, attempt.token, now - grace)
    || await first(db, 'SELECT * FROM attempts WHERE token=?', attempt.token);
}

export async function settlePartnerPhones(db, partnerId, now) {
  await run(db, `UPDATE attempts SET ${timeout} WHERE partnerId=? AND ${stale}`, grace, grace, partnerId, now - grace);
}

export function connectionSummary(attempt, now) {
  const required = strictPhone(attempt);
  const checkInOnly = !required && !attempt.companion;
  const latest = attempt.lastSeen ?? null;
  const deadline = latest != null && attempt.ready && open.has(attempt.state) ? latest + grace : null;
  let state = 'waiting';
  if (attempt.phoneLostAt != null && !open.has(attempt.state)) state = 'lost';
  else if (!open.has(attempt.state)) state = 'ended';
  else if (checkInOnly && attempt.checkedInAt) state = 'check_in_only';
  else if (deadline > now) state = required && now >= latest + warningAfter ? 'at_risk' : 'connected';
  return { required, state, checkedInAt:attempt.checkedInAt ?? null, connectedAt:attempt.phoneConnectedAt ?? null,
    lastSeenAt:latest, deadlineAt:deadline, lostAt:attempt.phoneLostAt ?? null, serverTime:now };
}

export function terminationSummary(attempt) {
  if (!attempt.terminationReason) return null;
  return { reason:attempt.terminationReason, requestedAt:attempt.terminationAt, confirmedAt:attempt.submittedAt ?? null,
    submissionId:attempt.hostSubmissionId ?? null, status:attempt.state === 'submitted' ? 'confirmed' : 'requested' };
}

export const evidenceColumns = `(SELECT COUNT(*) FROM chatgpt_events WHERE attempt=a.token) AS appDetectionCount,
  (SELECT COUNT(*) FROM browser_chatgpt_events WHERE attempt=a.token) AS browserDetectionCount,
  (SELECT COUNT(*) FROM browser_chatgpt_events WHERE attempt=a.token AND tool='ChatGPT') AS chatgptBrowserCount,
  (SELECT MAX(openedAt) FROM chatgpt_events WHERE attempt=a.token) AS lastAppDetection,
  (SELECT MAX(openedAt) FROM browser_chatgpt_events WHERE attempt=a.token AND tool='ChatGPT') AS lastChatgptBrowserDetection,
  (SELECT json_object('at',openedAt,'tool',tool,'hostname',hostname) FROM browser_chatgpt_events WHERE attempt=a.token ORDER BY openedAt DESC,eventId DESC LIMIT 1) AS latestBrowserEvent`;

export function detectionSummary(attempt, chatgptOnly = false) {
  const app = attempt.lastAppDetection;
  const browser = chatgptOnly ? {at:attempt.lastChatgptBrowserDetection,tool:'ChatGPT'} : JSON.parse(attempt.latestBrowserEvent ?? 'null');
  const browserLast = browser?.at != null && browser.at >= (app ?? 0);
  const lastDetectedAt = browserLast ? browser.at : app ?? null;
  const count = (attempt.appDetectionCount ?? 0) + ((chatgptOnly ? attempt.chatgptBrowserCount : attempt.browserDetectionCount) ?? 0);
  const lastSource = lastDetectedAt == null ? null : browserLast ? 'managed_browser' : 'android_app';
  const detection = { count,lastDetectedAt,lastSource };
  return chatgptOnly ? detection : { ...detection,lastTool:browserLast ? browser.tool : app != null ? 'ChatGPT' : null,
    lastHostname:browserLast ? browser.hostname : null };
}
