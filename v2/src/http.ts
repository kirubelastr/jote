import { GameError } from './store.ts';

export class Limiter {
  private buckets = new Map<string, { n: number; t: number }>();
  private perSecond: number;
  private burst: number;
  constructor(perSecond: number, burst: number) { this.perSecond = perSecond; this.burst = burst; }
  allow(key: string) {
    const now = Date.now(), b = this.buckets.get(key) ?? { n: this.burst, t: now };
    b.n = Math.min(this.burst, b.n + ((now - b.t) / 1000) * this.perSecond);
    b.t = now;
    const ok = b.n >= 1;
    if (ok) b.n--;
    this.buckets.delete(key);
    this.buckets.set(key, b);
    if (this.buckets.size > 50_000) this.buckets.delete(this.buckets.keys().next().value!);
    return ok;
  }
}

export const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; manifest-src 'self'; connect-src 'self' https://api.drand.sh https://drand.cloudflare.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Strict-Transport-Security': 'max-age=31536000',
};

export const int = (v: unknown, min: number, max: number) => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new GameError('Invalid request');
  return v;
};
export const text = (v: unknown, re: RegExp) => {
  if (typeof v !== 'string' || !re.test(v)) throw new GameError('Invalid request');
  return v;
};


/** One request, already read and checked for size. The web server or the Worker makes these. */
export type Call = {
  method: string; path: string; query?: string; body?: Record<string, unknown>; ip: string;
  token?: string; cookie?: string; origin?: string; site?: string; refresh?: boolean;
};
export type Answer = { status: number; body: string; headers: Record<string, string> };
export const BODY_LIMIT = 8192;
export function parseBody(text: string) {
  let v: unknown;
  try { v = JSON.parse(text); } catch { /* reported below */ }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new GameError('Invalid JSON');
  return v as Record<string, unknown>;
}
