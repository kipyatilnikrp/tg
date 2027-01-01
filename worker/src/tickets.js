// Общая логика тикетов: её используют и чат, и мини-апп.
import { adminChats, adminName } from './admins.js';
import { getNick, titleOf } from './players.js';
import { replyFor, resolveReply, saveCopies } from './replies.js';
import { link, setTopicOpen, toStaffChat } from './staffchat.js';
import { deliver, send, tg, userName } from './telegram.js';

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

export async function listTickets(env, userId) {
  const { results } = await env.DB.prepare(
    'SELECT id, subject, status, updated_at FROM tickets WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 50',
  ).bind(userId).all();
  return results;
}

// Для админов: сначала те, что ждут ответа
export async function listAllTickets(env, limit = 100) {
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.subject, t.status, t.updated_at, t.user_name, p.nick
     FROM tickets t LEFT JOIN players p ON p.user_id = t.user_id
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
  const ticket = await env.DB.prepare('SELECT t.*, p.nick FROM tickets t LEFT JOIN players p ON p.user_id = t.user_id WHERE t.id = ?').bind(id).first();
  if (!ticket) throw new UserError('Тикет не найден', 404);
  return ticket;
}

export async function getMessages(env, id) {
  const { results } = await env.DB.prepare(
    'SELECT id, staff, text, file, author, reply_to, quote, created_at FROM messages WHERE ticket_id = ? ORDER BY id',
  ).bind(id).all();
  return results;
}

