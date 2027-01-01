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
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const call = { method: req.url.split('/').pop(), ...JSON.parse(raw), message_id: ++nextId };
  calls.push(call);
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, result: { message_id: call.message_id } }));
});
await new Promise((r) => telegram.listen(8798, '127.0.0.1', r));

execSync(`npx wrangler d1 migrations apply DB --local --persist-to "${state}"`, { stdio: 'pipe', env: { ...process.env, CI: '1' } });
const dev = spawn('node', ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', PORT, '--persist-to', state,
  '--var', `BOT_TOKEN:${TOKEN}`, '--var', `STAFF_CHAT_ID:${STAFF}`, '--var', 'TG_API:http://127.0.0.1:8798'],
{ stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } });
let log = '';
dev.stdout.on('data', (d) => { log += d; });
dev.stderr.on('data', (d) => { log += d; });

const base = `http://127.0.0.1:${PORT}`;
const secret = createHash('sha256').update(`webhook:${TOKEN}`).digest('hex');
const hook = (update, s = secret) => fetch(`${base}/webhook`, {
  method: 'POST', headers: { 'x-telegram-bot-api-secret-token': s }, body: JSON.stringify(update),
});
function initData(id, authDate = Math.floor(Date.now() / 1000)) {
  const p = new URLSearchParams({ auth_date: authDate, user: JSON.stringify({ id, first_name: 'Игрок' }) });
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
  await say(1, undefined, { photo: [{}], caption: 'скрин' });
  assert.equal(last(STAFF).method, 'copyMessage');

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
