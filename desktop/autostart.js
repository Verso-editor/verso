'use strict';
/*
 * Preferences > "Start Verso with the computer": off until the user ticks it. The system's own list of start-up programs is
 * the only place this is kept, so turning it off there shows here too.
 *   Linux    <config>/autostart/verso-desktop.desktop, a file in the user's own folder
 *   Windows  the user's own start-up list (Electron's login item settings)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = 'verso-desktop.desktop', NAME = 'Verso';      // NAME: also in build/installer.nsh

const real = p => { try { return fs.realpathSync.native(p); } catch { return p; } };
const inside = (dir, file) => { const r = dir ? path.relative(real(dir), real(file)) : '..'; return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
/** What starts this copy of Verso: [program, ...arguments]. A portable .exe and an AppImage run from a temp folder: the
 *  file itself. Their variables are passed on to every program started from them, so they count only when this Verso
 *  really runs from there: else another app would be put on the list. */
function command({ env = process.env, exe = process.execPath, packaged, appPath, temp = os.tmpdir() }) {
  if (packaged && env.APPIMAGE && inside(env.APPDIR, exe)) return [env.APPIMAGE];
  if (packaged && env.PORTABLE_EXECUTABLE_FILE && inside(temp, exe)) return [env.PORTABLE_EXECUTABLE_FILE];
  return packaged ? [exe] : [exe, appPath];
}

/** The start-up file. systemd (KDE) and the desktops read escaped characters differently, so a path with one is refused. */
function entry(cmd) {
  if (cmd.some(w => /[\u0000-\u001f\u007f%\\"`$]/.test(w))) throw new Error('Verso is in a folder with a character in its name (such as % or $) that the system can’t start programs from');
  return ['[Desktop Entry]', 'Type=Application', 'Name=Verso', 'Comment=Opens Verso when you sign in (Preferences > Start Verso with the computer)',
    `TryExec=${cmd[0]}`,                 // Verso was removed: the system skips this file
    `Exec=${cmd.map(w => `"${w}"`).join(' ')}`, 'Terminal=false', ''].join('\n');
}

/** { supported, isOn(), set(on), repair() } for this computer. app: Electron's app; profile: Verso's own folder. */
function makeAutostart({ app, profile, platform = process.platform, env = process.env, exe = process.execPath, home = os.homedir() }) {
  const cmd = command({ env, exe, packaged: app.isPackaged, appPath: app.getAppPath() });
  /** Started with its own folders: the system would start it without them, on another library. */
  const check = () => {
    const own = ['VERSO_DATA', 'VERSO_PROFILE'].find(k => env[k]);
    if (own && !env.VERSO_AUTOSTART_DIR) throw new Error(`this Verso was started with ${own} set, and the system would start it without that, with other pages. Use File > Change library folder instead`);
  };
  if (platform === 'win32') {
    const item = { name: NAME, path: cmd[0], args: cmd.slice(1) };          // Electron quotes them itself
    const kept = path.join(profile, 'autostart.json');       // which program was put on the list, for repair()
    const before = () => { try { const p = JSON.parse(fs.readFileSync(kept, 'utf8')).path; return typeof p === 'string' ? p : ''; } catch { return ''; } };
    const starts = exe => !!app.getLoginItemSettings({ path: exe, args: item.args }).executableWillLaunchAtLogin;     // false when switched off in Task Manager
    return {
      supported: true,
      isOn() { return starts(cmd[0]) || (!!before() && starts(before())); },      // also when another copy is on the list: unticking takes it off
      set(on) {
        if (on) { check(); fs.writeFileSync(kept, JSON.stringify({ path: cmd[0] })); } else fs.rmSync(kept, { force: true });
        app.setLoginItemSettings({ ...item, openAtLogin: !!on, enabled: !!on });
      },
      /** The portable .exe of an older version was thrown away: start this one. */
      repair() {
        const old = before();
        if (old && !fs.existsSync(old) && starts(old)) this.set(true);
      },
    };
  }
  if (platform !== 'linux') return { supported: false, isOn: () => false, set() {}, repair() {} };
  const config = path.isAbsolute(env.XDG_CONFIG_HOME || '') ? env.XDG_CONFIG_HOME : path.join(home, '.config');
  const file = path.join(env.VERSO_AUTOSTART_DIR || path.join(config, 'autostart'), FILE);
  const read = () => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  const isOn = () => { const t = read(); return !!t && !/^(Hidden\s*=\s*true|X-GNOME-Autostart-enabled\s*=\s*false)\s*$/mi.test(t); };
  function set(on) {
    if (!on) { fs.rmSync(file, { force: true }); return; }
    const text = (check(), entry(cmd));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', text, { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }
  /** Turned on, but the program it starts is gone (an AppImage of an older version was thrown away): start this one. */
  function repair() {
    const old = /^TryExec=(.+)$/m.exec(read());
    if (old && isOn() && !fs.existsSync(old[1])) set(true);
  }
  return { supported: true, isOn, set, repair };
}

module.exports = { makeAutostart, command, entry, FILE };
