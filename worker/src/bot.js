import { send, tg } from './telegram.js';
import {
  STATUS, UserError, createTicket, getMessages, getTicket, listTickets,
  playerClose, playerReply, staffClose, staffReply, ticketButtons,
} from './tickets.js';

const menu = (env) => [
  [{ text: '📱 Открыть приложение', web_app: { url: env.WEBAPP_URL } }],
  [{ text: '➕ Новый тикет', callback_data: 'new' }, { text: '🎫 Мои тикеты', callback_data: 'list' }],
];
const cancel = [[{ text: 'Отмена', callback_data: 'cancel' }]];

const setState = (env, userId, step, data = '') =>
  env.DB.prepare('INSERT OR REPLACE INTO states (user_id, step, data) VALUES (?, ?, ?)').bind(userId, step, String(data)).run();
const clearState = (env, userId) => env.DB.prepare('DELETE FROM states WHERE user_id = ?').bind(userId).run();

const hasFile = (m) => Boolean(m.photo || m.video || m.document || m.voice || m.audio || m.video_note || m.animation);
const textOf = (m) => m.text ?? (hasFile(m) ? `📎 Вложение${m.caption ? `\n${m.caption}` : ''}` : '');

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

async function onMessage(env, m) {
  const command = m.text?.match(/^\/(\w+)/)?.[1];
  if (command === 'id') return send(env, m.chat.id, `ID этого чата: ${m.chat.id}`);

  if (env.STAFF_CHAT_ID && String(m.chat.id) === env.STAFF_CHAT_ID) {
    if (!m.reply_to_message || command) return;
    const result = await staffReply(env, m.chat.id, m.reply_to_message.message_id, textOf(m), hasFile(m) ? m : null);
    if (result) {
      await send(env, m.chat.id, result.delivered
        ? `✅ Ответ в тикет #${result.id} отправлен`
        : `⚠️ Ответ сохранён в тикете #${result.id}, но в чат не доставлен: игрок не запускал бота или заблокировал его. Ответ виден в приложении.`);
    }
    return;
  }
  if (m.chat.type !== 'private') return;

  if (command) {
    await clearState(env, m.from.id);
    if (command === 'new') return askSubject(env, m.chat.id, m.from.id);
    if (command === 'tickets') return showList(env, m.chat.id, m.from.id);
    return send(env, m.chat.id, 'Привет! Здесь можно написать в поддержку и следить за ответами — прямо в чате или в приложении.', menu(env));
  }

  const state = await env.DB.prepare('SELECT step, data FROM states WHERE user_id = ?').bind(m.from.id).first();
  const text = textOf(m);
  const source = hasFile(m) ? m : null;

  if (state?.step === 'subject') {
    if (!m.text?.trim() || m.text.trim().length > 100) return send(env, m.chat.id, 'Тема — это текст до 100 символов. Попробуйте ещё раз.', cancel);
    await setState(env, m.from.id, 'text', m.text.trim());
    return send(env, m.chat.id, 'Теперь опишите проблему одним сообщением. Можно приложить скриншот.', cancel);
  }
  if (state?.step === 'text') {
    const ticket = await createTicket(env, m.from, state.data, text, source);
    await clearState(env, m.from.id);
    return send(env, m.chat.id, `Тикет #${ticket.id} создан. Ответ придёт сюда и в приложение.`, ticketButtons(ticket));
  }
  if (state?.step === 'reply') {
    await playerReply(env, m.from, Number(state.data), text, source);
    await clearState(env, m.from.id);
    return send(env, m.chat.id, `Сообщение добавлено в тикет #${state.data}.`);
  }
  return send(env, m.chat.id, 'Чтобы написать в поддержку, создайте тикет или откройте существующий.', menu(env));
}

async function onCallback(env, q) {
  const answer = (text) => tg(env, 'answerCallbackQuery', { callback_query_id: q.id, ...(text && { text }) });
  const chat = q.message?.chat;
  if (!chat) return answer();
  const [action, rawId] = q.data.split(':');
  const id = Number(rawId);

  if (action === 'sclose') {
    if (String(chat.id) !== env.STAFF_CHAT_ID) return answer();
    const closed = await staffClose(env, id);
    await answer(closed ? 'Тикет закрыт' : 'Тикет уже закрыт');
    if (closed) await send(env, chat.id, `⚪ Тикет #${id} закрыт`);
    return;
  }
  await answer();
  if (chat.type !== 'private') return;

  if (action === 'new') return askSubject(env, chat.id, q.from.id);
  if (action === 'list') return showList(env, chat.id, q.from.id);
  if (action === 'cancel') {
    await clearState(env, q.from.id);
    return send(env, chat.id, 'Отменено.', menu(env));
  }
  if (action === 'view') {
    const ticket = await getTicket(env, id, q.from.id);
    const history = (await getMessages(env, id)).slice(-10)
      .map((x) => `${x.staff ? '🛠 Поддержка' : '👤 Вы'}:\n${x.text}`).join('\n\n');
    // Длинную переписку обрезаем с начала: важнее последние сообщения
    const tail = history.length > 3600 ? `…${history.slice(-3600)}` : history;
    return send(env, chat.id, `Тикет #${id} · ${STATUS[ticket.status]}\n${ticket.subject}\n\n${tail}`, ticketButtons(ticket).slice(1));
  }
  if (action === 'reply') {
    const ticket = await getTicket(env, id, q.from.id);
    if (ticket.status === 'closed') throw new UserError('Тикет закрыт. Создайте новый.');
    await setState(env, q.from.id, 'reply', id);
    return send(env, chat.id, `Напишите сообщение для тикета #${id}.`, cancel);
  }
  if (action === 'close') {
    await playerClose(env, q.from, id);
    return send(env, chat.id, `Тикет #${id} закрыт.`, menu(env));
  }
}

async function askSubject(env, chatId, userId) {
  await setState(env, userId, 'subject');
  await send(env, chatId, 'Коротко: в чём проблема? Это будет темой тикета.', cancel);
}

async function showList(env, chatId, userId) {
  const tickets = (await listTickets(env, userId)).slice(0, 20);
  if (!tickets.length) return send(env, chatId, 'У вас пока нет тикетов.', menu(env));
  await send(env, chatId, 'Ваши тикеты:', tickets.map((t) => [
    { text: `${STATUS[t.status].split(' ')[0]} #${t.id} ${t.subject}`.slice(0, 60), callback_data: `view:${t.id}` },
  ]));
}
