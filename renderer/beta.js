(async () => {
  const api = window.clipper;
  const state = await api.betaState();
  const panel = document.createElement('section');
  panel.innerHTML = `<h3>Privacy &amp; feedback</h3><p>Feedback stays on your PC. No automatic uploads or analytics. ZIP includes your text, app version and OS version; screenshot and recent error logs are optional. Review all contents before sending. Screenshots and text may contain personal information.</p><label><input type="checkbox" id="betaLogs"> Keep recent redacted error logs locally (maximum 64 KB). Turning off deletes them.</label><p>Logs remove common credentials and home paths; redaction cannot guarantee removal of every secret. Existing recording event logs in your library are separate and are never attached.</p><button id="betaLogSave">Save privacy choice</button><button id="feedbackOpen">Send feedback / Report bug</button>`;
  document.querySelector('#tab-settings .settings-col').append(panel);
  const toggle = panel.querySelector('#betaLogs'); toggle.checked = state.enabled;
  const evidence = document.createElement('input');
  evidence.type = 'checkbox';
  evidence.checked = state.evidence === true;
  if (state.beta) {
    const label = document.createElement('label');
    label.append(evidence, ' Save visible player names from the kill feed on this PC. Turning this off stops new records. Existing records stay in screen-evidence.jsonl.');
    panel.querySelector('#betaLogSave').before(label);
  }
  panel.querySelector('#betaLogSave').onclick = async () => { await api.betaConsent(toggle.checked, evidence.checked); };
  const feedback = document.createElement('dialog'); feedback.className = 'beta-dialog'; feedback.setAttribute('aria-label', 'Send feedback / Report bug');
  feedback.innerHTML = `<form method="dialog"><h2>Send feedback / Report bug</h2><p>Save a local ZIP, inspect it, then send it directly to the owner. Nothing is uploaded.</p><label>What happened? <textarea id="feedbackText" maxlength="10000" required rows="6"></textarea></label><label>Optional screenshot (PNG, up to 10 MB) <input id="feedbackImage" type="file" accept="image/png"></label><p>Choose and review your screenshot yourself; it is not redacted.</p><label><input id="feedbackLogs" type="checkbox"> Include recent locally captured error logs, if enabled</label><p role="status" id="feedbackStatus"></p><button type="button" id="feedbackSave">Save ZIP locally</button><button>Close</button></form>`;
  document.body.append(feedback);
  panel.querySelector('#feedbackOpen').onclick = () => feedback.showModal();
  feedback.querySelector('#feedbackSave').onclick = async () => {
    const status = feedback.querySelector('#feedbackStatus');
    try {
      const file = feedback.querySelector('#feedbackImage').files[0];
      if (file && file.size > 10 * 1024 * 1024) throw Error('Choose a PNG under 10 MB.');
      const screenshot = file ? await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); }) : undefined;
      const saved = await api.saveFeedback({ text: feedback.querySelector('#feedbackText').value, screenshot, logs: feedback.querySelector('#feedbackLogs').checked });
      status.textContent = saved ? 'ZIP saved. Inspect it before sharing with the owner.' : 'Save canceled.';
    } catch (e) { status.textContent = e.message || 'Could not save feedback.'; }
  };
  if (state.beta && !state.accepted) {
    const consent = document.createElement('dialog'); consent.className = 'beta-dialog'; consent.setAttribute('aria-label', 'Private beta consent');
    consent.innerHTML = `<h2>Welcome to the private beta</h2><p>This app keeps clips, settings and recording event logs locally. Capture reads the game window and selected audio. Review recording and microphone settings before playing. Provider features can contact their services when you choose them.</p><p>No beta analytics or automatic feedback uploads. Feedback ZIPs contain text, app/version/system info and only the screenshot or recent error logs you explicitly include. You choose whether to send them.</p><label><input type="checkbox" id="consentLogs"> Opt in to local redacted crash/error logs (64 KB maximum)</label><p>Logs can contain personal information; review before sharing. You can turn logging off and delete it in Settings. Native hard crashes may not produce a log.</p><h3>Local kill-feed names</h3><p>SixStack can read and save visible player names from the kill feed in screen-evidence.jsonl on this PC. This log stays out of shared clips, feedback and AI requests. Names may still appear in the video itself. Change this choice in Settings.</p><button id="consentContinue">Allow local names and continue</button> <button id="consentSkipNames">Continue without saving names</button>`;
    document.body.append(consent); consent.addEventListener('cancel', e => e.preventDefault()); consent.showModal();
    const finish = async (allowNames) => {
      toggle.checked = consent.querySelector('#consentLogs').checked;
      evidence.checked = allowNames;
      await api.betaConsent(toggle.checked, allowNames);
      consent.close();
    };
    consent.querySelector('#consentContinue').onclick = () => finish(true);
    consent.querySelector('#consentSkipNames').onclick = () => finish(false);
  }
})();
