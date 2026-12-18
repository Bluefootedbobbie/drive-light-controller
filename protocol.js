// Drive Light (QStar~) BLE protocol, from the decompiled com.dl.drivelight app.
// Pure functions: no Bluetooth here, so this file can be tested in Node.

export const NAME_PREFIX = 'QStar~';
export const WRITE_SERVICE = '0000ffd5-0000-1000-8000-00805f9b34fb';
export const WRITE_CHAR = '0000ffd9-0000-1000-8000-00805f9b34fb';
export const NOTIFY_SERVICE = '0000ffd0-0000-1000-8000-00805f9b34fb';
export const NOTIFY_CHAR = '0000ffd4-0000-1000-8000-00805f9b34fb';

// AES-128 key the light uses to prove it is genuine (app checks the reply).
export const AUTH_KEY = new Uint8Array([
  0xd0, 0xf9, 0xf4, 0x8c, 0x59, 0xa2, 0x69, 0x1d,
  0x20, 0x53, 0xcb, 0xda, 0x80, 0x84, 0x43, 0x93,
]);

// Firmware light modes for the 0x56 command (DimmingFragment.I(mode)).
export const MODE = { STEADY: 0, FLASH_WHITE: 1, FLASH_YELLOW: 2, FLASH_MIX: 3 };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));

/** 16 random bytes 1..90 (same range as the app). */
export function makeChallenge(rand = Math.random) {
  const c = new Uint8Array(16);
  for (let i = 0; i < 16; i++) c[i] = 1 + Math.floor(rand() * 90);
  return c;
}

/** FB <challenge x16> FA */
export function authFrame(challenge) {
  return Uint8Array.of(0xfb, ...challenge, 0xfa);
}

/** True for the light's 18-byte reply F9 <16> F8. */
export function isAuthReply(b) {
  return b.length === 18 && b[0] === 0xf9 && b[17] === 0xf8;
}

/** AES-128-ECB of one block via WebCrypto (CBC with zero IV = ECB for block 1). */
export async function aesEcbBlock(key, block, subtle = globalThis.crypto.subtle) {
  const k = await subtle.importKey('raw', key, { name: 'AES-CBC' }, false, ['encrypt']);
  const out = await subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, k, block);
  return new Uint8Array(out).slice(0, 16);
}

export async function checkAuthReply(challenge, reply, subtle) {
  const want = await aesEcbBlock(AUTH_KEY, challenge, subtle);
  return want.every((v, i) => v === reply[i + 1]);
}

export const AFTER_AUTH = [
  { delay: 50, bytes: Uint8Array.of(0xef, 0x01, 0x77) },
  { delay: 300, bytes: Uint8Array.of(0xc5, 0xf0, 0x5c) },
];

export const power = (on) => Uint8Array.of(0xdd, on ? 0x23 : 0x24, 0x33);

/**
 * 56 <yellow%> <white%> <brightness%> <mode> 00 AA
 * yellow: 0 = all white, 100 = all yellow. Brightness 0 is allowed here
 * (the official app clamps to 5).
 */
export function light({ yellow = 0, brightness = 100, mode = MODE.STEADY }) {
  const y = clamp(yellow, 0, 100);
  return Uint8Array.of(0x56, y, 100 - y, clamp(brightness, 0, 100), mode & 0xff, 0x00, 0xaa);
}

/** 78 R G B <speed|0x80 if animated> F0 EE (only for RGB models). */
export function rgb({ r, g, b, brightness = 100, speed = 0 }) {
  const s = (v) => clamp((v * clamp(brightness, 0, 100)) / 100, 0, 255);
  const sp = Math.min(19, Math.max(0, speed | 0));
  return Uint8Array.of(0x78, s(r), s(g), s(b), speed ? sp | 0x80 : 0, 0xf0, 0xee);
}

/** 4-digit PIN check: CF d1 d2 d3 d4 FC */
export function pin(code) {
  const n = String(code).padStart(4, '0').slice(-4).split('').map(Number);
  return Uint8Array.of(0xcf, ...n, 0xfc);
}

/** Describe a notification from the light, for the log. */
export function describeNotify(b) {
  if (isAuthReply(b)) return 'auth reply';
  if (b[0] === 0x66) return b[2] === 0x23 ? 'status: ON' : b[2] === 0x24 ? 'status: OFF' : 'status';
  if (b.length === 12 && b[0] === 0x2f) return b[8] === 1 ? 'password required' : 'no password';
  if (b[0] === 0xa0) return b[1] === 0xf0 ? 'password OK' : 'password WRONG';
  if (b[0] === 0xb0) return 'status B0';
  return '';
}

export const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
