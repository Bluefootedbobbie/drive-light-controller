import * as P from './protocol.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {
  get: (k, d) => { try { const v = localStorage.getItem('dl.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('dl.' + k, JSON.stringify(v)); } catch {} },
};

// ---------- log ----------
const logEl = $('log');
function log(msg) {
  const t = new Date().toLocaleTimeString([], { hour12: false });
  logEl.textContent = `${t} ${msg}\n` + logEl.textContent.slice(0, 8000);
}

// ---------- one light ----------
class Light {
  constructor(idx) {
    this.idx = idx;
    this.name = store.get('name' + idx, idx ? 'B (right)' : 'A (left)');
    this.device = null; this.writeChar = null; this.demo = false;
    this.busy = Promise.resolve(); this.pending = null;
    this.shown = { on: false, yellow: 0, bri: 0 };
    this.render();
  }
  get connected() { return this.demo || !!(this.device?.gatt?.connected && this.writeChar); }

  render() {
    const el = document.createElement('div');
    el.className = 'light';
    el.innerHTML = `<div class="bulb"></div>
      <input class="lname" aria-label="Light name">
      <div class="state">Not connected</div>
      <button class="wide">Connect</button>`;
    $('lights').append(el);
    this.bulb = el.querySelector('.bulb');
    this.stateEl = el.querySelector('.state');
    this.btn = el.querySelector('button');
    const nameIn = el.querySelector('.lname');
    nameIn.value = this.name;
    nameIn.onchange = () => { this.name = nameIn.value.trim() || this.name; store.set('name' + this.idx, this.name); };
    this.btn.onclick = () => (this.connected ? this.disconnect() : this.connect());
  }

  setState(text, cls = '') { this.stateEl.textContent = text; this.stateEl.className = 'state ' + cls; }

  /** Mirror what we last sent on the on-screen bulb. */
  show(patch) {
    Object.assign(this.shown, patch);
    const { on, yellow, bri } = this.shown;
    if (!on || bri <= 0) { this.bulb.style.background = '#22252b'; this.bulb.style.boxShadow = 'none'; return; }
    const y = yellow / 100;
    const c = `rgb(255, ${Math.round(246 - 64 * y)}, ${Math.round(255 - 216 * y)})`;
    const a = 0.25 + 0.75 * (bri / 100);
    this.bulb.style.background = c;
    this.bulb.style.opacity = a;
    this.bulb.style.boxShadow = `0 0 ${10 + bri / 2}px ${bri / 6}px ${c}`;
  }

  async connect() {
    if (!navigator.bluetooth) return;
    try {
      const opts = { optionalServices: [P.WRITE_SERVICE, P.NOTIFY_SERVICE] };
      if ($('anydev').checked) opts.acceptAllDevices = true;
      else opts.filters = [{ namePrefix: P.NAME_PREFIX }];
      this.device = await navigator.bluetooth.requestDevice(opts);
      this.device.addEventListener('gattserverdisconnected', () => this.onDrop());
      await this.open();
    } catch (e) {
      if (e.name !== 'NotFoundError') { this.setState('Failed: ' + e.message, 'bad'); log(`${this.name}: ${e.message}`); }
    }
  }

  async open() {
    this.setState('Connecting…');
    const gatt = await this.device.gatt.connect();
    const ns = await gatt.getPrimaryService(P.NOTIFY_SERVICE);
    const nc = await ns.getCharacteristic(P.NOTIFY_CHAR);
    nc.addEventListener('characteristicvaluechanged', (ev) => this.onNotify(new Uint8Array(ev.target.value.buffer)));
    await nc.startNotifications();
    this.writeChar = await (await gatt.getPrimaryService(P.WRITE_SERVICE)).getCharacteristic(P.WRITE_CHAR);
    log(`${this.name}: connected to ${this.device.name || 'device'}`);
    this.setState('Handshake…');
    await this.handshake();
    this.btn.textContent = 'Disconnect';
    this.setState('Connected', 'ok');
    this.show({ on: true });
  }

  async handshake() {
    this.challenge = P.makeChallenge();
    const replied = new Promise((res) => { this.authResolve = res; });
    for (let i = 0; i < 3; i++) {
      await this.write(P.authFrame(this.challenge));
      const r = await Promise.race([replied, sleep(1000).then(() => null)]);
      if (r) {
        const ok = await P.checkAuthReply(this.challenge, r);
        log(`${this.name}: handshake ${ok ? 'OK' : 'reply did not match (continuing)'}`);
        for (const s of P.AFTER_AUTH) { await sleep(s.delay); await this.write(s.bytes); }
        return;
      }
    }
    log(`${this.name}: no handshake reply, continuing anyway`);
  }

  onNotify(b) {
    log(`${this.name} ← ${P.hex(b)} ${P.describeNotify(b)}`);
    if (P.isAuthReply(b) && this.authResolve) { this.authResolve(b); this.authResolve = null; }
    if (b[0] === 0x66 && (b[2] === 0x23 || b[2] === 0x24)) this.show({ on: b[2] === 0x23 });
    if (b[0] === 0xa0 && b[1] !== 0xf0) this.setState('Wrong PIN', 'bad');
    if (b.length === 12 && b[0] === 0x2f && b[8] === 1) this.setState('Needs PIN (see PIN and log)', 'bad');
  }

  onDrop() {
    this.writeChar = null;
    this.btn.textContent = 'Reconnect';
    this.setState('Disconnected', 'bad');
    this.show({ on: false });
    log(`${this.name}: disconnected`);
  }

  disconnect() {
    if (this.demo) { this.demo = false; this.onDrop(); return; }
    this.device?.gatt?.disconnect();
  }

  /** Raw write, one at a time (BLE stacks reject overlapping writes). */
  write(bytes, quiet = false) {
    const run = async () => {
      if (!quiet) log(`${this.name} → ${P.hex(bytes)}`);
      if (this.demo || !this.writeChar) return;
      try {
        if (this.writeChar.writeValueWithoutResponse) await this.writeChar.writeValueWithoutResponse(bytes);
        else await this.writeChar.writeValue(bytes);
      } catch (e) { log(`${this.name}: write failed: ${e.message}`); }
    };
    this.busy = this.busy.then(run);
    return this.busy;
  }

  /** For fast strobing: if a write is still in flight, keep only the newest frame. */
  writeLatest(bytes, quiet = true) {
    if (this.pending) { this.pending = bytes; return; }
    this.pending = bytes;
    const pump = async () => {
      while (this.pending) { const b = this.pending; this.pending = null; await this.write(b, quiet); }
    };
    pump();
  }
}

const lights = [new Light(0), new Light(1)];

// ---------- no Web Bluetooth / demo ----------
if (!navigator.bluetooth) {
  $('nobt').hidden = false;
  $('demo').onclick = () => {
    for (const l of lights) { l.demo = true; l.btn.textContent = 'Disconnect'; l.setState('Demo', 'ok'); l.show({ on: true }); }
    $('nobt').hidden = true;
    log('demo mode: commands are only logged');
  };
}

// ---------- controls ----------
const ui = store.get('ui', { tone: 0, bri: 100, mode: 0, off: 300, pattern: 'alt', offhow: 'bri0', step: 120, sTone: 0, sBri: 100, dur: 0 });
const save = () => store.set('ui', ui);
let target = 'both';
const targets = () => lights.filter((l, i) => l.connected && (target === 'both' || target === String(i)));

function bindSlider(id, key, fmt, onInput) {
  const el = $(id), out = $(id + 'V');
  el.value = ui[key];
  const paint = () => { if (out) out.textContent = fmt(+el.value); };
  paint();
  el.addEventListener('input', () => { ui[key] = +el.value; paint(); save(); onInput?.(); });
}
const toneTxt = (v) => (v === 0 ? 'white' : v === 100 ? 'yellow' : `${100 - v}% W / ${v}% Y`);

let throttle = 0;
function sendSteady(force = false) {
  const now = performance.now();
  if (!force && now - throttle < 60) { clearTimeout(sendSteady.t); sendSteady.t = setTimeout(() => sendSteady(true), 60); return; }
  throttle = now;
  const ls = targets();
  const frame = P.light({ yellow: ui.tone, brightness: ui.bri, mode: ui.mode });
  if (ui.mode !== 0 && ls.length === 2 && ui.off > 0) {
    ls[0].writeLatest(frame, false);
    setTimeout(() => ls[1].writeLatest(frame, false), ui.off);
  } else ls.forEach((l) => l.writeLatest(frame, false));
  ls.forEach((l) => l.show({ on: true, yellow: ui.tone, bri: ui.bri }));
}

bindSlider('tone', 'tone', toneTxt, () => sendSteady());
bindSlider('bri', 'bri', (v) => v + '%', () => sendSteady());
bindSlider('off_ms', 'off', (v) => v + ' ms');

$('target').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  target = b.dataset.t;
  for (const x of $('target').children) x.setAttribute('aria-pressed', x === b);
});
const modeBtns = [...$('modes').children];
const paintMode = () => modeBtns.forEach((b) => b.setAttribute('aria-pressed', +b.dataset.m === ui.mode));
paintMode();
$('modes').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  ui.mode = +b.dataset.m; save(); paintMode(); sendSteady(true);
});
$('on').onclick = () => { targets().forEach((l) => { l.write(P.power(true)); l.show({ on: true }); }); };
$('off').onclick = () => { stopStrobe(); targets().forEach((l) => { l.write(P.power(false)); l.show({ on: false }); }); };

