import { adminName, isAdmin, rememberAdmin } from './admins.js';
import { extractFile } from './files.js';
import { NEWS_LIMITS, addNews, deleteNews } from './news.js';
import { getNick, setNick, titleOf } from './players.js';
import { replyOf } from './replies.js';
import { describeStaffChat, isStaffChat, link, linkedTicket, saveMigration, ticketByTopic } from './staffchat.js';
import { ack, edit, send, tg } from './telegram.js';
import {
  STATUS, UserError, anyTicket, createTicket, getMessages, getTicket, listAllTickets, listTickets, moveCloseButton, playerClose,
  playerReopen, playerReply, reopenButton, staffClose, staffReopen, staffReply, subjectFrom,
} from './tickets.js';

// Постоянные кнопки под полем ввода
const KEY = { new: '➕ Новый тикет', list: '🎫 Мои тикеты', nick: '👤 Мой ник', staff: '🛠 Тикеты игроков', news: '📰 Добавить новость' };
const COMMANDS = { new: 'new', tickets: 'list', nick: 'nick', admin: 'staff', news: 'news' };
const keyboard = (env, user) => ({
  reply_markup: {
    keyboard: [[{ text: KEY.new }, { text: KEY.list }], [{ text: KEY.nick }], ...(isAdmin(env, user) ? [[{ text: KEY.staff }, { text: KEY.news }]] : [])],
    resize_keyboard: true,
    is_persistent: true,
    input_field_placeholder: 'Опишите проблему…',
  },
});
const cancel = [[{ text: 'Отмена', callback_data: 'cancel' }]];

const setState = (env, userId, step, data = '') =>
  env.DB.prepare('INSERT OR REPLACE INTO states (user_id, step, data) VALUES (?, ?, ?)').bind(userId, step, String(data)).run();
const clearState = (env, userId) => env.DB.prepare('DELETE FROM states WHERE user_id = ?').bind(userId).run();

const textOf = (m) => m.text ?? m.caption ?? '';
const attachmentOf = (m) => {
  const file = extractFile(m);
  return file && { file, source: m };
};
const isOpen = (t) => t.status !== 'closed';

export async function handleUpdate(env, update) {
  const m = update.message ?? update.callback_query?.message;
  try {
    if (update.message) await onMessage(env, update.message);
    else if (update.callback_query) await onCallback(env, update.callback_query);
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e.stack);
    if (m) {
      await send(env, m.chat.id, e instanceof UserError ? e.message : 'Что-то сломалось. Попробуйте ещё раз чуть позже.', null,
        m.is_topic_message && { message_thread_id: m.message_thread_id });
    }
  }
}

const getState = (env, userId) => env.DB.prepare('SELECT step, data FROM states WHERE user_id = ?').bind(userId).first();

// Спрашивает ник. pending — сообщения, которые игрок успел написать до знакомства: отправим их после.
// back — чем игрок был занят, чтобы вернуться к этому.
const askNick = async (env, m, text, { pending = [], back = null, extra, buttons } = {}) => {
  await setState(env, m.from.id, 'nick', JSON.stringify({ pending, back }));
  return send(env, m.chat.id, text, buttons, extra);
};

async function onNickStep(env, m, state) {
  const user = m.from;
  const { pending, back } = JSON.parse(state.data);
  // Остальные фото альбома, с которого игрок начал
  if (m.media_group_id && m.media_group_id === pending.at(-1)?.media_group_id) {
    return setState(env, user.id, 'nick', JSON.stringify({ pending: [...pending, m], back }));
  }
  const nick = await setNick(env, user.id, m.text);
  if (back) await setState(env, user.id, back.step, back.data);
  else await clearState(env, user.id);
  await send(env, m.chat.id, pending.length || back
    ? `👤 Ваш ник: ${nick}`
    : `👤 Ваш ник: ${nick}\n\nТеперь просто напишите, что случилось, — можно со скриншотом. Ответ придёт сюда же.`, null, keyboard(env, user));
  for (const message of pending) await onPrivateMessage(env, message);
}

async function onMessage(env, m) {
  const command = m.text?.match(/^\/(\w+)/)?.[1];
  const thread = m.is_topic_message && { message_thread_id: m.message_thread_id };
  if (command === 'id') {
    const hint = isStaffChat(env, m.chat) ? `\n\n${await describeStaffChat(env, m.chat.id)}` : '';
    return send(env, m.chat.id, `ID этого чата: ${m.chat.id}${hint}`, null, thread);
  }
  if (isStaffChat(env, m.chat)) return onStaffMessage(env, m, command);
  if (m.chat.type === 'private') return onPrivateMessage(env, m, command);
}

