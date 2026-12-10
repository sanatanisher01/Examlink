# ExamLink

ExamLink gives external exam portals a phone verification widget, live monitoring status and an API for ending an attempt. The production website opens the Developer Workspace. A test room is available only when enabled locally.

## Connect an exam portal

1. Create a workspace account. Register the exam portal's HTTPS origin and copy its API key to the host server's secret store.
2. On the host server, call `POST /api/v1/sessions` when an authenticated candidate starts an attempt. Use the portal's own stable attempt ID and verified candidate record.
3. Mount the returned `embedUrl` alongside the exam. The candidate scans the QR, starts the Android companion with Usage Access and notifications enabled, then enters the six-digit phone code.
4. Check `GET /api/v1/sessions/:id` from the host backend before serving exam content and when accepting answers. Permit access only during `in_progress`. Use `onState` from the widget for UI changes.
5. At a phone violation, freeze the exam and save its latest server-side answer draft. Once saved, call `POST /api/v1/sessions/:id/complete` with the host's stable `submissionId`. The dashboard shows confirmation only after this call succeeds.

```json
{
  "attemptId": "attempt-109",
  "examId": "exam-7",
  "examLabel": "Digital Literacy",
  "origin": "https://exams.example.edu",
  "policy": "android_required",
  "candidate": { "id": "candidate-18", "name": "Sample Candidate", "seat": "B-18" },
  "cameraWarningLimit": 3
}
```

The API uses `Authorization: Bearer <server API key>`. The default policy is `android_required`. Set `check_in` explicitly if QR check-in alone is sufficient. An iPhone can check in with that policy. The Android monitoring policy requires the Android companion. The optional `phoneVerificationUrl` lets a host ask for its own account check on the phone.

### Host submission

Use the SDK's `onSubmitRequired` callback to notify your backend quickly. Also run a regular backend check for pending requests. The queue is available even when the candidate closes the widget.

| Endpoint | Purpose |
|---|---|
| `GET /api/v1/submission-requests` | Returns up to 100 oldest unconfirmed requests for the authenticated portal. Process and acknowledge them before polling again. |
| `GET /api/v1/sessions/:id` | Returns authoritative state, timestamps, reason and detection evidence. |
| `POST /api/v1/sessions/:id/complete` | Accepts `{"submissionId":"your-durable-receipt"}` after your database transaction saves the attempt. An identical receipt can safely be retried. |

Make host finalization idempotent by session ID. Freeze UI and reject additional quiz actions as soon as the session is no longer `in_progress`. Save answers as the candidate works so the server can finalize an attempt even if the browser disappears. A callback success alone does not mark a submission confirmed.

An explicit disconnect or permission revocation requests submission immediately. When a heartbeat disappears, the widget warns after 10 seconds and the attempt is ended after 20 seconds without a valid heartbeat, on the next session or queue check. A watchdog at the host should poll while managed exams are active. Reported permission changes and detected ChatGPT app opens have separate reasons. Camera warning limits produce the existing `blocked` state and `onBlocked` event.

### Browser detections

Android Usage Access reports the ChatGPT app opening. Website evidence comes from a browser managed by the exam portal. For a verified top-level navigation, send `POST /api/v1/sessions/:id/browser-detections` from the host backend with `{"eventId":"stable-event-key","hostname":"gemini.google.com"}`. Built-in hostnames cover ChatGPT, Gemini, Claude, Microsoft Copilot, Perplexity, Grok, DeepSeek, Meta AI, Poe, Le Chat, NotebookLM and Qwen Chat. Include `"aiBrowserDomains":["assistant.example.edu"]` in session creation to add up to 50 exact hostnames for that attempt. The API records the hostname and tool and requests submission on the first accepted report during an active exam. The owner dashboard and session API expose these under AI tool detections and `aiDetections`, respectively. Keep the portal key server-side and bind the managed browser evidence to the enrolled candidate.

Optional webcam processing happens locally in the browser. The SDK delegates camera permission to its iframe. A host with its own restrictive Permissions-Policy must allow the ExamLink origin to use the camera. Physical phone detections have their own count and are separate from ChatGPT usage.

## Run locally

Requires Node.js 22 or later.

```powershell
npm ci
$env:EXAMLINK_PLATFORM_KEY = node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))"
npm run build
node index.js
```

Open `http://localhost:3000/platform`. The local server creates a SQLite file. Set `EXAMLINK_ENABLE_DEMO=1` before starting locally to open the sample room. Run `node scripts/smoke.mjs http://localhost:3000` to test portal login, pairing, disconnects, detection and host confirmation on synthetic candidates.

## Deploy on Vercel

Connect a Turso database and set `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (or `TURSO_DATABASE_AUTH_TOKEN` from the integration), `EXAMLINK_PLATFORM_KEY` (random, at least 32 characters and stable across deployments) and `EXAMLINK_ORIGIN` (the canonical HTTPS deployment origin). Schema migrations apply transactionally when the database is first opened. An optional Google portal sign-in can be enabled with `EXAMLINK_GOOGLE_CLIENT_ID` and `EXAMLINK_GOOGLE_CLIENT_SECRET`; the redirect URI is `<origin>/auth/google/callback`. Username/password signup works independently.

```powershell
npx vercel login
npx vercel link
npx vercel --prod
```

The Android source and build script are in `android/`. The signed APK is served at `/android/ExamLink-Android.apk`. Keep signing material outside Git.

## Select a Git account

Stage the files for the commit first. The script chooses name and GitHub no-reply email for that commit without changing global Git settings.

```powershell
git add <files>
./scripts/commit-as.ps1 -Account sanatanisher01 -Message "Update session API"
./scripts/commit-as.ps1 -Account gaurikh09 -Message "Update dashboard"
git -c credential.username=sanatanisher01 push origin main
```

Commit authorship and push permissions are independent. The selected push account needs access to the GitHub repository.
