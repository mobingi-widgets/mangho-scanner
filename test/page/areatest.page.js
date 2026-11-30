// the area model's logic with a stand-in cursor and an off-screen
// stand-in game window (nothing on the user's screen; appData in a temp folder).
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ROOT: dir } = require('../lib/env');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'areatest-'));
app.setPath('appData', tmpData);
app.setPath('userData', path.join(tmpData, 'ud'));

let ok = true;
const check = (what, cond, extra = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}${extra ? `  (${extra})` : ''}`); if (!cond) ok = false; };

app.whenReady().then(async () => {
  const dockLib = require(path.join(dir, 'src', 'shared', 'dock.js'));
  const hitpoll = require(path.join(dir, 'src', 'shared', 'hitpoll.js'));
  try {
    // ---------------------------------------------------------------- areaRect vs the old place()
    const old = (g, c, zoom) => {          // until 1.6.1 / 1.4.4: top at fy, the content limit below it
      const y = Math.round(g.y + c.fy * g.height);
      const gameRoom = Math.floor((g.y + g.height - y) / zoom) - 4;
      const w = Math.round(c.width * zoom);
      return { x: c.align === 'left' ? Math.round(g.x + c.dx) : Math.round(g.x + g.width - w - c.dx), y, w, limit: c.maxH ? Math.min(c.maxH, gameRoom) : gameRoom };
    };
    let same = 0;
    let n = 0;
    const bad = [];
    for (const g of [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 100, y: 50, width: 1280, height: 720 }, { x: -1600, y: 200, width: 1600, height: 900 }]) {
      for (const font of [0.85, 1, 1.2]) {
        const zoom = Math.max(0.75, Math.min(1.6, g.height / 680)) * font;
        for (const align of ['left', 'right']) {
          for (const fy of [0.05, 0.24, 0.37, 0.6, 0.85]) {
            for (const maxH of [null, 80, 300, 640, 2000]) {
              const c = { align, dx: align === 'left' ? 8 : 88, width: 258, fy, maxH, valign: 'top' };
              const a = dockLib.areaRect(g, c, zoom);
              const o = old(g, c, zoom);
              n += 1;
              const fits = a.y + a.h <= g.y + g.height && a.y >= g.y;
              if (a.x === o.x && a.y === o.y && a.w === o.w && a.css === Math.max(40, o.limit) && fits) same += 1;
              else bad.push(JSON.stringify({ g: g.height, font, align, fy, maxH, a, o }));
            }
          }
        }
      }
    }
    check('old settings = the same picture (x, top, width, room) in every case', same === n, `${same}/${n}${bad.length ? ' e.g. ' + bad[0] : ''}`);
    const g = { x: 100, y: 50, width: 1600, height: 900 };
    const z = 900 / 680;
    const b1 = dockLib.areaRect(g, { align: 'right', dx: 88, width: 258, valign: 'bottom', fyb: 0.95, maxH: 300 }, z);
    check('bottom: the bottom edge stays at fyb, height = maxH', b1.y + b1.h === Math.round(50 + 0.95 * 900) && b1.css === 300, JSON.stringify(b1));
    const b2 = dockLib.areaRect(g, { align: 'left', dx: 8, width: 258, valign: 'bottom', fyb: 0.95, maxH: null }, z);
    check('bottom + no limit: up to the game top (4 CSS px short)', b2.y >= g.y && b2.y - g.y <= Math.ceil(5 * z) && b2.y + b2.h === Math.round(50 + 0.95 * 900), JSON.stringify(b2));
    const b3 = dockLib.areaRect(g, { align: 'left', dx: 8, width: 258, valign: 'bottom', fyb: 0.3, maxH: 600 }, z);
    check('bottom near the top: cut to the room above', b3.y >= g.y && b3.css === b3.room, JSON.stringify(b3));
    const small = { x: 0, y: 0, width: 400, height: 120 };
    const b4 = dockLib.areaRect(small, { align: 'left', dx: 8, width: 258, valign: 'top', fy: 0.9, maxH: 600 }, 0.75);
    check('tiny game window: the area stays inside it', b4.y >= 0 && b4.y + b4.h <= 120, JSON.stringify(b4));

    // ---------------------------------------------------------------- drop: which side it sticks to
    const GAME = { x: -30000, y: 0, width: 1600, height: 900 };          // off every screen
    const win = new BrowserWindow({ x: -30000, y: 100, width: 300, height: 200, show: false, frame: false });
    // Windows keeps a window only so far off the screens (here about x -21800): the game window goes where the
    // overlay really is, 400 left of it - else it sits past the game's right end (docked right, the position 2026-12-01)
    GAME.x = win.getBounds().x - 400;
    let cur = { x: 0, y: 0 };
    let valign = 'top';
    let lastDrop = null;
    let refocusBack = () => Promise.resolve();
    // the shared registry of before (until 2026-11-30): this program's own old entry goes when it starts; another
    // program's stays and is never read
    const regOld = path.join(tmpData, 'mabimo-overlays');
    fs.mkdirSync(regOld, { recursive: true });
    fs.writeFileSync(path.join(regOld, 'area-test.json'), '{}');
    fs.writeFileSync(path.join(regOld, 'someone-else.json'), '{}');
    const dock = dockLib.create({
      win, name: 'area-test', title: 'area test', gameRect: () => GAME, appMode: () => false, valign: () => valign,
      cursor: () => cur, onState: () => {}, onDrop: (r) => { lastDrop = r; },
      refocus: { start() {}, back: () => refocusBack() },        // (the game back in front - a stand-in, below)
    });
    await wait(300);
    check('starting: its own old registry entry removed, another program\'s left as it was (the folder stays)',
      !fs.existsSync(path.join(regOld, 'area-test.json')) && fs.existsSync(path.join(regOld, 'someone-else.json')));
    const regBefore = () => fs.readdirSync(regOld).map((f) => `${f}:${fs.statSync(path.join(regOld, f)).mtimeMs}`).join('|');
    const reg0 = regBefore();
    const dropAt = async (top, h, now) => {
      valign = now;
      win.setBounds({ x: GAME.x + 400, y: 100, width: 300, height: h });
      await wait(20);
      const b = win.getBounds();
      cur = { x: b.x + 10, y: b.y + 10 };
      dock.start();
      cur = { x: b.x + 10, y: GAME.y + top + 10 };
      await wait(60);
      return dock.end();
    };
    let r = await dropAt(12, 200, 'bottom');
    check('snapped to the top line -> top', r.valign === 'top' && Math.abs(r.fy * 900 - 8) < 1, `${r.valign} fy ${r.fy.toFixed(3)}`);
    r = await dropAt(900 - 200 - 14, 200, 'top');
    check('snapped to the bottom line -> bottom, fyb at the line', r.valign === 'bottom' && Math.abs(r.fyb * 900 - 892) < 1, `${r.valign} fyb ${r.fyb.toFixed(3)}`);
    r = await dropAt(600, 200, 'top');
    check('small, middle in the lower third -> bottom', r.valign === 'bottom', `${r.valign} mid ${((600 + 100) / 900).toFixed(2)}`);
    r = await dropAt(100, 200, 'bottom');
    check('small, middle in the upper third -> top', r.valign === 'top', r.valign);
    r = await dropAt(352, 200, 'top');
    check('small, middle third -> keeps top', r.valign === 'top', r.valign);
    r = await dropAt(352, 200, 'bottom');
    check('small, middle third -> keeps bottom', r.valign === 'bottom', r.valign);
    r = await dropAt(200, 600, 'top');
    check('taller than half the game, middle low -> keeps its side', r.valign === 'top', `${r.valign} mid ${((200 + 300) / 900).toFixed(2)}`);
    r = await dropAt(260, 600, 'top');
    check('taller than half, not snapped, middle at 62% -> keeps top', r.valign === 'top', r.valign);
    check('onDrop got the result', lastDrop && lastDrop.valign === r.valign);
    // dropped right onto another overlay (an entry where the old registry was): it stays exactly there, overlapping
    // (user 2026-11-30 - some keep them overlapped on purpose)
    const wbx = win.getBounds();
    fs.writeFileSync(path.join(regOld, 'other.json'), JSON.stringify({ name: 'other', title: '다른 오버레이', pid: process.pid, t: Date.now(),
      bounds: { x: wbx.x, y: GAME.y + 300, width: 300, height: 200 } }));
    r = await dropAt(320, 200, 'top');
    check('dropped onto another overlay: stays where dropped (no pushing aside), no "pushed"',
      !('pushed' in r) && Math.abs(r.fy * 900 - 320) <= 4 && r.dropped && Math.abs(r.dropped.y - (GAME.y + 320)) <= 4, JSON.stringify(r));
    fs.unlinkSync(path.join(regOld, 'other.json'));

    // ---------------------------------------------------------------- the position (user 2026-12-01): the real guide
    // docked top, pulled down (the margin and its ruler), then past the middle line (docked bottom) - pictures in
    // %TEMP%\mangho-test\position
    const SHOTS = path.join(os.tmpdir(), 'mangho-test', 'position');
    fs.mkdirSync(SHOTS, { recursive: true });
    const guide = dock.guideWindow();
    const gtext = () => guide.webContents.executeJavaScript("[document.getElementById('label').textContent, !!document.querySelector('.ruler'), !!document.querySelector('.mid'), !!document.querySelector('.line.on')]");
    const shoot = async (name) => { await wait(150); fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await guide.webContents.capturePage()).toPNG()); };
    win.setBounds({ x: GAME.x + 600, y: 100, width: 300, height: 200 });
    await wait(20);
    const pb = win.getBounds();
    cur = { x: pb.x + 10, y: pb.y + 10 };
    dock.start();
    cur = { x: pb.x + 10, y: GAME.y + 12 + 10 };           // onto the top line: docked there, margin 8
    await wait(60);
    cur = { x: pb.x + 10, y: GAME.y + 12 + 10 + 56 };      // pulled down 56 more: margin 64
    await wait(80);
    let gt = await gtext();
    await shoot('top-margin');
    check('the guide while docked top and pulled down: "위에 붙음 · 여백 64px · 가로 …" with the ruler, the middle line, the top line lit',
      /^위에 붙음 · 여백 64px · 가로 \d+% \(가운데\) · Esc 취소$/.test(gt[0]) && gt[1] && gt[2] && gt[3] && win.getBounds().y === GAME.y + 64, JSON.stringify([gt, win.getBounds()]));
    cur = { x: pb.x + 10, y: GAME.y + 400 + 14 };          // its middle (500) past the game's (450): docked bottom
    await wait(80);
    gt = await gtext();
    await shoot('flip-bottom');
    r = dock.end();
    const mb = GAME.y + GAME.height - (GAME.y + 400 + win.getBounds().height);        // (the real height: 200 or 201 by scaling)
    check(`...past the middle line: "아래에 붙음 · 여백 ${mb}px", the result docked bottom with that margin, no jump`,
      gt[0].startsWith(`아래에 붙음 · 여백 ${mb}px`) && r.dock === 'bottom' && r.m === mb && r.valign === 'bottom' && win.getBounds().y === GAME.y + 400, JSON.stringify([gt, r]));

    // ---------------------------------------------------------------- the catcher (user 2026-12-01: a release over the
    // game never reached the overlay): a see-through window under it during a drag only - let go on it = dropped there,
    // Esc on it = back where it was; none left after
    const catchers = () => BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed() && x.getTitle() === 'drag catcher');
    const onCatcher = (js) => dock.catcherWindow().webContents.executeJavaScript(js);
    await wait(100);                                       // (the last drag's catcher goes once the game is in front again)
    check('no catcher while nothing is dragged', catchers().length === 0 && dock.catcherWindow() === null);
    win.setBounds({ x: GAME.x + 600, y: 100, width: 300, height: 200 });
    await wait(20);
    let cb = win.getBounds();
    cur = { x: cb.x + 10, y: cb.y + 10 };
    dock.start();
    await wait(400);                                       // (its page loads)
    const cw = dock.catcherWindow();
    check('a drag: its catcher - one window, "drag catcher", 1 % black (it takes the clicks), over the display the drag is on',
      catchers().length === 1 && !!cw && (await onCatcher('getComputedStyle(document.body).backgroundColor')) === 'rgba(0, 0, 0, 0.01)', String(catchers().length));
    cur = { x: cb.x + 10, y: GAME.y + 160 + 10 };
    await wait(80);
    await onCatcher("window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))");   // let go over it (over the game)
    await wait(150);
    check('...let go on the catcher: the drag ended there (the spot saved), the catcher gone', !dock.active() && lastDrop && Math.abs(lastDrop.fy * 900 - 160) <= 4
      && catchers().length === 0 && dock.catcherWindow() === null, JSON.stringify(lastDrop));
    win.setBounds({ x: GAME.x + 600, y: 100, width: 300, height: 200 });
    await wait(20);
    cb = win.getBounds();
    lastDrop = null;
    cur = { x: cb.x + 10, y: cb.y + 10 };
    dock.start();
    await wait(400);
    cur = { x: cb.x + 10, y: GAME.y + 500 };
    await wait(80);
    const movedTo = win.getBounds().y;
    await onCatcher("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await wait(150);
    check('Esc on the catcher: back where it was (moved meanwhile), nothing saved, the catcher gone',
      !dock.active() && movedTo !== cb.y && win.getBounds().y === cb.y && lastDrop === null && catchers().length === 0, JSON.stringify([cb.y, movedTo, win.getBounds().y]));
    let ww = null;
    dock.widthStart({ side: 'left', zoom: 1, min: 100, max: 600, base: 300, onWidth: (w, done) => { ww = [w, done]; } });
    await wait(400);
    check('the width bar too: a catcher while it is dragged', catchers().length === 1);
    await onCatcher("window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))");
    await wait(150);
    check('...let go on it: the width ended (done), the catcher gone', !dock.widthActive() && ww && ww[1] === true && catchers().length === 0, JSON.stringify(ww));
    // the game back in front: the catcher - passing the mouse already - stays until that is done, then goes
    let backDone = null;
    refocusBack = () => new Promise((r) => { backDone = r; });
    cb = win.getBounds();
    cur = { x: cb.x + 10, y: cb.y + 10 };
    dock.start();
    await wait(400);
    const held = dock.catcherWindow();
    dock.end();
    await wait(60);
    check('the drag over, the game being put in front: its catcher still there (keeping the focus) until that is done',
      !dock.active() && catchers().length === 1 && held && !held.isDestroyed());
    backDone();
    await wait(60);
    check('...done: the catcher gone', catchers().length === 0);
    refocusBack = () => new Promise(() => {});              // never answered
    dock.start();
    await wait(400);
    dock.end();
    await wait(450);
    check('...never answered: gone anyway after a moment (REFOCUS_MS)', catchers().length === 0);
    refocusBack = () => Promise.resolve();

    // ---------------------------------------------------------------- the height bar (main-driven)
    const runH = async (o, moves) => {
      win.setBounds(o.bounds);
      await wait(20);
      const b = win.getBounds();
      cur = { x: b.x + 50, y: o.up ? b.y + 3 : b.y + b.height - 3 };
      const calls = [];
      dock.heightStart({ up: o.up, zoom: o.zoom, base: o.base, min: 80, max: o.max ?? 2000, onHeight: (h, done, moved) => calls.push({ h, done, moved }) });
      for (const dy of moves) { cur = { x: cur.x, y: cur.y + dy }; await wait(40); }
      dock.heightEnd();
      return calls;
    };
    let c = await runH({ bounds: { x: GAME.x + 400, y: 100, width: 300, height: 400 }, up: false, zoom: 1.25, base: 320 }, []);
    check('height bar, a click: base kept, not moved', c.length === 1 && c[0].h === 320 && c[0].done && !c[0].moved, JSON.stringify(c));
    c = await runH({ bounds: { x: GAME.x + 400, y: 100, width: 300, height: 400 }, up: false, zoom: 1.25, base: 320 }, [1]);
    check('height bar, 1 DIP jitter: no change', c[c.length - 1].h === 320 && !c[c.length - 1].moved, JSON.stringify(c));
    c = await runH({ bounds: { x: GAME.x + 400, y: 100, width: 300, height: 400 }, up: false, zoom: 1.25, base: 320 }, [25, 25]);
    check('bar under the content, dragged down 50 DIP at x1.25 -> +40', c[c.length - 1].h === 360 && c[c.length - 1].moved, String(c[c.length - 1].h));
    c = await runH({ bounds: { x: GAME.x + 400, y: 300, width: 300, height: 400 }, up: true, zoom: 1.25, base: 320 }, [-25, -25]);
    check('bar on top (content at the bottom), dragged up 50 DIP -> +40', c[c.length - 1].h === 360, String(c[c.length - 1].h));
    c = await runH({ bounds: { x: GAME.x + 400, y: 300, width: 300, height: 400 }, up: true, zoom: 1.25, base: 320 }, [60]);
    check('bar on top dragged down 60 DIP -> -48', c[c.length - 1].h === 272, String(c[c.length - 1].h));
    c = await runH({ bounds: { x: GAME.x + 400, y: 100, width: 300, height: 400 }, up: false, zoom: 1, base: 320, max: 350 }, [200]);
    check('stops at the room to the game edge', c[c.length - 1].h === 350, String(c[c.length - 1].h));
    c = await runH({ bounds: { x: GAME.x + 400, y: 100, width: 300, height: 400 }, up: false, zoom: 1, base: 320 }, [-500]);
    check('never below the floor (80)', c[c.length - 1].h === 80, String(c[c.length - 1].h));
    // another overlay right under it (written where the old registry was): nothing stops it any more (2026-11-30)
    const reg = regOld;
    fs.mkdirSync(reg, { recursive: true });
    // (the window is where Windows lets it be - far off-screen it gets moved - so the other overlay
    // is placed from its real bounds)
    const other = async (bounds, rel) => {
      win.setBounds(bounds);
      await wait(20);
      const wb = win.getBounds();
      fs.writeFileSync(path.join(reg, 'other.json'), JSON.stringify({ name: 'other', title: '다른 오버레이', pid: process.pid, t: Date.now(), bounds: rel(wb) }));
    };
    const B1 = { x: GAME.x + 400, y: 100, width: 300, height: 400 };
    await other(B1, (wb) => ({ x: wb.x + 50, y: wb.y + wb.height + 58, width: 200, height: 100 }));
    c = await runH({ bounds: B1, up: false, zoom: 1, base: 400 }, [300]);
    check('another overlay 58 DIP below: not stopped (+300) - the programs know nothing of each other', c[c.length - 1].h === 700, String(c[c.length - 1].h));
    await other(B1, (wb) => ({ x: wb.x + wb.width + 20, y: wb.y + wb.height + 58, width: 200, height: 100 }));
    c = await runH({ bounds: B1, up: false, zoom: 1, base: 400 }, [300]);
    check('an overlay beside (not under) does not stop it', c[c.length - 1].h === 700, String(c[c.length - 1].h));
    const B2 = { x: GAME.x + 400, y: 300, width: 300, height: 400 };
    fs.unlinkSync(path.join(reg, 'other.json'));
    const free = await runH({ bounds: B2, up: true, zoom: 1, base: 400 }, [-300]);
    await other(B2, (wb) => ({ x: wb.x + 50, y: wb.y - 100 - 30, width: 200, height: 100 }));
    c = await runH({ bounds: B2, up: true, zoom: 1, base: 400 }, [-300]);
    check('content at the bottom, an overlay 30 DIP above: not stopped (as without it)', c[c.length - 1].h === free[free.length - 1].h && c[c.length - 1].h > 422,
      `${c[c.length - 1].h} / ${free[free.length - 1].h}`);
    // the width bar on the anchored side (align right: the right edge moves, the left one stays)
    const runW = async (bounds, side, moves, base, max = 2000) => {
      win.setBounds(bounds);
      await wait(20);
      const b = win.getBounds();
      cur = { x: side === 'right' ? b.x + b.width - 3 : b.x + 3, y: b.y + 100 };
      const calls = [];
      dock.widthStart({ side, zoom: 1, base, min: 160, max, onWidth: (w, done) => calls.push({ w, done }) });
      for (const dx of moves) { cur = { x: cur.x + dx, y: cur.y }; await wait(40); }
      dock.widthEnd();
      return calls;
    };
    let wc = await runW(B1, 'right', [], 300);
    check('anchored width bar, a click: unchanged', wc.length === 1 && wc[0].w === 300 && wc[0].done, JSON.stringify(wc));
    wc = await runW(B1, 'right', [20, 20], 300);
    check('anchored (right) edge dragged right 40 -> +40', wc[wc.length - 1].w === 340, String(wc[wc.length - 1].w));
    wc = await runW(B1, 'right', [-60], 300);
    check('anchored (right) edge dragged left 60 -> -60', wc[wc.length - 1].w === 240, String(wc[wc.length - 1].w));
    wc = await runW(B1, 'right', [200], 300, 320);
    check('anchored edge stops at the snap line (max)', wc[wc.length - 1].w === 320, String(wc[wc.length - 1].w));
    await other(B1, (wb) => ({ x: wb.x + wb.width + 30, y: wb.y + 50, width: 200, height: 100 }));
    wc = await runW(B1, 'right', [200], 300);
    check('anchored edge: an overlay on that side does not stop it (+200)', wc[wc.length - 1].w === 500, String(wc[wc.length - 1].w));
    fs.unlinkSync(path.join(reg, 'other.json'));
    check('all through: the registry folder never written by it (only the test\'s own stand-in files came and went)',
      regBefore() === reg0, `${reg0} -> ${regBefore()}`);

    // ---------------------------------------------------------------- hitpoll keep
    const hw = new BrowserWindow({ x: -30000, y: 100, width: 300, height: 500, show: false, frame: false });
    hw.showInactive();
    await wait(100);
    const hb = hw.getBounds();
    let hcur = { x: hb.x + 5, y: hb.y + 400 };
    const nears = [];
    const hp = hitpoll.create({ win: hw, zoom: () => 1, cursor: () => hcur, get: () => false, set: () => {}, onNear: (nOn) => nears.push(nOn), every: 10 });
    hp.setNear([[0, 0, 300, 120]]);                     // the content at the top
    hp.setKeep([[0, 0, 300, 500]]);                     // the whole area
    await wait(50);
    const states = [];
    states.push(hp.isNear());                           // in the empty part, never near before: off
    hcur = { x: hb.x + 50, y: hb.y + 50 }; await wait(50); states.push(hp.isNear());     // the content: on
    hcur = { x: hb.x + 150, y: hb.y + 480 }; await wait(50); states.push(hp.isNear());   // down to the far edge: stays
    hcur = { x: hb.x + 150, y: hb.y + 520 }; await wait(50); states.push(hp.isNear());   // out of the area: off
    hcur = { x: hb.x + 150, y: hb.y + 300 }; await wait(50); states.push(hp.isNear());   // back over the empty part: off
    check('keep: passing over the empty area shows nothing; from the content it stays; out = off',
      JSON.stringify(states) === '[false,true,true,false,false]', JSON.stringify(states));
    hp.stop();
    hw.destroy();
  } catch (e) {
    console.log('FAIL exception', e && e.stack);
    ok = false;
  }
  console.log(ok ? 'ALL OK' : 'SOME FAILED');
  try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch { /* temp */ }
  app.exit(ok ? 0 : 1);
});
