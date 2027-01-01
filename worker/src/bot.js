import { isAdmin, rememberAdmin } from './admins.js';
import { extractFile } from './files.js';
import { NEWS_LIMITS, addNews, deleteNews } from './news.js';
import { send, tg } from './telegram.js';
import {
  LIMITS, STATUS, UserError, anyTicket, createTicket, getMessages, getTicket, linkStaffMessage, listAllTickets,
  listTickets, playerClose, playerReply, staffButtons, staffClose, staffReply, ticketButtons, ticketByStaffMessage,
} from './tickets.js';

const menu = (env, user) => [
  [{ text: '📱 Открыть приложение', web_app: { url: env.WEBAPP_URL } }],
  [{ text: '➕ Новый тикет', callback_data: 'new' }, { text: '🎫 Мои тикеты', callback_data: 'list' }],
  ...(isAdmin(env, user) ? [[{ text: '🛠 Тикеты игроков', callback_data: 'slist' }, { text: '📰 Добавить новость', callback_data: 'news' }]] : []),
];
const cancel = [[{ text: 'Отмена', callback_data: 'cancel' }]];

const setState = (env, userId, step, data = '') =>
  env.DB.prepare('INSERT OR REPLACE INTO states (user_id, step, data) VALUES (?, ?, ?)').bind(userId, step, String(data)).run();
const clearState = (env, userId) => env.DB.prepare('DELETE FROM states WHERE user_id = ?').bind(userId).run();

const isStaffChat = (env, chat) => Boolean(env.STAFF_CHAT_ID) && String(chat.id) === env.STAFF_CHAT_ID;
const textOf = (m) => m.text ?? m.caption ?? '';
const attachmentOf = (m) => {
  const file = extractFile(m);
  return file && { file, source: m };
};

export async function handleUpdate(env, update) {
  const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
  try {
    if (update.message) await onMessage(env, update.message);
    else if (update.callback_query) await onCallback(env, update.callback_query);
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e.stack);
    if (chatId) await send(env, chatId, e instanceof UserError ? e.message : 'Что-то сломалось. Попробуйте ещё раз чуть позже.');
  }
}

async function replyAsStaff(env, m, id) {
  const delivered = await staffReply(env, m.from, id, textOf(m), attachmentOf(m), m.chat.id);
  await send(env, m.chat.id, delivered
    ? `✅ Ответ в тикет #${id} отправлен`
    : `⚠️ Ответ сохранён в тикете #${id}, но в чат не доставлен: игрок не запускал бота или заблокировал его. Ответ виден в приложении.`);
}

async function onMessage(env, m) {
  const command = m.text?.match(/^\/(\w+)/)?.[1];
  if (command === 'id') return send(env, m.chat.id, `ID этого чата: ${m.chat.id}`);

  const repliedTicket = () => m.reply_to_message && !command
    ? ticketByStaffMessage(env, m.chat.id, m.reply_to_message.message_id) : null;

  if (isStaffChat(env, m.chat)) {
    const id = await repliedTicket();
    if (id) await replyAsStaff(env, m, id);
    return;
  }
  if (m.chat.type !== 'private') return;

  const user = m.from;
  const admin = isAdmin(env, user);
  if (admin) {
    await rememberAdmin(env, user);
    const id = await repliedTicket();
    if (id) return replyAsStaff(env, m, id);
  }

  if (command) {
    await clearState(env, user.id);
    if (command === 'new') return askSubject(env, m.chat.id, user.id);
    if (command === 'tickets') return showList(env, m.chat.id, user);
    if (admin && command === 'admin') return showStaffList(env, m.chat.id, user);
    if (admin && command === 'news') return askNews(env, m.chat.id, user.id);
    return send(env, m.chat.id, 'Привет! Здесь можно написать в поддержку и следить за ответами — прямо в чате или в приложении.', menu(env, user));
  }

  const state = await env.DB.prepare('SELECT step, data FROM states WHERE user_id = ?').bind(user.id).first();
  const text = textOf(m);
  const attachment = attachmentOf(m);
  // Альбом приходит отдельными сообщениями: запоминаем тикет, чтобы остальные фото попали туда же
  const finish = (id, staff) => (m.media_group_id
    ? setState(env, user.id, 'album', `${m.media_group_id}:${id}:${staff}`) : clearState(env, user.id));

  switch (state?.step) {
    case 'album': {
      const [group, id, staff] = state.data.split(':');
      if (group !== m.media_group_id || !attachment) break;
      if (staff === '1' && admin) await staffReply(env, user, Number(id), text, attachment, m.chat.id);
      else await playerReply(env, user, Number(id), text, attachment);
      return;
    }
    case 'subject':
      if (!m.text?.trim() || m.text.trim().length > LIMITS.subject) {
        return send(env, m.chat.id, `Тема — это текст до ${LIMITS.subject} символов. Попробуйте ещё раз.`, cancel);
      }
      await setState(env, user.id, 'text', m.text.trim());
      return send(env, m.chat.id, 'Теперь опишите проблему одним сообщением. Можно приложить скриншот.', cancel);
    case 'text': {
      const ticket = await createTicket(env, user, state.data, text, attachment);
      await finish(ticket.id, 0);
      return send(env, m.chat.id, `Тикет #${ticket.id} создан. Ответ придёт сюда и в приложение.`, ticketButtons(ticket));
    }
    case 'reply':
      await playerReply(env, user, Number(state.data), text, attachment);
      await finish(state.data, 0);
      return send(env, m.chat.id, `Сообщение добавлено в тикет #${state.data}.`);
    case 'sreply':
      if (!admin) break;
      await replyAsStaff(env, m, Number(state.data));
      return finish(state.data, 1);
    case 'news_title':
      if (!admin) break;
      if (!m.text?.trim() || m.text.trim().length > NEWS_LIMITS.title) {
        return send(env, m.chat.id, `Заголовок — это текст до ${NEWS_LIMITS.title} символов. Попробуйте ещё раз.`, cancel);
      }
      await setState(env, user.id, 'news_text', m.text.trim());
      return send(env, m.chat.id, 'Теперь текст новости. Можно отправить одно фото или видео с подписью.', cancel);
    case 'news_text': {
      if (!admin) break;
      const item = await addNews(env, state.data, text, attachment?.file);
      await clearState(env, user.id);
      return send(env, m.chat.id, `📰 Новость «${item.title}» опубликована в приложении.`, [[{ text: 'Удалить новость', callback_data: `ndel:${item.id}` }]]);
    }
  }
  return send(env, m.chat.id, 'Чтобы написать в поддержку, создайте тикет или откройте существующий.', menu(env, user));
}

