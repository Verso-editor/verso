// Runs before the page paints, so the saved theme shows at once (no flash of the wrong colours).
(function () {
  // Verso was called Plume until 2026-12-16: copy its saved settings over once (same origin).
  try {
    if (!localStorage.getItem('verso.migrated')) {
      var old = [];                                  // collect first: setItem may reorder keys
      for (var i = 0; i < localStorage.length; i++) old.push(localStorage.key(i));
      old.forEach(function (k) {
        if (k.indexOf('plume.') === 0 && localStorage.getItem('verso.' + k.slice(6)) === null) {
          localStorage.setItem('verso.' + k.slice(6), localStorage.getItem(k));
        }
      });
      localStorage.setItem('verso.migrated', '1');
    }
  } catch (e) { /* storage blocked: defaults are fine */ }
  var t = localStorage.getItem('verso.theme') || 'notebook';
  // Notebook is built in; other looks only if their add-on is installed (server.py puts the list in the page)
  var looks = ['notebook'];
  try {
    JSON.parse(document.getElementById('versoExtensions').textContent).forEach(function (x) { if (x.kind === 'look') looks.push(x.id); });
  } catch (e) { /* no add-ons */ }
  if (looks.indexOf(t) < 0) t = 'notebook';
  var m = localStorage.getItem('verso.mode') || 'auto';
  var types = {}; try { types = JSON.parse(localStorage.getItem('verso.types')) || {}; } catch (e) { /* default */ }
  var dark = m === 'dark' || (m === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = t;
  document.documentElement.dataset.dark = dark ? '1' : '0';
  if (types[t]) document.documentElement.dataset.type = types[t];
  var colors = {}; try { colors = JSON.parse(localStorage.getItem('verso.colors')) || {}; } catch (e) { /* the look's own */ }
  if (/^[a-z]+$/.test(colors[t] || '')) document.documentElement.dataset.color = colors[t];
  // View menu: text size and hidden bars (app.js setTextSize / registerBar), before paint so nothing jumps
  var ts = localStorage.getItem('verso.textSize');
  if (ts === 'small' || ts === 'large') document.documentElement.dataset.text = ts;
  // the web app's menu bar only shows when it was chosen (static/menubar.js); everything in it is also behind the icons
  var web = location.protocol !== 'verso:';
  if (web && localStorage.getItem('verso.menubar') !== '1') document.documentElement.classList.add('hide-menubar');
  try { (JSON.parse(localStorage.getItem('verso.hidden')) || []).forEach(function (b) { if (!web || b !== 'menubar') document.documentElement.classList.add('hide-' + b); }); } catch (e) { /* none */ }
  // Phone version (mobile.js + mobile.css): a narrow screen, or a phone turned sideways, gets the phone
  // layout before paint. Never in the desktop app (verso://), whose window can be made narrow too.
  window.VersoPhoneQuery = '(max-width: 700px), (pointer: coarse) and (max-height: 500px)';
  if (location.protocol !== 'verso:' && window.matchMedia(window.VersoPhoneQuery).matches) document.documentElement.classList.add('phone');
})();
