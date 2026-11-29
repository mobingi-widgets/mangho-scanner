// Plain problem toasts + 앱 로그 (2026-11-29), main.js's own problems / pushProblems / runScan / scanNow / updateToast with
// stand-ins: a failed gallery read goes to the log with its error text (a status code - nothing from a post), two in a
// row say "갤러리를 읽지 못했습니다 (2회 연속)" once with 🪶, a 지금 스캔 that fails says "스캔 실패" with 🪶; the window
// tracker stopped says so in plain words; a failed update check in plain words, its error in the log.
'use strict';
const { file } = require('../lib/env');
const { load } = require('../lib/extract');
const t = require('../lib/check')();

const now = Date.now();
const toasts = [];
const logs = [];
const page = [];
let fail = null;                       // the next scan throws this
const scan = { last: null, okAt: 0, fails: 0, error: '', busy: false, timer: null, nextAt: 0, paused: false, startedAt: 0, pending: null, baseline: false };
const tracker = { proc: null, error: '', dead: false };
const stand = {
  scan, tracker, EVERY_MS: 60000, SCAN_GAP_MS: 0, cfg: { subs: 'tab', show: 'always' }, state: {}, SHOT: false, shotDone: true, authors: null,
  scanner: { scan: async () => { if (fail) throw fail; return { t: now, posts: [] }; } },
  hiddenNow: () => false, withAuthors: (s) => s, takeShots: () => {}, alertNew: () => {},
  setTimeout: () => 0, clearTimeout: () => {},
  toPage: (m) => page.push(m), updateTray: () => {},
  notify: (m) => { toasts.push(m); return true; },
  logLine: (level, src, msg, detail) => { const e = { id: `e${logs.length + 1}`, level, src, msg, detail }; logs.push(e); return e; },
};
const { api } = load(file('main.js'), ['ago', 'problems', 'lastProblems', 'knownProblems', 'problemKey', 'problemDetail', 'pushProblems',
  'manualScan', 'scanSay', 'HIDDEN_SAYS', 'requestScan', 'runScan', 'scanNow', 'updateToast'], stand);
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  await api.runScan();
  t.check('a good scan: no problem, nothing logged', api.problems().length === 0 && toasts.length === 0 && logs.length === 0);
  fail = new Error('HTTP 503');
  await api.runScan();
  t.check('one failed read: logged (warn, 갤러리, the status code as its detail), no toast yet',
    logs.length === 1 && logs[0].msg === '갤러리를 읽지 못했습니다' && logs[0].detail === 'HTTP 503' && logs[0].src === '갤러리' && toasts.length === 0, JSON.stringify(logs));
  await api.runScan();
  const g = toasts.filter((m) => /^갤러리를 읽지 못했습니다/.test(m.text));
  t.check('two in a row: "갤러리를 읽지 못했습니다 (2회 연속)", one toast with 🪶', g.length === 1 && g[0].text === '갤러리를 읽지 못했습니다 (2회 연속)' && !!g[0].log, JSON.stringify(toasts));
  t.check('...its log entry holds the error text; the toast does not', logs.find((e) => e.id === g[0].log).detail === 'HTTP 503' && !g[0].text.includes('HTTP'));
  await api.runScan();
  t.check('three in a row: the same problem, no second toast', toasts.filter((m) => /^갤러리를 읽지/.test(m.text)).length === 1 && api.problems()[0] === '갤러리를 읽지 못했습니다 (3회 연속)');
  fail = null;
  await api.runScan();
  t.check('read again: the problem gone, "갤러리를 다시 읽음" logged', api.problems().length === 0 && logs.some((e) => e.msg === '갤러리를 다시 읽음' && /3회 실패 뒤/.test(e.detail)));
  // 지금 스캔 that fails
  toasts.length = 0;
  fail = new Error('목록 형식을 읽지 못함 (차단 페이지이거나 형식이 바뀜)');
  api.scanNow();
  for (let i = 0; i < 5; i++) await tick();
  const said = toasts.filter((m) => m.id === 'scan-now');
  t.check('지금 스캔 that fails: "스캔 중…" turns into "스캔 실패" with 🪶 (no error text)',
    said.length === 2 && said[1].text === '스캔 실패' && !!said[1].log && logs.find((e) => e.id === said[1].log).detail.startsWith('목록 형식'), JSON.stringify(said));
  fail = null;
  await api.runScan();
  // the window tracker
  toasts.length = 0;
  Object.assign(tracker, { dead: true, error: 'Add-Type : 형식을 찾을 수 없습니다' });
  api.pushProblems();
  t.check('the window tracker stopped: "게임 창 추적이 멈췄습니다", 🪶, its error (level error) in the log',
    toasts.length === 1 && toasts[0].text === '게임 창 추적이 멈췄습니다' && logs.find((e) => e.id === toasts[0].log).level === 'error'
    && logs.find((e) => e.id === toasts[0].log).detail.includes('Add-Type'), JSON.stringify(toasts));
  t.check('...the ☰ line the same plain words', page.some((m) => m.type === 'problems' && m.list.includes('게임 창 추적이 멈췄습니다')));
  // update toasts
  const failed = api.updateToast({ type: 'update-toast', level: 'warn', text: '업데이트 확인 실패: HTTP 404' });
  t.check('a failed update check: "업데이트를 확인하지 못했습니다" + 🪶, the error in the log',
    failed.text === '업데이트를 확인하지 못했습니다' && !!failed.log && logs.find((e) => e.id === failed.log).detail === 'HTTP 404');
  t.check('no toast carried an error text', !toasts.concat([failed], said).some((m) => /HTTP|형식|Add-Type/.test(m.text)));
  process.exit(t.done() ? 0 : 1);
})().catch((e) => { t.fail('exception', e); t.done(); process.exit(1); });