async function onCallback(env, q) {
  const answer = (text) => tg(env, 'answerCallbackQuery', { callback_query_id: q.id, ...(text && { text }) });
  const chat = q.message?.chat;
  if (!chat) return answer();
  const user = q.from;
  const [action, rawId] = q.data.split(':');
  const id = Number(rawId);
  const isPrivate = chat.type === 'private';
  const admin = isPrivate && isAdmin(env, user);

  if (action === 'sclose' || action === 'sview') {
    if (!admin && !isStaffChat(env, chat)) return answer();
    if (action === 'sview') {
      await answer();
      const ticket = await anyTicket(env, id);
      const sent = await send(env, chat.id, await threadText(env, ticket, true), staffButtons(ticket, isPrivate));
      return linkStaffMessage(env, chat.id, sent, id);
    }
    const closed = await staffClose(env, user, id);
    return answer(closed ? 'Тикет закрыт' : 'Тикет уже закрыт');
  }
  await answer();
  if (!isPrivate) return;

  if (admin) {
    await rememberAdmin(env, user);
    if (action === 'slist') return showStaffList(env, chat.id, user);
    if (action === 'news') return askNews(env, chat.id, user.id);
    if (action === 'sreply') {
      await anyTicket(env, id);
      await setState(env, user.id, 'sreply', id);
      return send(env, chat.id, `Напишите ответ игроку в тикет #${id}.`, cancel);
    }
    if (action === 'ndel') {
      await deleteNews(env, id);
      return send(env, chat.id, 'Новость удалена.');
    }
  }
  if (action === 'new') return askSubject(env, chat.id, user.id);
  if (action === 'list') return showList(env, chat.id, user);
  if (action === 'cancel') {
    await clearState(env, user.id);
    return send(env, chat.id, 'Отменено.', menu(env, user));
  }
  if (action === 'view') {
    const ticket = await getTicket(env, id, user.id);
    return send(env, chat.id, await threadText(env, ticket, false), ticketButtons(ticket).slice(1));
  }
  if (action === 'reply') {
    const ticket = await getTicket(env, id, user.id);
    if (ticket.status === 'closed') throw new UserError('Тикет закрыт. Создайте новый.');
    await setState(env, user.id, 'reply', id);
    return send(env, chat.id, `Напишите сообщение для тикета #${id}.`, cancel);
  }
  if (action === 'close') {
    await playerClose(env, user, id);
    return send(env, chat.id, `Тикет #${id} закрыт.`, menu(env, user));
  }
}

async function threadText(env, ticket, forStaff) {
  const who = (x) => {
    if (forStaff) return x.staff ? `🛠 ${x.author ?? 'Поддержка'}` : `👤 ${ticket.user_name}`;
    return x.staff ? '🛠 Поддержка' : '👤 Вы';
  };
  const history = (await getMessages(env, ticket.id)).slice(-10)
    .map((x) => `${who(x)}:\n${[x.file && '📎 Вложение (видно в приложении)', x.text].filter(Boolean).join('\n')}`).join('\n\n');
  // Длинную переписку обрезаем с начала: важнее последние сообщения
  const tail = history.length > 3600 ? `…${history.slice(-3600)}` : history;
  return `Тикет #${ticket.id} · ${STATUS[ticket.status]}\n${ticket.subject}\n\n${tail}`;
}

async function askSubject(env, chatId, userId) {
  await setState(env, userId, 'subject');
  await send(env, chatId, 'Коротко: в чём проблема? Это будет темой тикета.', cancel);
}

async function askNews(env, chatId, userId) {
  await setState(env, userId, 'news_title');
  await send(env, chatId, 'Напишите заголовок новости.', cancel);
}

const ticketRows = (tickets, action) => tickets.map((t) => [
  { text: `${STATUS[t.status].split(' ')[0]} #${t.id} ${t.subject}`.slice(0, 60), callback_data: `${action}:${t.id}` },
]);

async function showList(env, chatId, user) {
  const tickets = (await listTickets(env, user.id)).slice(0, 20);
  if (!tickets.length) return send(env, chatId, 'У вас пока нет тикетов.', menu(env, user));
  await send(env, chatId, 'Ваши тикеты:', ticketRows(tickets, 'view'));
}

async function showStaffList(env, chatId, user) {
  const tickets = (await listAllTickets(env, 20)).filter((t) => t.status !== 'closed');
  if (!tickets.length) return send(env, chatId, 'Открытых тикетов нет.', menu(env, user));
  await send(env, chatId, 'Открытые тикеты игроков:', ticketRows(tickets, 'sview'));
}
