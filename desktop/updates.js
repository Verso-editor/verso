'use strict';
/*
 * "Check for updates": asks GitHub for the newest published Verso release and says whether it is newer
 * than this app. It only tells: the user downloads and installs it. Nothing is sent but the request
 * itself (GitHub sees the computer's internet address). The start-up check is off until the user turns
 * it on (updates.json in the app's profile), and then runs at most once a day.
 */
const fs = require('fs');
const path = require('path');

const API = 'https://api.github.com/repos/Verso-editor/verso/releases/latest';
const RELEASES = 'https://github.com/Verso-editor/verso/releases';
const DAY = 24 * 60 * 60 * 1000;
const MAX_NOTES = 1200;

/** "v2.3.1" / "2.3.1" -> [2, 3, 1]; anything else (pre-releases too) -> null. */
function parseVersion(s) {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(String(s || '').trim());
  return m ? m.slice(1).map(Number) : null;
}
/** True when version `a` is newer than `b`. */
function isNewer(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Release notes as plain, short text for a dialog. */
function plainNotes(body) {
  let t = String(body || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')   // control + direction marks
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (t.length > MAX_NOTES) t = t.slice(0, MAX_NOTES).replace(/\s+\S*$/, '') + ' …';
  return t;
}

/**
 * Ask GitHub. Resolves to { status: 'newer' | 'current' | 'none', latest, notes, url }; rejects with a
 * plain-words Error when GitHub can't be reached. `fetch` is passed in (Electron's net.fetch; tests fake it).
 */
async function check({ current, fetch, timeoutMs = 15000 }) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  let res, r;
  // the time limit covers the whole answer, body included: a stalled body must not hang the check
  try {
    try {
      res = await fetch(API, { signal: ctl.signal, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Verso-desktop' } });
    } catch (e) {
      throw new Error(ctl.signal.aborted ? 'GitHub did not answer in time' : 'could not reach GitHub (are you online?)');
    }
    if (res.status === 404) return { status: 'none', url: RELEASES };   // nothing published yet
    if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? 'GitHub asked to wait: try again later' : `GitHub answered ${res.status}`);
    try {
      r = await Promise.race([res.json(), new Promise((_, no) => {
        if (ctl.signal.aborted) no(new Error('timeout'));
        ctl.signal.addEventListener('abort', () => no(new Error('timeout')), { once: true });
      })]);
    } catch {
      throw new Error(ctl.signal.aborted ? 'GitHub did not answer in time' : 'GitHub sent something unexpected');
    }
  } finally { clearTimeout(t); }
  const latest = String(r.tag_name || '').replace(/^v/, '');
  if (!parseVersion(latest)) throw new Error('GitHub sent something unexpected');
  // only ever open Verso's own release pages from here
  return { status: isNewer(latest, current) ? 'newer' : 'current', latest, notes: plainNotes(r.body), url: releasePage(r.html_url) };
}

/** GitHub's link to the release, only if it really is one of Verso's release pages (after ../ is resolved). */
function releasePage(link) {
  try {
    const u = new URL(String(link));
    if (u.protocol === 'https:' && u.host === 'github.com' && u.pathname.startsWith('/Verso-editor/verso/releases/') && !u.username && !u.password) return u.href;
  } catch { /* not a URL */ }
  return RELEASES;
}

// --------------------------------------------------------------- settings
const file = profile => path.join(profile, 'updates.json');
function loadSettings(profile) {
  try {
    const s = JSON.parse(fs.readFileSync(file(profile), 'utf8'));
    return { auto: s.auto === true, last: Number(s.last) || 0 };
  } catch { return { auto: false, last: 0 }; }
}
function saveSettings(profile, s) {
  fs.mkdirSync(profile, { recursive: true });
  const tmp = `${file(profile)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ auto: !!s.auto, last: Number(s.last) || 0 }));
  fs.renameSync(tmp, file(profile));
}
/** Should the start-up check run now? */
const dueAtStart = (s, now = Date.now()) => s.auto && (now - s.last >= DAY || s.last > now);

module.exports = { check, isNewer, parseVersion, plainNotes, loadSettings, saveSettings, dueAtStart, API, RELEASES };
