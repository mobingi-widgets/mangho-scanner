// 망호 스캐너 - Electron shell. Reads the 에반 gallery's 🐳 망호 tab once a minute
// (scanner.js) and lays the newest posts over the Mabinogi Mobile window.
//
// Overlay rules (the same as the 주간 납품 overlay in this workspace):
// - Sits on the game window (right edge by default) and follows it when it moves.
// - Always on top; never takes keyboard focus from the game.
// - Click-through except over the pills and the list (the page reports hovering them).
// - Sync state, position, show mode, opacity and quit live in the ☰ menu; when
//   something is wrong the ☰ turns into a red ⚠.
// - No game window for 3 s -> an ordinary window (window-app mode) until it is back.
// The game itself is never touched: the window tracker (gamewin.ps1) only asks
// Windows where the game's window is.
// The README demo puts nothing on the user's screen: every window offscreen, never shown, no tray icon
// (src/shared/offscreen.js, user 2026-11-29) - before anything here or in src/shared takes BrowserWindow
if (process.env.MANGHO_DEMO) require('./shared/offscreen').install();
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
// the program's folders: src/ (this file and the program's own pages), src/shared/ (the copies every overlay
// shares), assets/ (icons, sounds), the program root above them (package.json, docs/, node_modules)
const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'assets');
const scanner = require('./scanner');
const dockLib = require('./shared/dock');
// the left button and Esc during a drag (user 2026-12-01: a release over the game never reached the overlay) -
// gamewin.ps1 reads them while asked ("keys on" / "keys off" on its stdin)
// the game back in front after a drag (the catcher took the focus) - gamewin.ps1 "front"
const refocus = require('./shared/dragkeys').refocus({
  front: () => game && game.front === 'game',
  ask: () => { if (!tracker.proc || !tracker.proc.stdin || !tracker.proc.stdin.writable) return false; tracker.proc.stdin.write('front\n'); return true; },
});
const dragKeys = require('./shared/dragkeys').create({
  send: (on) => { if (tracker.proc && tracker.proc.stdin && tracker.proc.stdin.writable) tracker.proc.stdin.write(on ? 'keys on\n' : 'keys off\n'); },
});
// the 2 s raise, only where the order is wrong (user 2026-12-01: the flicker - shared/zorder.js; gamewin.ps1 "zorder")
const zorder = require('./shared/zorder').create({
  ask: (id, hwnds) => { if (!tracker.proc || !tracker.proc.stdin || !tracker.proc.stdin.writable) return false; tracker.proc.stdin.write(`zorder ${id} ${hwnds.join(',')}\n`); return true; },
});
const ctxLib = require('./shared/ctxmenu');
const updater = require('./shared/updater');
const consent = require('./shared/consent');
const toastLib = require('./shared/toast-ui');
const applogLib = require('./shared/applog');
const applogUiLib = require('./shared/applog-ui');
const placeLib = require('./shared/place');
const hitpoll = require('./shared/hitpoll');
const lockLib = require('./shared/lock');
const trayState = require('./shared/tray-state');
const nogameLib = require('./shared/nogame');
const autostartLib = require('./shared/autostart');
const authorsLib = require('./authors-store');
const authorsUiLib = require('./authors-ui');

// The notice (이용 안내, notice.html - its <meta name="notice-version"> is the version): nothing
// starts - no gallery reads, no window tracking, no update check - until it is agreed to.
const NOTICE_TITLE = '망호 스캐너 — 이용 안내';
let starting = true;                   // the notice may be the only window for a while: do not quit then

// ------------------------------------------------------------------- updates
// From the GitHub releases of mobingi-widgets/mangho-scanner: update-ui.js (the window, the
// steps, after Scouter Lite's flow) on updater.js (signed, strictly newer only). Never installs
// or restarts by itself (user, 2026-11-27: they are in the game). Installing swaps resources\app
// of the built exe; a source run (npm start) only reports.
let uui = null;
// A developer's copy (a git checkout or worktree - a .git here): no updates at all, nothing written to the settings
// it shares with the installed copy (user 2026-11-29; update-ui.js). The README pictures (MANGHO_DEMO, a settings
// folder of their own) show the installed copy's ☰.
const DEV = fs.existsSync(path.join(ROOT, '.git')) && !process.env.MANGHO_DEMO;
function makeUpdateUi() {
  return require('./shared/update-ui').create({
    dir: ASSETS, repo: 'mangho-scanner', app: 'mangho-scanner', version: app.getVersion(), title: '망호 스캐너',
    userData: app.getPath('userData'), dev: () => DEV,
    canInstall: () => app.isPackaged && !DEV,
    stageRoot: () => path.join(process.resourcesPath, '.update'),
    previousDir: () => path.join(process.resourcesPath, '.update', 'previous'),
    installOpts: () => ({ appDir: path.join(process.resourcesPath, 'app'), keep: [], launch: process.execPath, launchCwd: path.dirname(process.execPath),
      // hidden for want of a game: the restart stays hidden too (a quiet start) - no window popping up at night
      launchArgs: autoHidden() ? autostartLib.FLAG : '' }),
    cfg: () => cfg, saveCfg, near: () => gameAnchor(),
    // results and "x.y.z로 업데이트됨" go to the toast window; with toasts off (or below the level) the pill
    page: (m) => { if (m.type !== 'update-toast' || !notify(updateToast(m))) toPage(m); },
    quit: () => app.quit(),
    zoom: () => baseZoom,                  // the update window reads at the overlay's text size
  });
}

const EVERY_MS = 60 * 1000;      // one scan a minute (user)
// Scans start at least this far apart, whatever asks (user 2026-11-28): the minute, 지금 스캔, back from
// 숨김, 잠망호 표시 out of 숨김, the game window coming back. One asked for sooner waits for it (requestScan).
const SCAN_GAP_MS = 10 * 1000;
const APP_AFTER_MS = 3000;       // the game window must be gone this long (loading screens blink; nogame.js)
const REF_GAME_HEIGHT = 680;     // DIP height the CSS sizes were set for; larger game windows zoom up
// Right side by default (the left is taken by the 주간 납품 overlay): below the quest
// tracker (it reaches ~35% with five quests) and left of the column of context
// buttons on the right edge (gather / ASSIST, ~80 DIP wide), so it never covers them.
const POS = { left: { dx: 8, fy: 0.24 }, right: { dx: 88, fy: 0.37 } };
// width = the whole window: since 1.5.1 that includes the width bar's own 8px strip beside the
// list (style.css), so the default and every saved width got 8 more - the list keeps its width
const WIDTH_STRIP = 8;
// v3 (1.7.0): the window is the area the user set (dock.areaRect) - align + dx + width + fy +
// maxH as before describe it with the content at its top (valign 'top'), the same picture as
// the content-sized window had; fyb = its bottom edge once the content sits at the bottom
// v4 (the position, user 2026-12-01 - dock.js): dock (top | bottom | left | right | null = free) + m + cx; an older
// setting is turned into it once the game window is found (place() -> dock.migrate: the same rectangle)
// width 300 (1.8.0, user 2026-11-27): a new install shows 작성자 = 닉(코드), and at 258 the titles were cut
// short; a saved width stays as it is. Double-click on the width bar = this width.
const DEFAULTS = { width: 292 + WIDTH_STRIP, align: 'right', ...POS.right, valign: 'top', fyb: 0.9, show: 'always', opacity: 1, expanded: true, nickMode: 'code', tab: 'normal', role: 'all', scale: 100, text: 100, subs: 'tab', newAlert: false, newSoundVol: 0, lockShrink: false, v: 4,
  // the column heads of the list (user 2026-11-28): 작성자 = 코드 and back to nickPrev (닉 | 닉(코드)); 시간 = 47m
  nickPrev: 'code', ageShort: false,
  // (user 2026-11-28) 게임 창을 찾지 못할 때 [숨김 | 창] (nogame.js) · 부팅 시 자동 실행 (autostart.js)
  noGame: 'hide', autostart: false,
  // toasts (1.6.0, as in 주간 납품): pos = top | center | bottom of the game window, min = the least level shown
  toast: { on: true, pos: 'top', min: 'info' } };
// 작성자 칸 (user 2026-11-27): off | nick | code = 닉(코드) - the id of a 반고닉, the IP prefix of a 유동 |
// codeonly = 코드 (user 2026-11-28): only the code, a 고닉's id too (the kind's picture stays). A click on the
// list's 작성자 head goes to 코드 and back to the mode before it (cfg.nickPrev: nick or code).
const NICK_MODES = ['off', 'nick', 'code', 'codeonly'];
const NICK_BACK = ['nick', 'code'];
const NO_GAME = ['hide', 'window'];
// 잠망호 표시 (user 2026-11-27): show = 표시 (in the 망호 tab) | tab = 따로 표시 (their own tab, the
// default - as before) | hide = 숨김 (left out of the scan: no body or comments read, not counted)
const SUB_MODES = ['show', 'tab', 'hide'];
// 배율 % and 글자 % (user 2026-11-27, 1.9.0 - people play at different in-game UI scales):
// - 배율 (cfg.scale) times the zoom that follows the game window's size; every window of this
//   program takes it (overlay, tooltip, menu, toasts, update window, notice, 차단·메모 관리)
// - 글자 (cfg.text) only the reading text of the list and the tooltip (--text in style.css and
//   tip.html): icons, bars, padding and the width stay; rows grow, so the area shows fewer
// Until 1.8.x one setting, 글자 작게/중간/크게 = 배율 85/100/120 % - it becomes 배율 90/100/120 (loadCfg).
const SCALE = { min: 70, max: 150, step: 10 };
const TEXT = { min: 80, max: 150, step: 10 };
// 새 망호 소리 음량 % (user 2026-11-27, 1.11.1): 0 = 음소거 (no sound at all), gain = % / 100
const SOUND_VOL = { min: 0, max: 100, step: 10 };
const FONT_TO_SCALE = { small: 90, mid: 100, large: 120 };
// -> v on the range's steps, within it; nothing usable (missing, empty, not a number) = def
const stepped = (v, r, def) => {
  const n = v == null || v === '' ? NaN : Math.round(Number(v) / r.step) * r.step;
  return Number.isFinite(n) ? Math.max(r.min, Math.min(r.max, n)) : def;
};
const WIDTH_MAX_OF_GAME = 0.4;   // the width bar stops at 40% of the game window

let win = null;
let tray = null;
let tipWin = null;
let quitting = false;
let game = { found: false };
let tracker = { proc: null, error: '', dead: false };
let height = 120;
let baseZoom = 1;   // the zoom at the user's own 배율 (toasts, the update window, the notice - not shrunk)
let zoom = 1;
let appMode = false;
let noGame = null;                // nogame.js: what to do while the game window cannot be found (auto-hide)
let autostart = null;             // autostart.js: 부팅 시 자동 실행
let interactive = false;          // the window takes the mouse right now (hitpoll.js decides)
let hits = null;                  // hitpoll.js
let lock = null;                  // lock.js (잠금)
let lastHits = null;              // the page's last rectangles (README shots check them)
let sizing = false;               // the height line at the bottom is being dragged
let room;

const CFG_PATH = () => path.join(app.getPath('userData'), 'overlay.json');
let cfg = DEFAULTS;
let cfgOlder = false;              // the settings file is from an older version (loadCfg)
function loadCfg() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(CFG_PATH(), 'utf8')); } catch { /* first run */ }
  const c = { ...DEFAULTS, ...saved, toast: { ...DEFAULTS.toast, ...(saved.toast || {}) }, v: DEFAULTS.v };
  // 1.4.0 and before: 작성자 닉 on/off; 1.6.1 and before: 겹칠 때 ('dup' - it counted a 고닉 writing
  // twice as two) - both now 닉(코드)
  if (!saved.nickMode && 'nick' in saved) c.nickMode = saved.nick ? 'code' : 'off';
  if (c.nickMode === 'dup') c.nickMode = 'code';
  if (!NICK_MODES.includes(c.nickMode)) c.nickMode = 'code';
  if (c.nickPrev !== 'nick') c.nickPrev = 'code';      // NICK_BACK: 닉 or 닉(코드)
  c.ageShort = c.ageShort === true;
  if (c.noGame !== 'window') c.noGame = 'hide';         // NO_GAME (a new install and 1.12.0 settings: 숨김)
  c.autostart = c.autostart === true;
  // 1.5.0 and before (v1): no strip for the width bar yet
  if ((saved.v || 1) < 2 && typeof saved.width === 'number') c.width = saved.width + WIDTH_STRIP;
  // 1.6.x and before (v2): no area yet - the same fields are the area, content at its top
  if ((saved.v || 1) < 3) c.valign = 'top';
  cfgOlder = Object.keys(saved).length > 0 && (saved.v || 1) < DEFAULTS.v;     // written once in the new form
  if (c.valign !== 'bottom') c.valign = 'top';
  if (saved.scale == null && saved.font) c.scale = FONT_TO_SCALE[saved.font] || 100;    // 1.8.x 글자 -> 배율
  c.scale = stepped(c.scale, SCALE, 100);
  c.text = stepped(c.text, TEXT, 100);
  // 잠금 때 [그대로 | 작게 | 매우 작게]: false | true | 'tile' (true kept its 1.10.0 meaning); off unless turned on
  c.lockShrink = c.lockShrink === true || c.lockShrink === 'tile' ? c.lockShrink : false;
  c.newAlert = c.newAlert === true;                 // 새 망호 알림: off unless turned on
  // 새 망호 소리 음량 (1.11.1): 1.11.0's 켬 was the fixed 0.7 -> 70 (sounds the same), 끔 / none -> 0 (음소거,
  // the default); the old key goes - the file is written once in the new form
  if (saved.newSoundVol == null && 'newSound' in saved) { c.newSoundVol = saved.newSound === true ? 70 : 0; cfgOlder = true; }
  c.newSoundVol = stepped(c.newSoundVol, SOUND_VOL, 0);
  delete c.newSound;
  delete c.font;
  if (!SUB_MODES.includes(c.subs)) c.subs = 'tab';
  if (c.subs !== 'tab' && c.tab === 'sub') c.tab = 'normal';     // that tab is not there
  delete c.nick;
  return c;
}
function saveCfg(patch) {
  cfg = { ...cfg, ...patch };
  try { fs.writeFileSync(CFG_PATH(), JSON.stringify(cfg)); } catch { /* not fatal */ }
}

