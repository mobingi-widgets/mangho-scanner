// the 차단·메모 window in the middle of the game (shared/place.js), above the overlay (no Electron, no window):
// a fake electron records every window's setBounds / moveTop; main.js raise() pulled out (extract.js).
const Module = require('module');
const path = require('path');
const { ROOT: dir } = require('../lib/env');

let ok = true;
const check = (what, cond, extra = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}${extra ? `  (${extra})` : ''}`); if (!cond) ok = false; };

// ---- the fake electron
const order = [];                        // moveTop calls, by window name, in order
const windows = [];
let work = { x: 0, y: 0, width: 1920, height: 1040 };
class FakeWin {
  constructor(opts) {
    this.opts = opts; this.name = opts.title || 'win'; this.bounds = { x: 0, y: 0, width: opts.width, height: opts.height };
    this.visible = false; this.destroyed = false; this.top = null; this.handlers = {}; windows.push(this);
    const self = this;
    this.webContents = {
      on: (ev, fn) => { (self.handlers[ev] = self.handlers[ev] || []).push(fn); },
      setWindowOpenHandler() {}, setZoomFactor(z) { self.zoom = z; }, send() {},
    };
  }
  setAlwaysOnTop(on, level) { this.top = on ? level : null; }
  loadFile() {}
  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); }
  isDestroyed() { return this.destroyed; }
  setIgnoreMouseEvents(v) { this.ignore = v; }
  isVisible() { return this.visible; }
  showInactive() { this.visible = true; }
  show() { this.visible = true; }
  focus() {}
  moveTop() { order.push(this.name); }
  setBounds(b) { this.bounds = { ...this.bounds, ...b }; }
  getBounds() { return { ...this.bounds }; }
  close() { this.destroyed = true; (this.handlers.closed || []).forEach((f) => f()); }
  loaded() { (this.handlers['did-finish-load'] || []).forEach((f) => f()); }
}
const ipcHandlers = {};
const fakeElectron = {
  BrowserWindow: FakeWin,
  ipcMain: { on: (ch, fn) => { ipcHandlers[ch] = fn; } },
  dialog: {},
  screen: {
    getDisplayMatching: () => ({ workArea: work }),
    getDisplayNearestPoint: () => ({ workArea: work }),
    getCursorScreenPoint: () => ({ x: 500, y: 500 }),
    getPrimaryDisplay: () => ({ workArea: work }),
  },
};
const realLoad = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? fakeElectron : realLoad.call(this, req, ...rest); };

const ui = require(path.join(dir, 'src', 'authors-ui.js'));
// (2026-11-28) the windows have room for the cards' shadows: placing is checked on the rect the window had before
// (the card and 6 px around it, 14 in height), the same numbers as then
const cw = require(path.join(dir, 'src', 'shared', 'cardwin.js'));
const frame = (b, z = 1) => { const c = cw.toCard(b, z); return { x: Math.round(c.x - 6 * z), y: Math.round(c.y - 6 * z), width: Math.round(c.width + 12 * z), height: Math.round(c.height + 14 * z) }; };
const toWin = (f, z = 1) => cw.toWindow({ x: f.x + 6 * z, y: f.y + 6 * z, width: f.width - 12 * z, height: f.height - 14 * z }, z);
const { firstRect } = ui;

// ---- placement maths (DIP) - the dialogs' rule (shared/place.js, user 2026-12-01): the middle of the game window
// (not beside the overlay any more), none: the middle of the primary monitor; kept inside the work area (8 in)
const A = { x: 0, y: 0, width: 1920, height: 1040 };
const game = { x: 100, y: 80, width: 1600, height: 900 };
let r = firstRect(game, 460, 420);
check('the game there -> its exact middle', r.x === 100 + 570 && r.y === 80 + 240 && r.width === 460 && r.height === 420, JSON.stringify(r));
r = firstRect(null, 460, 420);
check('no game (or minimized: near gives null) -> the middle of the primary monitor\'s work area', r.x === 730 && r.y === 310, JSON.stringify(r));
r = firstRect({ x: 1700, y: 900, width: 300, height: 200 }, 460, 420);
check('a game in the corner -> kept inside the work area, 8 in', r.x === 1920 - 460 - 8 && r.y === 1040 - 420 - 8, JSON.stringify(r));
r = firstRect(game, Math.round(460 * 1.2), 1200);
check('taller than the work area -> cut to it (8 each side)', r.height === 1040 - 16 && r.y === 8, JSON.stringify(r));

// ---- the window itself: first placement in the middle of the game; then the user moves it, the list
// grows (height report) -> it stays where they put it
let overlay = { ...game };
const store = { all: () => [], onChange() {}, get: () => null };
const auth = ui.create({ dir, store, title: '망호 스캐너', zoom: () => 1, near: () => overlay });
auth.open();
const mgr = windows[windows.length - 1];
mgr.name = 'manager';
mgr.loaded();
{
  const f = frame(mgr.bounds);
  check('opens in the middle of the game window', Math.abs(f.x + f.width / 2 - 900) <= 1 && Math.abs(f.y + f.height / 2 - 530) <= 1, JSON.stringify(f));
}
check('shown without taking the keyboard, always on top (screen-saver)', mgr.visible && mgr.top === 'screen-saver');
mgr.bounds = toWin({ ...frame(mgr.bounds), x: 300, y: 200 });                 // dragged by its title line
ipcHandlers['authors-ui']({ sender: mgr.webContents }, 'height', 500);
check('a height report after a move keeps the spot', frame(mgr.bounds).x === 300 && frame(mgr.bounds).y === 200 && frame(mgr.bounds).height === 500, JSON.stringify(frame(mgr.bounds)));
mgr.bounds = toWin({ ...frame(mgr.bounds), y: 900 });
ipcHandlers['authors-ui']({ sender: mgr.webContents }, 'height', 500);
check('...but stays inside the work area', frame(mgr.bounds).y === 1040 - 500 - 8, JSON.stringify(frame(mgr.bounds)));

// ---- z-order: main.js raise() with the list up, then the band card too
const { load } = require('../lib/extract');
const ovl = new FakeWin({ title: 'overlay', width: 300, height: 700 });
ovl.visible = true;
const tip = new FakeWin({ title: 'tooltip', width: 200, height: 40 });
const toastWin = new FakeWin({ title: 'toast', width: 340, height: 60 });
const st = { ctxOpen: false, tipUp: false, toastUp: false };
const { api } = load(path.join(dir, 'src', 'main.js'), ['raise', 'raiseDialogs'], {
  win: ovl, appMode: false, ctx: { isOpen: () => st.ctxOpen }, authorsUi: auth, logUi: null, tipWin: tip,
  toast: { window: () => toastWin }, uui: null, consent: { keepTop: () => false },
});
order.length = 0;
api.raise();
check('raise with the list up: overlay, then the list above it', JSON.stringify(order) === '["overlay","manager"]', JSON.stringify(order));
const asked = auth.confirmBand('10.30');
const cardWin = windows[windows.length - 1];
cardWin.name = 'card';
cardWin.loaded();
order.length = 0;
api.raise();
check('raise with the card too: overlay, list, card (the question on top)', JSON.stringify(order) === '["overlay","manager","card"]', JSON.stringify(order));
{
  const f = frame(cardWin.bounds);
  check('the 유동 band card opens in the middle of the game too', Math.abs(f.x + f.width / 2 - 900) <= 1 && Math.abs(f.y + f.height / 2 - 530) <= 1, JSON.stringify(f));
}
tip.visible = true; toastWin.visible = true;
order.length = 0;
api.raise();
// the layers (user 2026-11-30): dialogs > toasts > the overlay - a toast never covers the list or the card
check('a tooltip / toast showing: above the overlay, below the dialogs (overlay, tooltip, toast, list, card)',
  JSON.stringify(order) === '["overlay","tooltip","toast","manager","card"]', JSON.stringify(order));
st.ctxOpen = true;
order.length = 0;
api.raise();
check('a right-click / ☰ menu open -> nothing moves (the menu stays on top)', order.length === 0, JSON.stringify(order));
st.ctxOpen = false;
cardWin.close();
mgr.close();
order.length = 0;
api.raise();
check('both closed -> the overlay, then its tooltip / toast above it', JSON.stringify(order) === '["overlay","tooltip","toast"]', JSON.stringify(order));
// a toast that comes up puts the dialogs back above it (toast-ui.js under)
const src = require('fs').readFileSync(path.join(dir, 'src', 'main.js'), 'utf8');
check('the toast is made with under: raiseDialogs', /toastLib\.create\(\{[^}]*under: raiseDialogs/.test(src));
const tsrc = require('fs').readFileSync(path.join(dir, 'src', 'shared', 'toast-ui.js'), 'utf8');
check('toast-ui.js: under() right after its moveTop', /win\.moveTop\(\);\n\s*if \(o\.under\) o\.under\(\);/.test(tsrc));
asked.then((v) => {
  check('closing the card answers no', v === false);
  console.log(ok ? 'ALL OK' : 'SOME FAILED');
  process.exit(ok ? 0 : 1);
});