$('sendPin').onclick = () => {
  const v = $('pin').value.trim();
  if (!/^\d{4}$/.test(v)) { log('PIN must be 4 digits'); return; }
  targets().forEach((l) => l.write(P.pin(v)));
};

// ---------- custom strobe ----------
bindSlider('step', 'step', (v) => v + ' ms');
bindSlider('sTone', 'sTone', toneTxt);
bindSlider('sBri', 'sBri', (v) => v + '%');
for (const id of ['pattern', 'offhow']) { $(id).value = ui[id]; $(id).onchange = () => { ui[id] = $(id).value; save(); }; }
$('dur').value = ui.dur; $('dur').onchange = () => { ui.dur = Math.max(0, +$('dur').value || 0); save(); };

/** Each pattern is a list of steps; a step is [A level, B level], 0..1. */
const PATTERNS = {
  alt: [[1, 0], [0, 1]],
  alt2: [[1, 0], [0, 0], [1, 0], [0, 0], [0, 1], [0, 0], [0, 1], [0, 0]],
  alt3: [[1, 0], [0, 0], [1, 0], [0, 0], [1, 0], [0, 0], [0, 1], [0, 0], [0, 1], [0, 0], [0, 1], [0, 0]],
  both: [[1, 1], [0, 0]],
  a: [[1, 0], [0, 0]],
  b: [[0, 1], [0, 0]],
  breathe: Array.from({ length: 16 }, (_, i) => {
    const s = (Math.sin((i / 16) * 2 * Math.PI) + 1) / 2;
    return [s, 1 - s];
  }),
};

