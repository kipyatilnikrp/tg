import { renameTopic } from './staffchat.js';
import { UserError } from './tickets.js';

// «Ник | Тема»
export const titleOf = (ticket) => (ticket.nick ? `${ticket.nick} | ${ticket.subject}` : ticket.subject);

export async function getNick(env, userId) {
  const row = await env.DB.prepare('SELECT nick FROM players WHERE user_id = ?').bind(userId).first();
  return row?.nick ?? null;
}

export async function setNick(env, userId, value) {
  const nick = typeof value === 'string' ? value.trim().replace(/ +/g, ' ') : '';
  if (!/^[\p{L}\p{N}_\-.[\] ]{2,32}$/u.test(nick) || !/[\p{L}\p{N}]/u.test(nick)) {
    throw new UserError('Ник — от 2 до 32 символов: буквы, цифры, пробел и знаки _ - . [ ]\nНапример: Ivan_Petrov');
  }
  const old = await getNick(env, userId);
  if (nick === old) return nick;
  await env.DB.prepare('INSERT OR REPLACE INTO players (user_id, nick) VALUES (?, ?)').bind(userId, nick).run();
  const { results } = await env.DB.prepare("SELECT * FROM tickets WHERE user_id = ? AND status != 'closed'").bind(userId).all();
  await Promise.all(results.map((ticket) => renameTopic(env, { ...ticket, nick }, old)));
  return nick;
}
