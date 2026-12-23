/* The frame the speech engine lives in (engine.html): it only passes messages between Verso and the worker. It is a page of its
   own because a browser lets work use several cores only in a page that is cut off from all others (core/app.js ENGINE). */
(() => {
  'use strict';
  if (parent === self) return;
  const say = (m, list = []) => parent.postMessage(m, location.origin, list);
  const engine = new Worker('engine.js');
  engine.onmessage = e => say(e.data);
  engine.onerror = e => { e.preventDefault(); say({ is: 'broken', why: e.message || '' }); };
  addEventListener('message', e => {
    if (e.source !== parent || e.origin !== location.origin) return;
    const m = e.data;
    engine.postMessage(m, m.do === 'load' ? [m.wasm, m.model] : [m.sound.buffer]);
  });
  say({ is: 'up', cores: self.crossOriginIsolated ? navigator.hardwareConcurrency || 1 : 1 });
})();
