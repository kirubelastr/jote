import { TOP_SPEED, throwWheel } from './motion.js';
import { permutations } from './verify.js';

const TAU = Math.PI * 2, TOP = -Math.PI / 2, BULBS = 24, GOLD = '#ffc928', INK = '#2b0509';
const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const times = m => `${m / 10}×`;

/** Every slice is the same size because every slice has the same chance. */
export function wheels(odds, round) {
  const seats = odds.groups[round.group], orders = permutations(seats), copies = seats.length === 2 ? 4 : 2;
  const patterns = seats.length === 2 ? odds.pairs : odds.triples;
  return [
    { title: 'Who gets paid?', slices: groupSlices(odds), at: round.group },
    { title: 'In what order?', slices: Array.from({ length: copies }, () => orders).flat().map(o => ({ label: o.join(' › ') })), at: round.order + orders.length * Math.floor(Math.random() * copies) },
    { title: 'How much?', slices: patterns.map(p => ({ label: p.map(times).join(' '), gold: p[0] >= 50 })), at: round.pattern },
  ];
}
export const groupSlices = odds => odds.groups.map(g => ({ label: g.join(' ') }));

const sheet = (size, d, paint) => {
  const c = document.createElement('canvas'), x = c.getContext('2d');
  c.width = c.height = Math.ceil(size * d);
  x.scale(d, d); x.translate(size / 2, size / 2);
  paint(x);
  return { c, size };
};
const disc = (x, r, fill) => { x.fillStyle = fill; x.beginPath(); x.arc(0, 0, r, 0, TAU); x.fill(); };
// Older phones have no round gradients; a straight one still looks like metal.
function conic(x, stops) { const g = x.createConicGradient ? x.createConicGradient(0, 0, 0) : x.createLinearGradient(-200, -200, 200, 200); stops.forEach(([at, c]) => g.addColorStop(at, c)); return g; }
const round = (x, r, stops) => { const g = x.createRadialGradient(0, 0, 0, 0, 0, r); stops.forEach(([at, c]) => g.addColorStop(at, c)); return g; };
const metal = x => conic(x, [[0, '#b8780c'], [.12, '#ffe58a'], [.25, '#c98a12'], [.4, '#fff0ab'], [.5, '#b8780c'], [.63, '#ffe58a'], [.77, '#a96a08'], [.9, '#fff3b8'], [1, '#b8780c']]);

const FONT = n => `700 ${n}px system-ui, "Segoe UI", sans-serif`;
const NAMES = ['Player wheel', 'Order wheel', 'Jote wheel'], SMALL = .7, CORNER = .56;

/** The three Jote wheels on one canvas: players on the left, order on the right, the big Jote wheel in the middle.
 * On narrow screens the wheel that is turning glides into the big place, so it can always be read.
 * Rims, slices and bulbs are painted once and then only turned, so it stays smooth on slow phones. */
