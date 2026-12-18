/* In-app confirmation dialog, replacing the native confirm(). Also used by the Studio module.
   sixConfirm({ title, message, confirmLabel, cancelLabel, danger }) resolves true or false. */
(function () {
  var dlg, resolveCurrent;
  function finish(value) {
    var done = resolveCurrent; resolveCurrent = null;
    if (dlg && dlg.open) dlg.close();
    if (done) done(value);
  }
  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'confirm-dialog';
    dlg.setAttribute('aria-labelledby', 'confirmTitle');
    dlg.setAttribute('aria-describedby', 'confirmMessage');
    dlg.innerHTML = '<form method="dialog"><h2 id="confirmTitle"></h2><p id="confirmMessage"></p>' +
      '<div class="actions"><button type="button" id="confirmCancel"></button><button type="button" id="confirmOk" class="primary"></button></div></form>';
    document.body.append(dlg);
    dlg.querySelector('#confirmCancel').addEventListener('click', function () { finish(false); });
    dlg.querySelector('#confirmOk').addEventListener('click', function () { finish(true); });
    // Escape and the backdrop-free close path both count as Cancel.
    dlg.addEventListener('cancel', function (e) { e.preventDefault(); finish(false); });
    dlg.addEventListener('close', function () { if (resolveCurrent) finish(false); });
  }
  window.sixConfirm = function (opts) {
    if (!dlg) build();
    if (resolveCurrent) finish(false);
    dlg.querySelector('#confirmTitle').textContent = opts.title || 'Are you sure?';
    dlg.querySelector('#confirmMessage').textContent = opts.message || '';
    var ok = dlg.querySelector('#confirmOk'), cancel = dlg.querySelector('#confirmCancel');
    ok.textContent = opts.confirmLabel || 'Confirm';
    cancel.textContent = opts.cancelLabel || 'Cancel';
    ok.classList.toggle('danger', !!opts.danger);
    return new Promise(function (resolve) {
      resolveCurrent = resolve;
      dlg.showModal();
      // A destructive choice starts on Cancel so Enter never deletes by accident.
      (opts.danger ? cancel : ok).focus();
    });
  };
})();
