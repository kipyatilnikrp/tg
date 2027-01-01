// Общая логика тикетов: её используют и чат, и мини-апп.
import { send, tg, userName } from './telegram.js';

export const LIMITS = { subject: 100, text: 2000, active: 5 };
export const STATUS = { open: '🟡 Ждёт ответа', answered: '🟢 Есть ответ', closed: '⚪ Закрыт' };

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const now = () => Math.floor(Date.now() / 1000);

function clean(value, max, label) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new UserError(`${label}: нужен текст`);
  if (text.length > max) throw new UserError(`${label}: не больше ${max} символов`);
  return text;
}

export async function listTickets(env, userId) {
  const { results } = await env.DB.prepare(
    'SELECT id, subject, status, updated_at FROM tickets WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 50',
  ).bind(userId).all();
  return results;
}

export async function getTicket(env, id, userId) {
  const ticket = await env.DB.prepare('SELECT * FROM tickets WHERE id = ? AND user_id = ?').bind(id, userId).first();
  if (!ticket) throw new UserError('Тикет не найден', 404);
  return ticket;
}

export async function getMessages(env, id) {
  const { results } = await env.DB.prepare(
    'SELECT id, staff, text, created_at FROM messages WHERE ticket_id = ? ORDER BY id',
  ).bind(id).all();
  return results;
}

function addMessage(env, ticketId, staff, text, status) {
  const t = now();
  return env.DB.batch([
    env.DB.prepare('INSERT INTO messages (ticket_id, staff, text, created_at) VALUES (?, ?, ?, ?)').bind(ticketId, staff, text, t),
    env.DB.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?').bind(status, t, ticketId),
  ]);
}

// source — исходное сообщение Telegram, если в нём было вложение
async function notifyStaff(env, ticket, title, text, source) {
  if (!env.STAFF_CHAT_ID) return;
  const remember = (sent) => sent && env.DB.prepare(
    'INSERT OR REPLACE INTO staff_messages (chat_id, message_id, ticket_id) VALUES (?, ?, ?)',
  ).bind(Number(env.STAFF_CHAT_ID), sent.message_id, ticket.id).run();

  await remember(await send(
    env,
    env.STAFF_CHAT_ID,
    `${title}\nОт: ${ticket.user_name} (id ${ticket.user_id})\nТема: ${ticket.subject}\n\n${text}\n\n↩️ Чтобы ответить игроку, ответьте на это сообщение.`,
    [[{ text: 'Закрыть тикет', callback_data: `sclose:${ticket.id}` }]],
  ));
  if (source) {
    await remember(await tg(env, 'copyMessage', {
      chat_id: env.STAFF_CHAT_ID, from_chat_id: source.chat.id, message_id: source.message_id,
    }));
  }
}

export async function createTicket(env, user, subject, text, source) {
  subject = clean(subject, LIMITS.subject, 'Тема');
  text = clean(text, LIMITS.text, 'Сообщение');
  const t = now();
  // Лимит проверяется в самом INSERT, чтобы его нельзя было обойти параллельными запросами
  const ticket = await env.DB.prepare(
    `INSERT INTO tickets (user_id, user_name, subject, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?4
     WHERE (SELECT COUNT(*) FROM tickets WHERE user_id = ?1 AND status != 'closed') < ?5
     RETURNING *`,
  ).bind(user.id, userName(user), subject, t, LIMITS.active).first();
  if (!ticket) throw new UserError(`Можно держать открытыми не больше ${LIMITS.active} тикетов. Закройте решённые.`, 409);
  await addMessage(env, ticket.id, 0, text, 'open');
  await notifyStaff(env, ticket, `🆕 Тикет #${ticket.id}`, text, source);
  return ticket;
}

export async function playerReply(env, user, id, text, source) {
  const ticket = await getTicket(env, id, user.id);
  if (ticket.status === 'closed') throw new UserError('Тикет закрыт. Создайте новый.', 409);
  text = clean(text, LIMITS.text, 'Сообщение');
  await addMessage(env, id, 0, text, 'open');
  await notifyStaff(env, ticket, `💬 Сообщение в тикете #${id}`, text, source);
}

export async function playerClose(env, user, id) {
  const ticket = await getTicket(env, id, user.id);
  if (ticket.status === 'closed') return;
  await setClosed(env, id);
  if (env.STAFF_CHAT_ID) await send(env, env.STAFF_CHAT_ID, `⚪ Игрок закрыл тикет #${id}`);
}

const setClosed = (env, id) =>
  env.DB.prepare("UPDATE tickets SET status = 'closed', updated_at = ? WHERE id = ?").bind(now(), id).run();

const anyTicket = (env, id) => env.DB.prepare('SELECT * FROM tickets WHERE id = ?').bind(id).first();

export async function staffReply(env, chatId, repliedMessageId, text, source) {
  const link = await env.DB.prepare('SELECT ticket_id FROM staff_messages WHERE chat_id = ? AND message_id = ?')
    .bind(chatId, repliedMessageId).first();
  if (!link) return null;
  const ticket = await anyTicket(env, link.ticket_id);
  text = clean(text, LIMITS.text, 'Ответ');
  await addMessage(env, ticket.id, 1, text, 'answered');
  const delivered = await send(env, ticket.user_id, `🛠 Ответ поддержки, тикет #${ticket.id}\n\n${text}`, ticketButtons({ ...ticket, status: 'answered' }));
  if (source) await tg(env, 'copyMessage', { chat_id: ticket.user_id, from_chat_id: chatId, message_id: source.message_id });
  return { id: ticket.id, delivered: Boolean(delivered) };
}

export async function staffClose(env, id) {
  const ticket = await anyTicket(env, id);
  if (!ticket || ticket.status === 'closed') return false;
  await setClosed(env, id);
  await send(env, ticket.user_id, `⚪ Поддержка закрыла тикет #${id} «${ticket.subject}». Если проблема осталась, создайте новый.`);
  return true;
}

export function ticketButtons(ticket) {
  const rows = [[{ text: 'Переписка', callback_data: `view:${ticket.id}` }]];
  if (ticket.status !== 'closed') {
    rows.push([
      { text: '✍️ Ответить', callback_data: `reply:${ticket.id}` },
      { text: 'Закрыть', callback_data: `close:${ticket.id}` },
    ]);
  }
  return rows;
}
