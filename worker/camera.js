import { authorization, fail, first, run, throttle, validToken } from './runtime.js';

export const cameraFreshMs = 20_000;
const cooldownMs = 8_000;
const activeStates = new Set(['awaiting','paired','in_progress']);

export function cameraLimit(value) {
  if (value == null) return null;
  if (!Number.isInteger(value) || value < 1 || value > 10) fail(400, 'Choose a camera warning limit from 1 to 10.');
  return value;
}

export function cameraSummary(attempt, now) {
  return { enabled:Boolean(attempt.cameraWarningLimit), warningLimit:attempt.cameraWarningLimit ?? null,
    warnings:attempt.cameraWarnings ?? 0, ready:activeStates.has(attempt.state) && (attempt.cameraLastSeen ?? 0) > now - cameraFreshMs,
    lastWarningAt:attempt.lastCameraWarningAt ?? null };
}

export async function cameraEndpoint(req, db, path, body, now) {
  const hash = await authorization(req);
  const find = () => first(db, 'SELECT token,state,cameraWarningLimit,cameraLastSeen,cameraWarnings,lastCameraWarningAt FROM attempts WHERE token=?', hash);
  const current = await find();
  if (!current?.cameraWarningLimit) fail(404, 'Camera monitoring is unavailable for this session.');
  await throttle(db, 'web-camera:' + hash, 40, now);
  const result = (row, accepted = false) => ({ camera:cameraSummary(row, now), state:row.state, accepted });
  if (!activeStates.has(current.state)) return result(current);

  if (path === '/camera/ready') {
    if (typeof body.ready !== 'boolean') fail(400, 'Provide the camera readiness state.');
    await run(db, "UPDATE attempts SET cameraLastSeen=? WHERE token=? AND state IN ('awaiting','paired','in_progress')", body.ready ? now : null, hash);
    return result(await find());
  }

  if (!validToken(body.eventId)) fail(400, 'Provide a valid camera warning event ID.');
  if (current.state !== 'in_progress' || !cameraSummary(current,now).ready) return result(current);
  const changes = await db.batch([
    db.prepare("INSERT OR IGNORE INTO camera_warnings(attempt,eventId,at,warningNumber) SELECT token,?,?,cameraWarnings+1 FROM attempts WHERE token=? AND state='in_progress' AND cameraWarningLimit IS NOT NULL AND cameraLastSeen>? AND (lastCameraWarningAt IS NULL OR lastCameraWarningAt<=?)").bind(body.eventId, now, hash, now - cameraFreshMs, now - cooldownMs),
    db.prepare("UPDATE attempts SET cameraWarnings=cameraWarnings+1,lastCameraWarningAt=?,state=CASE WHEN cameraWarnings+1>=cameraWarningLimit THEN 'blocked' ELSE state END,ready=CASE WHEN cameraWarnings+1>=cameraWarningLimit THEN 0 ELSE ready END WHERE token=? AND state='in_progress' AND EXISTS(SELECT 1 FROM camera_warnings WHERE attempt=attempts.token AND eventId=? AND warningNumber=attempts.cameraWarnings+1)").bind(now, hash, body.eventId),
  ]);
  return result(await find(), changes[1].meta.changes > 0);
}
