// Runs before the stylesheets paint: applies a saved Light/Dark choice so the page never
// flashes the other theme. "System" leaves the attribute off and tokens.css follows the device.
(function () {
  try {
    var t = localStorage.getItem('theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked: follow the device */ }
})();
