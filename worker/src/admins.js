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

// Номер выдаётся при первом действии и больше не меняется
export async function adminName(env, user) {
  await env.DB.prepare(
    `INSERT INTO admin_numbers (number, user_id)
     SELECT COALESCE((SELECT MAX(number) FROM admin_numbers), 0) + 1, ?1
     WHERE NOT EXISTS (SELECT 1 FROM admin_numbers WHERE user_id = ?1)`,
  ).bind(user.id).run();
  const row = await env.DB.prepare('SELECT number FROM admin_numbers WHERE user_id = ?').bind(user.id).first();
  return `Админ ${row.number}`;
}
