// Общая логика тикетов: её используют и чат, и мини-апп.
import { adminChats } from './admins.js';
import { send, tg, userName } from './telegram.js';

export const LIMITS = { subject: 100, text: 2000, active: 5 };
export const STATUS = { open: '🟡 Ждёт ответа', answered: '🟢 Есть ответ', closed: '⚪ Закрыт' };

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const now = () => Math.floor(Date.now() / 1000);

export function clean(value, max, label, allowEmpty = false) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text && !allowEmpty) throw new UserError(`${label}: нужен текст`);
  if (text.length > max) throw new UserError(`${label}: не больше ${max} символов`);
  return text;
}

// Вложение: { file, source }, где source — исходное сообщение Telegram для пересылки
const withMark = (text, attachment) => [attachment && '📎 Вложение', text].filter(Boolean).join('\n');

export async function listTickets(env, userId) {
  const { results } = await env.DB.prepare(
    'SELECT id, subject, status, updated_at FROM tickets WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 50',
  ).bind(userId).all();
  return results;
}

// Для админов: сначала те, что ждут ответа
export async function listAllTickets(env, limit = 100) {
  const { results } = await env.DB.prepare(
    `SELECT id, subject, status, updated_at, user_name FROM tickets
     ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, updated_at DESC, id DESC LIMIT ?`,
  ).bind(limit).all();
  return results;
}

export async function getTicket(env, id, userId) {
  const ticket = await anyTicket(env, id);
  if (ticket.user_id !== userId) throw new UserError('Тикет не найден', 404);
  return ticket;
}

// Без проверки владельца: вызывать только для поддержки
export async function anyTicket(env, id) {
  const ticket = await env.DB.prepare('SELECT * FROM tickets WHERE id = ?').bind(id).first();
  if (!ticket) throw new UserError('Тикет не найден', 404);
  return ticket;
}

export async function getMessages(env, id) {
  const { results } = await env.DB.prepare(
    'SELECT id, staff, text, file, author, created_at FROM messages WHERE ticket_id = ? ORDER BY id',
  ).bind(id).all();
  return results;
}

