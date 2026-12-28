import { type Answer, BODY_LIMIT, type Call, HEADERS, parseBody } from '../src/http.ts';
import { GameError } from '../src/store.ts';

const JSON_HEADERS = { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
export const refuse = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: JSON_HEADERS });
export const noPage = (request: Request, files: Fetcher) => request.method === 'GET' || request.method === 'HEAD' ? files.fetch(request) : refuse(404, 'Not found');

async function readText(request: Request) {
  if (Number(request.headers.get('content-length')) > BODY_LIMIT) throw new GameError('Too large', 413);
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) for await (const c of request.body as ReadableStream<Uint8Array>) {
    if ((size += c.length) > BODY_LIMIT) throw new GameError('Too large', 413);
    chunks.push(c);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
/** Everything is read and checked here, so a flood of bad requests never reaches the game itself. */
export async function readCall(request: Request, ip: string): Promise<Call> {
  const url = new URL(request.url), h = request.headers, call: Call = {
    method: request.method, path: url.pathname, query: url.search, ip, site: url.origin,
    token: /^Bearer ([\w-]{43})$/.exec(h.get('authorization') ?? '')?.[1], cookie: h.get('cookie') ?? undefined, origin: h.get('origin') ?? undefined, refresh: h.has('x-refresh'),
  };
  if (request.method === 'POST') {
    if (!h.get('content-type')?.startsWith('application/json')) throw new GameError('JSON only', 415);
    call.body = parseBody(await readText(request));
  } else if (request.method !== 'GET') throw new GameError('Not found', 404);
  return call;
}
export async function answer(read: () => Promise<Call>, ask: (call: Call) => Promise<Answer>) {
  try {
    const call = await read();
    for (let tries = 0; ; tries++) try {
      const a = await ask(call);
      return new Response(a.body, { status: a.status, headers: a.headers });
    } catch (e) {
      // The object restarts for a moment when a new version goes online. Bets carry an id, so asking again is safe.
      const { retryable, overloaded } = e as { retryable?: boolean; overloaded?: boolean };
      if (!retryable || overloaded || tries >= 2) throw e;
      await new Promise(r => setTimeout(r, 100 * 2 ** tries));
    }
  } catch (e) {
    if (e instanceof GameError) return refuse(e.status, e.message);
    console.error(JSON.stringify({ level: 'error', event: 'game did not answer', error: String(e) }));
    return refuse(503, 'The game is busy. Your coins are safe');
  }
}
