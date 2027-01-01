// Поднимает настоящий worker с локальной D1 и поддельным Telegram API.
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOKEN = '123:test';
const STAFF = -100500;
const PORT = 8799;
const state = mkdtempSync(join(tmpdir(), 'tg-bot-'));
const calls = [];
let nextId = 1000;

const telegram = createServer(async (req, res) => {
  if (req.url.startsWith('/file/')) return res.end('0123456789');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const call = { method: req.url.split('/').pop(), ...JSON.parse(raw), message_id: ++nextId };
  calls.push(call);
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, result: { message_id: call.message_id, file_path: 'photos/1.jpg' } }));
});
await new Promise((r) => telegram.listen(8798, '127.0.0.1', r));

execSync(`npx wrangler d1 migrations apply DB --local --persist-to "${state}"`, { stdio: 'pipe', env: { ...process.env, CI: '1' } });
const dev = spawn('node', ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', PORT, '--persist-to', state,
  '--var', `BOT_TOKEN:${TOKEN}`, '--var', `STAFF_CHAT_ID:${STAFF}`, '--var', 'ADMINS:77, @Boss', '--var', 'TG_API:http://127.0.0.1:8798'],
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
const last = (chat) => calls.filter((c) => String(c.chat_id) === String(chat)).at(-1);

try {
  for (let i = 0; ; i++) {
    try { await fetch(base); break; } catch { if (i > 60) throw new Error('worker не запустился'); await new Promise((r) => setTimeout(r, 500)); }
  }
  const one = initData(1);

  // Доступ
  assert.equal((await hook({}, 'x')).status, 403);
  assert.equal((await api(`${one}0`, '/tickets')).status, 401);
  assert.equal((await api(initData(1, 1000), '/tickets')).status, 401);

  // Тикет из чата виден в мини-аппе
  await say(1, '/start');
  assert.ok(last(1).reply_markup.inline_keyboard[0][0].web_app.url);
  await press(1, 'new');
  await say(1, 'Пропал дом');
  await say(1, 'Вчера вечером');
  const notice = last(STAFF);
  assert.match(notice.text, /Пропал дом[\s\S]*Вчера вечером/);
  let list = (await api(one, '/tickets')).data;
  assert.equal(list.length, 1);
  const { id } = list[0];

  // Ответ поддержки приходит игроку в чат и в мини-апп
  const staffChat = { id: STAFF, type: 'supergroup' };
  await hook({ message: { message_id: 5, chat: staffChat, from: { id: 99, first_name: 'Админ' }, text: 'Вернули', reply_to_message: { message_id: notice.message_id } } });
  assert.ok(calls.some((c) => c.chat_id === 1 && /Вернули/.test(c.text)));
  let ticket = (await api(one, `/tickets/${id}`)).data;
  assert.equal(ticket.status, 'answered');
  assert.deepEqual(ticket.messages.map((m) => m.staff), [0, 1]);

  // Ответ из мини-аппа и из чата, включая скриншот
  assert.equal((await api(one, `/tickets/${id}/messages`, { text: 'Спасибо' })).data.status, 'open');
  assert.match(last(STAFF).text, /Спасибо/);
  await press(1, `reply:${id}`);
  await say(1, undefined, { photo: [{ file_id: 's' }, { file_id: 'big', file_size: 10 }], caption: 'скрин' });
  assert.equal(last(STAFF).method, 'copyMessage');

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
  await press(1, `reply:${id}`);
  await say(1, undefined, { document: { file_id: 'd', file_name: 'x.html', mime_type: 'text/html' } });
  const doc = (await api(one, `/tickets/${id}`)).data.messages.at(-1).file;
  const html = await fetch(doc.url);
  assert.equal(html.headers.get('content-type'), 'application/octet-stream');
  assert.match(html.headers.get('content-disposition'), /^attachment/);
  await html.text();

  // Альбом целиком попадает в один тикет
  const before = (await api(one, `/tickets/${id}`)).data.messages.length;
  await press(1, `reply:${id}`);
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

  // Ответ админа из приложения: игроку в чат и в группу; имя сотрудника игрок не видит
  const byApp = (await api(boss, `/admin/tickets/${id}/messages`, { text: 'Из приложения' })).data;
  assert.match(byApp.messages.at(-1).author, /bOSS/);
  assert.match(last(1).text, /Из приложения/);
  assert.match(last(STAFF).text, /Из приложения/);
  assert.equal('author' in (await api(one, `/tickets/${id}`)).data.messages.at(-1), false);

  // Уведомление админу в личку и ответ на него
  await api(one, `/tickets/${id}/messages`, { text: 'Ещё вопрос' });
  assert.match(last(77).text, /Ещё вопрос/);
  await say(77, 'Из лички', { reply_to_message: { message_id: last(77).message_id } });
  await press(77, `sreply:${id}`);
  await say(77, 'По кнопке');
  assert.deepEqual((await api(one, `/tickets/${id}`)).data.messages.slice(-2).map((m) => [m.staff, m.text]), [[1, 'Из лички'], [1, 'По кнопке']]);

  // Новости: из чата с фото, из приложения, удаление; игрок публиковать не может
  await say(77, '/news');
  await say(77, 'Обновление');
  await say(77, undefined, { photo: [{ file_id: 'n' }], caption: 'Текст' });
  await say(1, '/news');
  await say(1, 'Взлом');
  await press(1, 'news');
  await say(1, 'Взлом');
  let feed = (await api('', '/news')).data;
  assert.deepEqual(feed.map((n) => [n.title, n.text, n.file.type]), [['Обновление', 'Текст', 'image']]);
  feed = (await api(boss, '/admin/news', { title: 'Вторая', text: 'Ещё' })).data;
  assert.equal(feed.length, 2);
  assert.equal((await api(boss, `/admin/news/${feed[0].id}/delete`, {})).data.length, 1);
  await press(1, `ndel:${feed[1].id}`);
  assert.equal((await api('', '/news')).data.length, 1);
  await api(one, `/tickets/${id}/messages`, { text: 'ок' });

  // Чужой тикет недоступен ни там, ни там
  assert.equal((await api(initData(2), `/tickets/${id}`)).status, 404);
  assert.equal((await api(initData(2), `/tickets/${id}/close`, {})).status, 404);
  await press(2, `view:${id}`);
  assert.equal(last(2).text, 'Тикет не найден');
  await press(2, `sclose:${id}`);
  assert.equal((await api(one, `/tickets/${id}`)).data.status, 'open');

  // Закрытие
  await press(99, `sclose:${id}`, staffChat);
  assert.equal((await api(one, `/tickets/${id}`)).data.status, 'closed');
  assert.equal((await api(one, `/tickets/${id}/messages`, { text: 'ещё' })).status, 409);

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
