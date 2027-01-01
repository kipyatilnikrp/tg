import { safeLine } from './sanitize.js';
import { tx } from './texts.js';

export const userName = (u) =>
  (safeLine([u.first_name, u.last_name].filter(Boolean).join(' ')) || tx('playerNoName')) + (u.username ? ` @${u.username}` : '');

// Ошибка Telegram (например, игрок заблокировал бота) не должна ронять обработку
export async function call(env, method, body) {
  try {
    const res = await fetch(`${env.TG_API}/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!data.ok) console.error(method, data.description);
    return data;
  } catch (e) {
    console.error(method, e.name);
    return { ok: false, description: e.name };
  }
}

export const tg = async (env, method, body) => {
  const data = await call(env, method, body);
  return data.ok ? data.result : null;
};

const fit = (text) => (text.length > 4096 ? `${text.slice(0, 4095)}…` : text);
// Ссылка от игрока не должна разворачиваться в картинку и заголовок чужого сайта
const NO_PREVIEW = { link_preview_options: { is_disabled: true } };
const inline = (buttons) => buttons && { reply_markup: { inline_keyboard: buttons } };

export const send = (env, chatId, text, buttons, extra) =>
  tg(env, 'sendMessage', { chat_id: chatId, text: fit(text), ...NO_PREVIEW, ...inline(buttons), ...extra });

// Меняет сообщение на месте, чтобы меню не засоряло чат
export async function edit(env, message, text, buttons) {
  const data = await call(env, 'editMessageText', {
    chat_id: message.chat.id, message_id: message.message_id, text: fit(text), ...NO_PREVIEW, ...inline(buttons ?? []),
  });
  if (!data.ok && !/not modified/i.test(data.description)) {
    await send(env, message.chat.id, text, buttons, message.is_topic_message && { message_thread_id: message.message_thread_id });
  }
}

// Текст и вложение одним сообщением, если подпись помещается.
// compose(mark) собирает текст; mark — строка с цитатой для случаев, когда настоящий reply невозможен.
export async function deliver(env, chatId, compose, attachment, buttons, extra, reply) {
  const post = async (text, options) => {
    const copy = (caption, more) => call(env, 'copyMessage', {
      chat_id: chatId, from_chat_id: attachment.source.chat.id, message_id: attachment.source.message_id, caption, ...extra, ...more,
    });
    if (attachment && attachment.file.kind !== 'video_note' && text.length <= 1024) return [await copy(text, { ...inline(buttons), ...options })];
    const first = await call(env, 'sendMessage', { chat_id: chatId, text: fit(text), ...NO_PREVIEW, ...inline(buttons), ...extra, ...options });
    return attachment && first.ok ? [first, await copy('')] : [first];
  };

  // От точного варианта к простому: Telegram отклоняет цитату, если не нашёл её в исходном сообщении
  const attempts = [];
  if (reply?.messageId) {
    const target = { message_id: reply.messageId, allow_sending_without_reply: true };
    if (reply.quote) attempts.push(['', { reply_parameters: { ...target, quote: reply.quote } }]);
    attempts.push([reply.quote ? reply.mark : '', { reply_parameters: target }]);
  }
  attempts.push([reply?.mark ?? '', {}]);

  let results;
  for (const [mark, options] of attempts) {
    results = await post(compose(mark), options);
    if (results[0].ok || !/quote|repl/i.test(results[0].description)) break;
  }
  return { ok: results[0].ok, error: results[0].description ?? '', ids: results.filter((r) => r.ok).map((r) => r.result.message_id) };
}

// Отметка «принято» без лишнего сообщения; если реакции запрещены — короткий текст
export async function ack(env, m, emoji = '👍') {
  const done = await tg(env, 'setMessageReaction', { chat_id: m.chat.id, message_id: m.message_id, reaction: [{ type: 'emoji', emoji }] });
  if (!done) await send(env, m.chat.id, tx('accepted'), null, m.is_topic_message && { message_thread_id: m.message_thread_id });
}
