'use strict';
// Preferences > Start Verso with the computer. A throwaway folder stands in for the real start-up list.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { makeAutostart, command, entry, FILE } = require('../autostart');

const app = { isPackaged: true, getAppPath: () => '/opt/Verso/resources/app' };
const setup = (more = {}) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-auto-'));
  return { home, file: path.join(home, '.config', 'autostart', FILE), make: (m = {}) => makeAutostart({ app, platform: 'linux', env: {}, exe: '/opt/Verso/verso', home, ...more, ...m }) };
};

test('Linux: off until turned on, and off again leaves nothing behind', () => {
  const { file, make } = setup(), a = make();
  assert.equal(a.isOn(), false);
  a.repair();
  assert.ok(!fs.existsSync(file), 'starting Verso never turns it on');
  a.set(true);
  assert.ok(a.isOn());
  assert.match(fs.readFileSync(file, 'utf8'), /^Exec="\/opt\/Verso\/verso"$/m);
  a.set(false);
  assert.equal(a.isOn(), false);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
  a.set(false);
});

test('Linux: switched off in the system settings shows as off, and stays off', () => {
  for (const line of ['Hidden=true', 'X-GNOME-Autostart-enabled=false']) {
    const { file, make } = setup(), a = make();
    a.set(true);
    fs.appendFileSync(file, line + '\n');
    assert.equal(a.isOn(), false, line);
    make({ exe: '/new/verso' }).repair();
    assert.equal(a.isOn(), false, line);
  }
});

test('Linux: a program that is gone is replaced by this one; one that is still there is left alone', () => {
  const { home, file, make } = setup(), old = path.join(home, 'Verso-1.AppImage');
  fs.writeFileSync(old, '');
  const image = APPIMAGE => ({ env: { APPIMAGE, APPDIR: '/opt/Verso' } });
  make(image(old)).set(true);
  make(image('/x/Verso-2.AppImage')).repair();
  assert.ok(fs.readFileSync(file, 'utf8').includes('Verso-1'));
  fs.rmSync(old);
  make(image('/x/Verso-2.AppImage')).repair();
  assert.ok(fs.readFileSync(file, 'utf8').includes('Verso-2'));
});

test('the command: AppImage and portable .exe by their own file, an unpacked app with its folder', () => {
  const base = { exe: '/mnt/v/verso', packaged: true, appPath: '/a b', temp: '/tmp' };
  assert.deepEqual(command({ ...base, packaged: false, env: {} }), ['/mnt/v/verso', '/a b']);
  assert.deepEqual(command({ ...base, env: { APPIMAGE: '/v.AppImage', APPDIR: '/mnt/v' } }), ['/v.AppImage']);
  assert.deepEqual(command({ ...base, exe: '/tmp/x/Verso.exe', env: { PORTABLE_EXECUTABLE_FILE: '/v.exe' } }), ['/v.exe']);
});

test('started from another app’s AppImage or portable .exe, that app is never put on the list', () => {
  const base = { exe: '/opt/Verso/verso', appPath: '/a', temp: '/tmp' };
  for (const env of [{ APPIMAGE: '/other.AppImage', APPDIR: '/tmp/.mount_other' }, { APPIMAGE: '/other.AppImage' }, { PORTABLE_EXECUTABLE_FILE: '/other.exe' }]) {
    assert.deepEqual(command({ ...base, packaged: true, env }), ['/opt/Verso/verso']);
    assert.deepEqual(command({ ...base, packaged: false, env }), ['/opt/Verso/verso', '/a']);
  }
});

test('Linux: what could not start at sign-in is refused with the reason, and leaves nothing behind', () => {
  for (const bad of ['/100% notes/v', '/a\\b', '/a"b', '/$x', '/a\nExec=evil']) assert.throws(() => entry([bad]), /can’t start/, bad);
  for (const [more, why] of [[{ exe: '/100%/verso' }, /can’t start/], [{ env: { VERSO_DATA: '/mnt/notes' } }, /VERSO_DATA/], [{ env: { VERSO_PROFILE: '/p' } }, /VERSO_PROFILE/]]) {
    const { file, make } = setup();
    assert.throws(() => make(more).set(true), why);
    assert.ok(!fs.existsSync(file));
    make(more).set(false);
  }
});

const GENERATOR = '/usr/lib/systemd/user-generators/systemd-xdg-autostart-generator';
test('Linux: systemd’s own reader (KDE) takes the file, also with a space in the path', { skip: !fs.existsSync(GENERATOR) }, () => {
  const { home, make } = setup(), exe = path.join(home, 'my apps', 'verso'), out = path.join(home, 'units');
  fs.mkdirSync(path.dirname(exe)); fs.writeFileSync(exe, '#!/bin/sh\n', { mode: 0o755 }); fs.mkdirSync(out);
  make({ exe }).set(true);
  execFileSync(GENERATOR, [out, out, out], { env: { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CONFIG_DIRS: '/none', PATH: process.env.PATH }, stdio: 'ignore' });
  const unit = fs.readdirSync(out, { recursive: true }).find(f => /^app-verso.*\.service$/.test(f));
  assert.ok(unit, 'a unit was made');
  assert.match(fs.readFileSync(path.join(out, unit), 'utf8'), /^ExecStart=.*my apps\/verso/m);
});

test('Windows: uses the login items, believes Task Manager, and follows a new portable .exe', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-auto-')), old = path.join(profile, 'Verso-1.exe');
  fs.writeFileSync(old, '');
  let saved = null, launch = false;
  const win = { ...app, getLoginItemSettings: q => ({ executableWillLaunchAtLogin: launch && (!saved || q.path === saved.path) }), setLoginItemSettings: x => { saved = x; } };
  const make = exe => makeAutostart({ platform: 'win32', env: {}, exe, profile, app: win });
  assert.equal(make(old).isOn(), false);
  launch = true;
  assert.equal(make(old).isOn(), true);
  make('/new.exe').repair();
  assert.equal(saved, null, 'never turned on here');
  make(old).set(true);
  assert.deepEqual(saved, { name: 'Verso', path: old, args: [], openAtLogin: true, enabled: true });
  make('/new.exe').repair();
  assert.equal(saved.path, old, 'the old one is still there');
  assert.equal(make('/new.exe').isOn(), true, 'and shows as on, so it can be turned off');
  fs.rmSync(old);
  make('/new.exe').repair();
  assert.equal(saved.path, '/new.exe');
  makeAutostart({ platform: 'win32', env: {}, exe: '/e.exe', profile, app: { ...win, isPackaged: false } }).set(true);
  assert.deepEqual(saved.args, ['/opt/Verso/resources/app'], 'Electron adds the quotes');
  make('/new.exe').set(false);
  assert.equal(saved.openAtLogin, false);
  assert.ok(!fs.existsSync(path.join(profile, 'autostart.json')));
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8'), /CurrentVersion\\Run" "Verso"/);
});
