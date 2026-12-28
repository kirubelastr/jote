import type http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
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

const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', jpg: 'image/jpeg' };
export type Files = Map<string, { body: Buffer; type: string; etag: string }>;

/** Files are loaded once into a fixed list, so no URL can reach any other file. */
export function loadFiles(root: string): Files {
  const files: Files = new Map();
  for (const f of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const full = join(f.parentPath, f.name), body = readFileSync(full);
    const url = '/' + full.slice(root.length + 1).replaceAll('\\', '/');
    const type = TYPES[f.name.split('.').pop()!];
    if (type) files.set(url.replace(/index\.html$/, ''), { body, type, etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 20)}"` });
  }
  return files;
}
export function sendFile(files: Files, path: string, req: http.IncomingMessage, res: http.ServerResponse, headers: object) {
  const file = files.get(path);
  if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) throw new GameError('Not found', 404);
  const h = { ...headers, 'Content-Type': file.type, ETag: file.etag, 'Cache-Control': 'no-cache' };
  if (req.headers['if-none-match'] === file.etag) res.writeHead(304, h).end();
  else res.writeHead(200, h).end(req.method === 'HEAD' ? undefined : file.body);
}

export const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://api.drand.sh https://drand.cloudflare.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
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

export function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (!req.headers['content-type']?.startsWith('application/json')) return reject(new GameError('JSON only', 415));
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      if ((size += c.length) > 8192) { reject(new GameError('Too large', 413)); req.pause(); } else chunks.push(c);
    });
    req.on('error', reject);
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString());
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
        resolve(v);
      } catch { reject(new GameError('Invalid JSON')); }
    });
  });
}
