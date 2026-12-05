// nickcell.test.js - the 작성자 cell's text (renderer.js nickCell, run with a stand-in el): in 닉(코드) a 반고닉 with a
// memo reads like a 고닉 - the memo alone (user 2026-12-05); 유동 keeps its code (the memo covers an IP range).
'use strict';
const path = require('path');
const { load } = require('../lib/extract');
const { ROOT } = require('../lib/env');
const t = require('../lib/check')();

const el = (tag, cls, text) => {
  const e = { cls, text: text == null ? '' : String(text), kids: [] };
  e.append = (...k) => { e.kids.push(...k); };
  return e;
};
const { api: R } = load(path.join(ROOT, 'src', 'renderer.js'), ['MEMBER', 'memberOf', 'writerKind', 'codeOf', 'nickCell'], { el });
const textOf = (c) => c.kids.map((k) => k.text).join('');
const codeSpan = (c) => c.kids.find((k) => k.cls === 'code');

const semiMemo = { nick: 'ㅇㅇ', uid: 'whale01', memo: '고래친구' };
const semi = { nick: 'ㅇㅇ', uid: 'whale01' };
const guestMemo = { nick: 'ㅇㅇ', ip: '10.2', memo: '피시방' };
const fixed = { nick: '데모고래', uid: 'whale02', member: 'fixed' };

let c = R.nickCell(semiMemo, 'code');
t.check('반고닉 + 메모, 닉(코드): 메모만 (코드 없음)', !codeSpan(c) && textOf(c) === '고래친구', textOf(c));
c = R.nickCell(semi, 'code');
t.check('반고닉 메모 없음, 닉(코드): 코드 있음', codeSpan(c) && textOf(c) === 'ㅇㅇ(whale01)', textOf(c));
c = R.nickCell(guestMemo, 'code');
t.check('유동 + 메모, 닉(코드): 코드 있음', codeSpan(c) && textOf(c) === '피시방(10.2)', textOf(c));
c = R.nickCell(fixed, 'code');
t.check('고닉, 닉(코드): 닉만', !codeSpan(c) && textOf(c) === '데모고래', textOf(c));
c = R.nickCell(semiMemo, 'codeonly');
t.check('반고닉 + 메모, 코드만: 메모 (그대로)', !codeSpan(c) && textOf(c) === '고래친구', textOf(c));
c = R.nickCell(semi, 'codeonly');
t.check('반고닉, 코드만: 코드 (그대로)', textOf(c) === 'whale01', textOf(c));
c = R.nickCell(semiMemo, 'nick');
t.check('반고닉 + 메모, 닉: 메모 (그대로)', !codeSpan(c) && textOf(c) === '고래친구', textOf(c));
c = R.nickCell(semiMemo, 'code');
t.check('반고닉 마크 그대로', c.kids[0].cls === 'mi semi', c.kids[0].cls);

process.exit(t.done() ? 0 : 1);
