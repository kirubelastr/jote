import { after, before } from 'node:test';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePassword } from '../../src/admin.ts';

// The real Workers in Cloudflare's own runtime, on this computer. Nothing is published.
// Each test file gets its own ports and data, so the files run side by side.
const root = join(import.meta.dirname, '..', '..'), dir = mkdtempSync(join(tmpdir(), 'jote-cloud-')), port = 20_000 + process.pid % 20_000;
export const GAME = `http://127.0.0.1:${port}`, ADMIN = `http://127.0.0.1:${port + 1}`, password = randomBytes(9).toString('hex');
export const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const running: ChildProcess[] = [];
let output = '';

async function start(config: string, at: number, ready: () => Promise<boolean>) {
  const p = spawn(process.execPath, [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '-c', config, '--port', String(at), '--inspector-port', String(at + 2), '--persist-to', join(dir, 'state'), '--env-file', join(dir, 'vars'), '--show-interactive-dev-session=false'],
    { cwd: root, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_REGISTRY_PATH: join(dir, 'registry'), CI: '1' }, stdio: 'pipe' });
  p.stdout.on('data', d => { output += d; }); p.stderr.on('data', d => { output += d; });
  running.push(p);
  for (const end = Date.now() + 40_000; Date.now() < end; await wait(200)) if (await ready().catch(() => false)) return;
  throw new Error(`${config} did not start:\n` + output.slice(-2500));
}
async function startBoth() {
  await start('wrangler.jsonc', port, async () => (await fetch(GAME + '/healthz', { signal: AbortSignal.timeout(3000) })).status === 200);
  await start('wrangler.admin.jsonc', port + 1, async () => (await fetch(ADMIN + '/api/me', { signal: AbortSignal.timeout(3000) })).status === 401);
}
function killAll() {
  for (const p of running.splice(0)) if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F']); else p.kill('SIGKILL');
}
export async function killAndRestart() {
  killAll();
  rmSync(join(dir, 'registry'), { recursive: true, force: true });
  await startBoth();
}
before(async () => { writeFileSync(join(dir, 'vars'), `OWNER="boss:${await makePassword(password)}"\n`); await startBoth(); });
after(async () => {
  killAll();
  for (let i = 0; i < 50; i++) try { rmSync(dir, { recursive: true, force: true }); return; } catch { await wait(100); }
});

export async function call(path: string, body?: object, token?: string) {
  const r = await fetch(`${GAME}/api/${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } });
  return { status: r.status, body: await r.json() as any };
}
let ips = 0;
export const guest = async (name = 'Abebe') => (await fetch(`${GAME}/api/guest`, { method: 'POST', body: JSON.stringify({ name, look: '00' }), headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.0.0.${++ips}` } }).then(r => r.json()) as any).token as string;
export const bet = (t: string, request: string = randomUUID()) => call('bet', { stake: 10, request }, t);
export async function result(t: string) {
  for (let i = 0; i < 160; i++) { const v = (await call('me', undefined, t)).body; if (v.table.last) return v; await wait(250); }
  throw new Error('no result:\n' + output.slice(-1500));
}
let cookie = '';
export async function admin(path: string, body?: object, origin: string | null = ADMIN) {
  const r = await fetch(`${ADMIN}/api/${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(origin && { Origin: origin }) } });
  return { status: r.status, body: await r.json() as any, cookie: r.headers.get('set-cookie') ?? '' };
}
export async function signIn() { const r = await admin('login', { name: 'boss', password }); cookie = r.cookie.split(';')[0]; return r; }
