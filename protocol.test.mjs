// Run: node web/protocol.test.mjs
import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import * as p from './protocol.js';

// WebCrypto ECB trick matches real AES-128-ECB.
const ch = p.makeChallenge();
assert.ok(ch.every((v) => v >= 1 && v <= 90));
const c = createCipheriv('aes-128-ecb', p.AUTH_KEY, null).setAutoPadding(false);
const ecb = Buffer.concat([c.update(ch), c.final()]);
assert.deepEqual([...(await p.aesEcbBlock(p.AUTH_KEY, ch))], [...ecb]);
assert.ok(await p.checkAuthReply(ch, Uint8Array.of(0xf9, ...ecb, 0xf8)));
assert.ok(!(await p.checkAuthReply(ch, new Uint8Array(18))));

assert.equal(p.hex(p.authFrame(ch)).slice(0, 2), 'fb');
assert.equal(p.authFrame(ch).length, 18);
assert.equal(p.hex(p.power(true)), 'dd 23 33');
assert.equal(p.hex(p.power(false)), 'dd 24 33');
// Same bytes the app sends for yellow 30 / brightness 50 / steady.
assert.equal(p.hex(p.light({ yellow: 30, brightness: 50 })), '56 1e 46 32 00 00 aa');
assert.equal(p.hex(p.light({ yellow: 0, brightness: 0, mode: p.MODE.FLASH_WHITE })), '56 00 64 00 01 00 aa');
assert.equal(p.hex(p.light({ yellow: 150, brightness: -3 })), '56 64 00 00 00 00 aa');
assert.equal(p.hex(p.rgb({ r: 255, g: 0, b: 0, speed: 5 })), '78 ff 00 00 85 f0 ee');
assert.equal(p.hex(p.pin('0427')), 'cf 00 04 02 07 fc');
assert.equal(p.describeNotify(Uint8Array.of(0x66, 0, 0x23)), 'status: ON');
console.log('protocol tests passed');