let run = null; // { timer, endAt, i, last }
let wake = null;

async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock && !wake) wake = await navigator.wakeLock.request('screen');
    if (!on && wake) { await wake.release(); wake = null; }
  } catch {}
}

function strobeTick() {
  const ls = lights.filter((l) => l.connected);
  const pat = ui.pattern === 'rand' ? null : PATTERNS[ui.pattern];
  const step = pat ? pat[run.i++ % pat.length] : [Math.random() < 0.5 ? 1 : 0, Math.random() < 0.5 ? 1 : 0];
  lights.forEach((l, k) => {
    if (!l.connected) return;
    const lvl = step[k];
    if (run.last[k] === lvl) return; // nothing changed for this light
    run.last[k] = lvl;
    const bri = Math.round(ui.sBri * lvl);
    if (ui.offhow === 'power' && pat !== PATTERNS.breathe) {
      l.writeLatest(lvl ? P.power(true) : P.power(false));
    } else {
      l.writeLatest(P.light({ yellow: ui.sTone, brightness: bri, mode: 0 }));
    }
    l.show({ on: lvl > 0, yellow: ui.sTone, bri });
  });
  if (!ls.length) { log('strobe: no lights connected'); stopStrobe(); return; }
  if (run.endAt && Date.now() >= run.endAt) { stopStrobe(); return; }
  if (run.endAt) $('countdown').textContent = `Stops in ${Math.ceil((run.endAt - Date.now()) / 1000)} s`;
  run.timer = setTimeout(strobeTick, ui.step);
}

function startStrobe() {
  if (!lights.some((l) => l.connected)) { log('connect a light first'); return; }
  run = { i: 0, last: [null, null], endAt: ui.dur ? Date.now() + ui.dur * 1000 : 0 };
  if (ui.offhow === 'power') {
    // Set colour/brightness once, then switch power on/off each step.
    lights.forEach((l) => l.connected && l.write(P.light({ yellow: ui.sTone, brightness: ui.sBri, mode: 0 })));
  }
  $('go').textContent = 'Stop strobe'; $('go').classList.add('running');
  $('countdown').textContent = '';
  keepAwake(true);
  log(`strobe start: ${ui.pattern}, ${ui.step} ms`);
  strobeTick();
}

function stopStrobe() {
  if (sched) { clearTimeout(sched); sched = null; }
  if (!run) { resetGo(); keepAwake(false); return; }
  clearTimeout(run.timer); run = null;
  resetGo();
  keepAwake(false);
  // Leave the lights on, steady, at the strobe colour/brightness.
  lights.forEach((l) => {
    if (!l.connected) return;
    if (ui.offhow === 'power') l.write(P.power(true));
    l.write(P.light({ yellow: ui.sTone, brightness: ui.sBri, mode: 0 }));
    l.show({ on: true, yellow: ui.sTone, bri: ui.sBri });
  });
  log('strobe stopped');
}
function resetGo() { $('go').textContent = 'Start strobe'; $('go').classList.remove('running'); $('countdown').textContent = ''; }

let sched = null;
$('go').onclick = () => {
  if (run || sched) { stopStrobe(); return; }
  const at = $('at').value;
  if (!at) { startStrobe(); return; }
  const [h, m] = at.split(':').map(Number);
  const when = new Date(); when.setHours(h, m, 0, 0);
  if (when <= new Date()) when.setDate(when.getDate() + 1);
  const ms = when - Date.now();
  keepAwake(true);
  $('go').textContent = 'Cancel'; $('go').classList.add('running');
  $('countdown').textContent = `Starts at ${at} (${Math.round(ms / 60000)} min). Keep this page open.`;
  log(`strobe scheduled for ${when.toLocaleTimeString()}`);
  sched = setTimeout(() => { sched = null; startStrobe(); }, ms);
};

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (run || sched)) { wake = null; keepAwake(true); } });
