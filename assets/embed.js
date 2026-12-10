(() => {
  'use strict';
  const platform = new URL(document.currentScript.src).origin;
  const permittedStates = new Set(['awaiting','paired','in_progress','submission_required','submitted','expired','blocked']);

  function mount({ container, embedUrl, onState, onSubmitRequired, onBlocked }) {
    const target = typeof container === 'string' ? document.querySelector(container) : container;
    if (!(target instanceof Element)) throw new TypeError('ExamLink needs a container element.');
    const url = new URL(embedUrl);
    const session = /^\/embed\/([A-Za-z0-9_-]{32})$/.exec(url.pathname);
    if (url.origin !== platform || !session || !/^#[A-Za-z0-9_-]{32}$/.test(url.hash)) {
      throw new TypeError('Use the ExamLink embedUrl returned by the host API.');
    }
    const iframe = document.createElement('iframe');
    iframe.title = 'ExamLink exam check-in';
    iframe.src = url.href;
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    iframe.setAttribute('allow', 'camera');
    iframe.referrerPolicy = 'no-referrer';
    iframe.style.width = '100%';
    iframe.style.minHeight = '640px';
    iframe.style.border = '0';
    let lastState;
    let retryTimer;
    let submitting = false;
    let acknowledged = false;
    let blockedNotified = false;
    let destroyed = false;
    let retries = 0;

    async function requestSubmission() {
      if (!onSubmitRequired || destroyed || submitting || acknowledged || lastState?.state !== 'submission_required') return;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      submitting = true;
      try {
        await onSubmitRequired(lastState);
        acknowledged = true;
      } catch (error) {
        console.error('ExamLink: the host could not save the requested submission.', error);
        if (!destroyed && retries < 5) retryTimer = setTimeout(requestSubmission, Math.min(30_000, 2000 * 2 ** retries++));
      } finally {
        submitting = false;
      }
    }

    function receive(event) {
      const detail = event.data;
      if (event.origin !== platform || event.source !== iframe.contentWindow || detail?.type !== 'examlink:state' ||
          detail.sessionId !== session[1] || !permittedStates.has(detail.state)) return;
      lastState = Object.freeze({ sessionId:detail.sessionId, state:detail.state, companion:detail.companion, attention:detail.attention,
        camera:detail.camera && Object.freeze({ ...detail.camera }),
        connection:detail.connection && Object.freeze({ ...detail.connection }),
        termination:detail.termination && Object.freeze({ ...detail.termination }) });
      if (!retryTimer) void requestSubmission();
      if (lastState.state === 'blocked' && !blockedNotified) {
        blockedNotified = true;
        onBlocked?.(lastState);
      }
      onState?.(lastState);
    }

    window.addEventListener('message', receive);
    target.replaceChildren(iframe);
    return Object.freeze({
      getState: () => lastState,
      destroy() {
        destroyed = true;
        clearTimeout(retryTimer);
        window.removeEventListener('message', receive);
        iframe.remove();
      },
    });
  }
  window.ExamLink = Object.freeze({ mount });
})();
