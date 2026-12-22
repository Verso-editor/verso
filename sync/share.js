'use strict';
/*
 * What this library and ONE paired device share, while they are connected: asked by peer.js for every file.
 * The rules (the user's choice) are in picks.js; this adds the pages' folders, pictures and History, and what
 * the other device says about its own choice.
 *   both sides share everything, also what is new -> every file syncs, groups.json, pins and the Bin too
 *   else                         -> chosen pages with their History, the pictures they show, and their folder
 */
const P = require('./picks');
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

class Share {
  /**
   * lib: engine.js Library. id: the other device's ID. pick(): this side's current choice for it.
   * onPick(): called when the choice grew by itself (a page or folder came from the other device).
   * onWent(list): the other device renamed or removed these shared folders (picks.js cleanWent).
   */
  constructor(lib, id, { pick, onPick, onWent = () => {} }) {
    this.lib = lib; this.id = id; this.pick = pick; this.onPick = onPick; this.onWent = onWent;
    this.peer = null;               // { whole, folders } once it said hello
    this.refused = new Set();       // keys offered from here that it does not take
    this.held = new Set();          // pages it offers that this library also has, but that are not chosen here
    this.changes = 0;
    if (!own(lib.seen, id)) lib.seen[id] = {};
  }
  gen() { return `${this.lib.gen}.${this.changes}`; }
  bump() { this.changes++; }
  whole() { return P.whole(this.pick()) && (!this.peer || this.peer.whole); }
  pageOn(name) { return P.page(this.pick(), name, this.lib.placeOf(name)); }
  /** What to tell the other device about the choice here. */
  mine() {
    const p = this.pick(), ack = own(this.lib.went, this.id) ? this.lib.went[this.id] : 0;
    return { whole: P.whole(p), folders: this.lib.store.loadGroups().groups.filter(g => P.folder(p, g) === true).slice(0, 2000),
      ...(p.went && p.went.length ? { went: p.went } : {}), ...(ack ? { ack } : {}) };
  }
  places(entries) {
    const out = {};
    for (const k of Object.keys(entries)) {
      const n = this.lib.pageName(k);
      if (n && own(this.lib.places, n)) out[n] = this.lib.places[n];
    }
    return out;
  }
  /**
   * The pictures in the pages shared with this device. One that only another device's text named (lib.foreign) goes
   * only if the picture came from a device that named it, or this device has had it: naming a private one gets nothing.
   */
  shown(key) {
    this.readShown();
    if (this.pics.has(key)) return true;
    const e = this.lib.files[key], me = this.id.slice(0, 16);
    return !!e && [...(this.asked.get(key) || [])].some(via => own(e.v, me) || own(e.v, via) || e.via === via);
  }
  named(key) { this.readShown(); return this.pics.has(key) || this.asked.has(key); }
  readShown() {
    if (this.shownGen !== this.gen()) {
      this.shownGen = this.gen(); this.pics = new Set(); this.asked = new Map();
      for (const k of Object.keys(this.lib.files)) {
        const n = this.lib.pageName(k);
        if (!n || !this.lib.live(n) || this.pageOn(n) !== true) continue;
        const foreign = own(this.lib.foreign, n) ? this.lib.foreign[n] : {};
        for (const m of this.lib.picturesOf(k)) {
          if (!own(foreign, m)) this.pics.add(m);
          else this.asked.set(m, (this.asked.get(m) || new Set()).add(foreign[m]));
        }
      }
    }
  }
  /** Is this page chosen? Of one that was renamed here, only the delete of its old name is. */
  sends(name, key) {
    if (this.pageOn(name) === true) return true;
    const e = this.lib.files[key], gone = this.pick().gone;
    return !!e && e.d && !!gone && own(gone, name);
  }

  /** May the other device have this file? */
  offers(key) {
    if (this.whole()) return true;
    const kind = this.lib.kindOf(key);
    if (kind === 'doc') return this.sends(this.lib.pageName(key), key);
    if (kind === 'hist') return this.sends(key.split('/')[1], key);
    return kind === 'media' && this.shown(key);
  }

