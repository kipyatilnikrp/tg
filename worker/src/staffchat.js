// Группа поддержки. Если в ней включены темы, у каждого тикета своя тема; если нет — общая лента с ответами через reply.
import { titleOf } from './players.js';
import { replyFor, saveCopies } from './replies.js';
import { call, deliver, send, tg } from './telegram.js';

const migratedKey = (chatId) => `staff_chat:${chatId}`;

// При включении тем Telegram превращает группу в супергруппу и меняет её ID. Новый ID запоминаем сами.
export async function withStaffChat(env) {
  if (!env.STAFF_CHAT_ID) return env;
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(migratedKey(env.STAFF_CHAT_ID)).first();
  return row ? { ...env, STAFF_CHAT_ID: row.value, STAFF_CHAT_VAR: env.STAFF_CHAT_ID } : env;
}

export const saveMigration = (env, newId) =>
  env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
    .bind(migratedKey(env.STAFF_CHAT_VAR ?? env.STAFF_CHAT_ID), String(newId)).run();

export const isStaffChat = (env, chat) => Boolean(env.STAFF_CHAT_ID) && String(chat.id) === env.STAFF_CHAT_ID;

// Связывает сообщение бота с тикетом, чтобы на него можно было ответить через reply
export async function link(env, table, chatId, ids, ticketId) {
  if (ids.length) {
    await env.DB.batch(ids.map((id) => env.DB.prepare(
      `INSERT OR REPLACE INTO ${table} (chat_id, message_id, ticket_id) VALUES (?, ?, ?)`,
    ).bind(Number(chatId), id, ticketId)));
  }
}

export async function linkedTicket(env, table, chatId, messageId) {
  const row = await env.DB.prepare(`SELECT ticket_id FROM ${table} WHERE chat_id = ? AND message_id = ?`).bind(chatId, messageId).first();
  return row?.ticket_id ?? null;
}

export async function ticketByTopic(env, m) {
  if (!m.message_thread_id) return null;
  const row = await env.DB.prepare('SELECT id FROM tickets WHERE topic_chat = ? AND topic_id = ?')
    .bind(env.STAFF_CHAT_ID, m.message_thread_id).first();
  return row?.id ?? null;
}

const topicOf = (env, ticket) => (ticket.topic_chat === env.STAFF_CHAT_ID ? ticket.topic_id : null);

const topicName = (ticket) => `${titleOf(ticket).slice(0, 115)} #${ticket.id}`;

// null — в группе нет тем или у бота нет права ими управлять
async function openTopic(env, ticket) {
  const topic = await tg(env, 'createForumTopic', { chat_id: env.STAFF_CHAT_ID, name: topicName(ticket) });
  if (!topic) return null;
  const id = topic.message_thread_id;
  await env.DB.prepare('UPDATE tickets SET topic_id = ?, topic_chat = ? WHERE id = ?').bind(id, env.STAFF_CHAT_ID, ticket.id).run();
  Object.assign(ticket, { topic_id: id, topic_chat: env.STAFF_CHAT_ID });
  await send(
    env,
    env.STAFF_CHAT_ID,
    `🎫 Тикет #${ticket.id}\n${titleOf(ticket)}\n\nTelegram: ${ticket.user_name}\nID: ${ticket.user_id}\n\nПишите прямо сюда — игрок получит всё, что вы отправите.\nЗаметка для своих: начните сообщение с //`,
    [[{ text: 'Вся переписка', callback_data: `sview:${ticket.id}` }, { text: 'Закрыть тикет', callback_data: `sclose:${ticket.id}`, style: 'danger' }]],
    { message_thread_id: id },
  );
  return id;
}

// Тексты — функции от строки с цитатой, см. deliver. topicText — короткий вариант для темы (там и так ясно, чей это тикет), plainText — для общей ленты
export async function toStaffChat(env, ticket, { topicText, plainText, attachment, buttons, reply, msgId, create = true }) {
  if (!env.STAFF_CHAT_ID) return;
  const target = await replyFor(env, env.STAFF_CHAT_ID, reply);
  const post = (thread) => deliver(env, env.STAFF_CHAT_ID, thread ? topicText : plainText, attachment, thread ? null : buttons, thread && { message_thread_id: thread }, target);
  let thread = topicOf(env, ticket) ?? (create ? await openTopic(env, ticket) : null);
  let sent = await post(thread);
  // Тему удалили вручную: заводим новую
  if (!sent.ok && thread && /thread not found|topic_?(deleted|id_invalid| not found)/i.test(sent.error)) {
    thread = create ? await openTopic(env, ticket) : null;
    sent = await post(thread);
  }
  await link(env, 'staff_messages', env.STAFF_CHAT_ID, sent.ids, ticket.id);
  if (msgId) await saveCopies(env, env.STAFF_CHAT_ID, sent.ids, msgId);
}

export async function setTopicOpen(env, ticket, open) {
  const thread = topicOf(env, ticket);
  if (thread) await tg(env, open ? 'reopenForumTopic' : 'closeForumTopic', { chat_id: env.STAFF_CHAT_ID, message_thread_id: thread });
}

// Игрок сменил ник
export async function renameTopic(env, ticket, oldNick) {
  const thread = topicOf(env, ticket);
  if (!thread) return;
  await tg(env, 'editForumTopic', { chat_id: env.STAFF_CHAT_ID, message_thread_id: thread, name: topicName(ticket) });
  if (oldNick) await send(env, env.STAFF_CHAT_ID, `👤 Игрок сменил ник: ${oldNick} → ${ticket.nick}`, null, { message_thread_id: thread });
}

// Ответ на /id в группе: сразу говорит, чего не хватает для тем
export async function describeStaffChat(env, chatId) {
  const chat = await tg(env, 'getChat', { chat_id: chatId });
  const me = await call(env, 'getChatMember', { chat_id: chatId, user_id: Number(env.BOT_TOKEN.split(':')[0]) });
  if (chat?.is_forum && me.result?.can_manage_topics) return '✅ Темы включены: у каждого тикета будет своя тема.';
  return [
    'Сейчас тикеты приходят общей лентой, отвечать нужно через reply. Чтобы у каждого тикета была своя тема:',
    `${chat?.is_forum ? '✅' : '1.'} включите «Темы» в настройках группы`,
    `${me.result?.can_manage_topics ? '✅' : '2.'} сделайте бота администратором с правом «Управление темами»`,
    'Потом отправьте /id ещё раз для проверки.',
  ].join('\n');
}