async function onStaffMessage(env, m, command) {
  if (m.migrate_to_chat_id) return saveMigration(env, m.migrate_to_chat_id);
  // Анонимный админ пишет от имени самой группы, остальных ботов не слушаем
  if (m.from?.is_bot && m.sender_chat?.id !== m.chat.id) return;
  const topicTicket = await ticketByTopic(env, m);
  if (topicTicket && m.forum_topic_closed) return staffClose(env, m.from, topicTicket);
  if (topicTicket && m.forum_topic_reopened) return staffReopen(env, topicTicket);

  const id = topicTicket ?? (m.reply_to_message && await linkedTicket(env, 'staff_messages', m.chat.id, m.reply_to_message.message_id));
  if (!id || command || (!textOf(m) && !extractFile(m))) return;
  if (textOf(m).startsWith('//')) return ack(env, m, '✍'); // заметка для своих
  return replyAsStaff(env, m, id);
}

async function replyAsStaff(env, m, id) {
  const delivered = await staffReply(env, m.from, id, textOf(m), attachmentOf(m), { origin: m, reply: await replyOf(env, m) });
  if (delivered) return ack(env, m);
  return send(env, m.chat.id, `⚠️ Ответ сохранён в тикете #${id}, но в чат не доставлен: игрок не запускал бота или заблокировал его. Ответ виден в приложении.`, null,
    m.is_topic_message && { message_thread_id: m.message_thread_id });
}

async function onPrivateMessage(env, m, command) {
  const user = m.from;
  const chatId = m.chat.id;
  const admin = isAdmin(env, user);
  const replied = m.reply_to_message && !command ? m.reply_to_message.message_id : null;
  if (admin) {
    await rememberAdmin(env, user);
    const id = replied && await linkedTicket(env, 'staff_messages', chatId, replied);
    if (id) return replyAsStaff(env, m, id);
  }

  const button = Object.keys(KEY).find((k) => KEY[k] === m.text) ?? COMMANDS[command];
  const state = await getState(env, user.id);
  // Пока игрок не представился, его первое сообщение ждёт ника: не теряем его
  const waiting = state?.step === 'nick' && JSON.parse(state.data).pending.length > 0;
  if (waiting && (button === 'new' || button === 'nick' || command === 'start')) return send(env, chatId, 'Напишите свой ник в игре, например Ivan_Petrov.');

  if (button === 'nick') {
    const nick = await getNick(env, user.id);
    return askNick(env, m, nick ? `Ваш ник: ${nick}\n\nЧтобы сменить, отправьте новый.` : 'Какой у вас ник в игре? Например: Ivan_Petrov', {
      back: state?.step === 'ticket' ? state : null, buttons: nick ? cancel : undefined,
    });
  }
  if (button === 'new') {
    await setState(env, user.id, 'new');
    return send(env, chatId, 'Опишите новую проблему одним сообщением. Можно сразу приложить скриншот или видео.', cancel);
  }
  if (button === 'list') return send(env, chatId, ...await playerList(env, user));
  if (button === 'staff' && admin) return send(env, chatId, ...await staffList(env));
  if (button === 'news' && admin) {
    await setState(env, user.id, 'news_title');
    return send(env, chatId, 'Напишите заголовок новости.', cancel);
  }
  if (command) {
    await clearState(env, user.id);
    const nick = await getNick(env, user.id);
    if (!nick && !admin) {
      return askNick(env, m, 'Привет! Это поддержка Kipyatilnik RP.\n\nДавайте познакомимся: какой у вас ник в игре? Например: Ivan_Petrov', { extra: keyboard(env, user) });
    }
    const you = admin ? `\n\nИгроки видят вас как «${adminName(user)}».` : '';
    return send(env, chatId, `Привет${nick ? `, ${nick}` : ''}! Это поддержка Kipyatilnik RP.\n\nПросто напишите, что случилось, — одним сообщением, можно со скриншотом. Ответ придёт сюда же.${you}`, null, keyboard(env, user));
  }

  const text = textOf(m);
  const attachment = attachmentOf(m);
  if (admin && await onAdminStep(env, m, state, text, attachment)) return;

  if (state?.step === 'nick') return onNickStep(env, m, state);

  if (!text.trim() && !attachment) throw new UserError('Отправьте текст, фото, видео или файл.');

  if (!await getNick(env, user.id)) {
    return askNick(env, m, 'Сообщение получил. Осталось представиться: какой у вас ник в игре? Например: Ivan_Petrov', { pending: [m], back: state });
  }

  const tickets = (await listTickets(env, user.id)).filter(isOpen);
  const reply = await replyOf(env, m);
  let id = reply?.ticketId ?? (replied && await linkedTicket(env, 'player_messages', chatId, replied));
  if (id) await playerReopen(env, user, id); // ответ на сообщение закрытого тикета открывает его снова
  else if (state?.step !== 'new') {
    id = (tickets.find((t) => state?.step === 'ticket' && String(t.id) === state.data) ?? tickets[0])?.id;
  }

  if (!id) {
    const ticket = await createTicket(env, user, subjectFrom(text), text, attachment, m);
    await setState(env, user.id, 'ticket', ticket.id);
    const sent = await send(env, chatId, `✅ Тикет #${ticket.id} создан, поддержка его увидит. Ответ придёт сюда.\n\nХотите что-то добавить — просто пишите дальше.`,
      [[{ text: 'Закрыть тикет', callback_data: `close:${ticket.id}` }]]);
    if (sent) await moveCloseButton(env, ticket, sent.message_id);
    return link(env, 'player_messages', chatId, sent ? [sent.message_id] : [], ticket.id);
  }
  await playerReply(env, user, id, text, attachment, { origin: m, reply });
  await setState(env, user.id, 'ticket', id);
  // Когда открыт один тикет, хватает реакции; когда несколько — говорим, куда попало сообщение
  const others = tickets.some((t) => t.id !== id);
  if (!others) return ack(env, m);
  const { subject } = await getTicket(env, id, user.id);
  const sent = await send(env, chatId, `Добавлено в тикет #${id} «${subject}»`, [[{ text: 'Выбрать другой тикет', callback_data: 'list' }]]);
  return link(env, 'player_messages', chatId, sent ? [sent.message_id] : [], id);
}

