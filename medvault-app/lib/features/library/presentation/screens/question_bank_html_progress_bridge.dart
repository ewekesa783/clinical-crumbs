/// Adds a host-storage bridge to self-contained Question Bank HTML papers.
///
/// The original paper remains responsible for rendering questions and handling
/// its own confirmed Reset action. This bridge only transfers its page and
/// answer state to and from the Flutter host.
String instrumentQuestionBankHtml(String source) {
  const marker = 'clinical-crumbs-question-bank-progress-bridge';
  if (source.contains(marker)) return source;

  const script = r'''
<script>
/* clinical-crumbs-question-bank-progress-bridge */
(() => {
  if (window.__ccQuestionBankProgressInstalled) return;
  window.__ccQuestionBankProgressInstalled = true;

  const send = (payload) => {
    const message = 'CC_QB:' + JSON.stringify(payload);
    try {
      if (window.QuestionBankProgress &&
          typeof window.QuestionBankProgress.postMessage === 'function') {
        window.QuestionBankProgress.postMessage(JSON.stringify(payload));
      }
    } catch (_) {}
    try {
      if (window.parent) window.parent.postMessage(message, '*');
    } catch (_) {}
  };

  let restored = false;
  let restoredPage = 0;

  const reportProgress = () => {
    if (!restored) return;
    try {
      send({
        type: 'save',
        page: page,
        state: { ...state }
      });
    } catch (_) {}
  };

  window.__ccApplyQuestionBankProgress = (payload) => {
    try {
      const savedState = payload && payload.state &&
          typeof payload.state === 'object' &&
          !Array.isArray(payload.state) ? payload.state : {};

      for (const key of Object.keys(state)) delete state[key];

      for (const [key, value] of Object.entries(savedState)) {
        const questionNumber = Number(key);
        const answerIndex = Number(value);
        if (Number.isInteger(questionNumber) && questionNumber > 0 &&
            Number.isInteger(answerIndex) && answerIndex >= 0) {
          state[key] = answerIndex;
        }
      }

      const requestedPage = Number(payload && payload.page);
      restoredPage = Number.isInteger(requestedPage)
          ? Math.max(0, Math.min(TOTAL_PAGES - 1, requestedPage))
          : 0;
      page = restoredPage;
      restored = true;
      startBtn.disabled = false;
      send({ type: 'restored' });
    } catch (_) {
      // Invalid saved progress must not prevent the paper from opening.
      restored = true;
      startBtn.disabled = false;
    }
  };

  // Do not allow the paper to start until its saved state has been loaded.
  startBtn.disabled = true;

  // The existing paper's Start handler resets page to zero. Restore the
  // saved page immediately after that handler has made the quiz visible.
  startBtn.addEventListener('click', () => {
    if (!restored) return;
    page = restoredPage;
    render();
    setTimeout(reportProgress, 0);
  });

  // These listeners run after the paper's own handlers have updated state.
  quizEl.addEventListener('click', () => setTimeout(reportProgress, 0));
  prevBtn.addEventListener('click', () => setTimeout(reportProgress, 0));
  nextBtn.addEventListener('click', () => setTimeout(reportProgress, 0));
  jumpSel.addEventListener('change', () => setTimeout(reportProgress, 0));

  // Keep the paper's own confirmation and reset implementation authoritative.
  const originalConfirm = window.confirm.bind(window);
  window.confirm = (message) => originalConfirm(message);

  // Notify the host only after the paper has processed its Reset click.
  resetBtn.addEventListener('click', () => {
    setTimeout(() => {
      if (page === 0 && Object.keys(state).length === 0) {
        restoredPage = 0;
        send({ type: 'reset' });
      }
    }, 0);
  });

  window.addEventListener('message', (event) => {
    if (typeof event.data !== 'string' ||
        !event.data.startsWith('CC_QB_RESTORE:')) return;
    try {
      const payload = JSON.parse(event.data.substring(14));
      window.__ccApplyQuestionBankProgress(payload);
    } catch (_) {
      window.__ccApplyQuestionBankProgress({ page: 0, state: {} });
    }
  });

  send({ type: 'ready' });
})();
</script>
''';

  final closingBody = RegExp(r'</body\s*>', caseSensitive: false);
  if (closingBody.hasMatch(source)) {
    return source.replaceFirst(closingBody, '$script</body>');
  }
  return '$source$script';
}
