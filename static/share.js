/* Verso - share a page with a secret link (web app; the server side is core/share.js).
 * The Share button sits beside History and Lock. The window makes, copies, opens and ends the link,
 * and lists every page that is shared. The desktop app has no server others can reach: no button there. */
(() => {
  'use strict';
  const P = window.VersoApp;
  if (!P || window.desktop) return;
  const $ = id => document.getElementById(id);
  const btn = $('shareBtn');
  let shares = [];

  const urlOf = token => `${location.origin}/s/${token}`;
  const mine = () => shares.find(s => s.name === P.state.current);
  async function refresh() {
    try { shares = (await (await P.api('GET', '/api/shares')).json()).shares; } catch { shares = []; }
  }
  function paintButton() {
    const name = P.state.current;
    btn.hidden = !name || name === P.GUIDE || P.isShared(name);     // someone else's page: theirs to share
    const link = !!mine(), on = link || !!P.extHooks.sharedWithPeople?.(name);
    btn.textContent = on ? '🔗 Shared' : 'Share';
    btn.classList.toggle('on', on);
    btn.dataset.help = on && !link ? 'You share this page with people on this Verso. Click to see who, or to make a public link.'
      : on ? 'Anyone with this page’s secret link can read it. Click to copy the link or stop sharing.'
      : 'Make a secret link that shows this page, read-only, to anyone you send it to. No sign-in needed for them.';
  }
  function paintWindow() {
    const s = mine();
    $('shareTitle').textContent = `Share “${P.state.current}”`;
    $('shareHas').hidden = !s;
    $('shareMake').hidden = !!s;
    $('shareOpen').hidden = !s;
    $('shareStop').hidden = !s;
    if (s) $('shareUrl').value = urlOf(s.token);
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    $('shareWarn').hidden = !local;
    $('shareWarn').textContent = local ? 'Verso runs on this computer only (localhost), so this link works here and nowhere else. To share with others, Verso has to be reachable from the internet.' : '';
    const list = $('shareList');
    list.replaceChildren(...shares.map(x => {
      const li = document.createElement('li');
      const name = document.createElement('span'); name.textContent = x.name;
      const stop = document.createElement('button'); stop.className = 'pbtn'; stop.textContent = 'Stop';
      stop.onclick = () => P.confirmClick(stop, 'Sure?', () => end(x.token));
      li.append(name, stop);
      return li;
    }));
    $('shareAll').hidden = !shares.length;
  }
  async function post(body) {
    const r = await P.jpost('/api/shares', body);
    shares = r.shares;
    return r;
  }
  async function end(token) {
    try { await post({ action: 'remove', token }); P.toast('That link doesn’t work any more'); } catch (e) { P.toast(e.message, 5000); }
    paintWindow(); paintButton();
  }

  btn.addEventListener('click', async () => {
    await refresh();
    paintWindow();
    P.openModal('shareModal');
    P.extHooks.paintSharing?.();           // the people of this Verso (static/signin/people.js)
  });
  $('shareMake').addEventListener('click', async () => {
    await P.save();
    try { await post({ action: 'create', name: P.state.current }); } catch (e) { P.toast(e.message, 6000); return; }
    paintWindow(); paintButton();
    $('shareUrl').select();
  });
  $('shareCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('shareUrl').value); P.toast('Link copied'); } catch { $('shareUrl').select(); P.toast('Press Ctrl+C to copy the link'); }
  });
  $('shareOpen').addEventListener('click', () => window.open($('shareUrl').value, '_blank', 'noopener,noreferrer'));
  $('shareStop').addEventListener('click', () => P.confirmClick($('shareStop'), 'Sure? The link stops working', () => { const s = mine(); if (s) end(s.token); }));
  window.addEventListener('verso:doc', paintButton);
  window.addEventListener('verso:rename', async () => { await refresh(); paintButton(); });
  window.addEventListener('verso:sharing', paintButton);
  refresh().then(paintButton);
})();
