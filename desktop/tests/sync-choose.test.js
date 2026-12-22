'use strict';
// Sync > Choose… in the real app: what its boxes do, and what is saved. No other device: the relay address leads nowhere.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, sleep } = require('./driver');
const { loadIdentity } = require('../../sync/identity');

test('Sync > Choose…: everything here now, and new pages too', { timeout: 60000 }, async () => {
  const app = await launch({ docs: { Home: 'a\n', Loose: 'b\n', Plan: 'c\n', Diary: 'd\n' }, groups: { groups: ['Work', 'Private'], docs: { Plan: 'Work', Diary: 'Private' } } });
  const cfg = path.join(app.data, 'sync', 'config.json'), { id } = loadIdentity(fs.mkdtempSync(path.join(os.tmpdir(), 'verso-id-')));
  const store = pick => { fs.mkdirSync(path.dirname(cfg), { recursive: true }); fs.writeFileSync(cfg, JSON.stringify({ relay: 'ws://127.0.0.1:9', devices: [{ id, name: 'Phone', pick }] })); };
  const saved = () => JSON.parse(fs.readFileSync(cfg, 'utf8')).devices[0].pick;
  const click = what => app.eval(`void ${what}.click()`);
  const rows = () => app.eval(`[...spList.querySelectorAll('li')].map(l => l.dataset.key.slice(2) + (l.querySelector('input').checked ? '+' : '-')).join(' ')`);
  /** Open the window with this choice, press boxes, save. */
  const choose = async (pick, ...press) => {
    store(pick);
    await app.eval(`VersoApp.jpost('/api/sync', { action: 'syncNow' })`);
    await app.eval('VersoApp.extHooks.sync.refresh()'); await sleep(200);
    await app.eval(`(() => { syncBtn.click(); [...document.querySelectorAll('button')].find(b => /Choose/.test(b.textContent) && b.getClientRects().length).click(); })()`);
    const seen = [await rows()];
    for (const p of press) { await click(p); seen.push(await rows()); }
    await click('spSave'); await app.until('syncPick.hidden');
    return seen;
  };
  try {
    store({ all: true, folders: { private: false }, pages: {} });
    await app.eval(`(async () => { const r = await VersoApp.jpost('/api/extensions', { action: 'install', id: 'sync' }); await VersoApp.activateExtension(r.extension); })()`);
    await app.until('!!document.getElementById("syncPick")');
    const some = 'Private- Work+ Home+ Loose+', all = 'Private+ Work+ Home+ Loose+', none = 'Private- Work- Home- Loose-';
    const mine = { folders: { private: false, work: true }, pages: { Home: true, Loose: true } };
    assert.deepStrictEqual(await choose(mine, 'spNew', 'spNew'), [some, some, some]);
    assert.deepStrictEqual({ folders: saved().folders, pages: saved().pages }, mine, 'on and off again changes nothing');
    assert.deepStrictEqual(await choose({ folders: {}, pages: { Home: true } }, 'spNew', 'spNew'), ['Private- Work- Home+ Loose-', 'Private- Work- Home+ Loose-', 'Private- Work- Home+ Loose-']);
    assert.deepStrictEqual(saved().folders, {}, 'not chosen is not the same as left out');
    assert.deepStrictEqual(await choose(mine, 'spAll'), [some, all]);
    assert.ok(!saved().every && !Object.values({ ...saved().folders, ...saved().pages }).includes(false));
    assert.deepStrictEqual(await choose({ every: true, folders: {}, pages: { Gone: false } }, 'spAll', 'spAll'), [all, none, all]);
    assert.deepStrictEqual(saved(), { folders: {}, pages: {}, every: true }, 'nothing left out, so pins and the Bin sync');
    // both off, in either order: nothing syncs any more
    for (const order of [['spNew', 'spAll'], ['spAll', 'spNew']]) {
      assert.strictEqual((await choose({ every: true, folders: {}, pages: {} }, ...order)).at(-1), none);
      assert.ok(!saved().every && !Object.values({ ...saved().folders, ...saved().pages }).includes(true), order.join() + JSON.stringify(saved()));
    }
  } finally { await app.close(); }
});