  /** Take this file from the other device? A new page it shares is chosen here from now on. */
  takes(key, entry, places) {
    const kind = this.lib.kindOf(key);
    if (!kind) return false;
    if (kind === 'doc') this.saw(key, entry);
    if (this.whole()) return true;
    if (kind === 'hist') return this.pageOn(key.split('/')[1]) === true;
    if (kind === 'media') { const e = this.lib.files[key]; return !e || e.d ? this.named(key) : this.shown(key); }
    if (kind !== 'doc') return false;
    const name = this.lib.pageName(key), here = this.lib.live(name), gone = !!entry && entry.d === true;
    const theirs = places && typeof places === 'object' && own(places, name) ? places[name] : null;
    const at = here || !theirs || typeof theirs.g !== 'string' ? this.lib.placeOf(name) : theirs.g;
    const on = P.page(this.pick(), name, at);
    if (on === false) return false;
    if (on === undefined) {
      if (gone || this.pick().take === false) return false;
      if (here) { this.held.add(name); return false; }      // this library's own page of that name: only the user can join them
    }
    this.held.delete(name);
    if (theirs) this.lib.setPlace(name, theirs);
    if (this.pageOn(name) !== true) { P.setPage(this.pick(), name, this.lib.placeOf(name), true); this.bump(); this.onPick(); }
    return true;
  }

  /** The other device said which text of a page it has. */
  saw(key, entry) {
    const name = this.lib.pageName(key), seen = this.lib.seen[this.id];
    this.refused.delete(key);
    if (entry && entry.d !== true && typeof entry.h === 'string') { if (seen[name] !== entry.h) { seen[name] = entry.h.slice(0, 64); this.lib.dirty = true; } }
    else if (own(seen, name)) { delete seen[name]; this.lib.dirty = true; }
  }
  skipped(keys) {
    for (const k of keys.slice(0, 200000)) {
      if (!this.lib.validKey(k)) continue;
      this.refused.add(k);
      const n = this.lib.pageName(k);
      if (n) { delete this.lib.seen[this.id][n]; this.lib.dirty = true; }
    }
  }

  /**
   * What the other device shares (an older Verso says nothing: everything). A folder it shares that holds none of
   * this library's own pages becomes a shared folder here too, so pages made in it here travel back.
   */
  hello(p) {
    const ok = p && typeof p === 'object';
    this.peer = { whole: ok ? p.whole === true : true, folders: ok && Array.isArray(p.folders) ? p.folders.slice(0, 2000) : [], old: !ok };
    const ack = ok && Number.isSafeInteger(p.ack) ? p.ack : 0;
    if (ack && this.pick().went) {                           // it knows these by now
      const left = this.pick().went.filter(w => w.t > ack);
      if (left.length < this.pick().went.length) { if (left.length) this.pick().went = left; else delete this.pick().went; this.onPick(); }
    }
    const news = P.cleanWent(ok ? p.went : [], g => typeof g === 'string' && this.lib.store.constructor.validGroup(g)).filter(w => w.t > (this.lib.went[this.id] || 0));
    if (news.length) this.onWent(news);
    this.held.clear();
    this.bump();
    const pick = this.pick(), Store = this.lib.store.constructor;
    if (pick.take === false) { if (news.length) this.onPick(true); return; }
    const mineOnly = f => Object.keys(this.lib.files).some(k => {      // a page of this library's own in there?
      const n = this.lib.pageName(k);
      return n && this.lib.live(n) && (!f || this.lib.placeOf(n).toLowerCase() === f || this.lib.placeOf(n).toLowerCase().startsWith(f + '/')) && this.pageOn(n) !== true;
    });
    let grew = false;
    // an empty library where nothing was chosen yet becomes a copy; any other only syncs new pages when that is ticked in it
    if (this.peer.whole && pick.every === undefined && !Object.keys(pick.folders).length && !Object.keys(pick.pages).length && !mineOnly('')) {
      pick.every = true; grew = true;
    }
    const left = new Set((pick.went || []).map(w => w.f.toLowerCase()));      // renamed or removed here: it doesn't know yet
    for (const g of this.peer.folders) {
      if (typeof g !== 'string' || left.has(g.toLowerCase())) continue;
      if (!Store.validGroup(g) || P.folder(pick, g) !== undefined || mineOnly(g.toLowerCase())) continue;
      P.setFolder(pick, g, true);
      this.lib.addFolder(g);
      grew = true;
    }
    if (grew || news.length) { this.bump(); this.onPick(true); }
  }
}

module.exports = { Share };
