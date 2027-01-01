// Группа поддержки. Если в ней включены темы, у каждого тикета своя тема; если нет — общая лента с ответами через reply.
import { titleOf } from './players.js';
import { replyFor, saveCopies } from './replies.js';
import { call, deliver, send, tg } from './telegram.js';
import { tx } from './texts.js';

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

// Имя таблицы нельзя передать параметром запроса, поэтому только из этого списка
const linkTable = (name) => {
  if (name !== 'staff_messages' && name !== 'player_messages') throw new Error('Unknown table');
  return name;
};

// Связывает сообщение бота с тикетом, чтобы на него можно было ответить через reply
export async function link(env, table, chatId, ids, ticketId) {
  if (ids.length) {
    await env.DB.batch(ids.map((id) => env.DB.prepare(
      `INSERT OR REPLACE INTO ${linkTable(table)} (chat_id, message_id, ticket_id) VALUES (?, ?, ?)`,
    ).bind(Number(chatId), id, ticketId)));
  }
}

export async function linkedTicket(env, table, chatId, messageId) {
  const row = await env.DB.prepare(`SELECT ticket_id FROM ${linkTable(table)} WHERE chat_id = ? AND message_id = ?`).bind(chatId, messageId).first();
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
    tx('topicIntro', { id: ticket.id, title: titleOf(ticket), telegram: ticket.user_name, user: ticket.user_id }),
    [[{ text: tx('btnFullHistory'), callback_data: `sview:${ticket.id}` }, { text: tx('btnCloseTicket'), callback_data: `sclose:${ticket.id}`, style: 'danger' }]],
    { message_thread_id: id },
  );
  return id;
}

// Тексты — функции от строки с цитатой, см. deliver. topicText — короткий вариант для темы (там и так ясно, чей это тикет), plainText — для общей ленты.
// Возвращает, попало ли сообщение в тему тикета
export async function toStaffChat(env, ticket, { topicText, plainText, attachment, buttons, reply, msgId, create = true }) {
  if (!env.STAFF_CHAT_ID) return false;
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
  return Boolean(thread && sent.ok);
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
  if (oldNick) await send(env, env.STAFF_CHAT_ID, tx('noteNickChanged', { old: oldNick, nick: ticket.nick }), null, { message_thread_id: thread });
}

// Ответ на /id в группе: сразу говорит, чего не хватает для тем
export async function describeStaffChat(env, chatId) {
  const chat = await tg(env, 'getChat', { chat_id: chatId });
  const me = await call(env, 'getChatMember', { chat_id: chatId, user_id: Number(env.BOT_TOKEN.split(':')[0]) });
  if (chat?.is_forum && me.result?.can_manage_topics) return tx('topicsReady');
  return tx('topicsHelp', { step1: chat?.is_forum ? '✅' : '1.', step2: me.result?.can_manage_topics ? '✅' : '2.' });
}
