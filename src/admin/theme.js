// Follow the device's light or dark setting. Loaded in <head> without defer, so
// it runs before the first paint and there is no flash of the wrong theme.
(function () {
  var dark = window.matchMedia('(prefers-color-scheme: dark)');
  function apply() {
    document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light';
  }
  apply();
  dark.addEventListener('change', apply);
})();