// MANGHO_SHOT=<png>: save screenshots after the first scan, then quit (layout check)
// It uses its own settings folder, so the states it clicks through are not saved as the user's.
const SHOT = process.env.MANGHO_SHOT;
let shotDone = false;
// MANGHO_DEMO=<dir>: the README screenshots (docs/img) from docs/demo-posts.json - see demoShots().
const DEMO = process.env.MANGHO_DEMO;
if (DEMO) app.setPath('userData', path.join(require('os').tmpdir(), 'mangho-scanner-demo'));
else if (SHOT) app.setPath('userData', path.join(require('os').tmpdir(), 'mangho-scanner-shot'));
// MANGHO_USER_DATA=<dir>: run with a settings folder of its own (tests next to an installed copy)
else if (process.env.MANGHO_USER_DATA) app.setPath('userData', process.env.MANGHO_USER_DATA);
// Chromium's native window occlusion: a window it takes for covered stops drawing. It counts a per-pixel layered
// window that takes the mouse as opaque - the ☰ menu's full-screen click catcher (ctxmenu.js) is one - so with the
// menu open the overlay was "covered": a 배율 step resized it and nothing was drawn; it came back when the menu
// closed (the user's report 2026-11-28, read from the screen by 운영담당). Off, always (it also keeps the demo's
// pictures independent of what else is on screen). Hidden windows still do not draw. Any other feature to disable
// goes into this one comma list: appendSwitch twice does not merge.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// MANGHO_GAME_RECT=x,y,w,h (screen px), only with MANGHO_USER_DATA: a stand-in game window for
// tests (the area's placement) - no window tracker, no gallery reads, no update checks
const FAKE_GAME = process.env.MANGHO_USER_DATA ? process.env.MANGHO_GAME_RECT || '' : '';

function toPage(obj) {
  if (win && !win.isDestroyed()) win.webContents.send('feed', obj);
}

// -------------------------------------------------------------------- scanning

const state = scanner.createState(cfg.source);
// startedAt: the last start (SCAN_GAP_MS); pending: the one scan waiting for the gap; baseline: the next scan
// only sets what is known - no 새 망호 alerts (the first after an auto-hide)
const scan = { last: null, okAt: 0, fails: 0, error: '', busy: false, timer: null, nextAt: 0, paused: false, startedAt: 0, pending: null, baseline: false };

// A scan the user asked for (☰ / tray → 지금 스캔; user 2026-11-27: a pressed button must not look
// dead): one toast that says it runs and then turns into how it went. With toasts off (or below the
// chosen level) the same lines go to the bubble under the ☰. Automatic scans stay silent.
let manualScan = null;                 // { toast: shown as a toast (else the bubble) } while one is asked for
function scanSay(text, level, sec, log) {
  if (manualScan && manualScan.toast) notify({ id: 'scan-now', text, level, sec, by: '스캐너', log });
  else toPage({ type: 'update-toast', text, level, sec });
}
const HIDDEN_SAYS = '숨긴 동안은 스캔하지 않습니다';
function scanNow() {
  if (hiddenNow()) {                   // hidden = no scans (nobody is looking)
    if (!notify({ id: 'scan-now', text: HIDDEN_SAYS, level: 'warn', by: '스캐너' })) toPage({ type: 'update-toast', text: HIDDEN_SAYS, level: 'warn', sec: 3 });
    return;
  }
  manualScan = { toast: notify({ id: 'scan-now', text: '스캔 중…', level: 'info', sec: 60, by: '스캐너' }) };
  if (!manualScan.toast) toPage({ type: 'update-toast', text: '스캔 중…', level: 'info', sec: 30 });
  // one already running (the minute's own) answers instead; within SCAN_GAP_MS of the last start this one
  // waits - "스캔 중…" a few seconds longer, then "스캔 완료 · 새 글 N" as always
  if (!scan.busy) requestScan();
}

// Every scan is asked for here (user 2026-11-28): within SCAN_GAP_MS of the last start it waits. However
// often it is asked meanwhile - 지금 스캔 pressed again and again, the tray toggled, 잠망호 표시 switched - one
// scan starts when the gap is up (not dropped: 잠망호 표시 out of 숨김 right after a scan would leave that tab
// empty for a minute). No message about the wait. The minute stays: the next is due 60 s after a start.
function requestScan() {
  const wait = scan.startedAt + SCAN_GAP_MS - Date.now();
  if (wait > 0) {
    if (!scan.pending) scan.pending = setTimeout(() => { scan.pending = null; requestScan(); }, wait);
    return;
  }
  runScan();
}

async function runScan() {
  clearTimeout(scan.timer);
  scan.timer = null;
  if (hiddenNow() && !SHOT) {          // nobody is looking: paused (showing again asks for one)
    clearTimeout(scan.pending);
    scan.pending = null;
    if (manualScan) { scanSay(HIDDEN_SAYS, 'warn', 3); manualScan = null; }
    scan.paused = true;
    pushProblems();
    return;
  }
  scan.paused = false;
  if (scan.busy) return;
  if (Date.now() < scan.startedAt + SCAN_GAP_MS) { requestScan(); return; }   // (only ever through requestScan)
  clearTimeout(scan.pending);           // this is the one that was waiting
  scan.pending = null;
  scan.busy = true;
  toPage({ type: 'busy', on: true });
  const started = Date.now();
  scan.startedAt = started;
  const seen = new Set(((scan.last && scan.last.posts) || []).map((p) => p.no));
  const first = !scan.last;                         // since the app started: everything would be new
  const baseline = first || scan.baseline;          // ...or back from an auto-hide: only what is there now
  const subsWereHidden = !!scan.subsHidden;          // their 잠망호 were never read: not news now
  try {
    scan.subsHidden = cfg.subs === 'hide';
    const snap = await scanner.scan(state, { kinds: cfg.subs === 'hide' ? ['normal'] : ['normal', 'sub'] });
    if (scan.fails >= 2) logLine('info', '갤러리', '갤러리를 다시 읽음', `${scan.fails}회 실패 뒤`);
    Object.assign(scan, { last: snap, okAt: Date.now(), fails: 0, error: snap.commentError ? `댓글 — ${snap.commentError}` : snap.bodyError ? `본문 — ${snap.bodyError}` : '' });
    toPage({ type: 'snapshot', ...withAuthors(snap) });
    if (SHOT && !shotDone) takeShots();
    if (manualScan) {
      const fresh = snap.posts.filter((p) => !seen.has(p.no) && !(authors && authors.hidden(p))).length;   // 차단 is not news
      scanSay(fresh ? `스캔 완료 · 새 글 ${fresh}` : '스캔 완료 · 새 글 없음', 'info', 3);
    } else if (!baseline) alertNew(snap, seen, subsWereHidden);   // (지금 스캔 says 새 글 itself)
    scan.baseline = false;
  } catch (e) {
    scan.fails += 1;
    scan.error = String((e && e.message) || e);
    // the error in 앱 로그 (a status code or "형식이 바뀜" - never what a post says), plain words on the screen
    const entry = logLine('warn', '갤러리', '갤러리를 읽지 못했습니다', scan.error);
    if (manualScan) scanSay('스캔 실패', 'warn', 6, entry ? entry.id : null);
  } finally {
    manualScan = null;
    scan.busy = false;
    toPage({ type: 'busy', on: false });
    scan.nextAt = started + EVERY_MS;
    scan.timer = setTimeout(requestScan, Math.max(1000, scan.nextAt - Date.now()));
    pushProblems();
  }
}

// ------------------------------------------------------------------ problems

