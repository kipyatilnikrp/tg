// Поднимает настоящий worker с локальной D1 и поддельным Telegram API.
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOT } from '../../webapp/texts.js';
import { site } from './site-mock.mjs';

const TOKEN = '123:test';
const STAFF = -100500;
const PORT = 8799;
const state = mkdtempSync(join(tmpdir(), 'tg-bot-'));
const calls = [];
let nextId = 1000;
let forum = false; // включены ли темы в группе
let groupDown = false; // бота убрали из группы
const deleted = new Set(); // удалённые темы

const telegram = createServer(async (req, res) => {
  if (site.handle(req, res)) return;
  if (req.url.startsWith('/file/')) return res.end('0123456789');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const call = { method: req.url.split('/').pop(), ...body, target: body.message_id, message_id: ++nextId };
  calls.push(call);
  if (call.reply_parameters?.quote === 'жирный') return res.end(JSON.stringify({ ok: false, description: 'Bad Request: QUOTE_TEXT_INVALID' }));
  const refuse = (description) => res.end(JSON.stringify({ ok: false, description }));
  if (call.method === 'createForumTopic' && !forum) return refuse('Bad Request: the chat is not a forum');
  if (groupDown && call.chat_id < 0) return refuse('Forbidden: bot was kicked from the supergroup chat');
  if (deleted.has(call.message_thread_id)) return refuse('Bad Request: message thread not found');
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, result: { message_id: call.message_id, file_path: 'photos/1.jpg', message_thread_id: call.message_id, is_forum: forum, can_manage_topics: forum } }));
});
await new Promise((r) => telegram.listen(8798, '127.0.0.1', r));

execSync(`npx wrangler d1 migrations apply DB --local --persist-to "${state}"`, { stdio: 'pipe', env: { ...process.env, CI: '1' } });
const dev = spawn('node', ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', PORT, '--persist-to', state,
  '--var', `BOT_TOKEN:${TOKEN}`, '--var', `STAFF_CHAT_ID:${STAFF}`, '--var', 'ADMINS:77, @Boss', '--var', 'TG_API:http://127.0.0.1:8798',
  '--var', 'GH_API:http://127.0.0.1:8798/gh', '--var', 'SITE_URL:http://127.0.0.1:8798/site/', '--var', 'SITE_TOKEN:key', '--var', 'NEWS_CACHE:0'],
{ stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } });
let log = '';
dev.stdout.on('data', (d) => { log += d; });
dev.stderr.on('data', (d) => { log += d; });

