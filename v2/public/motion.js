// How a wheel turns. Based on time, not on frames, so it is equally fast on every screen.
const TAU = Math.PI * 2;
export const TOP_SPEED = 8; // radians a second: about one and a quarter turns

/** A throw that ends exactly `need` radians further (plus whole turns): full speed within `up` seconds, then a long, soft slow-down.
 * `v0` is the speed it already has, so a turning wheel carries on without a jump. */
export function throwWheel(v0, need, seconds, up = .5, curve = 1.8) {
  const slow = (seconds - up) / (curve + 1), base = v0 * up / 2, share = up / 2 + slow;
  const turns = Math.max(1, Math.round((base + TOP_SPEED * share - need) / TAU)), travel = need + turns * TAU, top = (travel - base) / share;
  return {
    top, travel,
    at(t) {
      if (t <= 0) return 0;
      if (t >= seconds) return travel;
      if (t < up) return v0 * t + (top - v0) * t * t / (2 * up);
      return base + top * up / 2 + top * slow * (1 - (1 - (t - up) / (seconds - up)) ** (curve + 1));
    },
  };
}