function addMessage(env, ticketId, text, attachment, status, author = null) {
  const t = now();
  return env.DB.batch([
    env.DB.prepare('INSERT INTO messages (ticket_id, staff, text, file, author, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(ticketId, author ? 1 : 0, text, attachment ? JSON.stringify(attachment.file) : null, author, t),
    env.DB.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?').bind(status, t, ticketId),
  ]);
}

// Связывает сообщение в чате поддержки с тикетом, чтобы на него можно было ответить
export const linkStaffMessage = (env, chatId, sent, ticketId) => sent && env.DB.prepare(
  'INSERT OR REPLACE INTO staff_messages (chat_id, message_id, ticket_id) VALUES (?, ?, ?)',
).bind(Number(chatId), sent.message_id, ticketId).run();

export async function ticketByStaffMessage(env, chatId, messageId) {
  const row = await env.DB.prepare('SELECT ticket_id FROM staff_messages WHERE chat_id = ? AND message_id = ?')
    .bind(chatId, messageId).first();
  return row?.ticket_id ?? null;
}

export const staffButtons = (ticket, isPrivate) => {
  const row = [{ text: 'Переписка', callback_data: `sview:${ticket.id}` }];
  if (ticket.status !== 'closed') {
    if (isPrivate) row.unshift({ text: '✍️ Ответить', callback_data: `sreply:${ticket.id}` });
    row.push({ text: 'Закрыть', callback_data: `sclose:${ticket.id}` });
  }
  return [row];
};

async function copyTo(env, chatId, attachment) {
  return attachment && tg(env, 'copyMessage', {
    chat_id: chatId, from_chat_id: attachment.source.chat.id, message_id: attachment.source.message_id,
  });
}

async function notifyStaff(env, ticket, title, text, attachment) {
  const body = `${title}\nОт: ${ticket.user_name} (id ${ticket.user_id})\nТема: ${ticket.subject}\n\n${withMark(text, attachment)}\n\n↩️ Чтобы ответить игроку, ответьте на это сообщение.`;
  const admins = await adminChats(env);
  const chats = [...admins.map((id) => [id, true]), ...(env.STAFF_CHAT_ID ? [[env.STAFF_CHAT_ID, false]] : [])];
  await Promise.all(chats.map(async ([chatId, isPrivate]) => {
    await linkStaffMessage(env, chatId, await send(env, chatId, body, staffButtons(ticket, isPrivate)), ticket.id);
    await linkStaffMessage(env, chatId, await copyTo(env, chatId, attachment), ticket.id);
  }));
}

export async function createTicket(env, user, subject, text, attachment) {
  subject = clean(subject, LIMITS.subject, 'Тема');
  text = clean(text, LIMITS.text, 'Сообщение', Boolean(attachment));
  const t = now();
  // Лимит проверяется в самом INSERT, чтобы его нельзя было обойти параллельными запросами
  const ticket = await env.DB.prepare(
    `INSERT INTO tickets (user_id, user_name, subject, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?4
     WHERE (SELECT COUNT(*) FROM tickets WHERE user_id = ?1 AND status != 'closed') < ?5
     RETURNING *`,
  ).bind(user.id, userName(user), subject, t, LIMITS.active).first();
  if (!ticket) throw new UserError(`Можно держать открытыми не больше ${LIMITS.active} тикетов. Закройте решённые.`, 409);
  await addMessage(env, ticket.id, text, attachment, 'open');
  await notifyStaff(env, ticket, `🆕 Тикет #${ticket.id}`, text, attachment);
  return ticket;
}

export async function playerReply(env, user, id, text, attachment) {
  const ticket = await getTicket(env, id, user.id);
  if (ticket.status === 'closed') throw new UserError('Тикет закрыт. Создайте новый.', 409);
  text = clean(text, LIMITS.text, 'Сообщение', Boolean(attachment));
  await addMessage(env, id, text, attachment, 'open');
  await notifyStaff(env, ticket, `💬 Сообщение в тикете #${id}`, text, attachment);
}

export async function playerClose(env, user, id) {
  const ticket = await getTicket(env, id, user.id);
  if (ticket.status === 'closed') return;
  await setClosed(env, id);
  if (env.STAFF_CHAT_ID) await send(env, env.STAFF_CHAT_ID, `⚪ Игрок закрыл тикет #${id}`);
}

const setClosed = (env, id) =>
  env.DB.prepare("UPDATE tickets SET status = 'closed', updated_at = ? WHERE id = ?").bind(now(), id).run();

// fromChat — чат, где написан ответ: в группу дублируем только то, чего там ещё нет.
// Возвращает, дошёл ли ответ игроку в чат.
export async function staffReply(env, user, id, text, attachment, fromChat) {
  const ticket = await anyTicket(env, id);
  text = clean(text, LIMITS.text, 'Ответ', Boolean(attachment));
  await addMessage(env, id, text, attachment, 'answered', userName(user));
  const body = withMark(text, attachment);
  const delivered = await send(env, ticket.user_id, `🛠 Ответ поддержки, тикет #${id}\n\n${body}`, ticketButtons({ id, status: 'answered' }));
  await copyTo(env, ticket.user_id, attachment);
  if (env.STAFF_CHAT_ID && String(fromChat) !== env.STAFF_CHAT_ID) {
    await linkStaffMessage(env, env.STAFF_CHAT_ID, await send(env, env.STAFF_CHAT_ID, `🛠 ${userName(user)} ответил(а) в тикете #${id}\n\n${body}`), id);
    await linkStaffMessage(env, env.STAFF_CHAT_ID, await copyTo(env, env.STAFF_CHAT_ID, attachment), id);
  }
  return Boolean(delivered);
}

export async function staffClose(env, user, id) {
  const ticket = await anyTicket(env, id);
  if (ticket.status === 'closed') return false;
  await setClosed(env, id);
  await send(env, ticket.user_id, `⚪ Поддержка закрыла тикет #${id} «${ticket.subject}». Если проблема осталась, создайте новый.`);
  if (env.STAFF_CHAT_ID) await send(env, env.STAFF_CHAT_ID, `⚪ ${userName(user)}: тикет #${id} закрыт`);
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