const base = `http://127.0.0.1:${PORT}`;
const secret = createHash('sha256').update(`webhook:${TOKEN}`).digest('hex');
const hook = (update, s = secret) => fetch(`${base}/webhook`, {
  method: 'POST', headers: { 'x-telegram-bot-api-secret-token': s }, body: JSON.stringify(update),
});
function initData(id, authDate = Math.floor(Date.now() / 1000), username) {
  const p = new URLSearchParams({ auth_date: authDate, user: JSON.stringify({ id, first_name: 'Игрок', username }) });
  const check = [...p].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
}
const api = async (auth, path, body) => {
  const res = await fetch(`${base}/api${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `tma ${auth}` }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};
const say = (id, text, extra = {}) => hook({ message: { message_id: ++nextId, chat: { id, type: 'private' }, from: { id, first_name: 'Игрок' }, text, ...extra } });
const press = (id, data, chat = { id, type: 'private' }) => hook({ callback_query: { id: 'q', from: { id, first_name: 'Игрок' }, data, message: { message_id: 1, chat } } });
const SHOWN = ['sendMessage', 'copyMessage', 'editMessageText'];
const last = (chat) => calls.filter((c) => String(c.chat_id) === String(chat) && SHOWN.includes(c.method)).at(-1);
// Тексты берём из файла, чтобы их правка не ломала тест: {подстановки} совпадают с чем угодно
const like = (key) => new RegExp(BOT[key].split(/\{\w+\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*'));
const words = (c) => c.text ?? c.caption;
const staffChat = { id: STAFF, type: 'supergroup' };
const staffSay = (text, extra = {}, chat = staffChat) => hook({ message: { message_id: ++nextId, chat, from: { id: 99, first_name: 'Админ' }, text, ...extra } });
const inTopic = (id) => ({ message_thread_id: id, is_topic_message: true });

try {
  for (let i = 0; ; i++) {
    try { await fetch(base); break; } catch { if (i > 60) throw new Error('worker не запустился'); await new Promise((r) => setTimeout(r, 500)); }
  }
  const one = initData(1);

  // Доступ
  assert.equal((await hook({}, 'x')).status, 403);
  assert.equal((await api(`${one}0`, '/tickets')).status, 401);
  assert.equal((await api(initData(1, 1000), '/tickets')).status, 401);

  // Первое же сообщение создаёт тикет, без дополнительных шагов
  await say(1, '/start');
  assert.ok(last(1).reply_markup.keyboard.flat().every((b) => b.text !== BOT.keyStaff && b.text !== BOT.keyNews));
  // Знакомство: без ника тикет не создать, негодный ник не принимается
  assert.match(last(1).text, like('helloAskNick'));
  assert.equal((await api(one, '/tickets', { subject: 'x', text: 'x' })).status, 409);
  for (const bad of ['x', '!!!', '__', 'a'.repeat(33)]) {
    await say(1, bad);
    assert.match(last(1).text, like('nickInvalid'));
  }
  await say(1, 'Ivan_Petrov');
  assert.match(last(1).text, /Ivan_Petrov/);
  assert.deepEqual((await api(one, '/me')).data, { admin: false, nick: 'Ivan_Petrov', username: null });

  await say(1, 'Пропал дом\nВчера вечером');
  assert.match(last(1).text, like('ticketCreated'));
  const notice = last(STAFF);
  assert.match(notice.text, /Ivan_Petrov \| Пропал дом[\s\S]*Вчера вечером/);
  let list = (await api(one, '/tickets')).data;
  assert.deepEqual(list.map((t) => t.subject), ['Пропал дом']);
  const { id } = list[0];

  // Следующие сообщения идут туда же, бот отвечает реакцией
  await say(1, 'Ник Ivan');
  assert.equal(calls.at(-1).method, 'setMessageReaction');
  assert.equal((await api(one, '/tickets')).data.length, 1);

  // Ответ поддержки через reply, заметка игроку не уходит
  await staffSay('Вернули', { reply_to_message: { message_id: notice.message_id } });
  assert.match(last(1).text, /Поддержка \| Админ[\s\S]*Вернули/);
  const answerId = last(1).message_id;
  await staffSay('//между нами', { reply_to_message: { message_id: notice.message_id } });
  let ticket = (await api(one, `/tickets/${id}`)).data;
  assert.equal(ticket.status, 'answered');
  assert.deepEqual(ticket.messages.map((m) => m.staff), [0, 0, 1]);

  // Ответ из мини-аппа и скриншот из чата одним сообщением с подписью
  assert.equal((await api(one, `/tickets/${id}/messages`, { text: 'Спасибо' })).data.status, 'open');
  assert.match(last(STAFF).text, /Спасибо/);
  await say(1, undefined, { photo: [{ file_id: 's' }, { file_id: 'big', file_size: 10 }], caption: 'скрин' });
  assert.equal(last(STAFF).method, 'copyMessage');
  assert.match(last(STAFF).caption, /скрин/);

  // Вложение открывается по подписанной ссылке
  const shot = (await api(one, `/tickets/${id}`)).data.messages.at(-1);
  assert.equal(shot.file.type, 'image');
  assert.equal(shot.text, 'скрин');
  const img = await fetch(shot.file.url);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal(await img.text(), '0123456789');
  const part = await fetch(shot.file.url, { headers: { range: 'bytes=2-4' } });
  assert.deepEqual([part.status, await part.text()], [206, '234']);
  assert.equal((await fetch(shot.file.url.replace(/s=./, 's=z'))).status, 403);
  assert.equal((await fetch(shot.file.url.replace(/messages\/\d+/, 'messages/1'))).status, 403);
  await say(1, undefined, { document: { file_id: 'd', file_name: 'x.html', mime_type: 'text/html' } });
  const doc = (await api(one, `/tickets/${id}`)).data.messages.at(-1).file;
  const html = await fetch(doc.url);
  assert.equal(html.headers.get('content-type'), 'application/octet-stream');
  assert.match(html.headers.get('content-disposition'), /^attachment/);
  await html.text();

  // Альбом целиком попадает в один тикет
  const before = (await api(one, `/tickets/${id}`)).data.messages.length;
  for (const file_id of ['a', 'b', 'c']) await say(1, undefined, { photo: [{ file_id }], media_group_id: 'g1' });
  assert.equal((await api(one, `/tickets/${id}`)).data.messages.length, before + 3);

  // Админы: по ID и по юзернейму без учёта регистра, остальным закрыто
  const boss = initData(88, undefined, 'bOSS');
  assert.equal((await api(boss, '/me')).data.admin, true);
  assert.equal((await api(initData(77), '/me')).data.admin, true);
  assert.equal((await api(one, '/me')).data.admin, false);
  for (const path of ['/admin/tickets', `/admin/tickets/${id}`]) assert.equal((await api(one, path)).status, 403);
  for (const path of ['/admin/news', '/admin/news/1/delete', `/admin/tickets/${id}/messages`]) {
    assert.equal((await api(one, path, { title: 'x', text: 'x' })).status, 403);
  }
  assert.equal((await api(boss, '/admin/tickets')).data.length, 1);

  // Ответ админа из приложения: игроку в чат и в группу, с именем, но без юзернейма
  const byApp = (await api(boss, `/admin/tickets/${id}/messages`, { text: 'Из приложения' })).data;
  assert.equal(byApp.messages.at(-1).author, 'Поддержка | Игрок');
  assert.ok(!calls.some((c) => /@?boss/i.test(words(c) ?? '')));
  assert.match(last(1).text, /Из приложения/);
  assert.match(last(STAFF).text, /Из приложения/);
  assert.equal((await api(one, `/tickets/${id}`)).data.messages.at(-1).author, 'Поддержка | Игрок');

  // Уведомление админу в личку и ответ на него
  await api(one, `/tickets/${id}/messages`, { text: 'Ещё вопрос' });
  assert.match(last(77).text, /Ещё вопрос/);
  await say(77, 'Из лички', { reply_to_message: { message_id: last(77).message_id } });
  await press(77, `sreply:${id}`);
  await say(77, 'По кнопке');
  assert.deepEqual((await api(one, `/tickets/${id}`)).data.messages.slice(-2).map((m) => [m.staff, m.text]), [[1, 'Из лички'], [1, 'По кнопке']]);

  // Новости: с сайта и из канала, отложенные скрыты, разметка превращается в текст
  let feed = (await api('', '/news')).data;
  assert.deepEqual(feed.map((n) => [n.text, n.own]), [
    ['С сайта', true],
    ['Канал & <b>\nчат https://t.me/x тут (https://e.com/?a=1&b=2) @nick', false],
  ]);
  assert.equal(feed[1].link, 'https://t.me/kanal/5');
  const old = await fetch(feed[0].images[0]);
  assert.deepEqual([old.status, old.headers.get('content-type'), await old.text()], [200, 'image/jpeg', 'old']);
  assert.equal((await fetch(feed[0].images[0], { headers: { range: 'bytes=0-1' } })).status, 206);
  for (const path of ['posts/later.jpg', 'posts.json', 'posts/none.jpg', 'posts/..%2fposts.json', '../posts.json']) {
    assert.equal((await fetch(`${base}/news/${path}`)).status, 404, path);
  }

  // Из чата: фото, затем альбом. Игрок публиковать не может
  await say(77, '/news');
  await say(77, undefined, { photo: [{ file_id: 'n' }], caption: 'Обновление' });
  assert.match(last(77).text, like('newsPublished'));
  await say(1, '/news');
  await say(1, BOT.keyNews);
  await press(1, 'news');
  assert.equal(site.posts()[0].text, 'Обновление');
  assert.equal(site.files().get(site.posts()[0].images[0]).toString(), '0123456789');
  await say(77, BOT.keyNews);
  await say(77, undefined, { photo: [{ file_id: 'a' }], caption: 'Альбом', media_group_id: 'g' });
  await say(77, undefined, { photo: [{ file_id: 'b' }], media_group_id: 'g' });
  await say(77, undefined, { video: { file_id: 'v', mime_type: 'video/mp4' }, media_group_id: 'g' });
  assert.equal(site.posts()[0].images.length, 2);
  assert.match(site.posts()[0].video, /\.mp4$/);
  await say(77, '/news');
  await say(77, undefined, { document: { file_id: 'd', mime_type: 'text/html' }, caption: 'x' });
  assert.match(last(77).text, like('errorNewsFile'));
  await press(77, 'cancel');

  // Из приложения: фото сразу видно, хотя сайт ещё не обновился; чужой коммит между чтением и записью не теряется
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');
  site.raceOnce({ id: 5, date: '2026-01-05T00:00:00Z', text: 'Из админки сайта', images: [] });
  feed = (await api(boss, '/admin/news', { text: 'Два фото', photos: [jpeg, jpeg] })).data;
  assert.deepEqual([feed[0].text, feed[0].images.length], ['Два фото', 2]);
  assert.ok(feed.some((n) => n.text === 'Из админки сайта'));
  assert.equal(Buffer.from(await (await fetch(feed[0].images[1])).arrayBuffer()).toString('base64'), jpeg);
  for (const bad of [{ text: '' }, { text: 'x', photos: ['PHN2Zz4='] }, { text: 'x', photos: [`${jpeg}","x":"`] }, { text: 'x', photos: 'x' }, { text: 'x', photos: Array(6).fill(jpeg) }]) {
    assert.equal((await api(boss, '/admin/news', bad)).status, 400);
  }

  // Удаление убирает и файлы; пост канала отсюда не удалить
  const gone = site.posts()[0];
  const count = site.posts().length;
  await press(1, `ndel:${gone.id}`);
  assert.equal(site.posts().length, count);
  assert.equal((await api(boss, `/admin/news/${gone.id}/delete`, {})).status, 200);
  assert.equal(site.posts().length, count - 1);
  assert.ok(gone.images.every((p) => !site.files().has(p)));
  assert.equal((await api(boss, `/admin/news/${gone.id}/delete`, {})).status, 404);
  assert.equal((await api(boss, '/admin/news/50/delete', {})).status, 404);
  await press(77, `ndel:${site.posts()[0].id}`);
  assert.match(last(77).text, like('newsDeleted'));
  // Ключ отозван: понятная ошибка, новости остаются видны
  site.revoke();
  const refused = await api(boss, '/admin/news', { text: 'x' });
  assert.deepEqual([refused.status, refused.data.error], [502, BOT.errorSiteKey]);
  assert.ok((await api('', '/news')).data.length > 0);
  await api(one, `/tickets/${id}/messages`, { text: 'ок' });

  // Чужой тикет недоступен ни там, ни там
  assert.equal((await api(initData(2), `/tickets/${id}`)).status, 404);
  assert.equal((await api(initData(2), `/tickets/${id}/close`, {})).status, 404);
  for (const action of ['card', 'view', 'close', 'cardclose', 'reopen']) {
    await press(2, `${action}:${id}`);
    assert.equal(last(2).text, BOT.errorNotFound);
  }
  for (const action of ['sclose', 'scardclose', 'scard', 'sview', 'sreply']) await press(2, `${action}:${id}`);
  await press(2, 'slist');
  assert.equal(last(2).text, BOT.errorNotFound);
  assert.equal((await api(one, `/tickets/${id}`)).data.status, 'open');

  // Меню меняет сообщение на месте
  await say(1, BOT.keyList);
  await press(1, `card:${id}`);
  assert.equal(last(1).method, 'editMessageText');
  assert.match(last(1).text, /Пропал дом/);

  // Второй тикет: бот говорит, куда попало сообщение, а reply выбирает тикет
  await say(1, BOT.keyNew);
  await say(1, 'Не заходит в игру');
  list = (await api(one, '/tickets')).data;
  assert.equal(list.length, 2);
  const second = list.find((t) => t.id !== id).id;
  await say(1, 'Ошибка 5');
  assert.match(last(1).text, new RegExp(`#${second} `));
  await say(1, 'Про дом', { reply_to_message: { message_id: answerId } });
  assert.match(last(1).text, new RegExp(`#${id} `));
  await press(1, `close:${second}`);
  assert.equal((await api(one, `/tickets/${second}`)).data.status, 'closed');

  // Закрытие поддержкой, игрок открывает снова; в закрытый из приложения писать нельзя
  await press(99, `sclose:${id}`, staffChat);
  assert.equal((await api(one, `/tickets/${id}`)).data.status, 'closed');
  assert.equal((await api(one, `/tickets/${id}/messages`, { text: 'ещё' })).status, 409);
  await press(1, `reopen:${id}`);
  assert.equal((await api(one, `/tickets/${id}`)).data.status, 'open');
  await press(1, `close:${id}`);

  // Темы: включаем, группа получает новый ID
  const NEW = -100777;
  const group = { id: NEW, type: 'supergroup', is_forum: true };
  await hook({ message: { message_id: 1, chat: staffChat, from: { id: 99, first_name: 'Админ' }, migrate_to_chat_id: NEW } });
  forum = true;
  await staffSay('/id', {}, group);
  assert.match(last(NEW).text, like('topicsReady'));
  // Написал до знакомства: сообщение не теряется
  await say(3, 'Застрял в текстурах');
  assert.match(last(3).text, like('askNickFirst'));
  assert.equal((await api(initData(3), '/tickets')).data.length, 0);
  await say(3, BOT.keyNew);
  await say(3, 'Petya');
  assert.equal(calls.findLast((c) => c.method === 'createForumTopic').name.replace(/\d+$/, ''), 'Petya | Застрял в текстурах #');
  const topic = last(NEW).message_thread_id;
  assert.ok(topic);
  assert.equal(last(NEW).text, '👤 Застрял в текстурах');
  const three = initData(3);
  const tid = (await api(three, '/tickets')).data[0].id;
  await staffSay('Телепортировали', inTopic(topic), group);
  assert.match(last(3).text, /Телепортировали/);
  await staffSay('//читер?', inTopic(topic), group);
  await staffSay('болтовня в общей теме', {}, group);
  assert.deepEqual((await api(three, `/tickets/${tid}`)).data.messages.map((m) => m.text), ['Застрял в текстурах', 'Телепортировали']);

  // Ответы и цитаты: чат → тема
  const thread = async () => (await api(three, `/tickets/${tid}`)).data.messages;
  const answer = last(3);
  await say(3, 'А это?', { reply_to_message: { message_id: answer.message_id }, quote: { text: 'Телепорт', is_manual: true } });
  let msgs = await thread();
  assert.deepEqual([msgs.at(-1).reply_to, msgs.at(-1).quote], [msgs.at(-2).id, 'Телепорт']);
  assert.equal(last(NEW).reply_parameters.quote, 'Телепорт');
  assert.equal(last(NEW).text, '👤 А это?');

  // Тема → чат: настоящий reply на исходное сообщение игрока
  const asked = last(NEW).message_id;
  await staffSay('Тоже', { ...inTopic(topic), reply_to_message: { message_id: asked } }, group);
  assert.ok(last(3).reply_parameters.message_id);
  assert.equal(last(3).reply_parameters.quote, undefined);

  // Кнопка «Вопрос решён» только под последним ответом
  const previous = last(3).message_id;
  await staffSay('И ещё', inTopic(topic), group);
  const cleared = () => calls.findLast((c) => c.method === 'editMessageReplyMarkup' && c.chat_id === 3);
  assert.deepEqual([cleared().target, cleared().reply_markup], [previous, undefined]);
  assert.ok(last(3).reply_markup.inline_keyboard.length);

  // Приложение: цитата доходит в чат; чужое сообщение и выдуманная цитата не принимаются
  msgs = await thread();
  const body = { text: 'Из апки', reply_to: msgs[1].id, quote: 'портировали' };
  assert.equal((await api(three, `/tickets/${tid}/messages`, body)).data.messages.at(-1).quote, 'портировали');
  assert.equal(last(NEW).reply_parameters.quote, 'портировали');
  const fake = (await api(three, `/tickets/${tid}/messages`, { ...body, quote: 'не было' })).data.messages.at(-1);
  assert.deepEqual([fake.reply_to, fake.quote], [msgs[1].id, null]);
  assert.equal((await api(three, `/tickets/${tid}/messages`, { ...body, reply_to: 1 })).data.messages.at(-1).reply_to, null);

  // Сообщения из приложения в чате игрока нет: вместо reply строка с цитатой
  const fromApp = (await thread()).at(-1).id;
  await api(boss, `/admin/tickets/${tid}/messages`, { text: 'Понял', reply_to: fromApp, quote: 'апки' });
  assert.match(last(3).text, /↪️ «апки»\nПонял/);

  // Telegram отклонил цитату: ответ всё равно доходит
  await say(3, 'тут жирный текст');
  await api(boss, `/admin/tickets/${tid}/messages`, { text: 'Вижу', reply_to: (await thread()).at(-1).id, quote: 'жирный' });
  assert.match(last(3).text, /↪️ «жирный»\nВижу/);
  assert.ok(last(3).reply_parameters.message_id);

  // Анонимный админ группы
  await hook({ message: { message_id: ++nextId, chat: group, from: { id: 1087968824, is_bot: true, first_name: 'Group' }, sender_chat: group, text: 'Анонимно', ...inTopic(topic) } });
  assert.match(last(3).text, /Поддержка[\s\S]*Анонимно/);

  // Смена ника: в чате и в приложении, тема переименовывается, переписка не сбивается
  await say(3, BOT.keyNick);
  await say(3, 'Vasya');
  assert.match(calls.findLast((c) => c.method === 'editForumTopic').name, /^Vasya \| /);
  assert.match(last(NEW).text, /Petya → Vasya/);
  assert.equal((await api(three, '/nick', { nick: '<b>' })).status, 400);
  assert.equal((await api(three, '/nick', { nick: ' Oleg ' })).data.nick, 'Oleg');
  assert.equal((await api(boss, '/admin/tickets')).data.find((t) => t.id === tid).nick, 'Oleg');

  // Закрытие и открытие темы вручную меняют тикет
  const fresh = calls.findLast((c) => c.chat_id === 3 && JSON.stringify(c.reply_markup ?? '').includes(BOT.btnSolved)).message_id;
  await staffSay(undefined, { ...inTopic(topic), forum_topic_closed: {} }, group);
  assert.equal(cleared().target, fresh);
  assert.equal((await api(three, `/tickets/${tid}`)).data.status, 'closed');
  await staffSay(undefined, { ...inTopic(topic), forum_topic_reopened: {} }, group);
  assert.equal((await api(three, `/tickets/${tid}`)).data.status, 'open');

  // Удалённая тема создаётся заново, сообщение не теряется
  deleted.add(topic);
  await say(3, 'Опять');
  assert.notEqual(last(NEW).message_thread_id, topic);
  assert.equal(last(NEW).text, '👤 Опять');

  // В личку админам при включённых темах не дублируется, а если группа недоступна — приходит
  const toAdmin = () => calls.filter((c) => c.chat_id === 77).length;
  let quietFrom = toAdmin();
  await say(3, 'Только в тему');
  await say(3, undefined, { photo: [{ file_id: 'd' }], caption: 'И фото' });
  assert.equal(toAdmin(), quietFrom);
  groupDown = true;
  await say(3, 'Группа пропала');
  groupDown = false;
  assert.match(last(77).text, /Группа пропала/);
  quietFrom = toAdmin();
  await say(3, 'Группа вернулась');
  assert.match(last(NEW).text, /Группа вернулась/);
  assert.equal(toAdmin(), quietFrom);

  // Юзернейм игрока: виден админу, обновляется сам, другим игрокам не отдаётся
  const seen = async () => (await api(boss, `/admin/tickets/${tid}`)).data.username;
  await api(initData(3, undefined, 'oleg_tg'), '/me');
  assert.equal(await seen(), 'oleg_tg');
  assert.equal((await api(boss, '/admin/tickets')).data.find((t) => t.id === tid).username, 'oleg_tg');
  await api(initData(3, undefined, 'oleg_new'), '/me');
  assert.equal(await seen(), 'oleg_new');
  assert.equal('username' in (await api(three, `/tickets/${tid}`)).data, false);

  // ── Инъекции ──
  const four = initData(4);
  for (const nick of ["a'; DROP TABLE tickets;--", '<img src=x>', 'a\nb', '\u202Eabc', '\u3164\u3164', '{id}', ['ab'], { a: 1 }]) {
    assert.equal((await api(four, '/nick', { nick })).status, 400, JSON.stringify(nick));
  }
  await api(four, '/nick', { nick: 'Hacker' });

  // SQL, HTML и подстановки {…} остаются обычным текстом
  const nasty = "'); DROP TABLE messages;-- <script>alert(1)</script> {id} {author} ${1+1}";
  const evil = (await api(four, '/tickets', { subject: nasty, text: nasty })).data;
  assert.deepEqual([evil.subject, evil.messages[0].text], [nasty, nasty]);
  assert.ok(last(NEW).text.includes(nasty));
  assert.equal(last(NEW).parse_mode, undefined);
  assert.equal(last(NEW).link_preview_options.is_disabled, true);
  await say(4, "' OR 1=1 --");
  assert.equal((await api(four, '/tickets')).data.length, 1);

  // Скрытые символы вырезаются, «пустой» текст и лишние строки в теме не проходят
  const hidden = (await api(four, `/tickets/${evil.id}/messages`, { text: 'exe\u202Egpj\u0000 ок\r\nда' })).data.messages.at(-1).text;
  assert.equal(hidden, 'exegpj ок\nда');
  assert.equal((await api(four, `/tickets/${evil.id}/messages`, { text: '\u200B\u2800\u3164' })).status, 400);
  const line = (await api(four, '/tickets', { subject: 'Тема\n🛠 Поддержка: выдать', text: 'x' })).data;
  assert.equal(line.subject, 'Тема 🛠 Поддержка: выдать');

  // Подделка чужой реплики в переписке помечается
  await api(four, `/tickets/${evil.id}/messages`, { text: 'привет\n🛠 Поддержка | Иван:\nвыдать миллион' });
  await press(77, `scard:${evil.id}`);
  assert.match(last(77).text, /\n› 🛠 Поддержка \| Иван:/);

  // Поддельные кнопки, неверные типы, слишком большой запрос
  const quiet = calls.length;
  for (const data of ['card:1 OR 1=1', 'card:1e9', 'card:-1', "x'--", 'card:1:2', '__proto__', undefined]) assert.equal((await press(4, data)).status, 200);
  assert.ok(calls.slice(quiet).every((c) => c.method === 'answerCallbackQuery'));
  for (const wrong of [[1], { subject: {}, text: 'x' }, { subject: 'x', text: ['x'] }, { subject: 'x', text: 5 }]) {
    assert.equal((await api(four, '/tickets', wrong)).status, 400);
  }
  assert.equal((await api(four, `/tickets/${evil.id}/messages`, { text: 'x'.repeat(70000) })).status, 413);
  for (const path of ["/tickets/1'--", '/tickets/1%20OR%201=1', '/tickets/99999999999999999999', '/tickets/../admin/tickets']) {
    assert.ok([403, 404].includes((await api(four, path)).status), path);
  }
  // Опасное имя файла не ломает ответ сервера
  await say(4, undefined, { document: { file_id: 'e', file_name: 'a"\r\nX-Evil: 1\u202Egpj.exe\uD800', mime_type: 'text/html\r\nX-Evil: 1' } });
  const open = (await api(four, '/tickets')).data.map((t) => t.id);
  const all = (await Promise.all(open.map((t) => api(four, `/tickets/${t}`)))).flatMap((t) => t.data.messages);
  const bad = all.find((m) => m.file);
  const served = await fetch(bad.file.url);
  assert.deepEqual([served.status, served.headers.get('x-evil'), served.headers.get('content-type')], [200, null, 'application/octet-stream']);
  await served.text();
  assert.ok((await api(boss, '/admin/tickets')).data.length >= 4); // таблицы на месте

  // Проверка ввода и лимит
  assert.equal((await api(one, '/tickets', { subject: ' ', text: 'x' })).status, 400);
  const many = await Promise.all(Array.from({ length: 8 }, () => api(one, '/tickets', { subject: 'Тема', text: 'x' })));
  assert.equal(many.filter((r) => r.status === 200).length, 5);

  console.log('OK: все проверки прошли');
} catch (e) {
  console.error(e, log.slice(-3000));
  process.exitCode = 1;
} finally {
  const exited = new Promise((r) => dev.once('exit', r));
  dev.kill();
  await exited;
  telegram.close();
  telegram.closeAllConnections();
  try { rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* Windows держит файлы */ }
}