// Возвращает id сообщения. origin — исходное сообщение Telegram, если писали в чате.
async function addMessage(env, ticketId, text, attachment, status, { author = null, reply = null, origin = null } = {}) {
  const t = now();
  const [{ results }] = await env.DB.batch([
    env.DB.prepare('INSERT INTO messages (ticket_id, staff, text, file, author, reply_to, quote, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
      .bind(ticketId, author ? 1 : 0, text, attachment ? JSON.stringify(attachment.file) : null, author, reply?.to ?? null, reply?.quote ?? null, t),
    env.DB.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?').bind(status, t, ticketId),
  ]);
  const { id } = results[0];
  if (origin) await saveCopies(env, origin.chat.id, [origin.message_id], id);
  return id;
}

// Тикет, в который попадёт следующее сообщение игрока. Начатые действия (новый тикет, новость) не сбиваем.
const setCurrent = (env, userId, id) => env.DB.prepare(
  `INSERT INTO states (user_id, step, data) VALUES (?, 'ticket', ?)
   ON CONFLICT(user_id) DO UPDATE SET data = excluded.data WHERE step = 'ticket'`,
).bind(userId, String(id)).run();

// Тема берётся из первой строки обращения
export function subjectFrom(text) {
  const line = text.trim().split('\n')[0].trim();
  if (!line) return 'Вложение без описания';
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

export const staffButtons = (ticket) => [[
  ...(ticket.status === 'closed' ? [] : [{ text: '✍️ Ответить', callback_data: `sreply:${ticket.id}`, style: 'primary' }]),
  { text: 'Переписка', callback_data: `sview:${ticket.id}` },
]];

async function notifyStaff(env, ticket, isNew, text, attachment, msgId, reply) {
  const head = `${isNew ? '🆕 Тикет' : '💬 Тикет'} #${ticket.id}\n${titleOf(ticket)}\nTelegram: ${ticket.user_name}`;
  // Короткое обращение целиком уже стоит в заголовке
  const isSubject = isNew && text === ticket.subject;
  const full = (mark) => `${head}\n\n${mark}${isSubject ? '' : text}`.trim();
  const plain = (mark) => `${full(mark)}\n\n↩️ Ответьте на это сообщение через reply`;
  const admins = await adminChats(env);
  await Promise.all([
    toStaffChat(env, ticket, {
      topicText: (mark) => `👤 ${mark}${text}`.trim(),
      plainText: plain,
      attachment,
      reply,
      msgId,
      buttons: [[{ text: 'Переписка', callback_data: `sview:${ticket.id}` }, { text: 'Закрыть', callback_data: `sclose:${ticket.id}` }]],
    }),
    ...admins.map(async (chatId) => {
      const sent = await deliver(env, chatId, full, attachment, staffButtons(ticket), null, await replyFor(env, chatId, reply));
      await saveCopies(env, chatId, sent.ids, msgId);
      await link(env, 'staff_messages', chatId, sent.ids, ticket.id);
    }),
  ]);
}

export async function createTicket(env, user, subject, text, attachment, origin) {
  subject = clean(subject, LIMITS.subject, 'Тема');
  text = clean(text, LIMITS.text, 'Сообщение', Boolean(attachment));
  const nick = await getNick(env, user.id);
  if (!nick) throw new UserError('Сначала укажите свой ник в игре.', 409);
  const t = now();
  // Лимит проверяется в самом INSERT, чтобы его нельзя было обойти параллельными запросами
  const ticket = await env.DB.prepare(
    `INSERT INTO tickets (user_id, user_name, subject, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?4
     WHERE (SELECT COUNT(*) FROM tickets WHERE user_id = ?1 AND status != 'closed') < ?5
     RETURNING *`,
  ).bind(user.id, userName(user), subject, t, LIMITS.active).first();
  if (!ticket) throw new UserError(`Можно держать открытыми не больше ${LIMITS.active} тикетов. Закройте решённые.`, 409);
  ticket.nick = nick;
  const msgId = await addMessage(env, ticket.id, text, attachment, 'open', { origin });
  await setCurrent(env, user.id, ticket.id);
  await notifyStaff(env, ticket, true, text, attachment, msgId);
  return ticket;
}

export async function playerReply(env, user, id, text, attachment, { origin, reply } = {}) {
  const ticket = await getTicket(env, id, user.id);
  if (ticket.status === 'closed') throw new UserError('Тикет закрыт. Создайте новый.', 409);
  text = clean(text, LIMITS.text, 'Сообщение', Boolean(attachment));
  const resolved = await resolveReply(env, id, reply);
  const msgId = await addMessage(env, id, text, attachment, 'open', { origin, reply: resolved });
  await setCurrent(env, user.id, id);
  await notifyStaff(env, ticket, false, text, attachment, msgId, resolved);
}

const staffNote = (env, ticket, text) => toStaffChat(env, ticket, { topicText: () => text, plainText: () => `#${ticket.id}: ${text}`, create: false });

export async function playerClose(env, user, id) {
  const ticket = await getTicket(env, id, user.id);
  if (ticket.status === 'closed') return;
  await setStatus(env, id, 'closed');
  await moveCloseButton(env, ticket);
  await staffNote(env, ticket, '⚪ Игрок закрыл тикет');
  await setTopicOpen(env, ticket, false);
}

export async function playerReopen(env, user, id) {
  const ticket = await getTicket(env, id, user.id);
  if (ticket.status !== 'closed') return;
  const active = (await listTickets(env, user.id)).filter((t) => t.status !== 'closed').length;
  if (active >= LIMITS.active) throw new UserError(`Можно держать открытыми не больше ${LIMITS.active} тикетов. Закройте решённые.`, 409);
  await setStatus(env, id, 'open');
  await setTopicOpen(env, ticket, true);
  await staffNote(env, ticket, '🟡 Игрок снова открыл тикет');
}

const setStatus = (env, id, status) =>
  env.DB.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?').bind(status, now(), id).run();

// Кнопка закрытия остаётся только под messageId, с прежнего сообщения убираем. null — убрать совсем.
export async function moveCloseButton(env, ticket, messageId = null) {
  await env.DB.prepare('UPDATE tickets SET button_id = ? WHERE id = ?').bind(messageId, ticket.id).run();
  if (ticket.button_id && ticket.button_id !== messageId) {
    await tg(env, 'editMessageReplyMarkup', { chat_id: ticket.user_id, message_id: ticket.button_id });
  }
}

// origin — сообщение сотрудника, если он писал в чате: в группу дублируем только то, чего там ещё нет.
// Возвращает, дошёл ли ответ игроку в чат.
export async function staffReply(env, user, id, text, attachment, { origin, reply } = {}) {
  const ticket = await anyTicket(env, id);
  text = clean(text, LIMITS.text, 'Ответ', Boolean(attachment));
  const author = adminName(user);
  const resolved = await resolveReply(env, id, reply);
  const msgId = await addMessage(env, id, text, attachment, 'answered', { author, origin, reply: resolved });
  await setCurrent(env, ticket.user_id, id);
  const sent = await deliver(env, ticket.user_id, (mark) => `🛠 ${author} · тикет #${id}\n\n${mark}${text}`.trim(), attachment,
    [[{ text: '✅ Вопрос решён', callback_data: `close:${id}` }]], null, await replyFor(env, ticket.user_id, resolved));
  await link(env, 'player_messages', ticket.user_id, sent.ids, id);
  if (sent.ok) await moveCloseButton(env, ticket, sent.ids[0]);
  await saveCopies(env, ticket.user_id, sent.ids, msgId);
  if (ticket.status === 'closed') await setTopicOpen(env, ticket, true);
  if (String(origin?.chat.id) !== env.STAFF_CHAT_ID) {
    const body = (mark) => `🛠 ${author}:\n${mark}${text}`.trim();
    await toStaffChat(env, ticket, { topicText: body, plainText: (mark) => `Тикет #${id}\n${body(mark)}`, attachment, reply: resolved, msgId });
  }
  return sent.ok;
}

export async function staffClose(env, user, id) {
  const ticket = await anyTicket(env, id);
  if (ticket.status === 'closed') return false;
  await setStatus(env, id, 'closed');
  await moveCloseButton(env, ticket);
  await send(env, ticket.user_id, `⚪ Поддержка закрыла тикет #${id} «${ticket.subject}».\nЕсли проблема осталась, откройте его снова.`, reopenButton(id));
  await staffNote(env, ticket, `⚪ ${adminName(user)}: тикет закрыт`);
  await setTopicOpen(env, ticket, false);
  return true;
}

// Поддержка сама открыла закрытую тему
export async function staffReopen(env, id) {
  const ticket = await anyTicket(env, id);
  if (ticket.status === 'closed') await setStatus(env, id, 'open');
}

export const reopenButton = (id) => [[{ text: '↩️ Открыть снова', callback_data: `reopen:${id}` }]];
