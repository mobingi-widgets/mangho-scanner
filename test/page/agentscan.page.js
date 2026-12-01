// The scanner's agent window (user 2026-12-02): the real program (src/main.js) in the sandbox over a stand-in game, a
// made-up scan (demo posts, 10.x IPs - never the real gallery), the real CLI (shared/mobingi-agent.cmd) against its
// endpoint in the sandbox's folder (MOBINGI_AGENT_DIR):
// - posts (both tabs, one tab, the memo and 차단 on the writer), status, refresh (a scan that ends)
// - author.block / author.memo / authors; author.remove asks for --yes first
// - hide / show; every call in the app log as 에이전트
'use strict';
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { SRC, SHARED } = require('../lib/env');
const t = require('../lib/check')();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'mobingi-agentscan-'));
for (const [k, sub] of [['APPDATA', 'appdata'], ['LOCALAPPDATA', 'localappdata'], ['USERPROFILE', 'home']]) { process.env[k] = path.join(sb, sub); fs.mkdirSync(process.env[k], { recursive: true }); }
const ud = path.join(sb, 'ud');
fs.mkdirSync(ud);
process.env.MANGHO_USER_DATA = ud;
const AGENT_DIR = path.join(sb, 'agent');
process.env.MOBINGI_AGENT_DIR = AGENT_DIR;
fs.writeFileSync(path.join(ud, 'overlay.json'), JSON.stringify({ align: 'right', valign: 'top', width: 254, dx: 8, maxH: 300, scale: 100, text: 100, show: 'always', notice: 99, noGame: 'hide' }));
require('../lib/sandbox').install({ dir: sb });

// a made-up scan: two normal posts (one by a writer with an id, one by a 유동), one 잠수함
const scanner = require(path.join(SRC, 'scanner.js'));
let scans = 0;
const now = Date.now();
scanner.scan = async () => {
  scans += 1;
  const P = (no, kind, title, o) => ({ no, kind, title, nick: '시험닉', uid: '', ip: '', member: '', t: now - 5 * 60000, replies: 1, views: 3, departed: null, ...o });
  return { t: Date.now(), ms: 1, requests: 1, posts: [
    P(103, 'normal', '시험 망호 하나', { uid: 'demo_writer1', member: 'semi', nick: '데모작성자' }),
    P(102, 'normal', '시험 망호 둘 마감', { ip: '10.20', nick: 'ㅇㅇ', departed: { by: 'title', word: '마감' } }),
    P(101, 'sub', '시험 잠수함', { uid: 'demo_writer2', member: 'semi', nick: '데모잠수' }),
  ] };
};

function cli(args, input) {
  return new Promise((resolve) => {
    const line = `""${path.join(SHARED, 'mobingi-agent.cmd')}" ${[...args, '--dev', '--by', '시험'].map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)).join(' ')}"`;
    const p = spawn('cmd.exe', ['/d', '/s', '/c', line], { env: { ...process.env, MOBINGI_AGENT_DIR: AGENT_DIR }, windowsVerbatimArguments: true, windowsHide: true });
    let out = ''; let err = '';
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { err += c; });
    const timer = setTimeout(() => p.kill(), 60000);
    p.on('close', (code) => { clearTimeout(timer); let j = null; try { j = JSON.parse(out.trim()); } catch { /* text */ } resolve({ code, out, err, j }); });
    p.stdin.end(input || '');
  });
}

