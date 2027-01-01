import { UserError, clean, now } from './tickets.js';

export const NEWS_LIMITS = { title: 100, text: 3500 };

export async function listNews(env) {
  const { results } = await env.DB.prepare('SELECT * FROM news ORDER BY id DESC LIMIT 50').all();
  return results;
}

export const addNews = (env, title, text, file) =>
  env.DB.prepare('INSERT INTO news (title, text, file, created_at) VALUES (?, ?, ?, ?) RETURNING *').bind(
    clean(title, NEWS_LIMITS.title, 'Заголовок'),
    clean(text, NEWS_LIMITS.text, 'Текст', Boolean(file)),
    file ? JSON.stringify(file) : null,
    now(),
  ).first();

export async function deleteNews(env, id) {
  const { meta } = await env.DB.prepare('DELETE FROM news WHERE id = ?').bind(id).run();
  if (!meta.changes) throw new UserError('Новость уже удалена', 404);
}
