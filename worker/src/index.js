import { isAdmin, rememberAdmin } from './admins.js';
import { safeEqual, verifyInitData, webhookSecret } from './auth.js';
import { handleUpdate } from './bot.js';
import { fileView, serveFile } from './files.js';
import { addNews, deleteNews, listNews, photosFromApp, serveNewsFile } from './news.js';
import { getNick, saveUsername, setNick } from './players.js';
import { tx } from './texts.js';
import { withStaffChat } from './staffchat.js';
import {
  UserError, anyTicket, createTicket, getMessages, getTicket, listAllTickets, listTickets,
  playerClose, playerReply, staffClose, staffReply,
} from './tickets.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/webhook' && request.method === 'POST') {
      const given = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
      if (!env.BOT_TOKEN || !safeEqual(given, await webhookSecret(env.BOT_TOKEN))) return new Response('Forbidden', { status: 403 });
      await handleUpdate(await withStaffChat(env), await request.json());
      return new Response('ok');
    }

    if (pathname.startsWith('/files/') && request.method === 'GET' && env.BOT_TOKEN) return serveFile(request, env, url);

    if (pathname.startsWith('/news/') && request.method === 'GET') return serveNewsFile(request, env, pathname.slice(6));

    if (pathname.startsWith('/api/')) {
      const cors = {
        'access-control-allow-origin': new URL(env.WEBAPP_URL).origin,
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-allow-methods': 'GET, POST',
        'access-control-max-age': '86400',
      };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      try {
        return Response.json(await api(request, await withStaffChat(env), url), { headers: cors });
      } catch (e) {
        const known = e instanceof UserError;
        if (!known) console.error(e.stack);
        return Response.json({ error: known ? e.message : tx('errorServer') }, { status: known ? e.status : 500, headers: cors });
      }
    }
    return new Response('Not found', { status: 404 });
  },
};

async function api(request, env, { pathname, origin }) {
  const post = request.method === 'POST';
  // Самое длинное законное сообщение занимает в разы меньше 64 КБ, больше нужно только новостям с фото
  const body = async (limit = 64 * 1024) => {
    if (Number(request.headers.get('content-length')) > limit) throw new UserError(tx('errorBadRequest'), 413);
    const data = await request.json().catch(() => null);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new UserError(tx('errorBadRequest'));
    return data;
  };
  // Новости открыты всем
  if (pathname === '/api/news' && !post) return listNews(env, origin);

  const initData = (request.headers.get('authorization') ?? '').replace(/^tma /, '');
  const user = env.BOT_TOKEN && await verifyInitData(initData, env.BOT_TOKEN);
  if (!user) throw new UserError(tx('errorSession'), 401);
  const admin = isAdmin(env, user);

  if (pathname === '/api/me' && !post) {
    if (admin) await rememberAdmin(env, user);
    await saveUsername(env, user);
    return { admin, nick: await getNick(env, user.id), username: user.username ?? null };
  }
  if (pathname === '/api/nick' && post) return { nick: await setNick(env, user, (await body()).nick) };

  const isAdminRoute = pathname.startsWith('/api/admin/');
  if (isAdminRoute && !admin) throw new UserError(tx('errorNoAccess'), 403);

  const newsRoute = pathname.match(/^\/api\/admin\/news(?:\/(\d{1,15})\/delete)?$/);
  if (newsRoute && post) {
    if (newsRoute[1]) await deleteNews(env, Number(newsRoute[1]));
    else {
      const data = await body(12 * 1024 * 1024);
      await addNews(env, data.text, photosFromApp(data.photos));
    }
    return listNews(env, origin);
  }

  const route = pathname.match(/^\/api\/(?:admin\/)?tickets(?:\/(\d{1,15})(?:\/(messages|close))?)?$/);
  if (!route) throw new UserError(tx('errorBadRequest'), 404);
  const id = Number(route[1]);
  const action = route[2];

  const full = async (ticketId) => {
    const ticket = isAdminRoute ? await anyTicket(env, ticketId) : await getTicket(env, ticketId, user.id);
    const messages = await Promise.all((await getMessages(env, ticketId)).map(async ({ file, ...m }) => ({
      ...m,
      file: await fileView(env, origin, m.id, file),
    })));
    return {
      id: ticketId, subject: ticket.subject, nick: ticket.nick, status: ticket.status, messages,
      ...(isAdminRoute && { user_name: ticket.user_name, username: ticket.username, user_id: ticket.user_id }),
    };
  };

  if (!route[1]) {
    if (!post) return isAdminRoute ? listAllTickets(env) : listTickets(env, user.id);
    if (isAdminRoute) throw new UserError(tx('errorBadRequest'), 405);
    const data = await body();
    return full((await createTicket(env, user, data.subject, data.text)).id);
  }
  if (!action && !post) return full(id);
  if (action && post) {
    if (action === 'messages') {
      const data = await body();
      const options = { reply: { to: data.reply_to, quote: data.quote } };
      if (isAdminRoute) await staffReply(env, user, id, data.text, null, options);
      else await playerReply(env, user, id, data.text, null, options);
    } else if (isAdminRoute) await staffClose(env, user, id);
    else await playerClose(env, user, id);
    return full(id);
  }
  throw new UserError(tx('errorBadRequest'), 405);
}