export class Wheels {
  constructor(canvas, onTick) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.onTick = onTick; this.hub = ''; this.bits = []; this.active = 2; this.mode = 'idle'; this.loose = false; this.ticked = 0; this.card = null;
    this.list = NAMES.map(name => ({ name, slices: [], angle: 0, lit: -1, turning: false, flap: 0, pop: 0, under: 0, speed: 0 }));
    new ResizeObserver(() => this.resize()).observe(canvas);
    let last = performance.now();
    // With every result showing, only the lights move and a few pictures a second are enough.
    const loop = now => {
      const dt = Math.min(50, now - last) / 1000; last = now;
      for (const w of this.list) if (w.lit < 0 && !w.turning && !calm.matches) w.angle += dt * .12;
      if (this.moving || this.card || this.bits.length || this.list.some(w => w.turning || w.lit < 0) || now - this.drawn > 60) this.draw(dt);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  start(odds) {
    this.odds = odds;
    const seats = odds.groups.find(g => g.length === 3);
    this.set(0, groupSlices(odds));
    this.set(1, permutations(seats).map(o => ({ label: o.join(' › ') })));
    this.set(2, odds.triples.map(p => ({ label: p.map(times).join(' '), gold: p[0] >= 50 })));
  }
  resize() {
    const r = this.canvas.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
    if (!r.width || !r.height) return;
    this.w = r.width; this.h = r.height; this.d = d;
    this.canvas.width = Math.round(r.width * d); this.canvas.height = Math.round(r.height * d);
    this.ctx.setTransform(d, 0, 0, d, 0, 0);
    const { w, h } = this;
    // Side by side like the first Jote. Two small ones above a big one only where that would be too small.
    const side = Math.min((w - 90) / (2 + 4 * SMALL), (h - 62) / 2.12);
    let stack = Math.min(w / 2 - 20, (h - 34) / 2.13);
    const gapOf = R => Math.hypot(w / 2 - R * CORNER - 14, h - 14 - R - (R * CORNER * 1.13 + 12)) - R * (1 + CORNER) - 6;
    while (stack > 20 && gapOf(stack) < 0) stack -= 1;
    this.row = side >= stack * .8;
    this.outer = Math.max(20, this.row ? side : stack); this.R = this.outer * .89;
    this.paint();
    this.go(true);
  }
  /** Where each wheel should be now. */
  go(now = false) {
    const { w, h, outer: R } = this;
    if (!R) return;
    let spots;
    if (this.row) { const y = h - R - 34, x = R * (1 + SMALL) + 26; spots = [[w / 2 - x, y, SMALL], [w / 2 + x, y, SMALL], [w / 2, y, 1]]; }
    else {
      const r = R * CORNER, y = r * 1.13 + 12, corners = [[r + 14, y, CORNER], [w - r - 14, y, CORNER]], main = [w / 2, h - 14 - R, 1];
      spots = [corners[0], corners[1], main];
      if (this.active < 2) { spots[2] = corners[this.active]; spots[this.active] = main; }
    }
    this.list.forEach((q, i) => { q.to = spots[i]; if (now || !q.spot || calm.matches) q.spot = [...spots[i]]; });
    this.moving = true;
  }
  focus(i) { this.active = i; this.go(); }
  set(i, slices) {
    const w = this.list[i], one = TAU / slices.length;
    w.slices = slices.map((s, k) => ({ ...s, from: k * one, to: (k + 1) * one, red: !s.gold && k % 2 === 0 }));
    w.lit = -1;
    if (this.outer) this.paintFace(w);
  }
  label(text) { this.hub = text; }

  paint() {
    const { outer, R, d } = this;
    this.rim = sheet(outer * 2 + 40, d, x => {
      x.save(); x.shadowColor = 'rgba(0,0,0,.65)'; x.shadowBlur = 16 * d; x.shadowOffsetY = 8 * d; disc(x, outer, '#5a2f00'); x.restore();
      disc(x, outer, metal(x));
      disc(x, outer * .978, '#7d0510'); disc(x, outer * .915, metal(x)); disc(x, R + 1, '#3a0006');
    });
    for (const w of this.list) this.paintFace(w);
    this.cap = sheet(R * .64, d, x => {
      x.shadowColor = 'rgba(40,0,5,.7)'; x.shadowBlur = R * .06 * d; x.shadowOffsetY = 3 * d;
      disc(x, R * .235, '#7a4a00'); x.shadowColor = 'transparent';
      disc(x, R * .235, metal(x)); disc(x, R * .2, round(x, R * .2, [[0, '#fff27a'], [.7, '#ffd21f'], [1, '#f0a800']]));
    });
    const b = Math.max(2.6, outer * .024);
    this.bulbs = [false, true].map(on => sheet(b * 8, d, x => {
      if (on) disc(x, b * 4, round(x, b * 4, [[0, 'rgba(255,225,120,.95)'], [.3, 'rgba(255,190,50,.55)'], [1, 'rgba(255,150,0,0)']]));
      disc(x, b, on ? '#fffbe0' : '#a8741f');
    }));
    this.glow = sheet(outer * 2.7, d, x => disc(x, outer * 1.35, round(x, outer * 1.35, [[0, 'rgba(255,240,150,.9)'], [.72, 'rgba(255,236,140,.75)'], [1, 'rgba(255,220,90,0)']])));
    this.shine = this.ctx.createRadialGradient(0, -R * .75, 0, 0, -R * .75, R * 1.1);
    this.shine.addColorStop(0, 'rgba(255,255,255,.22)'); this.shine.addColorStop(1, 'rgba(255,255,255,0)');
  }
  labelSize(x, s) {
    const { R } = this, size = Math.min(R * .125, (s.to - s.from) * R * .62);
    x.font = FONT(size);
    return size * Math.min(1, R * .64 / x.measureText(s.label).width); // stay clear of the centre
  }
  /** The biggest letters that fit in the slice when it is shown on its own. */
  bigSize(x, s) {
    const { R } = this, slope = Math.tan((s.to - s.from) / 2);
    x.font = FONT(100);
    const wide = x.measureText(s.label).width / 100;
    return Math.min(R * .3, R * .7 / wide, slope * .9 * R / (.5 + slope * wide));
  }
  paintFace(w) {
    const { R, d } = this;
    w.face = sheet(R * 2 + 2, d, x => {
      const red = round(x, R, [[0, '#a3000c'], [.55, '#d6000f'], [1, '#f5121f']]), white = round(x, R, [[0, '#e8dcd4'], [.6, '#ffffff'], [1, '#fffaf2']]), gold = round(x, R, [[0, '#d98a00'], [.6, '#ffc928'], [1, '#ffe680']]);
      for (const s of w.slices) {
        x.save();
        x.beginPath(); x.moveTo(0, 0); x.arc(0, 0, R, s.from, s.to); x.closePath();
        x.fillStyle = s.gold ? gold : s.red ? red : white; x.fill(); x.clip();
        // The slice before it stands a little higher and drops a soft shadow, like the first Jote wheel.
        x.rotate(s.from); x.shadowColor = 'rgba(30,0,4,.75)'; x.shadowBlur = Math.min(.05, (s.to - s.from) * .2) * R * d; x.fillStyle = '#300';
        x.fillRect(0, -R * .1, R, R * .1);
        x.restore();
      }
      disc(x, R, round(x, R, [[0, 'rgba(60,0,8,.35)'], [.32, 'rgba(60,0,8,0)'], [.9, 'rgba(60,0,8,0)'], [1, 'rgba(60,0,8,.42)']]));
      x.textAlign = 'right'; x.textBaseline = 'middle';
      for (const s of w.slices) {
        const size = this.labelSize(x, s), font = n => { x.font = FONT(n); };
        if (size < 7) continue;
        x.save(); x.rotate((s.from + s.to) / 2); font(size); x.fillStyle = s.red ? '#fff' : INK;
        if (s.red) { x.shadowColor = 'rgba(60,0,8,.8)'; x.shadowBlur = 3 * d; }
        x.fillText(s.label, R * .93, 0); x.restore();
      }
    });
  }
  put(s) { this.ctx.drawImage(s.c, -s.size / 2, -s.size / 2, s.size, s.size); }
  draw(dt = 0) {
    const { ctx, w, h, outer } = this;
    if (!this.rim || !w || !h || !this.list[2].spot) return;
    const now = performance.now(), ease = 1 - Math.exp(-dt * 9);
    this.drawn = now; this.moving = false;
    for (const q of this.list) for (let k = 0; k < 3; k++) {
      const gap = q.to[k] - q.spot[k];
      if (Math.abs(gap) < (k < 2 ? .3 : .002)) q.spot[k] = q.to[k]; else { q.spot[k] += gap * ease; this.moving = true; }
    }
    ctx.clearRect(0, 0, w, h);
    for (const i of [0, 1, 2].filter(i => i !== this.active).concat(this.active)) this.drawWheel(this.list[i], i, now, dt);
    if (this.row) {
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.shadowColor = '#7a1500'; ctx.shadowBlur = 6 * this.d;
      ctx.font = `700 ${Math.max(14, Math.min(20, outer * .09))}px system-ui, "Segoe UI", sans-serif`;
      for (const q of this.list) ctx.fillText(q.name, q.spot[0], q.spot[1] + outer * q.spot[2] + 20);
      ctx.shadowColor = 'transparent';
    }
    if (this.card) this.drawCard(now);
    for (const b of this.bits) { ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.r); ctx.fillStyle = b.c; ctx.fillRect(-b.s / 2, -b.s / 3, b.s, b.s * .6); ctx.restore(); }
  }
  drawWheel(q, index, now, dt) {
    const { ctx, outer, R } = this, moved = q.angle - q.before;
    q.before = q.angle;
    ctx.save(); ctx.translate(q.spot[0], q.spot[1]);
    const grow = q.spot[2] * (1 + .035 * Math.sin(Math.PI * q.pop)); ctx.scale(grow, grow);
    if (q.turning) this.put(this.glow); // light behind the wheel in play; the others stay fully bright
    this.put(this.rim);
    ctx.save(); ctx.rotate(q.angle); this.put(q.face);
    // Fast turning smears a little, like a real wheel.
    if (q.turning && dt && moved < 1 && moved / dt > 5) for (const [back, alpha] of [[.33, .5], [.66, .33]]) { ctx.save(); ctx.globalAlpha = alpha; ctx.rotate(-moved * back); this.put(q.face); ctx.restore(); }
    const s = q.slices[q.lit];
    if (s && this.card?.q === q) { // its slice is out: show the empty place
      const hole = round(ctx, R, [[0, '#2a0004'], [1, '#6b0610']]);
      ctx.fillStyle = hole; ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, s.from, s.to); ctx.closePath(); ctx.fill();
    } else if (s) {
      // The other slices stay fully lit. The winning one lifts up and glows.
      const slice = () => { ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R - 1, s.from, s.to); ctx.closePath(); };
      ctx.save(); ctx.scale(1.05, 1.05); ctx.lineJoin = 'round';
      ctx.shadowColor = '#fff3a0'; ctx.shadowBlur = (14 + 8 * Math.sin(now / 300)) * this.d;
      slice(); ctx.strokeStyle = '#7a3d00'; ctx.lineWidth = R * .055; ctx.stroke();
      ctx.shadowColor = 'transparent';
      ctx.save(); slice(); ctx.clip(); this.put(q.face); ctx.restore();
      slice(); ctx.strokeStyle = GOLD; ctx.lineWidth = R * .032; ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
    disc(ctx, R, this.shine); // light from above does not turn with the wheel
    this.put(this.cap);
    if (index === 2) {
      ctx.fillStyle = INK; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `800 ${R * (this.hub.length > 2 ? .15 : .18)}px system-ui, "Segoe UI", sans-serif`; ctx.fillText(this.hub, 0, R * .008);
    }
    // Lights: slow blinking at rest, running round during a spin. Never faster than three blinks a second.
    for (let i = 0; i < BULBS; i++) {
      const on = calm.matches || (q.turning ? (i + BULBS - Math.floor(now / 90) % BULBS) % 4 < 2 : (i + Math.floor(now / (this.mode === 'win' ? 200 : 700))) % 2 === 0);
      const a = i / BULBS * TAU + TAU / BULBS / 2, at = outer * .946;
      ctx.save(); ctx.translate(Math.cos(a) * at, Math.sin(a) * at); this.put(this.bulbs[+on]); ctx.restore();
    }
    const p = Math.max(11, outer * .085);
    ctx.save(); ctx.translate(0, -outer - p * .7); ctx.rotate(-.42 * q.flap); ctx.translate(0, p * .7); q.flap *= Math.exp(-dt * 12);
    ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 6 * this.d; ctx.shadowOffsetY = 3 * this.d;
    const m = ctx.createLinearGradient(-p, 0, p, 0); m.addColorStop(0, '#fff3b0'); m.addColorStop(.5, GOLD); m.addColorStop(1, '#b06f00');
    ctx.fillStyle = m; ctx.beginPath(); ctx.moveTo(0, p * 1.9); ctx.lineTo(-p, -p * .75); ctx.quadraticCurveTo(0, -p * 1.35, p, -p * .75); ctx.closePath(); ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.strokeStyle = '#6b3d00'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();
    ctx.restore();
  }
  frames(ms, fn) {
    return new Promise(done => {
      const start = performance.now();
      let ended = false;
      const end = () => { if (ended) return; ended = true; clearTimeout(timer); this.skip = null; fn(1); done(); };
      // A background tab gets no frames; the timer still finishes the spin.
      const timer = setTimeout(end, ms + 250);
      this.skip = end;
      const step = now => { if (ended) return; const t = (now - start) / ms; if (t >= 1) return end(); fn(Math.max(0, t)); requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
  }
  /** The winning slice on its own. `out` goes from 0 (in the wheel) to 1 (big, flat and in the middle). */
  drawCard(now) {
    const { ctx, R, w, h, card: { q, out } } = this, s = q.slices[q.lit], half = (s.to - s.from) / 2, mix = (a, b) => a + (b - a) * out;
    const long = Math.min(w * .84, 640, h * .66 / (2 * Math.sin(half)));
    // In the wheel it points up; a quarter turn makes its words run straight from left to right.
    const start = Math.atan2(Math.sin(q.angle + s.from + half), Math.cos(q.angle + s.from + half)), size = mix(q.spot[2], long / R);
    ctx.save();
    ctx.translate(mix(q.spot[0], (w - long) / 2), mix(q.spot[1], h / 2) - Math.sin(Math.PI * Math.min(1, out)) * h * .06);
    ctx.rotate(mix(start, 0)); ctx.scale(size, size);
    const shape = () => { ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, -half, half); ctx.closePath(); };
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(70,10,0,.6)'; ctx.shadowBlur = 26 * this.d; ctx.shadowOffsetY = 12 * this.d;
    shape(); ctx.strokeStyle = '#7a3d00'; ctx.lineWidth = R * .05; ctx.stroke();
    ctx.shadowOffsetY = 0; ctx.shadowColor = '#fff3a0'; ctx.shadowBlur = (18 + 10 * Math.sin(now / 260)) * this.d * Math.min(1, out);
    shape(); ctx.stroke(); ctx.shadowColor = 'transparent';
    shape(); ctx.fillStyle = round(ctx, R, s.gold ? [[0, '#d98a00'], [.6, '#ffc928'], [1, '#ffe680']] : s.red ? [[0, '#a3000c'], [.55, '#d6000f'], [1, '#f5121f']] : [[0, '#efe3d8'], [.6, '#ffffff'], [1, '#fffaf2']]); ctx.fill();
    shape(); ctx.strokeStyle = GOLD; ctx.lineWidth = R * .028; ctx.stroke();
    ctx.font = FONT(mix(this.labelSize(ctx, s), this.bigSize(ctx, s))); ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillStyle = s.red ? '#fff' : INK;
    ctx.fillText(s.label, R * .93, 0);
    ctx.restore();
  }
  /** Takes the winning slice out, turns it flat, holds it, and puts it back. */
  async reveal(i, hold) {
    const q = this.list[i], fast = calm.matches ? 1 : 0;
    this.card = { q, out: 0 };
    const soft = t => t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2, card = this.card;
    await this.frames(fast || 1000, t => { card.out = fast ? 1 : soft(t); });
    await this.frames(hold, () => {});
    await this.frames(fast || 800, t => { card.out = fast ? 0 : soft(1 - t); });
    this.card = null;
  }
  tick(w) {
    const under = ((TOP - w.angle) % TAU + TAU) % TAU, i = w.slices.findIndex(q => under < q.to);
    if (i === w.under) return;
    w.under = i; w.flap = 1;
    const now = performance.now();
    if (now - this.ticked > 45) { this.ticked = now; this.onTick(); }
  }
  /** The player wheel starts at once and keeps turning until the result is ready. */
  free() {
    if (this.loose) return;
    const w = this.list[0];
    this.start(this.odds); this.focus(0); this.loose = true; w.turning = true;
    let last = performance.now(); w.speed = calm.matches ? 0 : -2.2; // a short swing back, then a hard throw
    const step = now => {
      if (!this.loose) return;
      const dt = Math.min(50, now - last) / 1000; last = now;
      w.speed = Math.min(calm.matches ? 2 : TOP_SPEED, w.speed + dt * 20);
      w.angle += w.speed * dt; this.tick(w);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  rest() { this.loose = false; for (const w of this.list) w.turning = false; this.focus(2); }
  /** Spins one wheel to slice `at`. Resolves when it has stopped. */
  async spin(i, slices, at, seconds) {
    const w = this.list[i], rolling = this.loose, quick = calm.matches || !seconds;
    this.focus(i);
    if (rolling) this.loose = false; else this.set(i, slices);
    w.turning = true; w.lit = -1;
    if (!rolling && !quick) { const from = w.angle; await this.frames(240, t => { w.angle = from - .16 * (1 - Math.cos(t * Math.PI)) / 2; }); }
    const s = w.slices[at], inside = s.from + (s.to - s.from) * (.2 + Math.random() * .6);
    const from = w.angle % TAU, need = ((TOP - inside - from) % TAU + TAU) % TAU, length = quick ? .001 : seconds;
    const path = quick ? { travel: need, at: () => 0 } : throwWheel(rolling ? w.speed : 0, need, length);
    await this.frames(length * 1000, t => { w.angle = from + (t >= 1 ? path.travel : path.at(t * length)); if (t < 1) this.tick(w); });
    w.turning = false; w.lit = at;
    await this.frames(quick ? 1 : 380, t => { w.pop = calm.matches || t >= 1 ? 0 : t; });
  }
  async celebrate(big) {
    this.mode = 'win';
    setTimeout(() => { if (this.mode === 'win') this.mode = 'idle'; }, 3000);
    if (calm.matches || !big) return;
    const colours = [GOLD, '#fff', '#ff2436', '#21a84a', '#2f7bff'];
    this.bits = Array.from({ length: 110 }, (_, i) => ({ x: this.w / 2, y: this.h / 2, vx: (Math.random() - .5) * 10, vy: -Math.random() * 10 - 2, r: Math.random() * TAU, s: 6 + Math.random() * 6, c: colours[i % colours.length] }));
    let before = 0;
    await this.frames(1700, t => { for (const b of this.bits) { const k = Math.min(3, (t - before) * 1700 / 16.7); b.x += b.vx * k; b.y += b.vy * k; b.vy += .28 * k; b.r += .15 * k; } before = t; if (t === 1) this.bits = []; });
  }
}
