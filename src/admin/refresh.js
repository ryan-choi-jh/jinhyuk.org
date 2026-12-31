// The dashboard shows what is saved at once, then this fetches what is new and
// reloads. Only there when the saved data is old, so it cannot loop: a reload
// after a good update no longer carries it, and a failed one does not reload.
(function () {
  var status = document.getElementById('sync-status');
  if (!status) return;
  status.textContent = 'Updating…';
  function failed() {
    status.textContent = status.dataset.failed;
  }
  fetch('/api/admin/health/sync', { method: 'POST', headers: { Accept: 'application/json' } })
    .then(function (response) {
      return response.ok ? response.json() : {};
    })
    .then(function (answer) {
      if (answer.outcome === 'synced') location.reload();
      else failed();
    })
    .catch(failed);
})();
