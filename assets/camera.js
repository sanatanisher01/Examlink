(() => {
  'use strict';

  const models = [
    ['tf','https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js','sha384-vE8hbVJ4lezako5rlvE7bY0BVzWlFhZncPlckrqNwcUQpVtgbENTgZ8TBbnPjZre'],
    ['cocoSsd','https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js','sha384-7qLdgfEQyO9ZQi9ArRHigK+IBto4XPk468jAqc+fnsXaZIcMAhQeLwzggRK7aESl'],
  ];
  const modelUrl = 'https://storage.googleapis.com/tfjs-models/savedmodel/ssd_mobilenet_v1/model.json';
  const openStates = new Set(['awaiting','paired','in_progress']);
  let detectorPromise;
  let session;

  function script([global, url, integrity], method) {
    if (typeof window[global]?.[method] === 'function') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const element = document.createElement('script');
      element.src = url;
      element.integrity = integrity;
      element.crossOrigin = 'anonymous';
      element.onload = () => {
        if (typeof window[global]?.[method] === 'function') resolve();
        else { element.remove(); reject(new Error('The phone detector could not initialize.')); }
      };
      element.onerror = () => { element.remove(); reject(new Error('The phone detector could not load.')); };
      document.head.append(element);
    });
  }

  function detector() {
    if (!detectorPromise) {
      // TensorFlow's bundled regenerator assigns to this global and falls back
      // to Function() when the binding is absent. Keep the existing strict CSP.
      if (!('regeneratorRuntime' in window)) window.regeneratorRuntime = undefined;
      detectorPromise = script(models[0], 'ready').then(() => script(models[1], 'load'))
        .then(async () => {
          await window.tf.ready();
          return window.cocoSsd.load({ base:'mobilenet_v1', modelUrl });
        })
        .catch(error => { detectorPromise = undefined; throw error; });
    }
    return detectorPromise;
  }

  function id() {
    return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replaceAll('+','-').replaceAll('/','_');
  }

  async function post(token, route, data, keepalive = false) {
    const response = await fetch('/api/camera/' + route, {
      method:'POST', cache:'no-store', keepalive,
      headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + token },
      body:JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Could not sync camera monitoring.');
    return response.json();
  }

  function widget(token, info) {
    const root = document.createElement('div');
    root.className = 'camera-widget';
    root.innerHTML = '<video class="camera-preview" muted playsinline aria-label="Your camera preview" hidden></video><div class="camera-controls"><button class="button secondary camera-start" type="button">Enable camera</button><p class="camera-status" role="status">Camera is off.</p></div><p class="camera-warning" aria-live="polite" hidden></p><p class="camera-count"></p>';
    const video = root.querySelector('video');
    const button = root.querySelector('button');
    const status = root.querySelector('.camera-status');
    const warning = root.querySelector('.camera-warning');
    const count = root.querySelector('.camera-count');
    let stage = info.state;
    let summary = info.camera;
    let stream;
    let model;
    let timer;
    let generation = 0;
    let starting = false;
    let online = false;
    let lastHeartbeat = 0;
    let seenSince = 0;
    let clearSince = 0;
    let samples = 0;
    let appearanceReported = false;
    let pending;
    let stopped = false;

    function update(camera) {
      if (camera.warnings < summary.warnings) return;
      summary = camera;
      count.textContent = camera.warnings + ' of ' + camera.warningLimit + ' warnings';
      if (camera.warnings > 0) {
        warning.hidden = false;
        const message = camera.warnings >= camera.warningLimit ?
          'Warning limit reached. Your exam has been blocked.' : 'Phone detected. Put it away. Warning ' + camera.warnings + ' of ' + camera.warningLimit + '.';
        if (warning.textContent !== message) warning.textContent = message;
      }
    }

    function disconnect(message) {
      generation++;
      clearTimeout(timer);
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
        void post(token, 'ready', { ready:false }, true).catch(() => {});
      }
      stream = null;
      video.srcObject = null;
      video.hidden = true;
      starting = false;
      online = false;
      lastHeartbeat = 0;
      seenSince = 0;
      clearSince = 0;
      samples = 0;
      appearanceReported = false;
      pending = null;
      button.hidden = false;
      button.disabled = stopped || !openStates.has(stage);
      status.textContent = message;
    }

    function accept(result) {
      update(result.camera);
      if (!openStates.has(result.state)) {
        stage = result.state;
        disconnect(stage === 'blocked' ? 'Warning limit reached.' : 'Camera monitoring ended.');
        return false;
      }
      return true;
    }

    async function sample(run) {
      if (run !== generation || !stream || stopped) return;
      if (stream.getVideoTracks().every(track => track.readyState !== 'live')) {
        disconnect('Camera disconnected. Enable it again to resume monitoring.');
        return;
      }

      try {
        if (video.readyState < 2 || !video.videoWidth) throw new Error('Camera has no video frames.');
        const detected = await model.detect(video, 20, 0.55);
        if (run !== generation) return;
        const now = performance.now();
        if (!online || now - lastHeartbeat >= 6_000) {
          try {
            const result = await post(token, 'ready', { ready:true });
            if (run !== generation || !accept(result)) return;
            online = true;
            lastHeartbeat = now;
            status.textContent = 'Camera ready. Phone detection runs while the exam is active.';
          } catch {
            online = false;
            status.textContent = 'Camera signal could not reach ExamLink. Reconnecting…';
          }
        }

        if (stage === 'in_progress' && online) {
          if (detected.some(item => item.class === 'cell phone' && item.score >= 0.7)) {
            clearSince = 0;
            if (!seenSince) seenSince = now;
            samples++;
            if (!appearanceReported && samples >= 3 && now - seenSince >= 1200) {
              if (!pending) pending = { eventId:id(), previous:summary.warnings };
              try {
                const result = await post(token, 'warning', { eventId:pending.eventId });
                if (run !== generation || !accept(result)) return;
                appearanceReported = result.accepted || result.camera.warnings > pending.previous;
                if (appearanceReported) pending = null;
              } catch {
                online = false;
                status.textContent = 'Camera signal could not reach ExamLink. Reconnecting…';
              }
            }
          } else {
            seenSince = 0;
            samples = 0;
            if (!clearSince) clearSince = now;
            if (now - clearSince >= 2100) {
              appearanceReported = false;
              pending = null;
            }
          }
        }
      } catch {
        if (run === generation) disconnect('Phone detection could not start. Enable the camera again to retry.');
      } finally {
        if (run === generation) timer = setTimeout(() => sample(run), 650);
      }
    }

    button.addEventListener('click', async () => {
      if (starting || stream || stopped || !openStates.has(stage)) return;
      starting = true;
      button.disabled = true;
      status.textContent = 'Requesting camera permission…';
      const run = ++generation;
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access needs a supported HTTPS browser.');
        const trackStream = await navigator.mediaDevices.getUserMedia({
          audio:false, video:{ width:{ideal:480,max:640}, height:{ideal:360,max:480}, facingMode:'user' },
        });
        if (run !== generation || stopped) { trackStream.getTracks().forEach(track => track.stop()); return; }
        stream = trackStream;
        stream.getVideoTracks().forEach(track => track.addEventListener('ended', () => {
          if (run === generation) disconnect('Camera disconnected. Enable it again to resume monitoring.');
        }, {once:true}));
        video.srcObject = stream;
        video.hidden = false;
        await video.play();
        if (run !== generation) return;
        status.textContent = 'Loading the phone detector. The camera preview stays on this device.';
        model = await detector();
        if (run !== generation) return;
        starting = false;
        button.hidden = true;
        sample(run);
      } catch (error) {
        if (run === generation) disconnect(error.name === 'NotAllowedError'
          ? 'Camera permission was blocked. Allow camera access on this exam page, then retry.'
          : error.name === 'NotFoundError' ? 'No camera was found. Connect a camera and retry.' : error.message || 'Camera setup failed.');
      }
    });

    update(info.camera);
    return {
      token,
      root,
      sync(next) {
        if (!openStates.has(stage)) return;
        if (next.state === 'in_progress' || stage !== 'in_progress') stage = next.state;
        update(next.camera);
      },
      stop() { stopped = true; disconnect('Camera monitoring ended.'); root.remove(); },
    };
  }

  function stop() {
    session?.stop();
    session = null;
  }

  window.ExamLinkCamera = Object.freeze({
    set(container, info) {
      if (!info?.camera?.enabled || !openStates.has(info.state)) { stop(); return; }
      const target = typeof container === 'string' ? document.querySelector(container) : container;
      if (!target || !info.token) return;
      if (session?.token !== info.token) {
        stop();
        session = widget(info.token, info);
      }
      session.sync(info);
      if (session.root.parentNode !== target) target.replaceChildren(session.root);
    },
    stop,
  });
  window.addEventListener('pagehide', stop);
})();
