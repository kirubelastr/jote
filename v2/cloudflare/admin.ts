import type { Jote } from './game.ts';
import { answer, readCall, refuse } from './web.ts';

type AdminEnv = { JOTE: DurableObjectNamespace<Jote>; FLOOD: RateLimit };

/** The admin site on its own address. The game's address has no admin pages at all. */
export default {
  async fetch(request, env) {
    const ip = request.headers.get('cf-connecting-ip') ?? 'local';
    if (!new URL(request.url).pathname.startsWith('/api/')) return refuse(404, 'Not found');
    if (!(await env.FLOOD.limit({ key: ip })).success) return refuse(429, 'Too fast. Wait a moment');
    return answer(() => readCall(request, ip), call => env.JOTE.getByName('main').admin(call));
  },
} satisfies ExportedHandler<AdminEnv>;
