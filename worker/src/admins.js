import { safeLine } from './sanitize.js';
import { tx } from './texts.js';

// ADMINS — ID и юзернеймы через пробел, запятую или с новой строки: "123456789, @nick"
export function isAdmin(env, user) {
  const list = (env.ADMINS ?? '').toLowerCase().split(/[\s,;]+/).map((x) => x.replace(/^@/, '')).filter(Boolean);
  return list.includes(String(user.id)) || Boolean(user.username && list.includes(user.username.toLowerCase()));
}

export const rememberAdmin = (env, user) =>
  env.DB.prepare('INSERT OR REPLACE INTO admin_chats (user_id, username) VALUES (?, ?)').bind(user.id, user.username ?? null).run();

// Список сверяется с ADMINS каждый раз: убранный админ сразу перестаёт получать тикеты
export async function adminChats(env) {
  const { results } = await env.DB.prepare('SELECT user_id AS id, username FROM admin_chats').all();
  return results.filter((u) => isAdmin(env, u)).map((u) => u.id);
}

const ANONYMOUS = 1087968824; // от этого ID Telegram присылает сообщения анонимных админов группы

// Подпись, которую видит игрок: имя из профиля, без юзернейма
export function adminName(user) {
  const name = safeLine([user.first_name, user.last_name].filter(Boolean).join(' '));
  return name && user.id !== ANONYMOUS ? tx('signature', { name }) : tx('signatureNoName');
}
