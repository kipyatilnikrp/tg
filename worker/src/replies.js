// Ответы на сообщения и цитаты их частей.
import { safeText } from './sanitize.js';
import { tx } from './texts.js';

export async function saveCopies(env, chatId, ids, msgId) {
  if (ids.length) {
    await env.DB.batch(ids.map((id) => env.DB.prepare(
      'INSERT OR REPLACE INTO copies (chat_id, message_id, msg_id) VALUES (?, ?, ?)',
    ).bind(Number(chatId), id, msgId)));
  }
}

// Что и на что ответили в чате: { to, quote, ticketId } или null
export async function replyOf(env, m) {
  if (!m.reply_to_message) return null;
  const row = await env.DB.prepare(
    'SELECT c.msg_id, m.ticket_id FROM copies c JOIN messages m ON m.id = c.msg_id WHERE c.chat_id = ? AND c.message_id = ?',
  ).bind(m.chat.id, m.reply_to_message.message_id).first();
  return row && { to: row.msg_id, ticketId: row.ticket_id, quote: m.quote?.is_manual ? m.quote.text : null };
}

// Проверяет ответ: сообщение должно быть из этого же тикета, а цитата — из его текста
export async function resolveReply(env, ticketId, reply) {
  if (!Number.isSafeInteger(reply?.to)) return null;
  const original = await env.DB.prepare('SELECT id, text FROM messages WHERE id = ? AND ticket_id = ?').bind(reply.to, ticketId).first();
  if (!original) return null;
  const quote = typeof reply.quote === 'string' ? safeText(reply.quote) : '';
  const valid = quote.trim() && quote.length <= 1024 && original.text.includes(quote);
  return { to: original.id, quote: valid ? quote : null, text: original.text };
}

// Готовит ответ для конкретного чата: настоящий reply, если сообщение там есть, иначе строка с цитатой
export async function replyFor(env, chatId, reply) {
  if (!reply) return null;
  const copy = await env.DB.prepare('SELECT message_id FROM copies WHERE msg_id = ? AND chat_id = ? ORDER BY message_id LIMIT 1')
    .bind(reply.to, Number(chatId)).first();
  const snippet = (reply.quote ?? reply.text).trim().replace(/\s+/g, ' ') || tx('file');
  return {
    messageId: copy?.message_id ?? null,
    quote: reply.quote,
    mark: `${tx('quote', { quote: snippet.length > 200 ? `${snippet.slice(0, 199)}…` : snippet })}\n`,
  };
}
