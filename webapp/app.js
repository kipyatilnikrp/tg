const app = window.Telegram?.WebApp;
const view = document.getElementById('view');
const toastBox = document.getElementById('toast');
const STATUS = { open: 'Ждёт ответа', answered: 'Есть ответ', closed: 'Закрыт' };

let screen = 0; // растёт при каждом переходе: ответы от прошлых экранов отбрасываем
let timer;
let toastTimer;

// Тексты игроков попадают на страницу только через textContent
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

function toast(text) {
  toastBox.textContent = text;
  toastBox.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('on'), 4000);
}

async function api(path, body) {
  if (!app?.initData) throw new Error('Откройте приложение через бота в Telegram, чтобы работать с тикетами.');
  if (!window.API_URL) throw new Error('Сервер поддержки ещё не подключён.');
  let res;
  try {
    res = await fetch(`${window.API_URL}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `tma ${app.initData}`, ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Нет связи с сервером. Проверьте интернет.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Ошибка сервера');
  return data;
}

function open(tab, back, ...nodes) {
  clearInterval(timer);
  screen++;
  view.replaceChildren(...nodes);
  scrollTo(0, 0);
  for (const b of document.querySelectorAll('#tabs button')) {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (back) app?.BackButton?.show();
  else app?.BackButton?.hide();
  return screen;
}

const date = (sec) => new Date(sec * 1000).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// Вне Telegram системной кнопки «Назад» нет
const backLink = () => (app?.initData ? null : el('button', { className: 'plain', textContent: '← На главную', onclick: home }));

async function home() {
  const hero = el('section', { className: 'hero' });
  hero.innerHTML = '<svg class="coil" viewBox="0 0 320 76" aria-hidden="true"><path pathLength="1" d="M4 10h34v40a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V10h32"/></svg>';
  hero.append(
    el('h1', { textContent: 'Kipyatilnik RP' }),
    el('p', { className: 'muted', textContent: 'Проблема в игре? Создайте тикет, и поддержка ответит здесь и в чате с ботом.' }),
    el('button', { className: 'primary', textContent: 'Создать тикет', onclick: createScreen }),
  );
  const list = el('div', {}, el('p', { className: 'muted', textContent: 'Загружаем…' }));
  const current = open('home', false, hero, el('h2', { textContent: 'Мои тикеты' }), list);
  try {
    const tickets = await api('/tickets');
    if (current !== screen) return;
    list.replaceChildren(...(tickets.length ? tickets.map((t) =>
      el('button', { className: 'ticket', onclick: () => ticketScreen(t.id) },
        el('b', { textContent: t.subject }),
        el('span', { className: `status ${t.status}`, textContent: STATUS[t.status] }),
        el('small', { textContent: `#${t.id} · ${date(t.updated_at)}` })))
      : [el('p', { className: 'muted', textContent: 'Пока пусто. Созданные тикеты появятся здесь.' })]));
  } catch (e) {
    if (current === screen) list.replaceChildren(el('p', { className: 'muted', textContent: e.message }));
  }
}

function createScreen() {
  const subject = el('input', { maxLength: 100, required: true, placeholder: 'Например: пропал инвентарь' });
  const text = el('textarea', { maxLength: 2000, required: true, rows: 7, placeholder: 'Что случилось, когда и какой у вас ник' });
  const submit = el('button', { className: 'primary', textContent: 'Создать тикет' });
  const form = el('form', {}, el('label', {}, 'Тема', subject), el('label', {}, 'Описание', text), submit);
  form.onsubmit = async (e) => {
    e.preventDefault();
    submit.disabled = true;
    const current = screen;
    try {
      const ticket = await api('/tickets', { subject: subject.value, text: text.value });
      if (current === screen) ticketScreen(ticket.id, ticket);
    } catch (err) {
      toast(err.message);
    }
    submit.disabled = false;
  };
  open('home', true, backLink() ?? '', el('h1', { textContent: 'Новый тикет' }), form);
}

async function ticketScreen(id, ready) {
  const title = el('h2');
  const status = el('span');
  const thread = el('div', { className: 'thread' }, el('p', { className: 'muted', textContent: 'Загружаем…' }));
  const text = el('textarea', { rows: 2, maxLength: 2000, required: true, placeholder: 'Сообщение' });
  text.setAttribute('aria-label', 'Сообщение');
  const submit = el('button', { className: 'primary', textContent: 'Отправить' });
  const form = el('form', { className: 'composer', hidden: true }, text, submit);
  const close = el('button', { className: 'plain', textContent: 'Закрыть тикет', hidden: true });
  const current = open('home', true, backLink() ?? '', el('div', { className: 'head' }, title, status), thread, form, close);
  let shown = '';

  const render = (t) => {
    if (current !== screen) return;
    const key = `${t.status}:${t.messages.length}`;
    if (key === shown) return;
    const more = shown !== '';
    shown = key;
    title.textContent = `#${t.id} ${t.subject}`;
    status.className = `status ${t.status}`;
    status.textContent = STATUS[t.status];
    thread.replaceChildren(...t.messages.map((m) =>
      el('div', { className: m.staff ? 'msg staff' : 'msg' },
        el('small', { textContent: `${m.staff ? 'Поддержка' : 'Вы'} · ${date(m.created_at)}` }), m.text)));
    const closed = t.status === 'closed';
    form.hidden = close.hidden = closed;
    form.style.display = closed ? 'none' : '';
    if (more) scrollTo(0, document.body.scrollHeight);
  };
  const run = async (button, action) => {
    button.disabled = true;
    try { render(await action()); return true; } catch (e) { toast(e.message); return false; } finally { button.disabled = false; }
  };

  form.style.display = 'none';
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (await run(submit, () => api(`/tickets/${id}/messages`, { text: text.value }))) text.value = '';
  };
  close.onclick = () => {
    const go = (ok) => ok && run(close, () => api(`/tickets/${id}/close`, {}));
    if (app?.isVersionAtLeast?.('6.2')) app.showConfirm('Закрыть тикет? Писать в него больше не получится.', go);
    else go(confirm('Закрыть тикет?'));
  };

  try {
    render(ready ?? await api(`/tickets/${id}`));
  } catch (e) {
    if (current === screen) thread.replaceChildren(el('p', { className: 'muted', textContent: e.message }));
    return;
  }
  if (current !== screen) return;
  timer = setInterval(() => {
    if (!document.hidden) api(`/tickets/${id}`).then(render).catch(() => {});
  }, 5000);
}

async function news() {
  const list = el('div', {}, el('p', { className: 'muted', textContent: 'Загружаем…' }));
  const current = open('news', false, el('h1', { textContent: 'Новости' }), list);
  let nodes;
  try {
    const res = await fetch('news.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error();
    const items = await res.json();
    nodes = items.map((n) => el('article', {},
      el('small', { className: 'muted', textContent: n.date }), el('h2', { textContent: n.title }), el('p', { textContent: n.text })));
    if (!nodes.length) nodes = [el('p', { className: 'muted', textContent: 'Новостей пока нет.' })];
  } catch {
    nodes = [el('p', { className: 'muted', textContent: 'Не удалось загрузить новости.' })];
  }
  if (current === screen) list.replaceChildren(...nodes);
}

const empty = (tab) => open(tab, false, el('p', { className: 'muted', textContent: 'Здесь пока пусто.' }));

document.getElementById('tabs').onclick = (e) => {
  const tab = e.target.closest('button')?.dataset.tab;
  if (tab === 'home') home();
  else if (tab === 'news') news();
  else if (tab) empty(tab);
};

app?.ready();
app?.expand();
app?.BackButton?.onClick(home);
home();
