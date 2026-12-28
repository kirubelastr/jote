const COLOURS = ['#ffc928', '#fff', '#ff2436', '#21a84a', '#2f7bff', '#ff7ac8'];
let stop = () => {};

/** Paper confetti over the whole screen, thrown from both lower corners. */
export function confetti(pieces, ms) {
  stop();
  const canvas = document.createElement('canvas'), c = canvas.getContext('2d'), scale = Math.min(2, devicePixelRatio || 1), w = innerWidth, h = innerHeight, size = Math.sqrt(w * h) / 900;
  canvas.className = 'confetti'; canvas.width = w * scale; canvas.height = h * scale; c.scale(scale, scale);
  document.body.append(canvas);
  const bits = Array.from({ length: pieces }, (_, i) => {
    const side = i % 2, power = h * (.75 + Math.random() * .95), angle = (.12 + Math.random() * .3) * Math.PI;
    return { x: side ? w : 0, y: h * .85, vx: Math.sin(angle) * power * (side ? -.8 : .8), vy: -Math.cos(angle) * power, wait: Math.random() * .5, turn: Math.random() * 6, spin: 3 + Math.random() * 8, long: (9 + Math.random() * 8) * Math.max(.8, size), colour: COLOURS[i % COLOURS.length] };
  });
  let start, before = 0, run = true;
  stop = () => { run = false; canvas.remove(); };
  requestAnimationFrame(function draw(now) {
    if (!run) return;
    start ??= now;
    const t = (now - start) / 1000, step = Math.min(.05, t - before); before = t;
    c.clearRect(0, 0, w, h);
    c.globalAlpha = Math.max(0, Math.min(1, (ms / 1000 - t) / .6));
    for (const b of bits) {
      if (t < b.wait) continue;
      b.vx *= 1 - 1.1 * step; b.vy += (h * 1.15 - b.vy * 1.3) * step; b.x += b.vx * step; b.y += b.vy * step; b.turn += b.spin * step;
      c.save(); c.translate(b.x, b.y); c.rotate(b.turn * .6); c.scale(1, Math.cos(b.turn)); c.fillStyle = b.colour; c.fillRect(-b.long / 2, -b.long / 3.4, b.long, b.long / 1.7); c.restore();
    }
    if (t * 1000 < ms) requestAnimationFrame(draw); else stop();
  });
  // A hidden tab draws no frames, so the canvas is also cleared by the clock.
  const mine = stop; setTimeout(mine, ms + 1000);
}
