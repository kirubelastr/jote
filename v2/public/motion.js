const TAU = Math.PI * 2;
export const TOP_SPEED = 8, FIRST_SPEED = 6;

export function throwWheel(v0, need, seconds, speed = TOP_SPEED, up = .5, curve = 1.8) {
  const slow = (seconds - up) / (curve + 1), base = v0 * up / 2, share = up / 2 + slow;
  const turns = Math.max(1, Math.round((base + speed * share - need) / TAU)), travel = need + turns * TAU, top = (travel - base) / share;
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