// Возвращает true, если сообщение было частью действия админа
async function onAdminStep(env, m, state, text, attachment) {
  const user = m.from;
  switch (state?.step) {
    case 'sreply':
      await replyAsStaff(env, m, Number(state.data));
      // Остальные фото альбома приходят отдельными сообщениями
      await (m.media_group_id ? setState(env, user.id, 'sreply_album', `${m.media_group_id}:${state.data}`) : clearState(env, user.id));
      return true;
    case 'sreply_album': {
      const [group, id] = state.data.split(':');
      if (group === m.media_group_id) {
        await replyAsStaff(env, m, Number(id));
        return true;
      }
      await clearState(env, user.id);
      return false;
    }
    case 'news_title':
      if (!m.text?.trim() || m.text.trim().length > NEWS_LIMITS.title) {
        await send(env, m.chat.id, `Заголовок — это текст до ${NEWS_LIMITS.title} символов. Попробуйте ещё раз.`, cancel);
        return true;
      }
      await setState(env, user.id, 'news_text', m.text.trim());
      await send(env, m.chat.id, 'Теперь текст новости. Можно отправить одно фото или видео с подписью.', cancel);
      return true;
    case 'news_text': {
      const item = await addNews(env, state.data, text, attachment?.file);
      await clearState(env, user.id);
      await send(env, m.chat.id, `📰 Новость «${item.title}» опубликована в приложении.`, [[{ text: 'Удалить новость', callback_data: `ndel:${item.id}`, style: 'danger' }]]);
      return true;
    }
  }
  return false;
}

async function onCallback(env, q) {
  const answer = (text) => tg(env, 'answerCallbackQuery', { callback_query_id: q.id, ...(text && { text }) });
  const m = q.message;
  if (!m) return answer();
  const user = q.from;
  const [action, rawId] = q.data.split(':');
  const id = Number(rawId);
  const isPrivate = m.chat.type === 'private';
  const admin = isPrivate && isAdmin(env, user);
  const dropButtons = () => tg(env, 'editMessageReplyMarkup', { chat_id: m.chat.id, message_id: m.message_id });

  if (action.startsWith('s')) {
    if (!admin && !isStaffChat(env, m.chat)) return answer();
    if (admin) await rememberAdmin(env, user);
    if (action === 'sclose' || action === 'scardclose') {
      const closed = await staffClose(env, user, id);
      await answer(closed ? 'Тикет закрыт' : 'Тикет уже закрыт');
      return action === 'scardclose' ? edit(env, m, ...await staffCard(env, id, isPrivate)) : dropButtons();
    }
    await answer();
    if (action === 'sview') {
      const sent = await send(env, m.chat.id, ...await staffCard(env, id, isPrivate), m.is_topic_message && { message_thread_id: m.message_thread_id });
      return link(env, 'staff_messages', m.chat.id, sent ? [sent.message_id] : [], id);
    }
    if (!isPrivate) return;
    if (action === 'slist') return edit(env, m, ...await staffList(env));
    if (action === 'scard') {
      await edit(env, m, ...await staffCard(env, id, true));
      return link(env, 'staff_messages', m.chat.id, [m.message_id], id);
    }
    if (action === 'sreply') {
      const ticket = await anyTicket(env, id);
      await setState(env, user.id, 'sreply', id);
      return send(env, m.chat.id, `Напишите ответ для ${ticket.user_name}, тикет #${id}.`, cancel);
    }
    return;
  }
  await answer();
  if (!isPrivate) return;

  if (action === 'ndel' && admin) {
    await deleteNews(env, id);
    return edit(env, m, 'Новость удалена.');
  }
  if (action === 'cancel') {
    await clearState(env, user.id);
    return edit(env, m, 'Отменено.');
  }
  if (action === 'list') return edit(env, m, ...await playerList(env, user));
  if (action === 'card') {
    const ticket = await getTicket(env, id, user.id);
    // Открытый тикет становится текущим: следующие сообщения попадут в него
    if (isOpen(ticket)) await setState(env, user.id, 'ticket', id);
    return edit(env, m, ...await playerCard(env, user, id));
  }
  // Кнопки из сообщений прошлой версии
  if (action === 'view' || action === 'reply') {
    const ticket = await getTicket(env, id, user.id);
    if (isOpen(ticket)) await setState(env, user.id, 'ticket', id);
    return send(env, m.chat.id, ...await playerCard(env, user, id));
  }
  if (action === 'new') return send(env, m.chat.id, 'Просто напишите, что случилось. Кнопки внизу появятся после команды /start.');
  if (action === 'cardclose') {
    await playerClose(env, user, id);
    return edit(env, m, ...await playerCard(env, user, id));
  }
  if (action === 'close') {
    await playerClose(env, user, id);
    await dropButtons(); // сам ответ поддержки остаётся в чате
    return send(env, m.chat.id, `Тикет #${id} закрыт. Если проблема вернётся, откройте его снова или просто напишите.`, reopenButton(id));
  }
  if (action === 'reopen') {
    await playerReopen(env, user, id);
    await setState(env, user.id, 'ticket', id);
    return edit(env, m, `🟡 Тикет #${id} снова открыт. Напишите, что случилось.`);
  }
}

