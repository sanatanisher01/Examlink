(() => {
  'use strict';

  const main = document.querySelector('#main');
  const nav = document.querySelector('#nav');
  const route = location.pathname.replace(/\/$/, '') || '/';
  const embedRoute = /^\/embed\/[A-Za-z0-9_-]+$/.test(route);
  const states = {
    awaiting: 'Awaiting phone',
    paired: 'Phone verified',
    in_progress: 'In progress',
    submission_required: 'Submission requested',
    submitted: 'Submitted',
    blocked: 'Blocked',
    expired: 'Expired',
  };
  let config;
  let timer;
  let examState;
  let attempt;
  let proctorToken = route === '/' ? sessionStorage.getItem('examlink-proctor') : null;

  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const formatTime = value => value ? new Intl.DateTimeFormat(undefined, {
    hour: 'numeric', minute: '2-digit', second: '2-digit',
  }).format(new Date(value)) : '—';
  const fieldError = '<p class="error" id="error" role="alert"></p>';
  const connectionLabels = {
    waiting: 'Waiting for phone companion', connected: 'Phone companion connected', at_risk: 'Phone connection interrupted',
    lost: 'Phone connection lost', ended: 'Phone connection ended', check_in_only: 'Phone check-in only',
  };
  const terminationLabels = {
    companion_disconnected: 'Phone companion disconnected',
    companion_timeout: 'Phone companion did not reconnect before the deadline',
    usage_access_revoked: 'Android Usage Access was removed',
    notification_permission_revoked: 'Android notification permission was removed',
    chatgpt_app_opened: 'ChatGPT was opened on the paired Android phone',
    chatgpt_website_opened: 'A managed browser reported navigation to ChatGPT',
    ai_website_opened: 'A managed browser reported navigation to an AI tool',
  };
  const dateTime = value => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
    });
  };
  const terminationReason = value => terminationLabels[value] || (value ? attentionLabel(value) : '—');

  function connectionPanel() {
    return `<section class="card connection-panel" id="connection-panel" aria-label="Phone connection" hidden>
      <div><p id="connection-label" class="connection-label" aria-live="polite"></p>
      <p id="connection-detail" class="field-help"></p></div>
      <div id="connection-clock-wrap" class="connection-clock" hidden><strong id="connection-clock" role="timer"></strong><span>to reconnect</span></div>
    </section>`;
  }

  function syncConnection(connection) {
    const panel = document.getElementById('connection-panel');
    if (!panel) return;
    const label = connectionLabels[connection?.state];
    panel.hidden = !label;
    if (!label) return;
    if (panel.dataset.state !== connection.state) panel.dataset.state = connection.state;
    const stateLabel = document.getElementById('connection-label');
    if (stateLabel.textContent !== label) stateLabel.textContent = label;
    const detail = {
      waiting: 'Pair your phone and keep the companion running.',
      connected: 'Keep the companion running for the duration of the exam.',
      at_risk: 'Open the phone companion and restore its connection.',
      lost: 'Follow the submission status shown on your exam page.',
      ended: 'The phone companion is no longer monitoring this attempt.',
      check_in_only: 'The phone verified check-in. Companion monitoring depends on your exam policy.',
    }[connection.state];
    const detailsNode = document.getElementById('connection-detail');
    if (detailsNode.textContent !== detail) detailsNode.textContent = detail;
    syncConnectionClock(connection);
  }

  function syncConnectionClock(connection) {
    const box = document.getElementById('connection-clock-wrap');
    if (!box) return;
    const deadline = new Date(connection?.deadlineAt || 0).getTime();
    box.hidden = connection?.state !== 'at_risk' || !deadline;
    if (box.hidden) return;
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    const clock = document.getElementById('connection-clock');
    if (clock.textContent !== time) clock.textContent = time;
  }

  function terminationPanel(termination) {
    if (!termination?.reason) return '';
    const confirmed = termination.status === 'confirmed';
    return `<section class="card termination-panel" aria-label="Submission status">
      <p class="connection-label">Why this exam ended</p>
      <p>${escape(terminationReason(termination.reason))}.</p>
      <dl class="termination-times">
        <dt>Requested</dt><dd>${escape(dateTime(termination.requestedAt))}</dd>
        <dt>Confirmed</dt><dd>${confirmed ? escape(dateTime(termination.confirmedAt)) : 'Waiting for your exam platform'}</dd>
      </dl>
    </section>`;
  }

  function terminationBadge(termination) {
    if (!termination) return '—';
    if (termination.status === 'confirmed') return '<span class="badge submitted">Host confirmed</span>';
    if (termination.status === 'requested') return '<span class="badge review">Requested</span>';
    return '—';
  }

  function sessionTables(sessions) {
    const rows = sessions.map(row => {
      const connection = row.connection;
      const termination = row.termination;
      return `<tr>
        <td><strong>${escape(row.candidateName || '—')}</strong><div class="field-help">${escape(row.examLabel)}</div></td>
        <td>${escape(row.seat || '—')}</td>
        <td>${badge(row.state)}</td>
        <td>${escape(connectionLabels[connection?.state] || companionLabel(row.companion))}</td>
        <td>${escape(dateTime(connection?.checkedInAt))}</td>
        <td>${escape(dateTime(connection?.connectedAt))}</td>
        <td>${escape(dateTime(connection?.lastSeenAt))}</td>
        <td>${escape(dateTime(connection?.lostAt))}</td>
        <td>${escape(terminationReason(termination?.reason || row.attention))}</td>
        <td>${terminationBadge(termination)}<div class="field-help">${escape(dateTime(termination?.requestedAt))}</div></td>
        <td>${escape(dateTime(termination?.confirmedAt))}</td>
        <td>${cameraWarningCount(row.camera)}</td>
        <td>${escape(locationLabel(row.phoneLocation))}</td>
      </tr>`;
    }).join('');
    const detected = sessions.filter(row => row.aiDetections?.count > 0).sort(
      (left, right) => right.aiDetections.lastDetectedAt - left.aiDetections.lastDetectedAt);
    const detections = detected.map(row => {
      const detection = row.aiDetections;
      const source = { android_app: 'Android app', managed_browser: 'Managed browser' }[detection.lastSource] || '—';
      return `<tr><td><strong>${escape(row.candidateName || '—')}</strong><div class="field-help">${escape(row.examLabel)}</div></td>
        <td>${escape(row.seat || '—')}</td><td><strong>${escape(detection.lastTool || '—')}</strong><div class="field-help">${escape(detection.lastHostname || '')}</div></td><td>${escape(source)}</td>
        <td>${escape(dateTime(detection.lastDetectedAt))}</td><td>${escape(detection.count)}</td>
        <td>${terminationBadge(row.termination)}</td><td>${escape(dateTime(row.termination?.confirmedAt))}</td></tr>`;
    }).join('');
    return `${rows ? `<p class="field-help">Times use your device’s time zone. Scroll to see all columns.</p>
      <div class="table-wrap portal-table" role="region" tabindex="0" aria-label="Integration sessions">
        <table><thead><tr>
          <th scope="col">Candidate</th><th scope="col">Seat</th><th scope="col">Exam status</th><th scope="col">Connection</th>
          <th scope="col">Phone checked in</th><th scope="col">First connected</th><th scope="col">Last signal</th><th scope="col">Disconnected</th>
          <th scope="col">Reason</th><th scope="col">Submission requested</th><th scope="col">Confirmed at</th>
          <th scope="col">Camera warnings</th><th scope="col">Phone location</th>
        </tr></thead><tbody>${rows}</tbody></table>
      </div>` : '<p class="muted">No sessions have been created for this app.</p>'}
      <section class="portal-detections" aria-labelledby="detections-heading">
        <h3 id="detections-heading">AI tool detections</h3>
        ${detections ? `<p class="field-help">Latest reported detection for each candidate.</p>
        <div class="table-wrap portal-table" role="region" tabindex="0" aria-label="AI tool detections"><table>
          <thead><tr><th scope="col">Candidate</th><th scope="col">Seat</th><th scope="col">AI tool</th><th scope="col">Source</th><th scope="col">Detected at</th><th scope="col">Detections</th><th scope="col">Submission</th><th scope="col">Confirmed at</th></tr></thead>
          <tbody>${detections}</tbody>
        </table></div>` : '<p class="muted">No AI tool detections reported for this app.</p>'}
      </section>`;
  }

  async function request(path, { data, token, keepalive } = {}) {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (data) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetch(`/api${path}`, {
        method: data ? 'POST' : 'GET',
        headers,
        body: data ? JSON.stringify(data) : undefined,
        keepalive,
        cache: 'no-store',
      });
    } catch {
      throw new Error('Could not reach ExamLink. Check the connection and try again.');
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body.error || 'ExamLink could not complete this request.');
      error.status = response.status;
      throw error;
    }
    return body;
  }

  function layout(html, className = '') {
    main.innerHTML = `<div${className ? ` class="${className}"` : ''}>${html}</div>`;
    main.removeAttribute('aria-busy');
  }

  function intro(area, title, description = '', action = '') {
    return `<header class="intro">
      <div class="intro-row"><p class="eyebrow">${escape(area)}</p>${action}</div>
      <h1>${escape(title)}</h1>${description ? `<p class="muted">${escape(description)}</p>` : ''}
    </header>`;
  }

  function demoNotice(message) {
    return config.demo ? `<p class="notice demo"><strong>Demo mode.</strong> ${escape(message)}</p>` : '';
  }

  function message(error, element = document.querySelector('#error')) {
    if (element) element.textContent = error?.message || '';
  }

  function bindForm(id, submit, isDisabled = () => false) {
    const form = document.getElementById(id);
    const button = form.querySelector('button[type="submit"]');
    const error = document.querySelector('#error');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled) return;
      message(null, error);
      button.disabled = true;
      try {
        await submit(new FormData(form));
      } catch (failure) {
        message(failure, error);
      } finally {
        button.disabled = isDisabled();
      }
    });
  }

  function badge(state) {
    return `<span class="badge ${states[state] ? escape(state) : ''}">${escape(states[state] || 'Unknown')}</span>`;
  }

  function cameraPanel(camera) {
    if (!camera?.enabled) return '';
    return `<section class="card camera-panel" aria-labelledby="camera-heading">
      <h2 id="camera-heading">Exam camera</h2>
      <p class="muted">Allow camera access for this exam. Phone detection runs in your browser and ExamLink does not upload video.</p>
      <div data-camera-panel><p class="field-help" role="status">Preparing the camera controls…</p></div>
    </section>`;
  }

  function syncCamera(token, state, camera) {
    const panel = document.querySelector('[data-camera-panel]');
    if (!panel || !camera?.enabled) return;
    if (window.ExamLinkCamera) window.ExamLinkCamera.set(panel, { token, state, camera });
    else panel.textContent = 'Camera controls could not load. Reload this page to try again.';
  }

  function cameraNeedsSetup(camera) {
    return !!camera?.enabled && !camera.ready;
  }

  function cameraWarningCount(camera) {
    if (!camera?.enabled) return '—';
    return `<span class="badge ${camera.warnings > 0 ? 'review' : ''}">${escape(camera.warnings || 0)} / ${escape(camera.warningLimit)}</span>`;
  }

  function renderCameraBlock(area, description, camera) {
    window.ExamLinkCamera?.stop();
    layout(`${intro(area, 'Attempt blocked', description)}
      <section class="card camera-block" aria-labelledby="camera-block-heading">
        <p>${badge('blocked')}</p>
        <h2 id="camera-block-heading">Camera warning limit reached</h2>
        <p>The phone-detection warning count reached the limit for this attempt. ExamLink stopped the camera.</p>
        <p><strong>Phone warnings</strong> ${cameraWarningCount(camera)}</p>
        <p class="muted">Contact your proctor to review the result and confirm your next step.</p>
      </section>`, 'reading');
    focusMain();
  }

  window.addEventListener('pagehide', () => window.ExamLinkCamera?.stop());

  function proctorLogin() {
    layout(`${intro('Proctor console', 'Staff sign-in', config.roomName)}
      ${demoNotice('Use the proctor password from the server setup.')}
      <section class="card" aria-label="Staff sign-in form">
        <form id="proctor-login">
          <label for="password">Proctor password</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required>
          ${fieldError}
          <div class="form-action"><button class="button full-width" type="submit">Sign in</button></div>
        </form>
      </section>`, 'narrow');
    bindForm('proctor-login', async data => {
      const result = await request('/proctor/login', { data: { password: data.get('password') } });
      proctorToken = result.token;
      sessionStorage.setItem('examlink-proctor', proctorToken);
      showDashboard();
    });
  }

  function signOut() {
    clearTimeout(timer);
    proctorToken = null;
    sessionStorage.removeItem('examlink-proctor');
    proctorLogin();
  }

  function showDashboard() {
    layout(`${intro('Proctor console', 'Exam room', `${config.examName} · ${config.roomName}`,
      '<button class="button secondary" type="button" id="sign-out">Sign out</button>')}
      ${demoNotice('Sample check-ins use a short-lived QR.')}
      <dl class="card stats" aria-label="Attempt totals">
        <div class="stat"><dt>Awaiting phone</dt><dd id="total-awaiting">—</dd></div>
        <div class="stat"><dt>Phone verified</dt><dd id="total-paired">—</dd></div>
        <div class="stat"><dt>In progress</dt><dd id="total-in_progress">—</dd></div>
        <div class="stat"><dt>Submitted</dt><dd id="total-submitted">—</dd></div>
      </dl>
      <section class="card records" aria-labelledby="record-title">
        <div class="records-heading">
          <div><h2 id="record-title">Candidate attempts</h2><p class="muted" id="update-time">Loading attempts…</p></div>
          <a class="button secondary" href="/exam">Candidate page</a>
        </div>
        <p class="scroll-hint" id="records-scroll-hint">Scroll to see all columns.</p>
        <div class="table-wrap" role="region" tabindex="0" aria-label="Candidate attempts table" aria-describedby="records-scroll-hint">
          <table>
            <thead><tr><th scope="col">Seat</th><th scope="col">Candidate</th><th scope="col">Status</th><th scope="col">Camera warnings</th><th scope="col">Android companion</th><th scope="col">Phone location</th><th scope="col">Check-in IP</th><th scope="col">Checked in</th><th scope="col">Tab hidden</th><th scope="col">Score</th></tr></thead>
            <tbody id="records"><tr><td colspan="10" class="empty">Loading attempts…</td></tr></tbody>
          </table>
        </div>
        <div class="records-footer">The check-in IP is a network address. Tab events refer to the desktop exam page and do not identify other apps or websites.</div>
      </section>
      <section class="card records companion-card" aria-labelledby="chatgpt-title">
        <div class="records-heading"><div><h2 id="chatgpt-title">ChatGPT app opened</h2><p class="muted">Reported by paired Android phones during the exam. Times use this computer’s time zone.</p></div></div>
        <div class="table-wrap" role="region" tabindex="0" aria-label="ChatGPT app-open events">
          <table><thead><tr><th scope="col">Seat</th><th scope="col">Date</th><th scope="col">Time</th></tr></thead>
          <tbody id="chatgpt-events"><tr><td colspan="3" class="empty">Loading events…</td></tr></tbody></table>
        </div>
        <div class="records-footer">An event means the Android app came to the foreground. An offline or unpaired phone may have missing events.</div>
      </section>${fieldError}`);
    const currentToken = proctorToken;
    document.querySelector('#sign-out').addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      message(null);
      try {
        await request('/proctor/logout', { data: {}, token: currentToken });
        signOut();
      } catch (error) {
        if ([401, 403].includes(error.status)) signOut();
        else message(error);
      } finally {
        button.disabled = false;
      }
    });
    const refresh = async () => {
      try {
        const response = await request('/proctor/attempts', { token: currentToken });
        if (currentToken !== proctorToken) return;
        updateDashboard(response.attempts, response.chatgptEvents);
      } catch (error) {
        if (currentToken !== proctorToken) return;
        if (error.status === 401 || error.status === 403) {
          signOut();
          message(new Error('Your staff session ended. Sign in again.'));
          return;
        }
        document.querySelector('#update-time').textContent = error.message;
      }
      if (currentToken === proctorToken) timer = setTimeout(refresh, 4000);
    };
    refresh();
  }

  function updateDashboard(attempts, chatgptEvents = []) {
    for (const state of ['awaiting', 'paired', 'in_progress', 'submitted']) {
      document.getElementById(`total-${state}`).textContent = attempts.filter(row => row.state === state).length;
    }
    const rows = attempts.map(record => {
      const hidden = Number(record.hiddenCount) || 0;
      const status = { connected: 'Connected', offline: 'Offline', finished: 'Finished', unpaired: 'Not paired' }[record.companion] || 'Not paired';
      return `<tr><td class="cell-id">${escape(record.seat)}</td><td>${escape(record.student || '—')}</td>
        <td>${badge(record.state)}</td><td>${cameraWarningCount(record.camera)}</td><td><span class="badge ${record.companion === 'connected' ? 'paired' : record.companion === 'offline' ? 'review' : ''}">${status}</span></td><td>${escape(locationLabel(record.phoneLocation))}</td><td class="mono">${escape(record.ip || '—')}</td>
        <td>${escape(formatTime(record.checkedInAt))}</td>
        <td>${hidden ? `<span class="badge review">${hidden}</span>` : '—'}</td>
        <td>${record.score == null ? '—' : `${escape(record.score)} / 3`}</td></tr>`;
    });
    document.querySelector('#records').innerHTML = rows.join('') ||
      '<tr><td colspan="10" class="empty"><strong>No attempts yet</strong><span class="muted">A row appears when a candidate creates a check-in QR.</span></td></tr>';
    document.querySelector('#chatgpt-events').innerHTML = chatgptEvents.map(event =>
      `<tr><td class="cell-id">${escape(event.seat)}</td><td>${escape(new Date(event.openedAt).toLocaleDateString())}</td><td class="mono">${escape(formatTime(event.openedAt))}</td></tr>`).join('') ||
      '<tr><td colspan="3" class="empty">No ChatGPT app opens reported.</td></tr>';
    document.querySelector('#update-time').textContent = `Auto-refreshes every 4 seconds · Updated ${formatTime(Date.now())}`;
  }

  function rememberAttempt(value) {
    attempt = value;
    if (value) sessionStorage.setItem('examlink-attempt', JSON.stringify(value));
    else sessionStorage.removeItem('examlink-attempt');
  }

  function newAttempt(expired = false) {
    examState = null;
    clearTimeout(timer);
    window.ExamLinkCamera?.stop();
    rememberAttempt(null);
    sessionStorage.removeItem('examlink-answers');
    layout(`${intro('Candidate workspace', config.examName, config.roomName)}
      ${demoNotice('Use this sample exam to test browser check-in and phone pairing.')}
      ${expired ? '<p class="notice">Your previous check-in expired. Create a new QR to continue.</p>' : ''}
      <section class="card" aria-labelledby="seat-heading">
        <h2 id="seat-heading">Start your check-in</h2>
        <p class="muted">Enter the seat or candidate ID assigned by your proctor.</p>
        <form id="start-check-in">
          <label for="seat">Seat or candidate ID</label>
          <input id="seat" name="seat" autocomplete="off" spellcheck="false" maxlength="20" required>
          ${config.demo ? `<label class="camera-option" for="demo-camera"><input id="demo-camera" type="checkbox" name="demoCamera"><span>Enable camera for this sample exam<span class="field-help">The attempt is blocked at 3 phone-detection warnings.</span></span></label>` : ''}
          ${fieldError}
          <div class="form-action"><button class="button full-width" type="submit">Create check-in QR</button></div>
        </form>
      </section>`, 'narrow');
    bindForm('start-check-in', async data => {
      const seat = String(data.get('seat')).trim().toUpperCase();
      if (!seat) throw new Error('Enter your assigned seat or candidate ID.');
      const result = await request('/attempts', { data: { seat, ...(data.has('demoCamera') && { cameraWarningLimit: 3 }) } });
      rememberAttempt({ ...result, seat });
      renderAttempt({ state: 'awaiting', seat, expiresAt: result.expiresAt, camera: result.camera });
    });
  }

  function safePairHref(value) {
    try {
      const url = new URL(value);
      if (['http:', 'https:'].includes(url.protocol)) return url.href;
    } catch {
      return '';
    }
    return '';
  }

  function bindQrVisibility() {
    const toggle = document.querySelector('[data-qr-toggle]');
    const content = document.getElementById(toggle.getAttribute('aria-controls'));
    toggle.addEventListener('click', () => {
      content.hidden = !content.hidden;
      toggle.textContent = content.hidden ? 'Show QR' : 'Hide QR';
      toggle.setAttribute('aria-expanded', String(!content.hidden));
    });
  }

  function rotateCheckInQr(token, active, img, status, link, initial) {
    let hold;
    let stopped = false;
    const ready = () => !stopped && active();
    function show(value, started) {
      if (!ready()) return;
      const image = qrImage(value.qrDataUrl);
      const ms = value.qrExpiresAt - value.serverTime - (performance.now() - started);
      if (!image || !Number.isFinite(ms) || ms <= 150) {
        hold = setTimeout(refresh, 350);
        return;
      }
      img.src = image;
      img.hidden = false;
      status.hidden = true;
      if (link) {
        const url = safePairHref(value.pairUrl);
        link.href = url || '#';
        link.hidden = !url;
      }
      hold = setTimeout(refresh, ms);
    }
    async function refresh() {
      if (!ready()) return;
      img.hidden = true;
      if (link) link.hidden = true;
      status.hidden = false;
      status.textContent = 'Loading the next QR code…';
      const started = performance.now();
      try {
        show(await request('/attempt/qr', { token, data: {} }), started);
      } catch {
        if (!ready()) return;
        status.textContent = 'Reconnecting to load the QR code…';
        hold = setTimeout(refresh, 2500);
      }
    }
    if (initial?.qrDataUrl && initial.qrExpiresAt) show(initial, performance.now());
    else refresh();
    return () => { stopped = true; clearTimeout(hold); };
  }

  function renderAttempt(result) {
    examState = result.state;
    clearTimeout(timer);
    if (result.state === 'expired') {
      newAttempt(true);
      return;
    }
    if (result.state === 'in_progress') {
      renderExam(result);
      return;
    }
    if (result.state === 'submitted') {
      window.ExamLinkCamera?.stop();
      renderReceipt(result);
      return;
    }
    if (result.state === 'blocked') {
      renderCameraBlock('Candidate workspace', `Seat ${result.seat}`, result.camera);
      return;
    }
    if (result.state === 'submission_required') {
      window.ExamLinkCamera?.stop();
      renderDemoClose(result);
      return;
    }
    const paired = result.state === 'paired';
    const claimed = !!result.qrClaimed;
    layout(`${intro('Candidate workspace', 'Connect your phone', `${config.examName} · Seat ${result.seat}`)}
      <div class="pair-grid">
        <section class="card" aria-labelledby="scan-heading">
          <p class="eyebrow">Step 1</p><h2 id="scan-heading">${paired ? 'Phone checked in' : claimed ? 'Scan accepted' : 'Scan the QR code'}</h2>
          <div id="pair-qr" ${paired || claimed ? 'hidden' : ''}>
            <p class="muted">Scan the QR with your phone camera. The QR changes every 6 seconds.</p>
            <button type="button" class="button secondary" data-qr-toggle aria-expanded="true" aria-controls="demo-qr-content">Hide QR</button>
            <div id="demo-qr-content">
            <div class="pair-qr"><img id="demo-qr" hidden width="208" height="208" alt="Phone check-in QR code"></div>
            ${config.demo ? `<a id="demo-pair-link" href="#" hidden rel="noreferrer noopener" target="_blank">Open phone check-in link</a>` : ''}
            <p id="demo-qr-status" class="field-help" role="status">Preparing QR code…</p>
            </div>
          </div>
          <p class="muted" id="pair-confirmation" ${paired || claimed ? '' : 'hidden'}>${paired ? 'Check-in complete. Use the code displayed on your phone.' : 'Finish check-in on the phone to receive the code.'}</p>
        </section>
        <section class="card" aria-labelledby="unlock-heading">
          <p class="eyebrow">Step 2</p><h2 id="unlock-heading">Unlock the exam</h2>
          <p class="muted">Enter the six-digit code shown on your phone after check-in.</p>
          <p id="pair-state" aria-live="polite">${badge(result.state)}</p>
          <form id="unlock">
            <label for="entry-code">Six-digit code</label>
            <input class="code-input" id="entry-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required aria-describedby="pair-expiry">
            <span class="field-help" id="pair-expiry">${paired ? 'Code' : 'Check-in'} expires at ${escape(formatTime(result.expiresAt || attempt.expiresAt))}.</span>
            ${result.camera?.enabled ? `<p id="demo-camera-gate" class="field-help flush" role="status" ${result.camera.ready ? 'hidden' : ''}>Enable the exam camera before unlocking.</p>` : ''}
            ${fieldError}
            <div class="form-action"><button class="button" id="unlock-submit" type="submit">Unlock exam</button>
              <button class="button secondary" id="reset-pair" type="button">Start over</button></div>
          </form>
        </section>
      </div>${cameraPanel(result.camera)}`, 'reading');
    const token = attempt.token;
    let qrClaimed = claimed;
    let camera = result.camera;
    syncCamera(token, result.state, camera);
    bindQrVisibility();
    const stopQr = rotateCheckInQr(token, () => token === attempt?.token && examState === 'awaiting' && !qrClaimed,
      document.querySelector('#demo-qr'), document.querySelector('#demo-qr-status'), document.querySelector('#demo-pair-link'), attempt);
    const reset = document.querySelector('#reset-pair');
    const unlock = document.querySelector('#unlock-submit');
    const cameraBlocked = () => cameraNeedsSetup(camera);
    unlock.disabled = cameraBlocked();
    reset.addEventListener('click', async () => {
      reset.disabled = true;
      unlock.disabled = true;
      message(null);
      try {
        await request('/cancel', { token, data: {} });
        if (token === attempt?.token) { stopQr(); newAttempt(); }
      } catch (error) {
        if (token === attempt?.token) message(error);
      } finally {
        reset.disabled = false;
        unlock.disabled = cameraBlocked();
      }
    });
    bindForm('unlock', async data => {
      reset.disabled = true;
      try {
        const updated = await request('/unlock', { token, data: { code: data.get('code') } });
        if (token !== attempt?.token || examState === 'blocked') return;
        stopQr();
        renderAttempt(updated);
        focusMain();
      } finally {
        reset.disabled = false;
      }
    }, cameraBlocked);
    const poll = async () => {
      try {
        const updated = await request('/attempt', { token });
        if (token !== attempt?.token || !['awaiting', 'paired'].includes(examState)) return;
        if (!['awaiting', 'paired'].includes(updated.state)) {
          stopQr();
          renderAttempt(updated);
          return;
        }
        camera = updated.camera;
        syncCamera(token, updated.state, camera);
        const gate = document.querySelector('#demo-camera-gate');
        if (gate) gate.hidden = !cameraBlocked();
        if (!reset.disabled) unlock.disabled = cameraBlocked();
        const priorClaim = qrClaimed;
        qrClaimed = !!updated.qrClaimed;
        if (examState !== updated.state) {
          stopQr();
          examState = updated.state;
          document.querySelector('#pair-state').innerHTML = badge(updated.state);
          document.querySelector('#pair-expiry').textContent = `Code expires at ${formatTime(updated.expiresAt)}.`;
          document.querySelector('#pair-qr').hidden = true;
          document.querySelector('#pair-confirmation').hidden = false;
          document.querySelector('#scan-heading').textContent = 'Phone checked in';
          document.querySelector('#pair-confirmation').textContent = 'Check-in complete. Use the code displayed on your phone.';
        }
        if (examState === 'awaiting' && updated.qrClaimed) {
          document.querySelector('#pair-qr').hidden = true;
          document.querySelector('#pair-confirmation').hidden = false;
          document.querySelector('#scan-heading').textContent = 'Scan accepted';
        } else if (examState === 'awaiting') {
          if (priorClaim) {
            document.querySelector('#pair-qr').hidden = false;
            document.querySelector('#pair-confirmation').hidden = true;
            document.querySelector('#scan-heading').textContent = 'Scan the QR code';
          }
        }
      } catch (error) {
        if (token !== attempt?.token || !['awaiting', 'paired'].includes(examState)) return;
        if (error.status === 404 || error.status === 410) {
          newAttempt(true);
          return;
        }
      }
      timer = setTimeout(poll, 2400);
    };
    timer = setTimeout(poll, 1800);
  }

  function focusMain() {
    main.focus();
  }

  function renderExam(result) {
    const saved = JSON.parse(sessionStorage.getItem('examlink-answers') || '{}');
    layout(`${intro('Candidate workspace', config.examName, `Seat ${result.seat}`)}
      ${cameraPanel(result.camera)}
      <section class="card" aria-labelledby="questions-heading">
        <h2 id="questions-heading">Questions</h2>
        <p class="muted">Choose one answer for each question and submit when you are finished.</p>
        <form id="exam-questions">
          ${result.questions.map((question, index) => {
            const id = escape(question.id);
            return `<fieldset><legend>${index + 1}. ${escape(question.prompt)}</legend>
              ${question.options.map((option, optionIndex) => `<label class="option">
                <input type="radio" name="${id}" value="${optionIndex}" ${optionIndex === 0 ? 'required' : ''} ${saved[question.id] === optionIndex ? 'checked' : ''}>
                <span>${escape(option)}</span>
              </label>`).join('')}
            </fieldset>`;
          }).join('')}
          ${fieldError}
          <div class="form-action"><button class="button" type="submit">Submit exam</button></div>
        </form>
      </section>`, 'reading');
    syncCamera(attempt.token, result.state, result.camera);
    const form = document.querySelector('#exam-questions');
    const answersFrom = data => Object.fromEntries(Array.from(data, ([id, value]) => [id, Number(value)]));
    form.addEventListener('change', () => {
      sessionStorage.setItem('examlink-answers', JSON.stringify(answersFrom(new FormData(form))));
    });
    bindForm('exam-questions', async data => {
      const updated = await request('/submit', { token: attempt.token, data: { answers: answersFrom(data) } });
      sessionStorage.removeItem('examlink-answers');
      renderAttempt(updated);
      focusMain();
    });
    const token = attempt.token;
    const poll = async () => {
      try {
        const updated = await request('/attempt', { token });
        if (token !== attempt?.token || examState !== 'in_progress') return;
        if (updated.state !== 'in_progress') {
          renderAttempt(updated);
          return;
        }
        syncCamera(token, updated.state, updated.camera);
      } catch {
        if (token !== attempt?.token || examState !== 'in_progress') return;
      }
      timer = setTimeout(poll, 2600);
    };
    timer = setTimeout(poll, 2200);
  }

  function renderDemoClose(result) {
    layout(`${intro('Candidate workspace', 'Ending your exam', `Seat ${result.seat}`)}
      <section class="card" aria-labelledby="close-heading">
        <h2 id="close-heading">Saving your answers</h2>
        <p class="muted">Your exam has requested submission. ExamLink will submit the answers you have entered.</p>
        <form id="close-demo">${fieldError}<div class="form-action"><button class="button" type="submit">Save and submit</button></div></form>
      </section>`, 'narrow');
    bindForm('close-demo', async () => {
      const answers = JSON.parse(sessionStorage.getItem('examlink-answers') || '{}');
      const updated = await request('/submit', { token: attempt.token, data: { answers } });
      sessionStorage.removeItem('examlink-answers');
      renderAttempt(updated);
      focusMain();
    });
    document.querySelector('#close-demo').requestSubmit();
  }

  function renderReceipt(result) {
    layout(`${intro('Candidate workspace', 'Exam submitted', `Seat ${result.seat}`)}
      <section class="card">
        <h2>${escape(config.examName)}</h2>
        ${result.score == null ? '' : `<p>Your score <strong class="score">${escape(result.score)} / 3</strong></p>`}
        <p class="muted">Your answers have been recorded. You can close this page.</p>
      </section>`, 'narrow');
  }

  async function candidate() {
    attempt = JSON.parse(sessionStorage.getItem('examlink-attempt') || 'null');
    if (!attempt?.token) {
      newAttempt();
      return;
    }
    attempt = { ...attempt, pairUrl: '', qrDataUrl: '' };
    try {
      renderAttempt(await request('/attempt', { token: attempt.token }));
    } catch (error) {
      if (error.status === 404 || error.status === 410 || error.status === 401) newAttempt(true);
      else throw error;
    }
  }

  function googleScript() {
    return new Promise((resolve, reject) => {
      if (window.google?.accounts?.id) {
        resolve();
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.addEventListener('load', resolve, { once: true });
      script.addEventListener('error', () => reject(new Error('Google sign-in could not load. Check the internet connection and reload.')), { once: true });
      document.head.append(script);
    });
  }

  function browserPlatform() {
    const agent = navigator.userAgent;
    if (navigator.userAgentData?.platform === 'Android' || /\bAndroid\b/i.test(agent)) return 'android';
    if (/\b(iPhone|iPad|iPod)\b/i.test(agent) || (/Macintosh/i.test(agent) && navigator.maxTouchPoints > 1)) return 'ios';
    return 'web';
  }

  async function phone() {
    document.body.classList.add('phone-page');
    const query = new URLSearchParams(location.search);
    const resume = query.get('resume');
    const [token, completion] = (location.hash.slice(1) || resume || '').split('~');
    if (resume && token) history.replaceState(null, '', '/phone#' + encodeURIComponent(token));
    if (!token) {
      const expired = query.get('scan') === 'expired';
      layout(`${intro('Phone check-in', expired ? 'Scan a new exam QR' : 'Open your exam QR',
        expired ? 'This QR expired or the exam already has a connected phone. Scan the current code on your exam screen, or ask your proctor for help.' : 'Scan the check-in QR on your exam computer to continue.')}`, 'narrow');
      return;
    }
    const existing = JSON.parse(sessionStorage.getItem('examlink-phone-result') || 'null');
    if (existing?.token === token && (existing.phoneStatusToken || new Date(existing.expiresAt).getTime() > Date.now())) {
      renderCode(existing);
      return;
    }
    const session = await request('/phone/session', { data: { token, completion } });
    if (!session.verified) {
      const link = safePairHref(new URL(session.verificationUrl, location.origin));
      const explanation = 'Your exam provider requires account verification on the phone before check-in.';
      layout(`${intro('Phone check-in', 'Verify your exam account')}
        <section class="card"><p>${escape(explanation)}</p><a class="button" href="${escape(link)}" target="_top">Verify account</a></section>`, 'narrow');
      return;
    }
    const profile = session.hostedProfile;
    const platform = browserPlatform();
    const android = platform === 'android';
    const demo = config.demo && !profile;
    const required = profile?.policy === 'android_required';
    const canCheckIn = !required || android;
    const useCompanion = android;
    const downloadCard = config.androidApk && useCompanion ? `<section class="card companion-card" aria-labelledby="apk-title">
      <h2 id="apk-title">${required ? 'Install the Android companion' : 'Optional Android companion'}</h2>
      <p class="muted">Open the downloaded APK to install the companion. If the download did not start, use the button below. Return here after installation.</p>
      <a id="apk-download" href="/android/ExamLink-Android.apk" class="button secondary" download>Download Android APK</a>
    </section>` : '';
    const identity = profile ? `<dl class="phone-profile">
      <dt>Candidate</dt><dd>${escape(profile.name)}</dd>
      <dt>Exam</dt><dd>${escape(profile.examLabel)}</dd>
      ${session.seat ? `<dt>Seat</dt><dd>${escape(session.seat)}</dd>` : ''}
    </dl>` : '';
    const policyNotice = required && !android ?
      'This exam requires an Android phone with the ExamLink companion. Ask your exam staff before continuing.' :
      useCompanion ?
        `${required ? 'This exam requires the Android companion.' : 'You can check in without the Android companion.'} When paired with Usage Access, it reports when the official ChatGPT app comes to the foreground during the exam. A verified permission change can end the exam. A stale connection may be reviewed by exam staff.` :
        'This phone browser provides check-in only. It cannot see which apps you open.';
    layout(`${intro('Phone check-in', 'Verify your check-in', profile ? '' : `${config.roomName} · Seat ${session.seat}`)}
      ${demo ? demoNotice('This is a sample check-in.') : ''}
      <section class="card" aria-labelledby="phone-heading">
        <h2 id="phone-heading">${profile ? 'Confirm your exam details' : demo ? 'Confirm your seat' : 'Verify your Google exam roster'}</h2>
        ${identity}
        <p class="muted">After check-in, enter the code shown here on your exam computer.</p>
        <p class="notice">${escape(policyNotice)}</p>
        <p class="field-help">${profile ? 'Your exam platform receives your check-in status and any signals allowed by its exam policy.' : 'Exam staff can see the check-in identity and the network address this phone uses to reach ExamLink.'}</p>
        ${canCheckIn ? `<fieldset><legend>Approximate phone location</legend>
          <p class="field-help">Optional. Share one reading for your exam staff. You can get your exam code without sharing it.</p>
          <button class="button secondary" type="button" id="share-phone-location">Share approximate location</button>
          <p class="field-help flush" id="phone-location-status" role="status">Location not shared.</p>
        </fieldset>` : ''}
        ${canCheckIn && (demo || profile) ? `<form id="phone-check-in">
          ${fieldError}
          <div class="form-action"><button class="button full-width" type="submit">${profile ? 'Confirm and get exam code' : 'Get exam code'}</button></div>
        </form>` : canCheckIn ? `<div id="google-sign-in"></div>${fieldError}` : ''}
      </section>${downloadCard}`, 'narrow');
    const download = document.querySelector('#apk-download');
    if (download) {
      try {
        const key = 'examlink-android-download-v3';
        if (!localStorage.getItem(key)) {
          localStorage.setItem(key, 'yes');
          download.click();
        }
      } catch { /* The download button remains available if browser storage is disabled. */ }
    }
    if (!canCheckIn) return;
    let locationReading = Promise.resolve({ status:'skipped' });
    const locationButton = document.querySelector('#share-phone-location');
    const locationStatus = document.querySelector('#phone-location-status');
    locationButton.addEventListener('click', () => {
      locationButton.disabled = true;
      locationStatus.textContent = 'Requesting approximate location…';
      locationReading = new Promise(resolve => {
        if (!navigator.geolocation) { resolve({ status:'unavailable' }); return; }
        const expiry = setTimeout(() => resolve({ status:'unavailable' }), 10_000);
        const report = reading => { clearTimeout(expiry); resolve(reading); };
        navigator.geolocation.getCurrentPosition(({ coords }) => report({
          status:'shared', latitude:Number(coords.latitude.toFixed(2)), longitude:Number(coords.longitude.toFixed(2)), accuracy:coords.accuracy,
        }), error => report({ status:error.code === 1 ? 'denied' : 'unavailable' }), { timeout:8000, maximumAge:0, enableHighAccuracy:false });
      }).catch(() => ({ status:'unavailable' })).then(result => {
        locationStatus.textContent = result.status === 'shared' ? 'Approximate location ready to share at check-in.' :
          result.status === 'denied' ? 'Location permission declined. You can still get your exam code.' : 'Location unavailable. You can retry or continue.';
        locationButton.disabled = result.status === 'shared';
        return result;
      });
    });

    async function checkIn(fields) {
      const result = await request('/phone/check-in', { data: { token, completion, platform, location:await locationReading, ...fields } });
      const saved = { ...result, token, useCompanion, required };
      sessionStorage.setItem('examlink-phone-result', JSON.stringify(saved));
      renderCode(saved);
      focusMain();
    }
    if (demo || profile) {
      bindForm('phone-check-in', () => checkIn({}));
      return;
    }
    try {
      if (!config.googleClientId) throw new Error('The proctor must configure Google sign-in first.');
      await googleScript();
      const googleId = window.google?.accounts?.id;
      if (!googleId) throw new Error('Google sign-in is unavailable. Reload and try again.');
      googleId.initialize({
        client_id: config.googleClientId,
        nonce: session.nonce,
        callback: async ({ credential }) => {
          message(null);
          try {
            await checkIn({ credential });
          } catch (error) {
            message(error);
          }
        },
      });
      googleId.renderButton(document.querySelector('#google-sign-in'), {
        theme: 'outline', size: 'large', text: 'signin_with',
      });
    } catch (error) {
      message(error);
    }
  }

  function renderCode(result) {
    const pairingQuery = result.useCompanion !== false && /^examlink:\/\/pair\?(origin=[^&]+&ticket=[A-Za-z0-9_-]{32})$/.exec(result.installUrl || '')?.[1];
    const intentLink = pairingQuery && `intent://pair?${pairingQuery}#Intent;scheme=examlink;package=org.examlink.companion;end`;
    const companion = pairingQuery ? `<section class="card companion-card" aria-labelledby="android-pairing-title">
      <h2 id="android-pairing-title">${result.required ? 'Pair your Android companion' : 'Optional Android companion'}</h2>
      <p class="muted">${result.required ? 'Open the companion and grant Usage Access. The exam stays locked until the companion is ready.' : 'To pair the companion, open it and grant Usage Access before entering your exam code.'}</p>
      <div class="form-action"><a href="${escape(intentLink)}" class="button">Open companion</a>
        ${config.androidApk ? '<a href="/android/ExamLink-Android.apk" class="button secondary" download>Download Android APK</a>' : ''}</div>
      <details class="companion-fallback"><summary>Pair manually if the app does not open</summary>
        <label for="android-pairing-link">Copy this link into the companion app</label>
        <input id="android-pairing-link" type="text" value="${escape(result.installUrl)}" readonly></details>
      </section>` : '';
    const expiry = new Date(result.expiresAt).getTime();
    const expired = expiry <= Date.now();
    layout(`${intro('Phone check-in', 'Your phone is checked in')}
      <section class="card">
        <div id="phone-code" ${expired ? 'hidden' : ''}>
          <h2>Exam unlock code</h2>
          <p class="muted">Type this code on your exam computer.</p>
          <p class="code-display" aria-label="Exam unlock code">${escape(result.code)}</p>
          <p class="field-help">Code expires at ${escape(formatTime(result.expiresAt))}.</p>
        </div>
        <p id="phone-link-status" class="notice" role="status" ${expired ? '' : 'hidden'}>${expired ? 'The unlock code expired.' : ''}</p>
      </section>${companion}`, 'narrow');
    if (!result.phoneStatusToken) return;
    let state;
    let failures = 0;
    const update = (text, hideCode = false) => {
      const status = document.querySelector('#phone-link-status');
      status.hidden = false;
      if (status.textContent !== text) status.textContent = text;
      if (hideCode) document.querySelector('#phone-code').hidden = true;
    };
    const disconnect = reason => {
      sessionStorage.removeItem('examlink-phone-result');
      history.replaceState(null, '', '/phone');
      layout(`${intro('Phone check-in', 'Phone disconnected')}
        <section class="card"><p>${escape(reason)}</p><p class="muted">You can close this page.</p></section>`, 'narrow');
    };
    const poll = async () => {
      try {
        const response = await request('/phone/status', { data: { token: result.phoneStatusToken } });
        failures = 0;
        const before = state;
        state = response.state;
        if (['submitted', 'expired', 'blocked'].includes(state)) {
          disconnect(state === 'expired' ? 'This check-in expired.' : 'The exam has ended.');
          return;
        }
        if (state === 'submission_required') update('Your exam platform has been asked to save and submit this attempt.', true);
        else if (state === 'in_progress') update('Your exam is in progress. Follow your proctor’s instructions.', true);
        else if (state === 'paired') {
          if (document.querySelector('#phone-code').hidden) document.querySelector('#phone-code').hidden = false;
          if (before !== state || !document.querySelector('#phone-link-status').hidden) document.querySelector('#phone-link-status').hidden = true;
        }
      } catch (error) {
        if ([401, 404, 410].includes(error.status)) {
          disconnect('This check-in is no longer active.');
          return;
        }
        if (++failures >= 2) update('Reconnecting to check the exam status…');
      }
      timer = setTimeout(poll, 2400);
    };
    poll();
  }

  document.addEventListener('visibilitychange', () => {
    if (examState === 'in_progress' && attempt?.token) {
      request('/visibility', {
        token: attempt.token,
        data: { hidden: document.hidden },
        keepalive: true,
      }).catch(() => {});
    }
  });

  document.querySelector('.skip').addEventListener('click', event => {
    event.preventDefault();
    focusMain();
  });

  function qrImage(value) {
    return /^data:image\/(?:png|svg\+xml);base64,[a-z0-9+/=]+$/i.test(value || '') ? value : '';
  }

  function companionReady(value) {
    return ['connected', 'ready'].includes(typeof value === 'string' ? value : value?.state);
  }

  async function embed() {
    document.body.classList.add('embedded');
    const token = location.hash.slice(1);
    const id = route.split('/')[2];
    if (!token || !id) throw new Error('Open ExamLink using the link supplied by your exam platform.');
    let current;
    let refresh;
    let stopQr;
    let lastMessage;
    let busy = false;
    let countdown;

    const isPairing = state => ['awaiting', 'paired'].includes(state);
    const isTerminal = state => ['submitted', 'expired', 'blocked'].includes(state);
    const showState = result => {
      if (result.integration?.id !== id) throw new Error('This check-in link does not match the exam session.');
      if (current?.state === 'blocked') return;
      const payload = {
        type: 'examlink:state', sessionId: id, state: result.state, companion: result.companion, attention: result.attention,
        camera: result.camera, connection: result.connection, termination: result.termination, chatgpt: result.chatgpt,
      };
      const signature = JSON.stringify(payload);
      if (lastMessage !== signature) {
        parent.postMessage(payload, result.integration.origin);
        lastMessage = signature;
      }
      const prior = current;
      current = result;
      if (result.state === 'blocked') {
        stopQr?.();
        clearInterval(countdown);
        countdown = undefined;
        if (prior?.state !== 'blocked') renderCameraBlock('ExamLink check-in', result.integration.examLabel, result.camera);
        return;
      }
      if (isPairing(result.state)) {
        if (!prior || !isPairing(prior.state)) drawPair();
        syncPair();
        if (result.state !== 'awaiting') stopQr?.();
      } else if (!prior || prior.state !== result.state || JSON.stringify(prior.termination) !== JSON.stringify(result.termination)) {
        stopQr?.();
        if (result.state !== 'in_progress') window.ExamLinkCamera?.stop();
        const headings = {
          in_progress: 'Exam unlocked',
          submission_required: 'Submission requested',
          submitted: result.termination?.status === 'confirmed' ? 'Submission confirmed' : 'Exam complete',
          expired: 'Check-in expired',
        };
        const instructions = {
          in_progress: 'Return to your exam to continue.',
          submission_required: 'Your exam platform has been asked to save your answers and end this attempt.',
          submitted: 'The phone check-in is disconnected.',
          expired: 'Ask your exam platform for a new check-in link.',
        };
        layout(`${intro('ExamLink check-in', headings[result.state] || 'Check-in status', result.integration.examLabel)}
          ${connectionPanel()}${terminationPanel(result.termination)}
          ${result.termination?.reason ? '' : `<section class="card"><p>${badge(result.state)}</p><p class="muted">${escape(instructions[result.state] || 'Check your exam screen for the next step.')}</p><p id="embed-attention" class="notice flush" role="status" hidden></p></section>`}
          ${result.state === 'in_progress' ? cameraPanel(result.camera) : ''}`, 'reading');
      }
      syncConnection(result.connection);
      if (result.connection?.state === 'at_risk' && !isTerminal(result.state)) {
        if (!countdown) countdown = setInterval(() => syncConnectionClock(current.connection), 250);
      } else {
        clearInterval(countdown);
        countdown = undefined;
      }
      syncCamera(token, result.state, result.camera);
      const status = document.querySelector('#embed-attention');
      const reason = attentionLabel(result.attention);
      if (status) {
        status.hidden = reason === '—';
        const text = reason !== '—' ? `${reason}.` : '';
        if (status.textContent !== text) status.textContent = text;
      }
    };

    function drawPair() {
      const profile = current.integration;
      layout(`${intro('ExamLink check-in', 'Connect your phone', profile.examLabel)}
        <p class="embed-candidate">${escape(profile.candidateName)}${current.seat ? ` · Seat ${escape(current.seat)}` : ''}</p>
        ${connectionPanel()}
        <div class="pair-grid embed-grid">
          <section class="card" aria-labelledby="embed-scan">
            <h2 id="embed-scan">Scan the QR code</h2>
            <div id="embed-qr-panel">
              <p class="muted">Scan the QR with your phone camera. The QR changes every 6 seconds.</p>
              <button type="button" class="button secondary" data-qr-toggle aria-expanded="true" aria-controls="embed-qr-content">Hide QR</button>
              <div id="embed-qr-content">
              <div class="pair-qr"><img id="embed-qr" width="208" height="208" alt="Phone check-in QR code" hidden><p id="embed-qr-loading" class="muted qr-placeholder" role="status">Preparing QR code…</p></div>
              </div>
            </div>
            <p class="muted" id="embed-paired" hidden>Continue on your phone to get your exam code.</p>
          </section>
          <section class="card" aria-label="Exam code">
            <h2>Enter your exam code</h2>
            <p id="embed-state" aria-live="polite"></p>
            <p id="embed-policy" class="field-help" role="status"></p>
            <form id="embed-unlock">
              <label for="embed-code">Six-digit code</label>
              <input id="embed-code" name="code" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required aria-describedby="embed-policy">
              <span id="embed-code-expiry" class="field-help"></span>
              ${current.camera?.enabled ? '<p id="embed-camera-gate" class="field-help flush" role="status" hidden>Enable the exam camera before unlocking.</p>' : ''}
              ${fieldError}
              <div class="form-action"><button type="submit" id="embed-submit" class="button">Unlock exam</button></div>
            </form>
          </section>
        </div>${cameraPanel(current.camera)}`, 'reading');
      bindQrVisibility();
      if (current.state === 'awaiting') {
        stopQr = rotateCheckInQr(token, () => current.state === 'awaiting' && !current.qrClaimed,
          document.querySelector('#embed-qr'), document.querySelector('#embed-qr-loading'));
      }
      const form = document.getElementById('embed-unlock');
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy || form.querySelector('button').disabled) return;
        busy = true;
        form.querySelector('button').disabled = true;
        message(null);
        try {
          showState(await request('/unlock', { token, data: { code: new FormData(form).get('code') } }));
        } catch (error) {
          message(error);
        } finally {
          busy = false;
          if (isPairing(current.state)) syncPair();
        }
      });
    }

    function syncPair() {
      const { state, integration, expiresAt, companion, phonePlatform, qrClaimed } = current;
      const paired = state === 'paired';
      const available = companionReady(companion);
      const requiresAndroid = integration.policy === 'android_required';
      const status = document.querySelector('#embed-state');
      const statusHTML = badge(state);
      if (status.innerHTML !== statusHTML) status.innerHTML = statusHTML;
      document.querySelector('#embed-scan').textContent = paired ? 'Phone checked in' : qrClaimed ? 'Scan accepted' : 'Scan the QR code';
      document.querySelector('#embed-qr-panel').hidden = paired || qrClaimed;
      document.querySelector('#embed-paired').hidden = !paired && !qrClaimed;
      const policy = requiresAndroid ?
        (available ? 'Android companion connected.' : phonePlatform && phonePlatform !== 'android' ?
          'This exam requires an Android phone with the ExamLink companion. Ask your exam staff for help.' :
          'This exam requires the Android companion. Open it and grant Usage Access to unlock.') :
        (paired ? 'Use the code shown on your phone.' : 'Check in on your phone to receive your code.');
      const policyNode = document.querySelector('#embed-policy');
      if (policyNode.textContent !== policy) policyNode.textContent = policy;
      document.querySelector('#embed-code-expiry').textContent = paired ? `Code expires at ${formatTime(expiresAt)}.` : '';
      const cameraBlocked = cameraNeedsSetup(current.camera);
      const gate = document.querySelector('#embed-camera-gate');
      if (gate) gate.hidden = !cameraBlocked;
      document.querySelector('#embed-submit').disabled = busy || !paired || (requiresAndroid && !available) || cameraBlocked;
    }

    async function poll() {
      try {
        const before = current;
        const updated = await request('/attempt', { token });
        if (before === current) showState(updated);
      } catch (error) {
        if ([401, 404, 410].includes(error.status)) {
          showState({ ...current, state: 'expired' });
          return;
        }
      }
      if (!isTerminal(current.state)) refresh = setTimeout(poll, 2700);
    }

    showState(await request('/attempt', { token }));
    if (!isTerminal(current.state)) refresh = setTimeout(poll, 1700);
    window.addEventListener('pagehide', () => {
      clearTimeout(refresh);
      clearInterval(countdown);
      stopQr?.();
    }, { once: true });
  }

  function integrationSample() {
    return `<div class="platform-art" aria-hidden="true">
      <div class="art-track"><span></span><span></span><span></span></div>
      <div class="art-monitor">
        <div class="art-window"><i></i><i></i><i></i><span>exam.school.edu</span></div>
        <div class="art-screen"><div><strong>Phone check-in</strong><small>Scan to continue</small><div class="art-code"><i></i><i></i><i></i></div></div><div class="art-lines"><span></span><span></span><span></span><span></span></div></div>
      </div>
      <div class="art-phone"><i class="art-camera"></i><div class="art-check">✓</div><strong>Checked in</strong><small>Enter your exam code</small><div class="art-digits">721 084</div></div>
      <span class="art-label"><i></i> Session linked</span>
    </div>`;
  }

  function quickstart() {
    const endpoint = location.origin;
    const sample = `const response = await fetch('${endpoint}/api/v1/sessions', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer ' + process.env.EXAMLINK_API_KEY,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    attemptId: 'attempt-348',
    examId: 'physics-midterm',
    examLabel: 'Physics midterm',
    origin: 'https://exam.school.edu',
    candidate: { id: 'candidate-12', name: 'Asha Patel', seat: 'A-12' },
    policy: 'android_required',
    cameraWarningLimit: 3,
  }),
});
if (!response.ok) throw new Error('ExamLink session creation failed');
const { id, embedUrl } = await response.json();`;
    const embed = `<script src="${endpoint}/embed.js"></script>
<script>
  ExamLink.mount({
    container: document.getElementById('examlink'),
    embedUrl,
    onState: ({ state }) => updateCheckInStatus(state),
    onSubmitRequired: ({ sessionId }) => saveAndCloseExam(sessionId),
    onBlocked: ({ sessionId }) => verifyAndBlockAttempt(sessionId),
  });
</script>`;
    return `<section id="quickstart" class="platform-section" aria-labelledby="quickstart-heading">
      <p class="eyebrow">Integration guide</p>
      <h2 id="quickstart-heading">Connect your exam platform</h2>
      <p class="muted">Create a session on your backend, display the pairing panel on your exam screen, then verify the result server-side.</p>
      <ol class="quickstart-list">
        <li><div><h3>Create a session on your server</h3><p>Keep your app’s API key in a server environment variable. Use the exact allowlisted HTTPS origin of the page that embeds ExamLink.</p>
          <pre tabindex="0"><code>${escape(sample)}</code></pre>
          <p>The API returns a session ID and an <code class="inline-code">embedUrl</code>. Pass the URL to the candidate’s exam page and keep the API key on the server.</p>
          <p>The default <code class="inline-code">android_required</code> policy requires the Android companion and monitors its connection. Set <code class="inline-code">check_in</code> to allow phone check-in without a companion.</p>
          <p>Set <code class="inline-code">cameraWarningLimit</code> to an integer from 1 to 10 to override the app default for one attempt. Use <code class="inline-code">null</code> to turn off the camera for that attempt. Omitting the field uses the app default.</p></div></li>
        <li><div><h3>Choose phone verification</h3><p>QR check-in works with the candidate session your exam website already authenticated. If you also require a phone login, supply a same-origin <code class="inline-code">phoneVerificationUrl</code>. From that route, verify your signed-in candidate with <code class="inline-code">POST /api/v1/sessions/:id/verify-phone</code> using <code class="inline-code">{phoneToken, candidateId}</code> and return the phone to <code class="inline-code">resumeUrl</code>.</p></div></li>
        <li><div><h3>Mount the pairing panel</h3><p>Add a container with <code class="inline-code">id="examlink"</code> to your page. Load the SDK and mount it with the session’s embed URL.</p>
          <pre tabindex="0"><code>${escape(embed)}</code></pre>
          <p>Use <code class="inline-code">GET /api/v1/sessions/:id</code> with the API key to confirm <code class="inline-code">in_progress</code> before your backend allows the exam to start.</p>
          <p>For camera-enabled sessions, the SDK delegates camera access to the iframe. Manual embeds need <code class="inline-code">allow="camera"</code>. If your site sends a <code class="inline-code">Permissions-Policy</code> header, allow camera access for the ExamLink origin, for example <code class="inline-code">${escape(`camera=(self "${endpoint}")`)}</code>. The candidate grants access in their browser. ExamLink does not upload webcam frames.</p>
          <p>If a candidate needs to rescan after claiming the QR on the wrong device, cancel the unstarted session with <code class="inline-code">POST /api/v1/sessions/:id/cancel</code>. Create a replacement with a new attempt ID.</p></div></li>
        <li><div><h3>Save answers and acknowledge submission</h3><p>Use <code class="inline-code">onSubmitRequired</code> to notify your exam backend promptly. Your backend should also poll <code class="inline-code">GET /api/v1/submission-requests</code> so it receives requests even when the candidate closes the page or loses the desktop connection.</p><p>Authenticate these calls with your API key. Verify the pending request and reason with <code class="inline-code">GET /api/v1/sessions/:id</code>. Save the current answers and close the attempt on your platform. Then send <code class="inline-code">POST /api/v1/sessions/:id/complete</code> with <code class="inline-code">{submissionId}</code>, using the receipt ID for the submission your backend saved. Call the completion endpoint after a normal submission, too.</p></div></li>
        <li><div><h3>Report verified AI website visits</h3><p>The paired Android companion reports the official ChatGPT app opening. Website detection requires a managed browser integration. For a verified top-level visit, send <code class="inline-code">POST /api/v1/sessions/:id/browser-detections</code> from your backend with its API key and <code class="inline-code">{eventId, hostname: 'gemini.google.com'}</code>. Add exam-specific AI hostnames in <code class="inline-code">aiBrowserDomains</code> when creating a session.</p></div></li>
        <li><div><h3>Handle camera blocking</h3><p>Use <code class="inline-code">onBlocked</code> to notify your exam backend. Verify the <code class="inline-code">blocked</code> state with <code class="inline-code">GET /api/v1/sessions/:id</code>, then stop the attempt and show your review instructions. The blocked event is separate from the submission callback. If the camera is unavailable during the exam, the session reports <code class="inline-code">camera_unavailable</code> for your platform to pause or review.</p></div></li>
      </ol>
    </section>`;
  }

  function renderPortalSignIn(workspace, result) {
    const google = result.authUrl === '/auth/google';
    const failed = new URLSearchParams(location.search).get('auth') === 'failed';
    const googleButton = `<a href="/auth/google" target="_top" class="button secondary">Sign in with Google</a>`;
    const failedText = failed ? '<p class="error" role="alert">Google sign-in could not finish. Try again.</p>' : '';
    if (!result.passwordAuth) {
      workspace.innerHTML = `<div class="card workspace-signin"><div><h3>Sign in to manage your apps</h3><p class="muted">Register your exam site, issue API keys, and review integration sessions.</p>${failedText}</div>${
        google ? googleButton : '<a href="/signin-with-chatgpt?return_to=%2Fplatform" target="_top" class="button">Sign in with ChatGPT</a>'
      }</div>`;
      return;
    }
    workspace.innerHTML = `<section class="card portal-auth" aria-labelledby="portal-signin-heading">
      <div class="portal-auth-intro"><h3 id="portal-signin-heading">Sign in to manage your apps</h3>
        <p class="muted">Register your exam site, issue API keys, and review integration sessions.</p>
        ${google ? `<div class="form-action">${googleButton}</div>` : ''}${failedText}</div>
      <form id="portal-password">
        <label for="portal-user">Username</label>
        <input id="portal-user" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" maxlength="32" required aria-describedby="portal-user-help">
        <p class="field-help" id="portal-user-help">Use 3–32 lowercase letters, numbers or hyphens. Start with a letter or number.</p>
        <label for="portal-password-input">Password</label>
        <input id="portal-password-input" name="password" type="password" autocomplete="current-password" minlength="12" maxlength="128" required aria-describedby="portal-password-help">
        <p class="field-help" id="portal-password-help" hidden>Use 12–128 characters.</p>
        ${fieldError}
        <div class="form-action"><button type="submit" id="portal-submit" class="button">Sign in</button>
        <button type="button" id="portal-switch" class="button secondary">Create an account</button></div>
      </form>
    </section>`;
    let registering = false;
    const form = workspace.querySelector('#portal-password');
    const switchMode = form.querySelector('#portal-switch');
    const submit = form.querySelector('#portal-submit');
    const passwordInput = form.querySelector('#portal-password-input');
    switchMode.addEventListener('click', () => {
      if (submit.disabled) return;
      registering = !registering;
      workspace.querySelector('#portal-signin-heading').textContent = registering ? 'Create a developer account' : 'Sign in to manage your apps';
      switchMode.textContent = registering ? 'I already have an account' : 'Create an account';
      submit.textContent = registering ? 'Create account' : 'Sign in';
      passwordInput.value = '';
      passwordInput.autocomplete = registering ? 'new-password' : 'current-password';
      form.querySelector('#portal-password-help').hidden = !registering;
      message(null);
      form.querySelector('#portal-user').focus();
    });
    bindForm('portal-password', async formData => {
      const username = String(formData.get('username')).trim();
      const password = String(formData.get('password'));
      if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(username)) throw new Error('Enter a valid lowercase username.');
      if (password.length < 12 || password.length > 128) throw new Error('Use a password of 12–128 characters.');
      await request(registering ? '/developer/register' : '/developer/login', { data: { username, password } });
      history.replaceState(null, '', '/platform#developer');
      location.reload();
    });
  }

  async function platform() {
    layout(`<section class="platform-hero">
      <div class="platform-hero-content">
        <p class="eyebrow">ExamLink for developers</p>
        <h1>Phone check-in for your exam platform</h1>
        <p class="platform-lede">Embed 6-second QR check-in in the candidate’s exam screen and connect the phone companion. Your platform keeps control of the exam and saves the answers.</p>
        <div class="form-action"><a class="button platform-cta" href="#developer">Open developer workspace</a><a class="platform-quicklink" href="#quickstart">Read the quickstart</a></div>
      </div>${integrationSample()}
    </section>
    <section class="platform-policies" aria-label="Session policies">
      <article><h2>Android required</h2><p>The default policy requires the paired Android companion. A lost connection, verified permission removal, or ChatGPT app detection requests early submission from the exam platform.</p></article>
      <article><h2>Phone check-in</h2><p>Choose this policy to allow any phone browser to verify its one-time code. Website detection requires your own managed-browser integration.</p></article>
    </section>
    <section id="developer" class="platform-section" aria-labelledby="developer-heading">
      <p class="eyebrow">Developer workspace</p>
      <h2 id="developer-heading">Your integration apps</h2>
      <div id="workspace" aria-busy="true"><p class="muted" role="status">Loading workspace…</p></div>
    </section>
    ${quickstart()}`, 'platform');
    const workspace = document.querySelector('#workspace');
    try {
      const result = await request('/developer');
      if (!result.signedIn) {
        renderPortalSignIn(workspace, result);
      } else {
        renderWorkspace(result.apps || [], !config?.demo || result.authUrl === '/auth/google');
      }
    } catch (error) {
      workspace.innerHTML = `<p class="error" role="alert">${escape(error.message)}</p><div class="form-action"><button type="button" class="button secondary" id="retry-workspace">Retry</button></div>`;
      document.querySelector('#retry-workspace').addEventListener('click', platform);
    } finally {
      workspace.removeAttribute('aria-busy');
    }
  }

  function renderWorkspace(initialApps, portalSignOut) {
    let apps = initialApps;
    const workspace = document.querySelector('#workspace');
    workspace.innerHTML = `${portalSignOut ? '<div class="workspace-account"><p id="portal-signout-error" class="error" role="alert"></p><button id="portal-signout" class="button secondary" type="button">Sign out</button></div>' : ''}
    <div class="workspace-grid">
      <section class="card" aria-label="Register an app">
        <h3>Register an app</h3>
        <form id="create-app">
          <label for="app-name">App name</label>
          <input id="app-name" name="name" maxlength="80" required>
          <label for="app-origins">Allowed HTTPS origins</label>
          <textarea id="app-origins" name="origins" rows="3" aria-describedby="origin-help" spellcheck="false" required></textarea>
          <span id="origin-help" class="field-help">Enter one origin per line, e.g. https://exam.school.edu. Leave out paths.</span>
          ${fieldError}
          <div class="form-action"><button type="submit" class="button">Create app</button></div>
        </form>
      </section>
      <section class="card" aria-labelledby="app-list-heading"><h3 id="app-list-heading">Registered apps</h3><div id="app-list"></div></section>
    </div>
    <section id="key-panel" class="card workspace-output" aria-labelledby="key-heading" hidden></section>
    <section id="session-panel" class="card workspace-output" aria-labelledby="sessions-heading" hidden></section>`;

    const list = document.querySelector('#app-list');
    const keyPanel = document.querySelector('#key-panel');
    const sessionPanel = document.querySelector('#session-panel');
    let activeApp;
    let refreshSessions;
    let sessionTimer;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearTimeout(sessionTimer);
      else refreshSessions?.();
    });

    function openAppSessions(app) {
      if (activeApp === app.id) {
        refreshSessions?.();
        return;
      }
      clearTimeout(sessionTimer);
      activeApp = app.id;
      sessionPanel.hidden = false;
      sessionPanel.innerHTML = `<div class="portal-session-heading">
        <div><h3 id="sessions-heading" tabindex="-1">${escape(app.name)} sessions</h3><p class="field-help">Refreshes every 6 seconds while this tab is visible.</p></div>
        <button class="button secondary" type="button" id="refresh-sessions">Refresh now</button>
      </div><p class="error" id="sessions-error" role="alert"></p><div id="session-results"><p class="muted">Loading sessions…</p></div>`;
      const heading = sessionPanel.querySelector('#sessions-heading');
      const button = sessionPanel.querySelector('#refresh-sessions');
      const results = sessionPanel.querySelector('#session-results');
      const error = sessionPanel.querySelector('#sessions-error');
      let lastMarkup;
      let pending = false;

      const refresh = async () => {
        if (pending || document.hidden || refreshSessions !== refresh) return;
        clearTimeout(sessionTimer);
        pending = true;
        button.setAttribute('aria-disabled', 'true');
        try {
          const data = await request(`/developer/apps/${encodeURIComponent(app.id)}/sessions`);
          if (refreshSessions !== refresh) return;
          const markup = sessionTables(data.sessions || []);
          if (lastMarkup !== markup) {
            const tables = [...results.querySelectorAll('.portal-table')];
            const priorScroll = tables.map(table => table.scrollLeft);
            const focusedTable = tables.indexOf(document.activeElement);
            results.innerHTML = markup;
            const updated = results.querySelectorAll('.portal-table');
            updated.forEach((table, index) => { table.scrollLeft = priorScroll[index] || 0; });
            if (focusedTable >= 0) (updated[focusedTable] || button).focus({ preventScroll: true });
            lastMarkup = markup;
          }
          if (error.textContent) message(null, error);
        } catch (failure) {
          if (refreshSessions !== refresh) return;
          if (error.textContent !== failure.message) message(failure, error);
          if (!lastMarkup) results.textContent = '';
        } finally {
          pending = false;
          button.removeAttribute('aria-disabled');
          if (refreshSessions === refresh && !document.hidden) sessionTimer = setTimeout(refresh, 6000);
        }
      };
      refreshSessions = refresh;
      button.addEventListener('click', refresh);
      heading.focus();
      refresh();
    }
    document.querySelector('#portal-signout')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      const error = document.querySelector('#portal-signout-error');
      message(null, error);
      button.disabled = true;
      try {
        await request('/developer/logout', { data: {} });
        history.replaceState(null, '', '/platform#developer');
        location.reload();
      } catch (failure) {
        message(failure, error);
        button.disabled = false;
      }
    });
    const renderApps = () => {
      list.innerHTML = apps.length ? `<ul class="app-list">${apps.map(app => `<li>
        <h4>${escape(app.name)}</h4>
        <p class="field-help">${(app.origins || []).map(escape).join('<br>')}</p>
        <form class="camera-settings" data-camera-settings="${escape(app.id)}">
          <label for="camera-limit-${escape(app.id)}">Camera warning limit</label>
          <div class="camera-settings-row">
            <select id="camera-limit-${escape(app.id)}" name="warningLimit" aria-describedby="camera-help-${escape(app.id)}">
              <option value="">Camera off</option>
              ${Array.from({ length: 10 }, (_, index) => index + 1).map(limit =>
                `<option value="${limit}" ${limit === app.cameraWarningLimit ? 'selected' : ''}>${limit} warning${limit === 1 ? '' : 's'}${limit === 3 ? ' (suggested)' : ''}</option>`).join('')}
            </select>
            <button class="button secondary" type="submit">Save setting</button>
          </div>
          <p class="field-help" id="camera-help-${escape(app.id)}">Applies to new sessions by default.</p>
          <p class="field-help" data-camera-settings-status role="status"></p>
          <p class="error" role="alert"></p>
        </form>
        <div class="form-action">
          <button class="button secondary" type="button" data-sessions="${escape(app.id)}">View sessions</button>
          <button class="button secondary" type="button" data-rotate="${escape(app.id)}">Rotate API key</button>
        </div>
        <p class="error" role="alert"></p>
      </li>`).join('')}</ul>` : '<p class="muted">No apps registered yet. Create one to get an API key.</p>';
    };
    const reveal = (app, apiKey) => {
      keyPanel.innerHTML = `<h3 id="key-heading">API key for ${escape(app.name)}</h3>
        <p class="muted">Copy this key now. This is the only time it is shown. Store it on your exam server.</p>
        <label for="generated-key" class="field-help">Secret API key</label>
        <input id="generated-key" class="mono" type="text" readonly value="${escape(apiKey)}">
        <div class="form-action"><button class="button" type="button" id="copy-key">Copy key</button><button class="button secondary" type="button" id="hide-key">Hide key</button></div>
        <p id="key-status" class="field-help" role="status"></p>`;
      keyPanel.hidden = false;
      keyPanel.querySelector('#copy-key').addEventListener('click', async () => {
        const key = keyPanel.querySelector('#generated-key');
        const status = keyPanel.querySelector('#key-status');
        try {
          await navigator.clipboard.writeText(key.value);
          status.textContent = 'API key copied.';
        } catch {
          key.focus();
          key.select();
          status.textContent = 'The key is selected. Copy it with your device’s copy command.';
        }
      });
      keyPanel.querySelector('#hide-key').addEventListener('click', () => {
        keyPanel.replaceChildren();
        keyPanel.hidden = true;
        list.querySelector('button')?.focus();
      });
      keyPanel.querySelector('#generated-key').focus();
    };
    renderApps();
    bindForm('create-app', async data => {
      const name = String(data.get('name')).trim();
      if (!name) throw new Error('Enter an app name.');
      const origins = [...new Set(String(data.get('origins')).trim().split(/\s+/))];
      if (origins.length > 10) throw new Error('Add at most 10 allowed HTTPS origins.');
      if (!origins.length || origins.some(origin => {
        try { return new URL(origin).origin !== origin || !origin.startsWith('https://'); }
        catch { return true; }
      })) throw new Error('Use HTTPS origins without paths or trailing slashes, e.g. https://exam.school.edu.');
      const result = await request('/developer/apps', { data: { name, origins } });
      apps = [result.app, ...apps];
      renderApps();
      document.querySelector('#create-app').reset();
      reveal(result.app, result.apiKey);
    });
    list.addEventListener('submit', async event => {
      const form = event.target.closest('[data-camera-settings]');
      if (!form) return;
      event.preventDefault();
      const button = form.querySelector('button');
      const select = form.querySelector('select');
      if (button.disabled) return;
      const status = form.querySelector('[data-camera-settings-status]');
      const error = form.querySelector('.error');
      const id = form.dataset.cameraSettings;
      const warningLimit = select.value ? Number(select.value) : null;
      button.disabled = true;
      select.disabled = true;
      message(null, error);
      status.textContent = '';
      try {
        const result = await request(`/developer/apps/${encodeURIComponent(id)}/camera`, { data: { warningLimit } });
        apps = apps.map(item => item.id === id ? result.app : item);
        status.textContent = warningLimit === null ? 'Camera disabled for new sessions.' : 'Camera warning limit saved.';
      } catch (failure) {
        message(failure, error);
      } finally {
        button.disabled = false;
        select.disabled = false;
      }
    });
    list.addEventListener('click', async event => {
      const button = event.target.closest('button[data-rotate], button[data-sessions]');
      if (!button) return;
      const id = button.dataset.rotate || button.dataset.sessions;
      const app = apps.find(item => item.id === id);
      if (!app) return;
      if (button.dataset.sessions) {
        openAppSessions(app);
        return;
      }
      const alert = button.closest('li').querySelector(':scope > .error');
      button.disabled = true;
      message(null, alert);
      try {
        if (!window.confirm(`Rotate the key for ${app.name}? Its current key will stop working.`)) return;
        const result = await request(`/developer/apps/${encodeURIComponent(id)}/rotate`, { data: {} });
        apps = apps.map(item => item.id === id ? result.app : item);
        reveal(result.app, result.apiKey);
      } catch (error) {
        message(error, alert);
      } finally {
        button.disabled = false;
      }
    });
  }

  function companionLabel(value) {
    return ({
      unpaired: 'Unpaired', connected: 'Connected', offline: 'Offline', finished: 'Disconnected',
      check_in_only: 'Check-in only',
    })[value] || (value ? String(value).replace(/_/g, ' ') : '—');
  }

  function locationLabel(point) {
    if (point?.status === 'shared' && Number.isFinite(point.latitude) && Number.isFinite(point.longitude)) {
      return `${point.latitude.toFixed(2)}, ${point.longitude.toFixed(2)} · ~${point.accuracyKm} km · ${formatTime(point.capturedAt)}`;
    }
    return ({ denied:'Declined', unavailable:'Unavailable', skipped:'Not shared' })[point?.status] || '—';
  }

  function attentionLabel(value) {
    if (!value || value === 'none' || value === 'clear') return '—';
    return ({
      usage_access_revoked: 'Usage Access removed',
      notification_permission_revoked: 'Notification permission removed',
      connection_lost: 'Connection lost',
      camera_warning_limit: 'Camera warning limit reached',
      camera_unavailable: 'Exam camera unavailable',
    })[value] || 'Review';
  }

  async function start() {
    document.title = `${route === '/platform' ? 'Integration platform' : route === '/exam' ? 'Candidate workspace' : route === '/phone' || embedRoute ? 'Phone check-in' : 'Proctor console'} · ExamLink`;
    if (embedRoute) return embed();
    config = await request('/config');
    if (!config.demo && ['/', '/exam'].includes(route)) {
      location.replace('/platform');
      return;
    }
    if (route !== '/phone') {
      nav.innerHTML = `<a href="/platform" ${route === '/platform' ? 'aria-current="page"' : ''}>Integrations</a>
        ${config.demo ? `<a href="/" ${route === '/' ? 'aria-current="page"' : ''}>Proctor</a>
        <a href="/exam" ${route === '/exam' ? 'aria-current="page"' : ''}>Candidate</a>` : ''}`;
    }
    if (route === '/platform') return platform();
    if (route === '/exam') await candidate();
    else if (route === '/phone') await phone();
    else if (proctorToken) showDashboard();
    else proctorLogin();
  }

  start().catch(error => {
    layout(`${intro('ExamLink', 'Could not open this page')}
      <section class="card"><p role="alert">${escape(error.message)}</p>
      <div class="form-action"><button class="button" type="button" id="retry">Reload page</button></div></section>`, 'narrow');
    document.querySelector('#retry').addEventListener('click', () => location.reload());
  });
})();




