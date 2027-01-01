import { renameTopic } from './staffchat.js';
import { UserError } from './tickets.js';
import { tx } from './texts.js';

export const titleOf = (ticket) => (ticket.nick ? tx('title', { nick: ticket.nick, subject: ticket.subject }) : ticket.subject);

export async function getNick(env, userId) {
  const row = await env.DB.prepare('SELECT nick FROM players WHERE user_id = ?').bind(userId).first();
  return row?.nick ?? null;
}

export const saveUsername = (env, user) =>
  env.DB.prepare('UPDATE players SET username = ?1 WHERE user_id = ?2 AND username IS NOT ?1').bind(user.username ?? null, user.id).run();

export async function setNick(env, user, value) {
  const userId = user.id;
  const nick = typeof value === 'string' ? value.trim().replace(/ +/g, ' ') : '';
  if (!/^[\p{L}\p{N}_\-.[\] ]{2,32}$/u.test(nick) || !/[\p{L}\p{N}]/u.test(nick) || /[\u115F\u1160\u3164\uFFA0]/.test(nick)) {
    throw new UserError(tx('nickInvalid'));
  }
  const old = await getNick(env, userId);
  if (nick === old) return nick;
  await env.DB.prepare('INSERT OR REPLACE INTO players (user_id, nick, username) VALUES (?, ?, ?)').bind(userId, nick, user.username ?? null).run();
  const { results } = await env.DB.prepare("SELECT * FROM tickets WHERE user_id = ? AND status != 'closed'").bind(userId).all();
  await Promise.all(results.map((ticket) => renameTopic(env, { ...ticket, nick }, old)));
  return nick;
}
