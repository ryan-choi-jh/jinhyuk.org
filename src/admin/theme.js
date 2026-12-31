// Light or dark, as src/layouts/Base.astro does it on the public site: a saved
// choice wins, then the site's own starting theme, then the device's setting.
// Loaded in <head> without defer, so the theme is set before the first paint.
// The two sites have different addresses, so each remembers its own choice.
(function () {
  var root = document.documentElement;
  var initial = root.dataset.themeInitial || 'system';
  var dark = window.matchMedia('(prefers-color-scheme: dark)');

  function saved() {
    try {
      var value = localStorage.getItem('theme');
      return value === 'dark' || value === 'light' ? value : null;
    } catch (e) {
      return null; // private browsing
    }
  }
  function paint() {
    document.querySelectorAll('[data-theme-set]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.dataset.themeSet === root.dataset.theme));
    });
  }
  function settle() {
    root.dataset.theme = saved() || (initial === 'system' ? (dark.matches ? 'dark' : 'light') : initial);
    paint();
  }
  function apply(next) {
    root.dataset.theme = next;
    try {
      localStorage.setItem('theme', next);
    } catch (e) {
      /* the choice just won't be remembered */
    }
    paint();
  }

  // The circular wipe from the pressed button. Its styles are in global.css.
  function change(next, origin) {
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || root.dataset.theme === next || typeof document.startViewTransition !== 'function') {
      apply(next);
      return;
    }
    var box = origin.getBoundingClientRect();
    root.style.setProperty('--vt-x', box.left + box.width / 2 + 'px');
    root.style.setProperty('--vt-y', box.top + box.height / 2 + 'px');
    root.classList.add('theme-vt');
    document
      .startViewTransition(function () {
        apply(next);
      })
      .finished.finally(function () {
        root.classList.remove('theme-vt');
      })
      .catch(function () {
        /* a skipped transition still had its callback run */
      });
  }

  settle();
  dark.addEventListener('change', settle);
  // Changed in another tab.
  window.addEventListener('storage', settle);
  document.addEventListener('DOMContentLoaded', function () {
    paint();
    document.querySelectorAll('[data-theme-set]').forEach(function (button) {
      button.addEventListener('click', function () {
        change(button.dataset.themeSet, button);
      });
    });
  });
})();
