export const userName = (u) =>
  ([u.first_name, u.last_name].filter(Boolean).join(' ') || 'Игрок') + (u.username ? ` @${u.username}` : '');

// Ошибка Telegram (например, игрок заблокировал бота) не должна ронять обработку
export async function tg(env, method, body) {
  try {
    const res = await fetch(`${env.TG_API}/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (data.ok) return data.result;
    console.error(method, data.description);
  } catch (e) {
    console.error(method, e.name);
  }
  return null;
}

export const send = (env, chatId, text, buttons) =>
  tg(env, 'sendMessage', {
    chat_id: chatId,
    text: text.length > 4096 ? `${text.slice(0, 4095)}…` : text,
    ...(buttons && { reply_markup: { inline_keyboard: buttons } }),
  });
