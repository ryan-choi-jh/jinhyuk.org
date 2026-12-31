// Remembers bars or lines for a year. See ChartStyle.astro.
document.addEventListener('change', function (event) {
  var input = event.target;
  if (!input.closest || !input.closest('.chart-style')) return;
  document.cookie = input.name + '=' + input.value + '; path=/admin; max-age=31536000; samesite=lax; secure';
});
