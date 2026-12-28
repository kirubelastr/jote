import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('when the starter is killed, the game stops too and frees its port', async () => {
  const data = mkdtempSync(join(tmpdir(), 'jote-restart-'));
  const env = { ...process.env, PORT: '18432', ADMIN_PORT: '18433', DATA_DIR: data };
  const up = () => fetch('http://127.0.0.1:18432/healthz').then(r => r.ok, () => false);
  const until = async (want: boolean) => { for (let i = 0; i < 150; i++) { if (await up() === want) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
  const starter = spawn(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'supervisor.ts')], { env, stdio: 'ignore' });
  assert.ok(await until(true), 'starts');
  starter.kill('SIGKILL');
  assert.ok(await until(false), 'stops');
  for (let i = 0; i < 80; i++) try { rmSync(data, { recursive: true, force: true }); return; } catch { await new Promise(r => setTimeout(r, 100)); }
  assert.fail('the game still holds its files');
});