async function playerList(env, user) {
  const tickets = (await listTickets(env, user.id)).slice(0, 20);
  if (!tickets.length) return ['У вас пока нет тикетов. Просто напишите, что случилось, и я его создам.'];
  return ['🎫 Ваши тикеты\nВыберите тикет, чтобы прочитать переписку или продолжить её.', rows(tickets, 'card')];
}

async function playerCard(env, user, id) {
  const ticket = await getTicket(env, id, user.id);
  const open = isOpen(ticket);
  const text = `${await threadText(env, ticket, false)}\n\n${open ? '✍️ Пишите прямо сюда — сообщение попадёт в этот тикет.' : 'Тикет закрыт.'}`;
  return [text, [
    ...(open ? [[{ text: '✅ Вопрос решён', callback_data: `cardclose:${id}` }]] : reopenButton(id)),
    [{ text: '📱 В приложении', web_app: { url: env.WEBAPP_URL } }, { text: '← Все тикеты', callback_data: 'list' }],
  ]];
}

async function staffList(env) {
  const tickets = (await listAllTickets(env, 20)).filter(isOpen);
  if (!tickets.length) return ['Открытых тикетов нет.'];
  return ['🛠 Открытые тикеты игроков\nСначала те, что ждут ответа.', rows(tickets, 'scard')];
}

async function staffCard(env, id, isPrivate) {
  const ticket = await anyTicket(env, id);
  const close = isOpen(ticket) ? [{ text: 'Закрыть', callback_data: `scardclose:${id}`, style: 'danger' }] : [];
  const buttons = isPrivate
    ? [[{ text: '✍️ Ответить', callback_data: `sreply:${id}`, style: 'primary' }, ...close], [{ text: '← Все тикеты', callback_data: 'slist' }]]
    : [close];
  return [await threadText(env, ticket, true), buttons.filter((row) => row.length)];
}

async function threadText(env, ticket, forStaff) {
  const who = (x) => {
    if (x.staff) return `🛠 ${x.author ?? 'Поддержка'}`;
    return `👤 ${forStaff ? ticket.nick ?? ticket.user_name : 'Вы'}`;
  };
  const history = (await getMessages(env, ticket.id)).slice(-10)
    .map((x) => `${who(x)}:\n${[x.file && '📎 Вложение', x.text].filter(Boolean).join('\n')}`).join('\n\n');
  // Длинную переписку обрезаем с начала: важнее последние сообщения
  const tail = history.length > 3600 ? `…${history.slice(-3600)}` : history;
  const telegram = forStaff ? `\nTelegram: ${ticket.user_name}` : '';
  return `Тикет #${ticket.id} · ${STATUS[ticket.status]}\n${titleOf(ticket)}${telegram}\n\n${tail}`;
}

const rows = (tickets, action) => tickets.map((t) => [
  { text: `${STATUS[t.status].split(' ')[0]} #${t.id} ${titleOf(t)}`.slice(0, 60), callback_data: `${action}:${t.id}` },
]);