function ago(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s}초` : s < 3600 ? `${Math.floor(s / 60)}분` : `${Math.floor(s / 3600)}시간`;
}

// Problems in plain words (user 2026-11-29: no error text for people - it goes to 앱 로그, and the toast gets 🪶)
function problems() {
  const out = [];
  if (scan.fails >= 2) out.push(`갤러리를 읽지 못했습니다 (${scan.fails}회 연속)`);
  else if (scan.okAt && Date.now() - scan.okAt > 3 * EVERY_MS && !scan.paused) out.push(`스캔 멈춤 (${ago(scan.okAt)} 전이 마지막)`);
  if (tracker.dead) out.push('게임 창 추적이 멈췄습니다');
  return out;
}
// what a problem line leaves out, for 앱 로그 (none: no 🪶)
function problemDetail(p) {
  if (p.startsWith('갤러리를 읽지')) return scan.error;
  if (p.startsWith('게임 창 추적')) return `게임 창 추적(gamewin.ps1)이 시작하자마자 끝남 · 30초마다 다시 시도\n${tracker.error || 'PowerShell 실행 실패'}`;
  return '';
}

let lastProblems = '';
let knownProblems = new Set();
// the same problem with a new count or time ("스캔 실패 3회 연속", "(5분 전이 마지막)") is not new
function problemKey(p) {
  return p.split(' — ')[0].replace(/\s*\(.*$/, '').replace(/\d+/g, '#');
}
// The tray icon says the state (tray-state.js): grey = hidden by the user, a red dot = a problem
let trayUi = null;
function updateTray() {
  if (trayUi) trayUi.update({ hidden: hiddenNow(), why: cfg.show !== 'hidden' && autoHidden() ? '게임 없음' : '', problem: (problems()[0] || '').split(' — ')[0] });
}

function pushProblems() {
  const list = problems();
  const key = JSON.stringify(list);
  if (key !== lastProblems) {
    lastProblems = key;
    toPage({ type: 'problems', list });
    updateTray();
    // a problem that just appeared also gets a toast (the ⚠ on the ☰ stays until it is gone), its detail in 앱 로그
    for (const p of list) {
      if (knownProblems.has(problemKey(p))) continue;
      const detail = problemDetail(p);
      const e = logLine(p.startsWith('게임 창') ? 'error' : 'warn', p.startsWith('게임 창') ? '게임 창 추적' : '갤러리', p, detail);
      notify({ text: p, level: 'warn', by: '스캐너', log: e && detail ? e.id : null });
    }
    knownProblems = new Set(list.map(problemKey));
  }
}

// ------------------------------------------------------------------- 앱 로그
// applog.js: <settings>\logs\YYYY-MM-DD.jsonl, 30 days; ☰ → 앱 로그 보기 (applog-ui.js), and a 🪶 toast opens it there.
// Nothing from the gallery goes in - no nick, code, IP or title: error texts, status codes, post numbers at most.
let applog = null;
let logUi = null;
function appLog() {
  if (!applog) applog = applogLib.create({ dir: path.join(app.getPath('userData'), 'logs'), app: 'mangho-scanner', version: app.getVersion(), dev: DEV });
  return applog;
}
function logLine(level, src, msg, detail) {
  try { return appLog().log(level, src, msg, detail); } catch { return null; }
}
function logCard(id) {
  if (!logUi) logUi = applogUiLib.create({ log: appLog(), title: '망호 스캐너', zoom: () => baseZoom, near: () => gameAnchor() });
  logUi.open(id);
}
// an update toast in plain words: a failed check's error text goes to 앱 로그 (🪶), warnings are logged as they are
function updateToast(m) {
  const failed = /^업데이트 확인 실패: ([\s\S]*)$/.exec(m.text || '');
  if (failed) {
    const e = logLine('warn', '업데이트', '업데이트를 확인하지 못했습니다', failed[1]);
    return { text: '업데이트를 확인하지 못했습니다', level: m.level, sec: m.sec, by: '업데이트', log: e ? e.id : null };
  }
  if (m.level === 'warn') logLine('warn', '업데이트', m.text);
  return { text: m.text, level: m.level, sec: m.sec, by: '업데이트' };
}

// ------------------------------------------------------------------- toasts
// toast-ui.js (1.6.0, user 2026-11-27): the same source as 주간 납품's toasts, but its own window
// and settings at run time - nothing shared with the other program while running. Update results,
// "x.y.z로 업데이트됨" / rollback, and a problem that just appeared. Not the posts (not asked for).
let toast = null;
const gameVisible = () => !!game.found && !game.minimized;
// -> shown or kept for later; false = toasts are off or below the chosen level
function notify(m) {
  return toast ? toast.notify(m) : false;
}

// ------------------------------------------------------------------- copying
// 망호 글 복사 (user 2026-11-27, 1단계): a click on the author cell copies the writer, on the 🔒 the
// party password; a right-click on a line offers the same in a menu. The clipboard is written here
// - the page only says which post (its number, from the last scan) and what.
const postByNo = (no) => (scan.last ? scan.last.posts.find((x) => x.no === Number(no)) : null);
// what the writer copies - the one place that decides (2단계: the user's memo first, then the nick)
function writerCopy(p) {
  const memo = authors ? authors.memo(p) : '';
  return memo ? { what: '메모', text: memo } : { what: '닉네임', text: p.nick };
}
// 새 망호 알림 [끔 | 켬] (user 2026-11-27, 1.9.0; off for everyone until turned on): an automatic scan's
// posts not in the scan before that are 모집 중 - not 출항, not 20분+, not 직군 다름 (내 직군), not by a writer
// the user blocked, no 잠망호 while they are hidden (the page's stateOf decides the same for its colours).
const NEW_STALE_MS = 20 * 60 * 1000;
function newRecruits(posts, seen, { now, role, blocked, noSub }) {
  return posts.filter((p) => !seen.has(p.no)
    && !p.departed
    && !(p.t && now - p.t >= NEW_STALE_MS)
    && !(role && role !== 'all' && Array.isArray(p.roles) && p.roles.length > 0 && !p.roles.includes(role))
    && !(blocked && blocked(p))
    && !(noSub && p.kind === 'sub'));
}
// The toast of one kind (the user's layout): "[icons] 새 망호 [icons]" over the newest title (cut with …
// at the toast's width); several: "새 망호 3개" over "{title} 외 2"; all titles in its tooltip.
// -> { two: the two-line toast, one: the same in one line }
const NEW_KIND = { normal: { name: '새 망호', icon: 'whale' }, sub: { name: '새 잠망호', icon: 'submarine' } };
function newPostToast(kind, list) {
  const k = NEW_KIND[kind] || NEW_KIND.normal;
  const head = list.length === 1 ? k.name : `${k.name} ${list.length}개`;
  const sub = list.length === 1 ? list[0].title : `${list[0].title} 외 ${list.length - 1}`;
  const common = { level: 'action', sec: 8, by: '스캐너', detail: list.map((p) => `· ${p.title}`).join('\n') };
  return { two: { ...common, text: head, icon: k.icon, sub }, one: { ...common, text: `${head} · ${sub}` } };
}
// One toast per kind (ids new-normal / new-sub), each changing in place while it is up. Level 'action': the
// user asked for these, so no 알림 등급 setting filters them out (they still expire, 8 s). While the game is
// not on screen they go without an id, in one line: the toast window keeps them for its summary line when the
// game is back (a toast with an id is never kept) - and one line is what that summary can quote.
// 새 망호 소리 (user 2026-11-27, 1.11.0; 음량 % since 1.11.1 - 0 = 음소거, the default): one short sound
// (sounds/new-mangho.ogg, the page plays it at cfg.newSoundVol / 100) when a 새 망호 toast first appears - not
// when a toast still up changes in place (one of its kind shown within NEW_TOAST_MS), not for what waited while
// the game was off screen (that comes back as one summary - stale by then), at most once a NEW_SOUND_GAP_MS, once
// for both kinds. Only with 새 망호 알림 on and toasts shown (notify says whether it was).
const NEW_TOAST_MS = 8 * 1000;               // newPostToast's sec
const NEW_SOUND_GAP_MS = 60 * 1000;
const newShownUntil = { normal: 0, sub: 0 };
let newSoundAt = -Infinity;
function alertNew(snap, seen, subsWereHidden) {
  if (!cfg.newAlert) return;
  const now = Date.now();
  const list = newRecruits(snap.posts, seen, { now, role: cfg.role,
    blocked: (p) => !!(authors && authors.hidden(p)), noSub: cfg.subs === 'hide' || subsWereHidden });
  const onScreen = gameVisible();
  let fresh = false;
  for (const kind of ['normal', 'sub']) {
    const posts = list.filter((p) => (p.kind || 'normal') === kind);
    if (!posts.length) continue;
    const t = newPostToast(kind, posts);
    const shown = notify(onScreen ? { id: `new-${kind}`, ...t.two } : t.one);
    if (onScreen && shown) {
      if (now >= newShownUntil[kind]) fresh = true;
      newShownUntil[kind] = now + NEW_TOAST_MS;
    }
  }
  if (fresh && cfg.newSoundVol > 0 && now - newSoundAt >= NEW_SOUND_GAP_MS) {
    newSoundAt = now;
    toPage({ type: 'sound', name: 'new-mangho', gain: cfg.newSoundVol / 100 });
  }
}
// the ☰ / tray value changed: once at the new level, PREVIEW_MS after the last change (quick clicks = one play),
// stopping one still playing; 음소거 stops it. Not a 새 망호: the 60 s gap is neither checked nor started.
const PREVIEW_MS = 350;
let previewT = null;
function previewSound() {
  clearTimeout(previewT);
  if (!(cfg.newSoundVol > 0)) { toPage({ type: 'sound', name: 'new-mangho', stop: true }); return; }
  previewT = setTimeout(() => {
    if (cfg.newSoundVol > 0) toPage({ type: 'sound', name: 'new-mangho', gain: cfg.newSoundVol / 100, preview: true });
  }, PREVIEW_MS);
}

// -> { text ('' = nothing to copy), say }
function copyOf(p, what) {
  if (what === 'pw') {
    if (p.pw && p.pw.value) return { text: p.pw.value, say: '암호 복사함' };
    return { text: '', say: p.pw ? '암호는 귓속말로 받습니다' : '암호 없음' };
  }
  const w = what === 'nick' ? { what: '닉네임', text: p.nick } : writerCopy(p);
  return { text: w.text, say: `${w.what} 복사함 · ${w.text}` };
}
function copyPost(no, what) {
  const p = postByNo(no);
  if (!p) return;
  const c = copyOf(p, what);
  // the demo leaves the user's clipboard alone: what it would copy goes to a file (checked, not shown)
  if (c.text && DEMO) fs.appendFileSync(path.join(DEMO, 'copied.txt'), `${what}\t${c.text}\n`);
  else if (c.text) clipboard.writeText(c.text);
  // with toasts off a copy shows only on the page (✓ on the padlock, a brighter nick); nothing to
  // copy has no such mark, so that goes to the bubble under the ☰
  if (!notify({ id: 'copy', text: c.say, level: 'info', sec: 2, by: '스캐너' }) && !c.text) {
    toPage({ type: 'update-toast', text: c.say, level: 'info', sec: 3 });
  }
}
// a line's right-click menu - items as data: 2단계 (메모 복사 · 차단 · 메모 쓰기/고치기) adds its lines here
function postMenuItems(p) {
  const w = writerCopy(p);
  const items = [{ type: 'item', id: 'copy-writer', label: `${w.what} 복사하기 · ${w.text}` }];
  if (w.what === '메모') items.push({ type: 'item', id: 'copy-nick', label: `닉네임 복사하기 · ${p.nick}` });
  if (p.pw && p.pw.value) items.push({ type: 'item', id: 'copy-pw', label: '암호 복사하기' });
  // 2단계 (user 2026-11-27): 차단 - a 고닉 / 반고닉 by account, a 유동 by IP band (asks first) - and 메모
  const k = authors && authorsLib.keyOf(p);
  if (k) {
    const e = authors.get(k);
    const who = whoOf(p);
    items.push({ type: 'sep' },
      e && e.hidden ? { type: 'item', id: 'unblock', label: `${who} 차단 해제` } : { type: 'item', id: 'block', label: `${who} 차단` },
      { type: 'item', id: 'memo', label: `${who} 메모 ${e && e.memo ? '고치기' : '쓰기'}` });
  }
  items.push({ type: 'sep' }, { type: 'item', id: 'open', label: '글 열기' });
  // 1.11.0 (user 2026-11-27): a post with a 펌 / a link to a post of this gallery - its original (the 펌's first;
  // its age while the scanner tracks it): the original's own comments show only there
  if (p.ref) items.push({ type: 'item', id: 'open-src', label: p.ref.t ? `원글 열기 · ${ago(p.ref.t)} 전` : '원글 열기' });
  return items;
}
// the original's page - built here from the scanner's gallery and a number, never a URL from the post
function sourceUrl(p) {
  const no = p && p.ref ? String(p.ref.no) : '';
  return /^\d{1,12}$/.test(no) ? scanner.viewUrl(state.src, Number(no)) : null;
}
function postMenuAct(p, id) {
  if (id === 'copy-writer') copyPost(p.no, 'writer');
  else if (id === 'copy-nick') copyPost(p.no, 'nick');
  else if (id === 'copy-pw') copyPost(p.no, 'pw');
  else if (id === 'block' || id === 'unblock') blockWriter(p, id === 'block');
  else if (id === 'memo' && authorsUi) authorsUi.open({ edit: authorOf(p) });
  else if (id === 'open') shell.openExternal(p.url);
  else if (id === 'open-src') { const u = sourceUrl(p); if (u) shell.openExternal(u); }
  return false;
}

// ------------------------------------------------------------ 차단 · 메모
// 2단계 (user 2026-11-27): the user's own list (authors-store.js, authors.json) - per writer 차단 and
// a 메모 (e.g. the in-game name). Each post sent to the page carries both: a 차단 line counts as
// departed, fainter still, out of 모집 중 and of "새 글"; a memo shows in the author cell in place of
// the nick and is what a click copies. ☰ → 차단·메모 관리 = the list's window (authors-ui.js).
let authors = null;
let authorsUi = null;
function withAuthors(snap) {
  if (!authors || !snap || !snap.posts) return snap;
  return { ...snap, posts: snap.posts.map((p) => ({ ...p, memo: authors.memo(p), blocked: authors.hidden(p) })) };
}
// the writer as the list keeps it (what was seen when it was registered)
// how the 차단 · 메모 lines name a writer - as the author cell's 닉(코드) (user 2026-11-27, 1.8.1): a 고닉's
// nick is its own; a 반고닉 needs its id (nicks repeat); a 유동 is an IP band. 매니저 · 부매니저 follow
// their 고닉 / 반고닉 kind.
function whoOf(p) {
  const k = authorsLib.keyOf(p);
  if (!k) return p.nick;
  if (k.kind === 'ip') return `${p.nick}(${k.key}) 대역`;
  return p.member === 'fixed' ? p.nick : `${p.nick}(${k.key})`;
}
function authorOf(p) {
  const k = authorsLib.keyOf(p);
  return k ? { ...k, member: k.kind === 'ip' ? 'guest' : p.member || '', nick: p.nick } : null;
}
async function blockWriter(p, on) {
  const a = authorOf(p);
  if (!a || !authors) return;
  // a band hides other people of the same carrier too: the user says so first (a card of its own)
  if (on && a.kind === 'ip' && !(await authorsUi.confirmBand(a.key))) return;
  authors.set(a, { hidden: on, member: a.member, nick: a.nick });
  notify({ id: 'block', text: `${whoOf(p)} — ${on ? '차단했습니다' : '차단을 해제했습니다'}`, level: 'info', sec: 2, by: '스캐너' });
}
function startAuthors() {
  authors = authorsLib.create({ file: path.join(app.getPath('userData'), 'authors.json') });
  authorsUi = authorsUiLib.create({
    dir: __dirname, store: authors, title: '망호 스캐너', zoom: () => cfg.scale / 100,
    near: () => gameAnchor(),
  });
  // a change in the list shows at once (memo, 차단), not at the next scan
  authors.onChange(() => { if (scan.last) toPage({ type: 'snapshot', ...withAuthors(scan.last) }); });
  // a file it could not read was kept aside (authors.json.broken-…) and a new list started: said once
  if (authors.loadError()) setTimeout(() => notify({ text: '차단·메모 목록을 읽지 못해 새로 시작합니다 (예전 파일은 옆에 남김)', level: 'warn', by: '스캐너' }), 5000);
}

// ----------------------------------------------------------------- the agent window (user 2026-12-02)
// shared/agent.js: always on, 127.0.0.1 + a token. Read what the overlay shows (the posts as listed, the scan's state, the
// 차단 · 메모 list), ask for a scan, edit the list - what the ☰ and the list's window do. Inside mobingi-addon it registers
// with the host instead. Not in a test run (a picture or a stand-in game) unless MOBINGI_AGENT_DIR says where.
const agentLib = require('./shared/agent');
let agentCh = null;
let noticeNow = 0;
const KINDS = { normal: 'normal', sub: 'sub', 일반: 'normal', 잠수함: 'sub', 망호: 'normal', 잠망호: 'sub' };
function agentPost(p) {
  const min = p.t ? Math.max(0, Math.round((Date.now() - p.t) / 60000)) : null;
  return {
    no: p.no, kind: p.kind === 'sub' ? '잠수함' : '일반', title: p.title, writer: whoOf(p), ...(authors && authors.memo(p) ? { memo: authors.memo(p) } : {}),
    min, departed: p.departed ? (p.departed.word || p.departed.by || true) : false, ...(authors && authors.hidden(p) ? { blocked: true } : {}),
    replies: p.replies, ...(p.until ? { until: p.until } : {}), url: sourceUrl(p) || scanner.viewUrl(state.src, p.no),
  };
}
const whoKey = (who) => {
  const k = authorsLib.parseInput(who);
  if (!k) throw agentLib.fail('bad_args', '작성자: 계정 식별자(영문 아이디) 또는 유동 IP 앞 두 자리(예: 10.20)');
  return k;
};
const agentAuthor = (e) => (e ? { who: e.kind === 'ip' ? `${e.key} 대역` : e.key, kind: e.kind === 'ip' ? '유동' : '계정', nick: e.nick || '', memo: e.memo || '', blocked: !!e.hidden } : null);
const scanCommands = () => [
  { name: 'posts', kind: 'read', summary: '지금 목록의 글: 종류 · 제목 · 작성자(메모) · 몇 분 전 · 출항 · 차단 · 링크',
    args: [{ name: 'tab', enum: Object.keys(KINDS), doc: '일반|잠수함 (없으면 둘 다)' }, { name: 'n', type: 'number', doc: '종류마다 최대 개수(기본 10)' }],
    handler: async (a) => {
      if (!scan.last) return { scanned: false, why: scan.error || '아직 첫 스캔 전', posts: [] };
      const want = a.tab ? KINDS[a.tab] : null;
      const n = Math.max(1, Math.min(50, Math.round(a.n || 10)));
      const by = { normal: 0, sub: 0 };
      const out = [];
      for (const p of scan.last.posts) {
        const k = p.kind === 'sub' ? 'sub' : 'normal';
        if (want && k !== want) continue;
        if (by[k] >= n) continue;
        by[k] += 1;
        out.push(agentPost(p));
      }
      return out;
    } },
  { name: 'status', kind: 'read', summary: '스캔 상태: 마지막 스캔 · 다음 스캔 · 실패 · 숨김(숨긴 동안은 스캔 안 함) · 갤러리',
    handler: async () => ({
      gallery: state.src.name || state.src.gallery, lastScan: scan.okAt ? new Date(scan.okAt).toISOString() : null,
      nextInSec: scan.nextAt ? Math.max(0, Math.round((scan.nextAt - Date.now()) / 1000)) : null, busy: scan.busy, paused: !!scan.paused,
      hidden: hiddenNow(), fails: scan.fails, error: scan.error || null, posts: scan.last ? scan.last.posts.length : 0, problems: problems(),
    }) },
  { name: 'refresh', kind: 'free', summary: '지금 다시 스캔하고 끝나면 답함(☰ 지금 스캔과 같음 — 숨긴 동안은 안 됨)',
    handler: async () => {
      if (hiddenNow()) throw agentLib.fail('not_now', HIDDEN_SAYS);
      const before = scan.okAt;
      const failsBefore = scan.fails;
      if (!scan.busy) requestScan();
      for (let i = 0; i < 600 && scan.okAt === before && scan.fails === failsBefore; i++) await new Promise((r) => setTimeout(r, 100));
      if (scan.okAt === before) throw agentLib.fail('not_now', scan.error || '스캔이 끝나지 않았습니다');
      return { scanned: true, at: new Date(scan.okAt).toISOString(), posts: scan.last.posts.length };
    } },
  { name: 'authors', kind: 'read', summary: '차단 · 메모 목록(☰ 차단·메모 관리와 같음)',
    handler: async () => (authors ? authors.all().map(agentAuthor) : []) },
  { name: 'author.block', kind: 'free', summary: '작성자 차단 · 차단 풀기',
    args: [{ name: 'who', required: true, doc: '계정 식별자 또는 유동 IP 앞 두 자리(그 대역 전체 — 같은 통신사의 다른 사람도 가려짐)' }, { name: 'on', type: 'bool', doc: '기본 on, off = 차단 풀기' }],
    handler: async (a) => {
      const k = whoKey(a.who);
      const e = authors.set(k, { hidden: a.on !== false, ...(k.kind === 'ip' ? { member: 'guest' } : {}) });
      return agentAuthor(e) || { who: a.who, blocked: false, removed: true };
    } },
  { name: 'author.memo', kind: 'free', summary: '작성자 메모(빈 문자열 = 메모 지움)',
    args: [{ name: 'who', required: true, doc: '계정 식별자 또는 유동 IP 앞 두 자리' }, { name: 'memo', doc: `최대 ${authorsLib.MEMO_MAX}자 — 없으면 메모 지움` }],
    handler: async (a) => {
      const e = authors.set(whoKey(a.who), { memo: a.memo || '' });
      return agentAuthor(e) || { who: a.who, memo: '', removed: true };
    } },
  { name: 'author.remove', kind: 'free', requiresConfirm: true, summary: '목록에서 작성자 지우기(차단 · 메모 둘 다)',
    args: [{ name: 'who', required: true, doc: '계정 식별자 또는 유동 IP 앞 두 자리' }],
    preview: async (a) => { const e = authors.get(whoKey(a.who)); return e ? `${agentAuthor(e).who}(${e.nick || '-'}) 차단 · 메모 지움` : '목록에 없음 — 바뀌는 것 없음'; },
    handler: async (a) => ({ removed: authors.remove([whoKey(a.who)]) }) },
];
function startAgent() {
  if (agentCh || ((SHOT || DEMO || FAKE_GAME) && !process.env.MOBINGI_AGENT_DIR)) return;
  agentCh = agentLib.create({
    app: 'mangho-scanner', name: '망호 스캐너', version: app.getVersion(), dev: DEV,
    dir: process.env.MOBINGI_AGENT_DIR || path.join(app.getPath('appData'), 'mobingi-agent'),
    log: (level, src, msg, detail) => logLine(level, src, msg, detail), applog: appLog(),
    consent: () => (cfg.notice || 0) >= noticeNow || !!(SHOT || DEMO || FAKE_GAME),
    show: () => setShow(cfg.showBefore && cfg.show === 'hidden' ? cfg.showBefore : (cfg.show === 'hidden' ? 'always' : cfg.show)),
    hide: () => setShow('hidden'),
    updates: uui, commands: scanCommands(),
  });
  agentCh.start();
}

// ----------------------------------------------------------------- tooltips
// One tooltip for the list, drawn by tip.html in its own click-through window beside
// the overlay (inside the narrow overlay it would be cut off). Never focusable; shown
// once and then toggled by opacity (no Windows open animation).

let tipAnchor = null;
let tipSize = [120, 40];
let tipSeq = 0;
let tipReady = false;

function createTipWindow() {
  tipWin = new BrowserWindow({
    width: 120, height: 40, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
    hasShadow: false, resizable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, title: '망호 스캐너 툴팁',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  tipWin.setAlwaysOnTop(true, 'screen-saver');
  tipWin.setIgnoreMouseEvents(true);
  tipWin.loadFile(path.join(__dirname, 'tip.html'));
  tipWin.webContents.on('did-finish-load', () => {
    tipWin.webContents.setZoomFactor(zoom);
    tipWin.setOpacity(0);
    tipWin.showInactive();
  });
}

function placeTip() {
  if (!tipWin || tipWin.isDestroyed()) return;
  if (!tipAnchor || !tipReady || !win || !win.isVisible()) { tipWin.setOpacity(0); return; }
  const w = Math.round(tipSize[0] * zoom);
  const h = Math.round(tipSize[1] * zoom);
  const ob = win.getBounds();
  const area = gameRectDip() || screen.getDisplayMatching(ob).workArea;
  // beside the overlay on the open side; flip when it would leave the game window
  let x = cfg.align === 'left' ? ob.x + ob.width + 6 : ob.x - w - 6;
  if (x + w > area.x + area.width) x = ob.x - w - 6;
  if (x < area.x) x = ob.x + ob.width + 6;
  let y = Math.round(ob.y + tipAnchor.y * zoom - 4);
  y = Math.max(area.y, Math.min(y, area.y + area.height - h));
  tipWin.setBounds({ x: Math.round(x), y, width: w, height: h });
  if (!tipWin.isVisible()) tipWin.showInactive();
  tipWin.setAlwaysOnTop(true, 'screen-saver');
  tipWin.moveTop();
  tipWin.setOpacity(1);
}

ipcMain.on('tipui', (_e, action, arg) => {
  if (action === 'size' && arg && arg.seq === tipSeq) {
    tipSize = [arg.w, arg.h];
    tipReady = true;
    placeTip();
  }
});

// ------------------------------------------------------------------ placing

// Where the dialogs open (user 2026-12-01 - shared/place.js): the middle of the game window only while it is there and
// not minimized (P1), else the middle of the primary monitor (P2) - never the game's last place (gameRectDip keeps that
// for the overlay); not moved aside for the overlays.
const gameAnchor = () => placeLib.gameAnchor(game, (r) => screen.screenToDipRect(null, r));
let lastRect = null;
function gameRectDip() {
  if (!game.found) return null;
  if (!game.minimized && game.rect && game.rect[2] > 0 && game.rect[3] > 0) lastRect = game.rect;
  if (!lastRect) return null;
  const [x, y, w, h] = lastRect;
  return screen.screenToDipRect(null, { x, y, width: w, height: h });
}

// How tall the content may be (CSS px): over the game, the area's height (area: true - the
// window is the area, dock.areaRect); as a plain window, the limit (cfg.maxH; null = none). The
// page cuts its list to that and scrolls. (User 2026-11-27: no fixed game-UI margin - it would
// need updating with game patches; the user sets the area.)
function setRoom(r) {
  const key = JSON.stringify(r);
  if (key === room) return;
  room = key;
  toPage({ type: 'room', ...r });
}

function setMode(on) {
  if (on === appMode || !win || win.isDestroyed()) return;
  appMode = on;
  tipAnchor = null;
  placeTip();
  if (appMode) {
    win.setAlwaysOnTop(false);
    win.setSkipTaskbar(false);
    win.setFocusable(true);
    win.setIgnoreMouseEvents(false);
    win.setOpacity(1);
    interactive = true;
    if (cfg.appPos) win.setPosition(cfg.appPos.x, cfg.appPos.y);
  } else {
    if (win.isMinimized()) win.restore();
    win.setFocusable(false);
    win.setSkipTaskbar(true);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setOpacity(cfg.opacity || 1);
    interactive = false;
  }
  toPage({ type: 'mode', app: appMode });
  toPage(windowState());                 // a plain window keeps its content at the top
  place();
}

// the game window there or not: the overlay, a plain window, or hidden (nogame.js decides, at the moments it changes)
function checkMode() {
  if (SHOT || DEMO || !noGame) return;
  noGame.tick(game.found && !process.env.MANGHO_FORCE_APP);
}
const autoHidden = () => !!(noGame && noGame.hidden());
// nobody is looking: hidden by the user (☰ 표시 숨김) or for want of a game (no scans either way)
const hiddenNow = () => cfg.show === 'hidden' || autoHidden();
function makeNoGame(quiet) {
  return nogameLib.create({
    setting: () => cfg.noGame, quiet, afterMs: APP_AFTER_MS, setMode,
    // hidden: no scans (runScan pauses); the first one after is only the baseline - no 새 망호 alerts
    // for what came meanwhile (the game started in the morning must not set off a burst)
    onHide: () => { scan.baseline = true; updateVisibility(); updateTray(); pushProblems(); },
    onShow: () => { updateVisibility(); updateTray(); requestScan(); },
  });
}

// ------------------------------------------------------------- width bar
// The edge away from the anchored side (user 2026-11-27): docked right -> the left edge,
// docked left -> the right edge; a plain window grows to the right.
const widthSide = () => (appMode || cfg.align === 'left' ? 'right' : 'left');
// edge 'anchored' (user 2026-11-27): the bar on the other edge too, over the game - that edge moves with the cursor
// and the far one stays. Docked left / right (the position, 2026-12-01): only while off the edge line - the margin
// changes with the width and it stops at the line (then its bar goes). Hanging on its middle (top / bottom / free):
// always both bars - the dragged edge moves, the other stays, its middle (cx) follows.
const across = () => (appMode ? 'left' : dockLib.hpos(cfg));
const anchoredFree = () => !appMode && (across() === 'center' || (cfg.dock === undefined ? cfg.dx : cfg.m) > dockLib.GAP + 0.5);
function widthDrag(on, min, edge) {
  if (!dock) return;
  if (!on) { dock.widthEnd(); return; }
  const g = gameRectDip();
  let max = Math.max(DEFAULTS.width, g ? Math.floor((g.width * WIDTH_MAX_OF_GAME) / zoom) : 640);
  tipAnchor = null;
  placeTip();
  const hang = g ? across() : 'left';
  const side = edge === 'anchored' && !!g && anchoredFree() ? (cfg.align === 'left' ? 'left' : 'right') : widthSide();   // the edge dragged
  const b = win.getBounds();
  const fixed = side === 'left' ? b.x + b.width : b.x;          // the edge that stays
  const moveM = !!g && hang === side;                            // docked there: the margin follows
  const moveC = !!g && hang === 'center';                        // on its middle: cx follows
  if (moveM || moveC) {
    const room = side === 'left' ? fixed - (g.x + dockLib.GAP) : g.x + g.width - dockLib.GAP - fixed;
    max = Math.min(max, Math.floor(room / zoom));
  }
  dock.widthStart({
    base: cfg.width,                    // the width moves by the cursor's way from the press
    side, zoom, min: Math.max(160, Math.ceil(min || 0)), max,
    onWidth: (w, done) => {
      cfg.width = w;                       // live; kept when let go
      const ww = w * zoom;
      if (moveM) cfg.m = Math.max(dockLib.GAP, Math.round(side === 'left' ? fixed - ww - g.x : g.x + g.width - (fixed + ww)));
      if (moveC) cfg.cx = ((side === 'left' ? fixed - ww / 2 : fixed + ww / 2) - g.x) / g.width;
      place();
      toPage({ type: 'width', width: w, live: !done });
      if (done) {
        saveCfg(moveM ? { width: w, m: cfg.m } : moveC ? { width: w, cx: cfg.cx } : { width: w });
        sizing = false;
        if (moveM) toPage(windowState());           // on the edge line now: its bar goes
      }
    },
  });
}

function raise() {
  if (!win || win.isDestroyed() || !win.isVisible() || appMode) return;
  if (ctx && ctx.isOpen()) return;       // the menu (and its click catcher) stay on top while it is up
  win.setAlwaysOnTop(true, 'screen-saver');
  win.moveTop();
  for (const w of [tipWin, toast && toast.window()]) if (w && !w.isDestroyed() && w.isVisible()) w.moveTop();
  raiseDialogs();
}
// The layers (user 2026-11-30): dialogs > toasts > the overlay. The overlay is the game's, a toast hangs on the game, a
// dialog is the overlay's own settings - a 확인 / 취소 card under a toast read wrong. So: the overlay, then its tooltip
// and a toast, then whatever dialog is up (keepTop each); a toast that comes up meanwhile puts them back (toast-ui under).
function raiseDialogs() {
  // the 차단·메모 list and the band card (user report 2026-11-27: covered within 2 s otherwise), the update window,
  // the notice (1.9.2), 앱 로그
  for (const d of [authorsUi, uui, consent, logUi]) if (d) d.keepTop();
}

// 잠금 때 [그대로 | 작게 | 매우 작게] (user 2026-11-27, 1.10.0) - 작게: while locked, the overlay at the smallest 배율 and 글자 - an
// override only: cfg.scale / cfg.text keep the user's values (on disk, in the menus, the tray's lists), so a
// quit while locked comes back at them. Already at the smallest: nothing changes. The 🔓 shows on the
// full-size list (lock.shrunk() is off from the unlock on).
const shrunk = () => !!(cfg.lockShrink === true && lock && lock.shrunk() && !appMode);
const effScale = () => (shrunk() ? Math.min(cfg.scale, SCALE.min) : cfg.scale);
const effText = () => (shrunk() ? Math.min(cfg.text, TEXT.min) : cfg.text);
// 매우 작게 (user 2026-11-27, 1.10.0 - the designer's 시안 B): while locked the window is a TILE-px square at
// the area's docked corner showing only the newest 모집 중 post (renderer.js drawTile) - at the user's own
// 배율 and 글자 (the tile is small already; at 70 % its text would not read). The same override-only rule:
// nothing written, back to the full list at the unlock.
const TILE = 120;
const tiled = () => !!(cfg.lockShrink === 'tile' && lock && lock.shrunk() && !appMode);
// -> the tile's window bounds (DIP) in the window's area r = { x, y, w, h } at zoom z: its corner on the
// content's docked corner (the content sits 2 CSS px inside the area's top - or bottom, body.up - edge:
// #root's padding)
// across: on the side it is docked on, else in the area's middle (user 2026-12-01: top / bottom / free shrink to the middle)
function tileRect(r, z, across, up) {
  const t = Math.round(TILE * z);
  const pad = Math.round(2 * z);
  const x = across === 'right' ? r.x + r.w - t : across === 'left' ? r.x : Math.round(r.x + (r.w - t) / 2);
  return { x, y: up ? r.y + r.h - t - pad : r.y + pad, width: t, height: t };
}

function place() {
  if (!win || win.isDestroyed() || isDragging()) return;
  const g = gameRectDip();
  const gz = g ? Math.max(0.75, Math.min(1.6, g.height / REF_GAME_HEIGHT)) : 1;
  baseZoom = gz * (cfg.scale / 100);
  const z = gz * (effScale() / 100);                 // (the smallest while locked with 잠금 때 작게)
  if (Math.abs(z - zoom) > 0.01) {
    zoom = z;
    win.webContents.setZoomFactor(zoom);
    if (tipWin && !tipWin.isDestroyed()) tipWin.webContents.setZoomFactor(zoom);
  }
  const w = Math.round(cfg.width * zoom);
  let h = Math.max(30, Math.round(height * zoom));    // a plain window: as tall as its content
  let x;
  let y;
  if (appMode) {
    setRoom({ h: cfg.maxH || null, game: null, max: cfg.maxH || null, area: false });
    const b = win.getBounds();
    const a = screen.getDisplayMatching(b).workArea;
    x = Math.max(a.x, Math.min(b.x, a.x + a.width - w));
    y = Math.max(a.y, Math.min(b.y, a.y + a.height - Math.min(h, a.height)));
  } else if (g) {
    // never set: start from what the old fixed bottom margin (9%) gave, so nothing jumps
    if (cfg.maxH === undefined) saveCfg({ maxH: Math.max(80, Math.floor((g.height * (0.91 - cfg.fy)) / zoom)) });
    // the position (2026-12-01, cfg v4): an old setting (align + dx) becomes dock + m / cx once, the same rectangle
    // at the user's own zoom (not a shrunk one)
    if (cfg.dock === undefined) saveCfg(dockLib.migrate(cfg, g, baseZoom));
    // the area the user set (user 2026-11-27): the window, whatever the content does
    const a = dockLib.areaRect(g, cfg, zoom);
    setRoom({ h: a.css, game: a.room, max: cfg.maxH || null, area: true });
    ({ x, y, h } = a);
  } else {
    setRoom({ h: cfg.maxH || null, game: null, max: cfg.maxH || null, area: false });
    const a = screen.getPrimaryDisplay().workArea;
    x = a.x + a.width - w - 16;
    y = a.y + 80;
  }
  if (tiled()) win.setBounds(tileRect({ x, y, w, h }, zoom, g ? dockLib.hpos(cfg) : 'right', !!g && cfg.valign === 'bottom'));
  else win.setBounds({ x, y, width: w, height: h });
  updateVisibility();
  // where this overlay is, for the other overlays' docking (none while it is a plain window or hidden)
  if (toast) toast.place();             // follows the game window and the zoom; the backlog when it is back
}

function updateVisibility() {
  if (!win || win.isDestroyed()) return;
  let visible;
  if (hiddenNow()) visible = false;
  else if (appMode || cfg.show === 'always') visible = true;
  else visible = !game.found ? true : (!game.minimized && (game.front === 'game' || game.front === 'self'));
  if (SHOT || DEMO) visible = true;
  if (visible && !win.isVisible()) win.showInactive();
  if (!visible && win.isVisible()) win.hide();
  if (visible) raise();
  if (visible) flushBubble();         // a warning that came while hidden
}

// ☰ dragged = docking (dock.js: snap lines, the grid - it goes where it is dropped). The drop is kept
// relative to the game window (align + dx + fy), so it follows the window.
let dock = null;
const isDragging = () => !!(dock && dock.active());

// The size bars show only while the pointer is near what is drawn (user 2026-11-27): at once when
// it comes, 0.4 s after it leaves (no flicker on the way to a bar), and all through a drag.
let barsOn = false;
let barsT = null;
function showBars(near) {
  clearTimeout(barsT);
  const want = () => near || sizing || isDragging();
  if (want()) {
    if (!barsOn) { barsOn = true; toPage({ type: 'bars', on: true }); }
    return;
  }
  barsT = setTimeout(() => {
    if (sizing || isDragging() || (hits && hits.isNear()) || !barsOn) return;
    barsOn = false;
    toPage({ type: 'bars', on: false });
  }, 400);
}

// Esc during a drag (dock.js put it back where it was): as after a drop, nothing saved
function afterCancel() {
  toPage(windowState());
  if (!appMode && win && !win.isDestroyed()) {
    win.setIgnoreMouseEvents(true, { forward: true });
    interactive = false;
  }
  place();
  showBars(hits ? hits.isNear() : false);
}

function onDrop(r) {
  if (r.appPos) saveCfg({ appPos: r.appPos });
  else {
    const p = { dock: r.dock, m: r.m, cx: r.cx, align: r.align, dx: r.dx, fy: r.fy, valign: r.valign, fyb: r.fyb };
    // "to the game window's edge" stays the height it had: a moved area keeps its size
    if (cfg.maxH === null && r.dropped) p.maxH = Math.max(80, Math.round(r.dropped.h / zoom));
    saveCfg(p);
  }
  toPage(windowState());
  if (!appMode && win && !win.isDestroyed()) {
    win.setIgnoreMouseEvents(true, { forward: true });
    interactive = false;
  }
  place();
  showBars(hits ? hits.isNear() : false);
}

function windowState() {
  // the width bar sits on the edge away from the anchored side (in a plain window: the right)
  return { type: 'window', expanded: !!cfg.expanded, align: cfg.align, nickMode: cfg.nickMode, ageShort: !!cfg.ageShort, tab: cfg.tab, role: cfg.role, subs: cfg.subs, text: effText(),
    wside: widthSide(), width: cfg.width, defWidth: DEFAULTS.width, valign: appMode ? 'top' : cfg.valign, wboth: anchoredFree(), tile: tiled() };
}

// ------------------------------------------------------------ window tracker

function startTracker() {
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const proc = spawn(fs.existsSync(ps) ? ps : 'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'gamewin.ps1'), '-Owner', String(process.pid)],
    { windowsHide: true });
  tracker.proc = proc;
  let buf = '';
  let errBuf = '';
  let lines = 0;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      lines += 1;
      if (tracker.dead) { tracker.dead = false; pushProblems(); }
      if (obj.type === 'keys') { dragKeys.feed(obj); continue; }      // (during a drag: the button and Esc)
      if (obj.type === 'front') { refocus.done(); continue; }          // (the game put in front after a drag)
      if (obj.type === 'zorder') { zorder.reply(obj); continue; }       // (the windows' real order: shared/zorder.js)
      game = obj;
      checkMode();
      place();
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => { errBuf = (errBuf + d).slice(-800); });
  proc.on('error', (e) => { tracker.error = String(e.message || e); });
  proc.on('exit', (code) => {
    tracker.proc = null;
    if (quitting) return;
    if (!lines) {          // died before saying anything: blocked or broken - say so, retry slowly
      tracker.dead = true;
      tracker.error = (errBuf.trim().split('\n').filter(Boolean).slice(-1)[0] || `코드 ${code}`).slice(0, 160);
      game = { found: false };
      pushProblems();
    }
    setTimeout(startTracker, lines ? 2000 : 30000);
  });
}

// --------------------------------------------------------------------- menu
// One definition (menuItems) for both menus: the overlay's own menu (ctxmenu.js - focus stays
// with the game, a click outside only closes it) and the tray's native one (ctxmenu.toNative).
// Least text: states as grey values on the right, choices as one-line segments, explanations
// in the hint line at the bottom.

const ROLE_NAME = { all: '모두', heal: '힐러', tank: '탱커', deal: '딜러' };

// The menu diet (user 2026-11-27): the state is one title line ("● 19초 전"; the tab tooltips
// have the counts), choices are pictures where they can be, the update is one line.
function menuItems() {
  const items = [];
  const probs = problems();
  for (const p of probs) items.push({ type: 'info', label: `⚠ ${p}`, warn: true });
  items.push(...(lock ? lock.topItems() : []));      // 잠금 해제 (the tray's menu, while locked)
  let value;
  let dot;
  if (scan.paused) { value = '숨긴 동안 쉼'; dot = 'idle'; }
  else if (scan.okAt) { value = `${ago(scan.okAt)} 전`; dot = probs.length ? 'bad' : 'ok'; }
  else { value = scan.busy ? '첫 스캔 중' : '스캔 못 함'; dot = scan.busy ? 'idle' : 'bad'; }
  items.push({
    type: 'title', label: `🐳 ${state.src.name} · 망호`, value, dot,
    tip: scan.okAt && !scan.paused ? `다음 스캔 ${Math.max(0, Math.round((scan.nextAt - Date.now()) / 1000))}초 뒤` : scan.error || '',
  });
  items.push({ type: 'item', id: 'scan', label: '지금 스캔' });
  items.push({ type: 'item', id: 'open-list', label: '갤러리 열기', tip: '망호 말머리 목록 · 브라우저' });
  items.push({ type: 'item', id: 'authors', label: '차단·메모 관리' });
  if (appMode) items.push({ type: 'item', id: 'minimize', label: '창 최소화' });
  items.push({ type: 'sep' });
  items.push({
    type: 'segment', id: 'show', label: '표시', tip: '숨기면 트레이 아이콘으로 다시 표시합니다',
    options: [['always', '항상'], ['game', '게임 앞'], ['hidden', '숨김']].map(([id, label]) => ({ id, label, on: cfg.show === id })),
  });
  items.push({
    type: 'segment', id: 'nogame', label: '게임 없을 때', tip: '게임 창을 찾지 못할 때 — 숨김: 트레이 아이콘만 · 창: 일반 창으로',
    options: [['hide', '숨김'], ['window', '창']].map(([id, label]) => ({ id, label, on: cfg.noGame === id })),
  });
  items.push({
    type: 'segment', id: 'subs', label: '잠망호 표시', tip: '표시: 망호 탭에 함께 · 숨김: 읽지도 세지도 않음',
    options: [['show', '표시'], ['tab', '따로 표시'], ['hide', '숨김']].map(([id, label]) => ({ id, label, on: cfg.subs === id })),
  });
  items.push({
    type: 'segment', id: 'nickmode', label: '작성자',
    tip: '닉(코드): 반고닉은 아이디, 유동은 IP 앞자리 · 고닉은 닉만 · 코드: 코드만 (고닉도)',
    options: [['off', '끔'], ['nick', '닉'], ['code', '닉(코드)'], ['codeonly', '코드']].map(([id, label]) => ({ id, label, on: cfg.nickMode === id })),
  });
  items.push(...(toast ? toast.menuItems() : []));      // 알림 [끔 | where]
  items.push({
    type: 'segment', id: 'newalert', label: '새 망호 알림', tip: '자동 스캔이 새로 찾은 모집 중인 글을 알림으로 띄웁니다',
    options: [['off', '끔'], ['on', '켬']].map(([id, label]) => ({ id, label, on: cfg.newAlert === (id === 'on') })),
  });
  items.push({ type: 'stepper', id: 'newsound', label: '새 망호 소리', value: cfg.newSoundVol, unit: '%', ...SOUND_VOL, names: { 0: '음소거' },
    tip: '새 망호 알림이 뜰 때 소리 · 바꾸면 한 번 들려줌 · 1분에 한 번까지' });
  items.push({ type: 'stepper', id: 'scale', label: '배율', value: cfg.scale, unit: '%', ...SCALE, tip: '목록·메뉴·말풍선 전체 크기' });
  items.push({ type: 'stepper', id: 'text', label: '글자', value: cfg.text, unit: '%', ...TEXT, tip: '목록·툴팁의 글자만' });
  items.push({
    type: 'segment', id: 'lockshrink', label: '잠금 때', tip: '잠긴 동안 — 작게: 배율·글자를 가장 작게 · 매우 작게: 가장 새 모집 중 글 하나만',
    options: [['off', '그대로', false], ['on', '작게', true], ['tile', '매우 작게', 'tile']].map(([id, label, v]) => ({ id, label, on: cfg.lockShrink === v })),
  });
  items.push({
    type: 'segment', id: 'opacity', label: '투명도',
    options: [1, 0.9, 0.8, 0.7, 0.6].map((o) => ({ id: String(o), label: String(Math.round(o * 100)), on: Math.abs((cfg.opacity || 1) - o) < 0.01 })),
  });
  items.push({ type: 'sep' });
  items.push(...(uui ? uui.menuItems() : []));
  items.push({ type: 'sep' });
  // rarely used: icons in one bar, 종료 at its end (user 2026-11-27)
  items.push({
    type: 'bar', end: { id: 'quit', icon: 'power', text: '종료', label: '종료' },
    buttons: [
      { id: 'notice', icon: 'info', label: '이용 안내 보기' },
      { id: 'reset-pos', icon: 'locate', label: '위치 초기화', tip: '위치 초기화 · 옮기려면 ☰를 끕니다' },
      ...(autostart ? [autostart.button()] : []),     // 부팅 시 자동 실행 (autostart.js)
      { id: 'applog', icon: 'log', label: '앱 로그 보기' },
      ...(toast ? toast.barButtons() : []),            // 알림 등급 · 시험 알림
    ],
  });
  return items;
}

// 잠망호 표시 (SUB_MODES). Out of 숨김 the 잠망호 were never read: a scan now, not in a minute.
function setSubs(mode) {
  if (!SUB_MODES.includes(mode) || mode === cfg.subs) return;
  const wasHidden = cfg.subs === 'hide';
  saveCfg({ subs: mode, ...(mode !== 'tab' && cfg.tab === 'sub' ? { tab: 'normal' } : {}) });
  toPage(windowState());
  if (wasHidden && !DEMO && !FAKE_GAME) requestScan();    // (the test runs read no gallery)
}

// a click on the list's column head (user 2026-11-28): 작성자 -> 코드 and back to the mode before it (닉 or
// 닉(코드)); 시간 -> 47m and back. With 작성자 끔 there is no column, so no head to click.
function colClick(col) {
  if (col === 'nick' && NICK_BACK.includes(cfg.nickMode)) saveCfg({ nickMode: 'codeonly', nickPrev: cfg.nickMode });
  else if (col === 'nick' && cfg.nickMode === 'codeonly') saveCfg({ nickMode: cfg.nickPrev });
  else if (col === 'age') saveCfg({ ageShort: !cfg.ageShort });
  else return;
  toPage(windowState());
}

// -> keep the menu open (the line changed in place)?
function menuAct(id, opt) {
  if (id.startsWith('upd-')) return uui ? uui.menuAct(id) : false;
  if (id.startsWith('toast')) return toast ? toast.menuAct(id, opt) : false;
  if (id.startsWith('lock-')) return lock ? lock.menuAct(id, opt) : false;   // lock-release (the tray, while locked)
  switch (id) {
    case 'scan': scanNow(); return false;
    case 'open-list': shell.openExternal(scanner.listUrl(state.src)); return false;
    case 'authors': if (authorsUi) authorsUi.open(); return false;
    case 'minimize': if (win) win.minimize(); return false;
    // (dock undefined: place() makes the position from align + dx again, as for a new install)
    case 'reset-pos': saveCfg({ ...POS[cfg.align], valign: 'top', dock: undefined, m: undefined, cx: undefined }); toPage(windowState()); place(); return false;
    case 'show': setShow(opt); return opt !== 'hidden';
    case 'subs': setSubs(opt); return true;
    case 'nogame': if (NO_GAME.includes(opt)) { saveCfg({ noGame: opt }); if (noGame) noGame.setting(opt); } return true;
    // (the menu stays open when it stuck; closes when not, so the bubble under the ☰ shows)
    case 'autostart': return autostart ? autostart.set(opt === 'on') : false;
    case 'newalert': saveCfg({ newAlert: opt === 'on' }); return true;
    case 'newsound': saveCfg({ newSoundVol: stepped(opt, SOUND_VOL, cfg.newSoundVol) }); previewSound(); return true;
    case 'nickmode': if (NICK_MODES.includes(opt)) { saveCfg({ nickMode: opt, ...(NICK_BACK.includes(opt) ? { nickPrev: opt } : {}) }); toPage(windowState()); } return true;
    // (the open menu keeps its size until it closes; the value changes in place)
    case 'scale': saveCfg({ scale: stepped(opt, SCALE, cfg.scale) }); place(); return true;
    case 'text': saveCfg({ text: stepped(opt, TEXT, cfg.text) }); toPage(windowState()); return true;
    case 'lockshrink': saveCfg({ lockShrink: opt === 'on' ? true : opt === 'tile' ? 'tile' : false }); place(); toPage(windowState()); return true;
    case 'opacity': setOpacity(Number(opt)); return true;
    case 'notice': consent.ask({ dir: __dirname, iconDir: ASSETS, title: NOTICE_TITLE, mode: 'view', zoom: baseZoom, near: gameAnchor }); return false;
    case 'applog': logCard(); return false;
    case 'quit': app.quit(); return false;
    default: return false;
  }
}

function buildMenu() {                  // the tray's native menu, from the same items
  return ctxLib.toNative(menuItems(), menuAct);
}

// While a menu is up, and 300 ms after, the page ignores clicks (renderer.js blocked()).
let ctx = null;
function openMenu(build, act) {
  if (!win || win.isDestroyed()) return;
  tipAnchor = null;
  placeTip();
  if (!ctx) ctx = ctxLib.create();
  const p = screen.getCursorScreenPoint();
  toPage({ type: 'menu', open: true });
  ctx.open({
    // (beside: where the menu goes when it fits neither above nor below - next to the overlay, away from the list)
    anchor: { x: p.x, y: p.y + 6, right: cfg.align !== 'left', top: p.y - 6, up: !appMode && cfg.valign === 'bottom', beside: win.getBounds() }, zoom, build, act,
    onClose: () => toPage({ type: 'menu', open: false }),
  });
}

function popupMenu() {
  openMenu(menuItems, menuAct);
}

// 내 직군 badge: one line of choices in the same menu as ☰
function roleMenuItems() {
  return [
    { type: 'title', label: '내 직군' },
    {
      type: 'segment', id: 'role', label: '직군', tip: '설정한 직군과 일치하지 않는 게시글을 흐리게 표시합니다',
      options: ['all', 'heal', 'tank', 'deal'].map((r) => ({ id: r, label: ROLE_NAME[r], on: (cfg.role || 'all') === r })),
    },
  ];
}

function setShow(v) {
  const wasHidden = hiddenNow();
  if (v === 'hidden' && cfg.show !== 'hidden') saveCfg({ showBefore: cfg.show });   // the tray click goes back to it
  saveCfg({ show: v });
  // asked to show while hidden for want of a game (the tray, a second start, ☰ 표시 from the tray): a plain
  // window until the game window comes or goes (nogame.js)
  if (v !== 'hidden' && noGame) noGame.reveal();
  updateTray();
  updateVisibility();
  if (wasHidden && !hiddenNow()) requestScan();     // back from hiding: catch up at once (SCAN_GAP_MS still holds)
  else pushProblems();
}
// the tray icon's click: show what is hidden (by the user or for want of a game), else hide
function trayClick() {
  if (cfg.show === 'hidden') setShow(cfg.showBefore || 'always');
  else if (autoHidden()) setShow(cfg.show);
  else setShow('hidden');
}

// A short warning in the bubble under the ☰ (the "새 버전" pill's place; user 2026-11-28 - autostart.js onFail),
// kept until the window shows: a start at login may be hidden for want of a game
let pendingBubble = null;
function bubble(text, sec = 10) {
  pendingBubble = { type: 'update-toast', text, level: 'warn', sec };
  flushBubble();
}
function flushBubble() {
  if (!pendingBubble || !win || win.isDestroyed() || !win.isVisible() || win.webContents.isLoading()) return;
  toPage(pendingBubble);
  pendingBubble = null;
}

function setOpacity(o) {
  saveCfg({ opacity: o });
  if (win && !appMode) win.setOpacity(o);
}

// ------------------------------------------------------------------- window

function createWindow() {
  win = new BrowserWindow({
    width: cfg.width, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
    hasShadow: false, resizable: false,
    focusable: false,          // never take keyboard focus away from the game
    skipTaskbar: true, alwaysOnTop: true, title: '망호 스캐너',
    icon: path.join(ASSETS, 'icon.png'),
    // 새 망호 소리 plays from this page with no click on it (the game has the mouse) - also while hidden
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      autoplayPolicy: 'no-user-gesture-required' },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setOpacity(cfg.opacity || 1);
  win.on('closed', () => { win = null; app.quit(); });    // the tooltip window must not keep the app alive
  win.on('moved', () => { if (appMode && !isDragging()) { const b = win.getBounds(); saveCfg({ appPos: { x: b.x, y: b.y } }); } });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.on('did-finish-load', () => {
    win.webContents.setZoomFactor(zoom);
    toPage(windowState());
    toPage({ type: 'mode', app: appMode });
    barsOn = false;                      // a (re)loaded page starts with the size bars hidden
    room = undefined;
    lastProblems = '';
    pushProblems();
    if (scan.last) toPage({ type: 'snapshot', ...withAuthors(scan.last) });
    if (uui) uui.pageState();
    // an update waits for this, else it rolls back (a developer's copy takes none: it leaves the file alone)
    if (!DEV) updater.markHealthy(path.join(app.getPath('userData'), 'update-ok.json'), app.getVersion());
    place();
  });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, 'tray.png')));
  trayUi = trayState.create({ tray, dir: ASSETS, name: '망호 스캐너' });
  updateTray();
  tray.on('click', trayClick);
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu()));
}

// The README screenshots (MANGHO_DEMO=<dir>): made-up posts from docs/demo-posts.json on a
// neutral backdrop - no gallery reads, no game window, no real names (the repo is public).
async function demoShots() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // capturePage copies what was last drawn: wait for a drawn frame and a window that has stopped
  // changing size (it follows the page's height a frame later) - 3 s at most. Once a picture came
  // out 3 px short: no frame for a second, so the height never followed (2026-11-27).
  const frame = (w) => w.webContents.executeJavaScript(
    'new Promise((ok) => { requestAnimationFrame(() => requestAnimationFrame(() => ok(true))); setTimeout(() => ok(false), 1000); })').catch(() => false);
  const settled = async (w) => {
    for (const t0 = Date.now(); Date.now() - t0 < 3000;) {
      const before = JSON.stringify(w.getBounds());
      const drew = await frame(w);
      await wait(100);
      if (drew && JSON.stringify(w.getBounds()) === before) return true;
    }
    return false;
  };
  const save = async (w, name) => {
    // a hidden window never answers capturePage: the run would hang there
    if (!w.isVisible()) { console.warn(`demo: ${name} - window hidden, not captured`); return; }
    if (!await settled(w)) console.warn(`demo: ${name} - not drawn or still resizing after 3 s`);
    fs.writeFileSync(path.join(DEMO, `${name}.png`), (await w.webContents.capturePage()).toPNG());
  };
  // a menu as it would open at this zoom, drawn offscreen (no pointer, so no hover in it either)
  const saveMenu = async (items, name) => fs.writeFileSync(path.join(DEMO, `${name}.png`), await ctxLib.shot({ items, zoom }));
  const js = (code) => win.webContents.executeJavaScript(code);
  // start once the page has loaded (its feed handler listens): a message sent before that is lost,
  // and one overview came out '읽는 중…' (2026-11-27)
  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
  const hasSnap = () => js("typeof snap !== 'undefined' && !!snap").catch(() => false);
  fs.mkdirSync(DEMO, { recursive: true });
  const fx = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'demo-posts.json'), 'utf8'));
  const now = Date.now();
  const posts = fx.posts.map((p) => ({
    roles: null, roleText: null, kindRule: null, kindMatch: null, ip: '', authorLast: null, firstSeen: 0, url: '',
    ...p, t: now - p.ageMin * 60000, departed: p.departed || null,
    until: p.untilMin ? now + p.untilMin * 60000 : now - p.ageMin * 60000 + 3600000, untilFrom: p.untilFrom || 'default',
  }));
  scan.last = { t: now, ms: 0, requests: 6, first: true, posts, commentError: null,
    source: { name: '에반(마비노기 모바일)', gallery: 'enban', head: 140, keywords: [], url: '' } };
  Object.assign(scan, { okAt: now - 12000, nextAt: now + 48000 });
  saveCfg({ role: 'deal', subs: 'tab' });
  await js("document.body.classList.add('demo')");
  saveCfg({ width: DEFAULTS.width + 24 });           // the demo's padding (marks) on top of the usual width, less the strip it holds
  place();
  const demoWindow = (extra) => toPage({ type: 'window', expanded: true, align: 'right', nickMode: 'off', tab: 'normal', role: 'deal',
    subs: 'tab', wside: 'left', width: cfg.width, defWidth: DEFAULTS.width, ...extra });
  demoWindow();
  toPage({ type: 'snapshot', ...scan.last });
  await wait(900);
  for (let i = 0; i < 3 && !await hasSnap(); i++) { toPage({ type: 'snapshot', ...scan.last }); await wait(500); }
  if (!await hasSnap()) console.warn('demo: the page never got the posts');
  await js("document.body.classList.add('bars')");      // the size bars, as with the pointer near
  // ① tabs ② 내 직군 ③ ☰ ④ a fresh line ⑤ 직군 다름 ⑥ 출항 ⑦ the height line ⑧ a password (🔒)
  await js(`window.__marks([['.tab[data-kind=normal]', 1, 'top'], ['#role', 2, 'top'], ['#menu', 3, 'top'],
    ['.post', 4], ['.post.rolex', 5], ['.post.gone', 6], ['#sizer', 7], ['.post:has(.lock) ~ .post:has(.lock)', 8]])`);
  await wait(400);
  await save(win, 'overview');
  fs.writeFileSync(path.join(DEMO, 'hits.json'), JSON.stringify({ zoom, bounds: win.getBounds(), rects: lastHits }));   // checked, not shown
  await js("document.body.classList.remove('bars')");
  await js('window.__marks([])');
  await js("window.__setTab('sub')");
  await wait(500);
  await save(win, 'sub-tab');
  await js("window.__setTab('normal')");
  await wait(400);
  // 잠망호 표시: 표시 (in the 망호 tab) and 숨김, from the 잠망호 tab (review shots, not in the README)
  for (const subs of ['show', 'hide']) {
    await js("window.__setTab('sub')");
    demoWindow({ subs, tab: undefined });
    await wait(500);
    await save(win, `subs-${subs}`);
  }
  demoWindow();
  await wait(400);
  // 작성자 = 닉(코드) on a wider overlay (the width bar), its live label showing
  saveCfg({ width: 364 });
  place();
  demoWindow({ nickMode: 'code', width: 364 });
  toPage({ type: 'width', width: 340, live: true });
  await wait(700);
  await js("document.body.classList.add('wsizing')");
  await wait(250);
  await save(win, 'nick-width');
  await js("document.body.classList.remove('wsizing')");
  toPage({ type: 'width', width: 340, live: false });
  // 배율 120 %: the whole overlay grows with it
  saveCfg({ width: DEFAULTS.width + 24, scale: 120 });
  place();
  demoWindow();
  await wait(700);
  await save(win, 'font-large');
  saveCfg({ scale: 100 });
  place();
  await wait(600);
  if (await js("window.__tipTest('.post.rolex')")) { await wait(700); await save(tipWin, 'tooltip'); }
  tipAnchor = null;
  placeTip();
  await wait(300);
  // a line with a password: the tooltip shows it first
  if (await js("window.__tipTest('.post:has(.lock):not(.rolex):not(.gone)')")) { await wait(700); await save(tipWin, 'tooltip-pw'); }
  tipAnchor = null;
  placeTip();
  // the menus, drawn offscreen (ctxmenu.shot): no menu at the pointer and no click catcher over the
  // user's screen (user 2026-11-27). The ☰ menu as it nearly always is: the update check has run (v… 최신)
  Object.assign(uui.state(), { info: { available: false }, at: Date.now() - 12 * 60000, error: '' });
  await saveMenu(menuItems(), 'menu');
  await saveMenu(roleMenuItems(), 'menu-role');
  // 복사 (review shots, not in the README; what would be copied goes to copied.txt): a line's
  // right-click menu, then what its '암호 복사하기' does
  const pwPost = scan.last.posts.find((p) => p.pw && p.pw.value);
  await saveMenu(postMenuItems(pwPost), 'menu-post');
  postMenuAct(pwPost, 'copy-pw');
  await wait(2300);                                    // that toast goes
  // the bubbles over the 🔒 and the author cell (작성자 = 닉(코드)), then a press on each
  demoWindow({ nickMode: 'code' });
  await wait(500);
  const lockSel = `.post:has(.lockb):not(.gone) .lockb`;
  if (await js(`window.__popTest(${JSON.stringify(lockSel)})`)) await save(win, 'pop-pw');
  if (await js("window.__popTest('.post:nth-of-type(3) .nick')")) await save(win, 'pop-nick');
  await js('window.__popTest(null)');
  await js(`document.querySelector(${JSON.stringify(lockSel)}).click()`);
  await wait(400);
  await save(win, 'lock-done');
  await save(toast.window(), 'toast-copy-pw');
  await wait(1300);
  await js("document.querySelector('.post:nth-of-type(3) .nick').click()");
  await wait(400);
  await save(toast.window(), 'toast-copy-nick');
  await wait(2300);
  demoWindow();
  await wait(300);
  // 지금 스캔: one toast, progress then the result (review shots, not in the README)
  notify({ id: 'scan-now', text: '스캔 중…', level: 'info', sec: 30, by: '스캐너' });
  await wait(900);
  await save(toast.window(), 'toast-scan');
  notify({ id: 'scan-now', text: '스캔 완료 · 새 글 2', level: 'info', sec: 2, by: '스캐너' });
  await wait(500);
  await save(toast.window(), 'toast-scan-done');
  await wait(2800);
  // an empty 망호 tab (the designer's picture), then the posts back
  toPage({ type: 'snapshot', ...scan.last, posts: scan.last.posts.filter((p) => p.kind === 'sub') });
  await wait(600);
  await save(win, 'empty-tab');
  toPage({ type: 'snapshot', ...scan.last });
  await wait(400);
  // the toast window: an update result and a problem that just appeared (made up)
  notify({ text: '9.9.0으로 업데이트됨', level: 'info', sec: 30, by: '업데이트' });
  notify({ text: '스캔 실패 2회 연속 — 갤러리 응답 없음', level: 'warn', sec: 30, by: '스캐너' });
  await wait(1200);
  await save(toast.window(), 'toast');
  // a newer release, as the update check reports it: the bubble and the dot on the ☰
  toPage({ type: 'update', version: '9.9.0', pill: true });
  await wait(400);
  await save(win, 'update-pill');
  toPage({ type: 'update', version: '', pill: false });
  await uui.demo(path.join(DEMO, 'update'));
  for (const f of fs.readdirSync(DEMO)) {             // keep the steps the README shows
    if (f.startsWith('update-') && !['update-available.png', 'update-downloading.png', 'update-pill.png'].includes(f)) fs.rmSync(path.join(DEMO, f));
  }
  if (ctx) console.warn('demo: a real menu (and its click catcher) was opened');
  process.env.NOTICE_SHOT = path.join(DEMO, 'notice.png');
  await consent.ask({ dir: __dirname, iconDir: ASSETS, title: NOTICE_TITLE });
  app.quit();
}

function takeShots() {
  shotDone = true;
  setTimeout(async () => {
    const save = async (w, name) => {
      const img = await w.webContents.capturePage();
      fs.writeFileSync(SHOT.replace(/\.png$/, `-${name}.png`), img.toPNG());
    };
    await win.webContents.executeJavaScript("window.__setExpanded(true); window.__setTab('normal')");
    await new Promise((r) => setTimeout(r, 500));
    await save(win, 'list');
    // the 잠수함 tab and one of its tooltips, then back
    await win.webContents.executeJavaScript("window.__setTab('sub')");
    await new Promise((r) => setTimeout(r, 600));
    await save(win, 'sub');
    if (await win.webContents.executeJavaScript("window.__tipTest('.post:not(.gone)') || window.__tipTest('.post')")) {
      await new Promise((r) => setTimeout(r, 700));
      await save(tipWin, 'tip-sub');
    }
    await win.webContents.executeJavaScript("window.__setTab('normal')");
    await new Promise((r) => setTimeout(r, 400));
    await win.webContents.executeJavaScript("document.body.classList.add('show-nick')");
    await new Promise((r) => setTimeout(r, 800));
    await save(win, 'list-nick');
    await win.webContents.executeJavaScript("document.body.classList.remove('show-nick')");
    // the age colours, on made-up ages (9초, 3분, 6분, 12분, 25분, ...)
    await win.webContents.executeJavaScript(`(() => { const ago = [9e3, 18e4, 36e4, 72e4, 15e5, 2e5, 7e5, 4e5, 9e4, 3e6];
      document.querySelectorAll('.post').forEach((r, i) => { r.post = { ...r.post, t: Date.now() - ago[i % ago.length] }; }); tick(); })()`);
    await new Promise((r) => setTimeout(r, 300));
    await save(win, 'ages');
    for (const [name, sel] of [['tip-open', '.post:not(.gone)'], ['tip-gone', '.post.gone.by-comment'], ['tip-count', '.tab.on']]) {
      const ok = await win.webContents.executeJavaScript(`window.__tipTest(${JSON.stringify(sel)})`);
      if (!ok) continue;
      await new Promise((r) => setTimeout(r, 700));
      await save(tipWin, name);
    }
    // 내 직군 = 딜, with two made-up open 랏힐 lines (rows 3 and 5) and a stale one
    await win.webContents.executeJavaScript(`(() => { const rows = document.querySelectorAll('.post');
      [2, 4].forEach((i) => { if (rows[i]) rows[i].post = { ...rows[i].post, departed: null, t: Date.now() - 4e5, roles: ['heal'], roleText: '랏힐' }; });
      window.__setRole('deal'); })()`);
    await new Promise((r) => setTimeout(r, 400));
    await save(win, 'role');
    for (const [name, sel] of [['tip-role', '.post.rolex'], ['tip-rolechip', '#role']]) {
      if (!(await win.webContents.executeJavaScript(`window.__tipTest(${JSON.stringify(sel)})`))) continue;
      await new Promise((r) => setTimeout(r, 700));
      await save(tipWin, name);
    }
    // docking, with a made-up pointer (the real one is never moved): grab the ☰, drag onto
    // the quest tracker, capture the guide, drop - it must be pushed off the tracker
    const g = gameRectDip();
    if (g) {
      const b0 = win.getBounds();
      let pt = { x: b0.x + b0.width - 10, y: b0.y + 8 };
      dock.start(() => pt);
      pt = { x: g.x + g.width - 40 - 10, y: g.y + 0.22 * g.height + 8 };
      await new Promise((r) => setTimeout(r, 400));
      await save(dock.guideWindow(), 'dock-guide');
      await save(win, 'dock-win');
      const res = dock.end();
      await new Promise((r) => setTimeout(r, 300));
      const b1 = win.getBounds();
      fs.writeFileSync(SHOT.replace(/\.png$/, '-dock.json'), JSON.stringify({ game: g, before: b0, result: res, after: b1, cfg: { align: cfg.align, dx: cfg.dx, fy: cfg.fy } }, null, 1));
      // and a snap to the top-left corner: dropped 12 / 14 DIP in from the edges -> 8 / 8
      let p2 = { x: b1.x + b1.width - 10, y: b1.y + 8 };
      dock.start(() => p2);
      p2 = { x: g.x + 12 + b1.width - 10, y: g.y + 14 + 8 };
      await new Promise((r) => setTimeout(r, 300));
      await save(dock.guideWindow(), 'dock-corner');
      const res2 = dock.end();
      fs.writeFileSync(SHOT.replace(/\.png$/, '-dock2.json'), JSON.stringify({ result: res2, after: win.getBounds() }, null, 1));
    }
    await win.webContents.executeJavaScript("window.__setExpanded(false); setProblems(['스캔 실패 2회 연속 — 화면 확인용'])");
    await new Promise((r) => setTimeout(r, 500));
    await save(win, 'collapsed');
    app.quit();
  }, 800);
}

ipcMain.on('ui', (_e, action, arg) => {
  if (!win || win.isDestroyed()) return;
  if (action === 'hits') {
    // the rectangles that take the mouse (hitrects.js); the page's own 'hover' reports are not
    // used any more - they only came while forwarded mouse moves did
    lastHits = arg;
    if (hits) hits.setRects(arg);
  } else if (action === 'near') {
    if (hits) hits.setNear(arg);       // what is drawn + the size bars' strips: the bars show there
  } else if (action === 'keep') {
    if (hits) hits.setKeep(arg);       // the whole area: once shown, the bars stay while the pointer is in it
  } else if (action === 'tip') {
    tipAnchor = arg ? arg.rect : null;
    tipReady = false;
    placeTip();
    if (arg && tipWin && !tipWin.isDestroyed()) {
      tipSeq += 1;
      tipWin.webContents.send('feed', { type: 'tip', model: arg.model, seq: tipSeq, text: cfg.text / 100 });
    }
  } else if (action === 'menu') {
    popupMenu();
  } else if (action === 'drag-start') {
    tipAnchor = null;
    placeTip();
    if (dock) dock.start();
  } else if (action === 'drag-end' || action === 'drop') {
    if (dock) dock.end();
  } else if (action === 'height') {
    const h = Math.max(24, Math.ceil(Number(arg) || 0));
    if (h !== height) { height = h; place(); }
  } else if (action === 'expanded') {
    saveCfg({ expanded: !!arg });
  } else if (action === 'tab') {
    saveCfg({ tab: arg === 'sub' ? 'sub' : 'normal' });
  } else if (action === 'col') {
    colClick(arg);
  } else if (action === 'height-drag') {
    // the height bar, arg = { on, base, min } (CSS px): followed here (dock.heightStart) - with the
    // content at the area's bottom the bar is on its top, and the window's top moves with the cursor
    if (arg && arg.on) {
      sizing = true;                   // keep taking the mouse meanwhile
      tipAnchor = null;
      placeTip();
      const g = !appMode && gameRectDip();
      if (dock) {
        dock.heightStart({
          up: !!g && cfg.valign === 'bottom', zoom, base: Math.round(Number(arg.base) || 0),
          min: Math.max(40, Math.round(Number(arg.min) || 80)), max: g ? dockLib.areaRect(g, cfg, zoom).room : 4000,
          onHeight: (h, done, moved) => {
            if (moved) { cfg.maxH = h; place(); }         // live; kept when let go
            if (done) { sizing = false; if (moved) saveCfg({ maxH: h }); showBars(hits ? hits.isNear() : false); }
          },
        });
      }
    } else if (dock) dock.heightEnd();
    showBars(hits ? hits.isNear() : false);
  } else if (action === 'width-drag') {
    // the side bar: arg = { on, min (CSS px the header needs) }
    sizing = !!(arg && arg.on);
    widthDrag(!!(arg && arg.on), arg && arg.min, arg && arg.edge);
    showBars(hits ? hits.isNear() : false);
  } else if (action === 'width-reset') {
    saveCfg({ width: DEFAULTS.width });
    place();
    toPage({ type: 'width', width: cfg.width, live: false });
  } else if (action === 'maxh') {
    // double-click on the height bar: null = to the game window's edge (no limit as a plain window)
    saveCfg({ maxH: arg == null ? null : Math.max(80, Math.round(Number(arg) || 0)) });
    place();
  } else if (action === 'role-menu') {
    openMenu(roleMenuItems, (id, r) => { if (id === 'role') { saveCfg({ role: r }); toPage(windowState()); } return false; });
  } else if (action === 'open') {
    // only a post from the last scan, by number - the page never hands over a URL
    const p = postByNo(arg);
    if (p) shell.openExternal(p.url);
  } else if (action === 'copy') {
    if (arg && (arg.what === 'pw' || arg.what === 'writer')) copyPost(arg.no, arg.what);
  } else if (action === 'post-menu') {
    // a line's right-click: built from the newest scan while open (the post may have changed)
    const p = postByNo(arg);
    if (p) openMenu(() => postMenuItems(postByNo(p.no) || p), (id) => postMenuAct(postByNo(p.no) || p, id));
  } else if (action === 'update-open') {
    if (uui) uui.show();                // the overlay's "새로운 업데이트가 있습니다!" pill
  } else if (action === 'open-list') {
    shell.openExternal(scanner.listUrl(state.src));
  }
});

// No page of ours goes anywhere by itself (pages load by loadFile / a hash; links open in the
// browser through shell). Anything dropped on or clicked in a window - a link, a file - would load
// in it with its preload still there: every window refuses, and opens no new ones. A window that
// sets its own open handler later (after this) keeps that one.
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // started again by hand: show it (also when hidden for want of a game); the login start of a copy already
  // running (autostart.js) changes nothing
  app.on('second-instance', (_e, argv) => { if (!autostartLib.quiet(argv)) setShow(cfg.show === 'hidden' ? (cfg.showBefore || 'always') : cfg.show); });
  app.whenReady().then(async () => {
    cfg = loadCfg();
    if (cfgOlder) saveCfg({});
    uui = makeUpdateUi();
    if (process.env.UPDATE_DEMO) { await uui.demo(process.env.UPDATE_DEMO); app.quit(); return; }
    if (process.env.MOBINGI_UPDATE_SELFTEST) { await uui.selfTest(process.env.MOBINGI_UPDATE_SELFTEST); return; }
    logLine('info', '스캐너', `시작 · ${app.getVersion()}`);
    const noticeV = consent.noticeVersion(__dirname);
    noticeNow = noticeV;
    // (a test run over a stand-in game - FAKE_GAME, own settings folder - never puts the notice on the screen)
    if (!SHOT && !DEMO && !FAKE_GAME && (cfg.notice || 0) < noticeV) {
      // first run, or this version's notice is newer than the agreed one (e.g. a zip put over
      // by hand): ask before anything starts; with the old version kept aside, offer going back
      const guard = app.isPackaged && !DEV && uui.hasPrevious();
      // started fine (an update waiting on update-ok.json must not roll back while the notice is read)
      const onShown = () => { if (!DEV) updater.markHealthy(path.join(app.getPath('userData'), 'update-ok.json'), app.getVersion()); };
      // seen: an agreement to an older edition -> what changed since is marked, 달라진 점만 보기 (notice.js)
      const answer = await consent.ask({ dir: __dirname, iconDir: ASSETS, title: NOTICE_TITLE, mode: guard ? 'guard' : 'ask', onShown, zoom: cfg.scale / 100, near: gameAnchor, seen: cfg.notice || 0 });
      if (answer === 'rollback') { uui.rollback(); return; }
      if (answer !== true) { app.quit(); return; }
      saveCfg({ notice: noticeV, noticeAt: new Date().toISOString(), noticeDeclined: null });
    }
    if (cfg.source) state.src = { ...state.src, ...cfg.source };
    // 부팅 시 자동 실행 (autostart.js): only the built exe writes the login item (a source run shares this
    // settings file with it); every start puts the entry right
    autostart = autostartLib.create({
      name: 'mobingi-mangho-scanner', installed: () => app.isPackaged, exe: () => process.execPath,
      want: () => cfg.autostart === true, save: (on) => saveCfg({ autostart: on }),
      onFail: (_kind, text) => bubble(text),     // a write that did not stick (read back)
      login: { get: (o) => app.getLoginItemSettings(o), set: (o) => app.setLoginItemSettings(o) },
    });
    const testRun = !!(SHOT || DEMO || FAKE_GAME);
    if (!testRun) autostart.sync();
    // started at login (or again after an update made while hidden): with 숨김, hidden from the first moment
    // until the game window shows; started by hand: a plain window if there is no game (nogame.js)
    noGame = makeNoGame(!testRun && autostartLib.quiet(process.argv));
    startAuthors();
    startAgent();
    createTray();
    createWindow();
    starting = false;                  // from here, closing the last window quits
    createTipWindow();
    // 잠금 (lock.js): off the list 3 s -> dimmed, the mouse passes; shake on it to unlock
    lock = lockLib.create({
      win, zoom: () => zoom, ipc: ipcMain, toPage,
      enabled: () => cfg.lock === true, save: (on) => saveCfg({ lock: on }),
      appMode: () => appMode,
      blocked: () => !!(ctx && ctx.isOpen()) || isDragging() || sizing
        || !!(authorsUi && ((authorsUi.window() && authorsUi.window().isVisible()) || authorsUi.card())),
      onState: () => { if (cfg.lockShrink) { place(); toPage(windowState()); } },   // 잠금 때 작게 / 매우 작게 - at once (no fade: 2026-11-28)
      opacity: () => cfg.opacity || 1, side: () => (cfg.align === 'left' ? 'left' : 'right'),
    });
    // click-through from the cursor position (hitpoll.js) - not from forwarded mouse moves, which
    // stop while the game (run as administrator) is in front
    hits = hitpoll.create({
      win, zoom: () => zoom,
      sample: (p) => lock.sample(p), locked: () => lock.locked(),
      hold: () => isDragging() || sizing || appMode,
      onNear: showBars,
      get: () => interactive,
      set: (on) => {
        interactive = on;
        win.setIgnoreMouseEvents(!on, { forward: true });
        if (!on) {
          toPage({ type: 'hover-reset' });
          if (tipAnchor) { tipAnchor = null; placeTip(); }
        }
      },
    });
    toast = toastLib.create({
      under: raiseDialogs,               // (dialogs > toasts - user 2026-11-30)
      title: '망호 스캐너 알림', source: '스캐너',
      settings: () => cfg.toast, save: (p) => saveCfg({ toast: { ...cfg.toast, ...p } }),
      gameRect: gameRectDip, gameVisible, zoom: () => baseZoom, always: !!SHOT || !!DEMO,
      onLog: (id) => logCard(id),            // a 🪶 toast clicked: 앱 로그 at its entry
    });
    dock = dockLib.create({
      win, name: SHOT ? 'mangho-scanner-shot' : DEMO ? 'mangho-scanner-demo' : FAKE_GAME ? 'mangho-scanner-test' : 'mangho-scanner', title: '망호 스캐너',
      gameRect: gameRectDip, appMode: () => appMode, valign: () => cfg.valign, dock: () => cfg.dock,
      cursor: () => screen.getCursorScreenPoint(),
      onState: (s) => toPage({ type: 'movemode', ...s }),
      onDrop, keys: dragKeys, onCancel: afterCancel, refocus,     // (a release over the game; Esc - user 2026-12-01)
    });
    if (DEMO) { setTimeout(demoShots, 1500); return; }
    if (FAKE_GAME) {
      game = { found: true, rect: FAKE_GAME.split(',').map(Number), minimized: false, front: 'game' };
      checkMode();
      place();
      // what the test reads back: the window, the game window (DIP), the zoom, the page
      setTimeout(async () => {
        const page = await win.webContents.executeJavaScript(
          "({ body: document.body.className, vh: innerHeight, dpr: devicePixelRatio, root: document.getElementById('root').getBoundingClientRect().toJSON() })").catch(() => null);
        fs.writeFileSync(path.join(app.getPath('userData'), 'area-test.json'), JSON.stringify({ bounds: win.getBounds(), game: gameRectDip(), zoom, pageZoom: win.webContents.getZoomFactor(), cfg, page }));
      }, 2500);
      return;
    }
    startTracker();
    requestScan();
    if (!SHOT) {
      uui.start();
      setTimeout(() => uui.afterStart(), 4000);      // "x.y.z로 업데이트됨" / "되돌렸습니다" once the toasts are up
      if (app.isPackaged) setTimeout(() => updater.cleanup(path.join(process.resourcesPath, '.update'), app.getVersion()), 90 * 1000);
    }
    setInterval(() => zorder.arrange(raise), 2000);          // (only what is out of place moves - no flicker)
    setInterval(checkMode, 1000);
    setInterval(pushProblems, 5000);
    setInterval(() => {                // tooltip gone the moment the pointer is off the overlay
      if (!tipAnchor || !win || win.isDestroyed()) return;
      const p = screen.getCursorScreenPoint();
      const b = win.getBounds();
      if (p.x < b.x || p.y < b.y || p.x >= b.x + b.width || p.y >= b.y + b.height) {
        tipAnchor = null;
        placeTip();
      }
    }, 100);
  });
  app.on('before-quit', () => {
    quitting = true;
    if (agentCh) agentCh.stop();
    if (applog) applog.close();          // the repeat counts still in memory
    try { if (tracker.proc) tracker.proc.kill(); } catch { /* gone */ }
  });
  app.on('window-all-closed', () => { if (!starting && !BrowserWindow.getAllWindows().length) app.quit(); });
}