app.whenReady().then(async () => {
  try {
    const { screen } = require('electron');
    const sf = screen.getPrimaryDisplay().scaleFactor;
    process.env.MANGHO_GAME_RECT = [20, 140, 900, 750].map((v) => Math.round(v * sf)).join(',');
    require(path.join(SRC, 'main.js'));
    let ep = null;
    for (let i = 0; i < 100 && !ep; i++) {
      await wait(100);
      try { const f = fs.readdirSync(path.join(AGENT_DIR, 'endpoints'))[0]; if (f) ep = JSON.parse(fs.readFileSync(path.join(AGENT_DIR, 'endpoints', f), 'utf8')); } catch { /* not yet */ }
    }
    t.check('the scanner opened its endpoint in the given folder (a source copy: dev)', !!ep && ep.program === 'mangho-scanner' && ep.install === 'dev', JSON.stringify(ep));
    await wait(500);
    let r = await cli(['mangho-scanner', 'refresh', '--json']);
    t.check('refresh (the first scan): it ran and ended', r.code === 0 && r.j.result.scanned === true && scans >= 1, r.out + r.err);
    r = await cli(['mangho-scanner', 'posts', '--json']);
    t.check('posts: both kinds, newest first, 몇 분 전 · 출항 · 링크', r.code === 0 && r.j.result.length === 3 && r.j.result[0].no === 103 && r.j.result[0].min === 5
      && r.j.result[1].departed === '마감' && r.j.result[2].kind === '잠수함' && /^https:\/\/gall\.dcinside\.com\//.test(r.j.result[0].url), r.out + r.err);
    r = await cli(['망호 스캐너', 'posts', '--tab', '잠수함', '--json']);
    t.check('posts --tab 잠수함 (the app by its Korean name)', r.code === 0 && r.j.result.length === 1 && r.j.result[0].no === 101, r.out);
    r = await cli(['mangho-scanner', 'status', '--json']);
    t.check('status: the last scan, the next, no failure', r.code === 0 && r.j.result.lastScan && r.j.result.fails === 0 && r.j.result.posts === 3, r.out);
    const before = scans;
    r = await cli(['mangho-scanner', 'refresh', '--json']);
    t.check('refresh: a scan ran and ended', r.code === 0 && r.j.result.scanned === true && scans === before + 1, r.out);

    r = await cli(['mangho-scanner', 'author.memo', 'demo_writer1', '파티장', '--json']);
    t.check('author.memo: kept', r.code === 0 && r.j.result.memo === '파티장', r.out);
    r = await cli(['mangho-scanner', 'author.block', '10.20', '--json']);
    t.check('author.block of a 유동 band', r.code === 0 && r.j.result.blocked === true && /10\.20/.test(r.j.result.who), r.out);
    r = await cli(['mangho-scanner', 'posts', '--json']);
    t.check('...the posts show the memo and the 차단', r.code === 0 && r.j.result[0].memo === '파티장' && r.j.result[1].blocked === true, r.out);
    r = await cli(['mangho-scanner', 'authors', '--json']);
    t.check('authors: both', r.code === 0 && r.j.result.length === 2, r.out);
    r = await cli(['mangho-scanner', 'author.block', 'not a key!', '--json']);
    t.check('a writer that is neither an id nor a band: bad_args', r.code === 2 && r.j.error === 'bad_args', r.out);
    r = await cli(['mangho-scanner', 'author.remove', 'demo_writer1', '--json']);
    t.check('author.remove without --yes: needs_yes, says who, nothing removed', r.code === 2 && r.j.error === 'needs_yes' && /demo_writer1/.test(r.j.would), r.out);
    r = await cli(['mangho-scanner', 'author.remove', 'demo_writer1', '--yes', '--json']);
    t.check('...with --yes: removed', r.code === 0 && r.j.result.removed === 1 && (await cli(['mangho-scanner', 'authors', '--json'])).j.result.length === 1, r.out);
    t.check('the authors file has what the agent did', JSON.stringify(JSON.parse(fs.readFileSync(path.join(ud, 'authors.json'), 'utf8'))).includes('10.20'));

    r = await cli(['mangho-scanner', 'hide', '--json']);
    const cfgNow = () => JSON.parse(fs.readFileSync(path.join(ud, 'overlay.json'), 'utf8'));
    t.check('hide: 숨김 saved', r.code === 0 && cfgNow().show === 'hidden', r.out);
    r = await cli(['mangho-scanner', 'refresh', '--json']);
    t.check('...refresh while hidden: not_now (no scans while hidden)', r.code === 2 && r.j.error === 'not_now', r.out);
    r = await cli(['mangho-scanner', 'show', '--json']);
    t.check('show: back to what it was', r.code === 0 && cfgNow().show === 'always', r.out);

    const logDir = path.join(ud, 'logs');
    const logText = fs.existsSync(logDir) ? fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('\n') : '';
    t.check('the app log: the agent\'s calls (who, what)', /에이전트/.test(logText) && /시험 · author\.remove/.test(logText), logText.slice(-400));
  } catch (e) { t.fail('scanner agent window', e); }
  app.exit(t.done() ? 0 : 1);
});
