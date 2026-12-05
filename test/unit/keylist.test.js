// The trusted key LIST in shared/updater.js (user 2026-12-05): the signature's key id picks the key, a key not on
// the list is refused, a single key line still works. Signs with throwaway test keys made here - the real secret
// keys never leave .credentials. Also checks the shipped list: three distinct keys, the signing key first.
'use strict';
const crypto = require('crypto');
const { file } = require('../lib/env');
const u = require(file('updater.js'));
const { blake2b } = require(file('blake2b.js'));

let ok = true;
const check = (what, cond, extra = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}${extra ? `  (${extra})` : ''}`); if (!cond) ok = false; };

function key() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = crypto.randomBytes(8);
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { id, privateKey, line: Buffer.concat([Buffer.from('Ed'), id, raw]).toString('base64') };
}
function sign(k, data, name) {
  const sig = crypto.sign(null, blake2b(data, 64), k.privateKey);
  const trusted = `timestamp:1764900000\tfile:${name}`;
  const global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted, 'utf8')]), k.privateKey);
  return ['untrusted comment: test', Buffer.concat([Buffer.from('ED'), k.id, sig]).toString('base64'),
    `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
}
const why = (fn) => { try { fn(); return 'ok'; } catch (e) { return `${e.tampered ? 'tampered: ' : ''}${e.message}`; } };

// the shipped list
const ids = u.PUBLIC_KEYS.map((k) => Buffer.from(k, 'base64').subarray(2, 10).toString('hex'));
check('three trusted keys', u.PUBLIC_KEYS.length === 3, String(u.PUBLIC_KEYS.length));
check('distinct key ids', new Set(ids).size === ids.length);
check('the signing key is first', u.PUBLIC_KEYS[0] === u.PUBLIC_KEY);
check('every key is an Ed public key line', u.PUBLIC_KEYS.every((k) => { const b = Buffer.from(k, 'base64'); return b.length === 42 && b.subarray(0, 2).toString('latin1') === 'Ed'; }));

// picking by key id
const [a, b, c, stranger] = [key(), key(), key(), key()];
const list = [a.line, b.line, c.line];
const data = Buffer.from('{"version":"9.9.9"}');
check('signed by the first key', why(() => u.verifyMinisig(data, sign(a, data, 'latest.json'), 'latest.json', list)) === 'ok');
check('signed by a spare (second) key', why(() => u.verifyMinisig(data, sign(b, data, 'latest.json'), 'latest.json', list)) === 'ok');
check('signed by a spare (third) key', why(() => u.verifyMinisig(data, sign(c, data, 'latest.json'), 'latest.json', list)) === 'ok');
const r = why(() => u.verifyMinisig(data, sign(stranger, data, 'latest.json'), 'latest.json', list));
check('a key not on the list is refused as tampering', r === 'tampered: 믿는 키가 아닌 키로 서명됨', r);
check('a single key line still works', why(() => u.verifyMinisig(data, sign(a, data, 'x.zip'), 'x.zip', a.line)) === 'ok');
check('a single key line refuses another key', why(() => u.verifyMinisig(data, sign(b, data, 'x.zip'), 'x.zip', a.line)).startsWith('tampered'));
check('a spare-signed file with other bytes is refused', why(() => u.verifyMinisig(Buffer.from('{"version":"6.6.6"}'), sign(b, data, 'latest.json'), 'latest.json', list)) === 'tampered: 서명이 맞지 않음');
check('a spare-signed file under another name is refused', why(() => u.verifyMinisig(data, sign(b, data, 'other.zip'), 'latest.json', list)).startsWith('tampered: 서명된 파일 이름이 다름'));
check('the default list refuses test keys', why(() => u.verifyMinisig(data, sign(a, data, 'latest.json'), 'latest.json')) === 'tampered: 믿는 키가 아닌 키로 서명됨');

process.exit(ok ? 0 : 1);
