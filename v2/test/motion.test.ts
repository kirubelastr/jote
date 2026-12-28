import test from 'node:test';
import assert from 'node:assert/strict';
import { TOP_SPEED, throwWheel } from '../public/motion.js';

test('every spin starts fast, slows down smoothly, never jumps, and lands exactly', () => {
  for (const seconds of [7, 9]) for (const v0 of [0, 5, TOP_SPEED]) for (let need = 0; need < Math.PI * 2; need += .1) {
    const m = throwWheel(v0, need, seconds), dt = 1 / 240, speeds: number[] = [];
    for (let t = 0; t < seconds - dt / 2; t += dt) speeds.push((m.at(Math.min(seconds, t + dt)) - m.at(t)) / dt);
    const turns = (m.at(seconds) - need) / (Math.PI * 2);
    assert.ok(Math.abs(turns - Math.round(turns)) < 1e-9, 'lands on the chosen place');
    const top = Math.max(...speeds);
    assert.ok(top > 5.5 && top < 10.5, `top speed ${top}`);
    assert.ok(speeds.indexOf(top) * dt <= .51, 'at full speed within half a second');
    for (let i = Math.ceil(.51 / dt); i < speeds.length; i++) assert.ok(speeds[i] <= speeds[i - 1] + 1e-6, 'only slows down after that');
    for (let i = 1; i < speeds.length; i++) assert.ok(Math.abs(speeds[i] - speeds[i - 1]) < .4, 'no sudden jump');
    assert.ok(speeds.at(-1)! < .02, 'comes to rest softly');
    assert.ok(m.travel - m.at(seconds - 1) < .4, 'the last second crawls over about one slice');
  }
});
