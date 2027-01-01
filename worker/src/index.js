import { safeEqual, verifyInitData, webhookSecret } from './auth.js';
import { handleUpdate } from './bot.js';
import { UserError, createTicket, getMessages, getTicket, listTickets, playerClose, playerReply } from './tickets.js';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === '/webhook' && request.method === 'POST') {
      const given = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
      if (!env.BOT_TOKEN || !safeEqual(given, await webhookSecret(env.BOT_TOKEN))) return new Response('Forbidden', { status: 403 });
      await handleUpdate(env, await request.json());
      return new Response('ok');
    }

    if (pathname.startsWith('/api/')) {
      const cors = {
        'access-control-allow-origin': new URL(env.WEBAPP_URL).origin,
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-allow-methods': 'GET, POST',
        'access-control-max-age': '86400',
      };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      try {
        return Response.json(await api(request, env, pathname), { headers: cors });
      } catch (e) {
        const known = e instanceof UserError;
        if (!known) console.error(e.stack);
        return Response.json({ error: known ? e.message : 'Ошибка сервера' }, { status: known ? e.status : 500, headers: cors });
      }
    }
    return new Response('Not found', { status: 404 });
  },
};

async function api(request, env, pathname) {
  const initData = (request.headers.get('authorization') ?? '').replace(/^tma /, '');
  const user = env.BOT_TOKEN && await verifyInitData(initData, env.BOT_TOKEN);
  if (!user) throw new UserError('Сессия устарела. Откройте приложение заново из Telegram.', 401);

  const route = pathname.match(/^\/api\/tickets(?:\/(\d+)(?:\/(messages|close))?)?$/);
  if (!route) throw new UserError('Не найдено', 404);
  const id = Number(route[1]);
  const action = route[2];
  const post = request.method === 'POST';
  const body = async () => {
    const data = await request.json().catch(() => null);
    if (!data || typeof data !== 'object') throw new UserError('Неверный запрос');
    return data;
  };
  const full = async (ticketId) => {
    const { subject, status } = await getTicket(env, ticketId, user.id);
    return { id: ticketId, subject, status, messages: await getMessages(env, ticketId) };
  };

  if (!route[1]) {
    if (!post) return listTickets(env, user.id);
    const data = await body();
    return full((await createTicket(env, user, data.subject, data.text)).id);
  }
  if (!action && !post) return full(id);
  if (action && post) {
    if (action === 'messages') await playerReply(env, user, id, (await body()).text);
    else await playerClose(env, user, id);
    return full(id);
  }
  throw new UserError('Метод не поддерживается', 405);
}
