const app = window.Telegram?.WebApp;
const view = document.getElementById('view');
const toastBox = document.getElementById('toast');
const STATUS = { open: 'Ждёт ответа', answered: 'Есть ответ', closed: 'Закрыт' };

let screen = 0; // растёт при каждом переходе: ответы от прошлых экранов отбрасываем
let timer;
let toastTimer;
let goBack = home;
let admin = false;
let nick = null;
let showAll = true; // админ: тикеты всех игроков или только свои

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
  const open = path === '/news'; // новости видны и без Telegram
  if (!app?.initData && !open) throw new Error('Откройте приложение через бота в Telegram, чтобы работать с тикетами.');
  if (!window.API_URL) throw new Error('Сервер поддержки ещё не подключён.');
  let res;
  try {
    res = await fetch(`${window.API_URL}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(!open && { authorization: `tma ${app.initData}` }), ...(body && { 'content-type': 'application/json' }) },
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
  goBack = back || home;
  if (back) app?.BackButton?.show();
  else app?.BackButton?.hide();
  return screen;
}

const date = (sec) => new Date(sec * 1000).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// Вне Telegram системной кнопки «Назад» нет
const backLink = () => (app?.initData ? null : el('button', { className: 'plain', textContent: '← Назад', onclick: () => goBack() }));

const confirmDo = (question, action) => {
  const go = (ok) => ok && action();
  if (app?.isVersionAtLeast?.('6.2')) app.showConfirm(question, go);
  else go(confirm(question));
};

function attachment(file) {
  if (file.type === 'big') return el('p', { className: 'muted', textContent: '📎 Файл больше 20 МБ, он доступен только в чате с ботом' });
  if (file.type === 'image') {
    const img = el('img', { src: file.url, alt: 'Вложение', loading: 'lazy' });
    return el('button', { className: 'photo', onclick: () => lightbox(file.url) }, img);
  }
  if (file.type === 'video') return el('video', { src: file.url, controls: true, playsInline: true, preload: 'metadata' });
  if (file.type === 'audio') return el('audio', { src: file.url, controls: true, preload: 'metadata' });
  return el('button', {
    className: 'file', textContent: `📎 ${file.name}`,
    onclick: () => (app?.initData ? app.openLink(file.url) : window.open(file.url, '_blank', 'noopener')),
  });
}

function lightbox(url) {
  const dialog = el('dialog', { onclick: () => dialog.close(), onclose: () => dialog.remove() }, el('img', { src: url, alt: 'Вложение' }));
  document.body.append(dialog);
  dialog.showModal();
}

async function home() {
  const hero = el('section', { className: 'hero' });
  hero.innerHTML = '<svg class="coil" viewBox="0 0 320 76" aria-hidden="true"><path pathLength="1" d="M4 10h34v40a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V10h32"/></svg>';
  hero.append(
    el('h1', { textContent: 'Kipyatilnik RP' }),
    el('p', { className: 'muted', textContent: 'Проблема в игре? Создайте тикет, и поддержка ответит здесь и в чате с ботом.' }),
    el('button', { className: 'primary', textContent: 'Создать тикет', onclick: () => (nick || !app?.initData || !window.API_URL ? createScreen() : nickScreen(createScreen)) }),
  );
  if (app?.initData && window.API_URL) {
    hero.append(el('button', { className: 'nick', onclick: () => nickScreen(home) },
      el('span', { textContent: nick ? `Ваш ник: ${nick}` : 'Вы ещё не представились' }), el('u', { textContent: nick ? 'Сменить' : 'Указать ник' })));
  }
  const list = el('div', {}, el('p', { className: 'muted', textContent: 'Загружаем…' }));
  const all = admin && showAll;
  const mode = (label, value) => {
    const b = el('button', { textContent: label, onclick: () => { showAll = value; home(); } });
    b.setAttribute('aria-pressed', String(showAll === value));
    return b;
  };
  const heading = admin
    ? el('div', { className: 'switch' }, mode('Тикеты игроков', true), mode('Мои тикеты', false))
    : el('h2', { textContent: 'Мои тикеты' });
  const current = open('home', null, hero, heading, list);
  try {
    const tickets = await api(all ? '/admin/tickets' : '/tickets');
    if (current !== screen) return;
    list.replaceChildren(...(tickets.length ? tickets.map((t) =>
      el('button', { className: 'ticket', onclick: () => ticketScreen(t.id, null, all) },
        el('b', { textContent: titleOf(t) }),
        el('span', { className: `status ${t.status}`, textContent: STATUS[t.status] }),
        el('small', { textContent: `#${t.id} · ${date(t.updated_at)}${all ? ` · ${t.user_name}` : ''}` })))
      : [el('p', { className: 'muted', textContent: all ? 'Игроки пока не создавали тикетов.' : 'Пока пусто. Созданные тикеты появятся здесь.' })]));
  } catch (e) {
    if (current === screen) list.replaceChildren(el('p', { className: 'muted', textContent: e.message }));
  }
}

const titleOf = (t) => (t.nick ? `${t.nick} | ${t.subject}` : t.subject);

// next — куда вернуться после сохранения
function nickScreen(next) {
  const input = el('input', { minLength: 2, maxLength: 32, required: true, value: nick ?? '', placeholder: 'Ivan_Petrov', autocomplete: 'off', spellcheck: false });
  const submit = el('button', { className: 'primary', textContent: 'Сохранить' });
  const form = el('form', {}, el('label', {}, 'Ник в игре', input),
    el('p', { className: 'muted', textContent: 'Поддержка видит его в ваших тикетах. Сменить можно в любой момент.' }), submit);
  const current = open('home', home, backLink() ?? '', el('h1', { textContent: nick ? 'Сменить ник' : 'Как вас зовут в игре?' }), form);
  form.onsubmit = async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      ({ nick } = await api('/nick', { nick: input.value }));
      if (current === screen) next();
    } catch (err) {
      toast(err.message);
    }
    submit.disabled = false;
  };
}

function createScreen() {
  const subject = el('input', { maxLength: 100, required: true, placeholder: 'Например: пропал инвентарь' });
  const text = el('textarea', { maxLength: 2000, required: true, rows: 7, placeholder: 'Что случилось и когда' });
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
  open('home', home, backLink() ?? '', el('h1', { textContent: 'Новый тикет' }), form);
}

// Выделенная часть сообщения или null
function selectedIn(node, full) {
  const selection = getSelection();
  if (!selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!node.contains(range.startContainer) || !node.contains(range.endContainer)) return null;
  const part = selection.toString().trim();
  return part && part.length <= 1024 && part !== full && full.includes(part) ? part : null;
}

// asStaff: админ отвечает от имени поддержки
async function ticketScreen(id, ready, asStaff = false) {
  const path = `${asStaff ? '/admin' : ''}/tickets/${id}`;
  const player = asStaff ? el('p', { className: 'muted' }) : '';
  const title = el('h2');
  const status = el('span');
  const thread = el('div', { className: 'thread' }, el('p', { className: 'muted', textContent: 'Загружаем…' }));
  const text = el('textarea', { rows: 2, maxLength: 2000, required: true, placeholder: asStaff ? 'Ответ игроку' : 'Сообщение' });
  text.setAttribute('aria-label', 'Сообщение');
  const submit = el('button', { className: 'primary', textContent: 'Отправить' });
  const replyText = el('span');
  const replyBar = el('div', { className: 'replying', hidden: true }, replyText,
    el('button', { type: 'button', ariaLabel: 'Отменить ответ', textContent: '✕', onclick: () => setReply(null) }));
  const form = el('form', { className: 'composer', hidden: true }, replyBar, text, submit);
  const close = el('button', { className: 'plain', textContent: 'Закрыть тикет', hidden: true });
  const current = open('home', home, backLink() ?? '', el('div', { className: 'head' }, title, status), player, thread, form, close);
  let shown = '';
  let playerNick = '';
  let reply = null; // { id, quote } — на что отвечаем
  const messages = new Map();

  const who = (m) => {
    if (m.staff) return m.author || 'Поддержка';
    return asStaff ? playerNick || 'Игрок' : 'Вы';
  };
  const setReply = (next) => {
    reply = next;
    replyBar.hidden = !next;
    if (!next) return;
    const m = messages.get(next.id);
    replyText.textContent = `${who(m)}: ${next.quote || m.text || '📎 Вложение'}`;
    text.focus();
  };
  const jump = (target) => {
    target.scrollIntoView({ block: 'center' });
    target.classList.add('flash');
    setTimeout(() => target.classList.remove('flash'), 1200);
  };
  const bubble = (m) => {
    messages.set(m.id, m);
    const body = el('span', { className: 'text', textContent: m.text });
    const original = messages.get(m.reply_to);
    const quoted = original ? el('button', {
      className: 'quoted', textContent: `${who(original)}: ${m.quote || original.text || '📎 Вложение'}`, onclick: () => jump(original.node),
    }) : '';
    let quote = null;
    const answer = el('button', {
      className: 'answer', textContent: 'Ответить',
      // Нажатие снимает выделение, поэтому запоминаем его заранее
      onpointerdown: () => { quote = selectedIn(body, m.text); },
      onclick: () => { setReply({ id: m.id, quote }); quote = null; getSelection().removeAllRanges(); },
    });
    m.node = el('div', { className: `msg${m.staff ? ' staff' : ''}${Boolean(m.staff) === asStaff ? ' own' : ''}` },
      el('small', { textContent: `${who(m)} · ${date(m.created_at)}` }), quoted, m.file ? attachment(m.file) : '', body, answer);
    m.label = () => { answer.textContent = selectedIn(body, m.text) ? 'Ответить на выделенное' : 'Ответить'; };
    return m.node;
  };
  document.onselectionchange = () => { if (current === screen) messages.forEach((m) => m.label()); };

  const render = (t) => {
    if (current !== screen) return;
    const key = `${t.status}:${t.messages.length}`;
    if (key === shown) return;
    const more = shown !== '';
    shown = key;
    title.textContent = titleOf(t);
    status.className = `status ${t.status}`;
    status.textContent = `#${t.id} · ${STATUS[t.status]}`;
    playerNick = t.nick;
    if (asStaff) player.textContent = `Telegram: ${t.user_name} · id ${t.user_id}`;
    // Добавляем только новые сообщения, чтобы не перезагружать вложения и не прерывать видео
    if (!more) thread.replaceChildren();
    thread.append(...t.messages.slice(thread.children.length).map(bubble));
    const closed = t.status === 'closed';
    form.hidden = close.hidden = closed;
    form.style.display = closed ? 'none' : '';
    thread.classList.toggle('closed', closed);
    if (more) scrollTo(0, document.body.scrollHeight);
  };
  const run = async (button, action) => {
    button.disabled = true;
    try { render(await action()); return true; } catch (e) { toast(e.message); return false; } finally { button.disabled = false; }
  };

  form.style.display = 'none';
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (await run(submit, () => api(`${path}/messages`, { text: text.value, reply_to: reply?.id, quote: reply?.quote }))) {
      text.value = '';
      setReply(null);
    }
  };
  close.onclick = () => {
    confirmDo('Закрыть тикет? Писать в него больше не получится.', () => run(close, () => api(`${path}/close`, {})));
  };

  try {
    render(ready ?? await api(path));
  } catch (e) {
    if (current === screen) thread.replaceChildren(el('p', { className: 'muted', textContent: e.message }));
    return;
  }
  if (current !== screen) return;
  timer = setInterval(() => {
    if (!document.hidden) api(path).then(render).catch(() => {});
  }, 5000);
}

async function news() {
  const list = el('div', {}, el('p', { className: 'muted', textContent: 'Загружаем…' }));
  const add = admin ? el('button', { className: 'primary', textContent: 'Добавить новость', onclick: newsForm }) : '';
  const current = open('news', null, el('h1', { textContent: 'Новости' }), add, list);
  const render = (items) => {
    if (current !== screen) return;
    list.replaceChildren(...(items.length ? items.map((n) => el('article', {},
      el('small', { className: 'muted', textContent: date(n.created_at) }),
      el('h2', { textContent: n.title }),
      n.file ? attachment(n.file) : '',
      el('p', { textContent: n.text }),
      admin ? el('button', { className: 'plain', textContent: 'Удалить', onclick: () => remove(n) }) : ''))
      : [el('p', { className: 'muted', textContent: 'Новостей пока нет.' })]));
  };
  const remove = (n) => confirmDo(`Удалить новость «${n.title}»?`, async () => {
    try { render(await api(`/admin/news/${n.id}/delete`, {})); } catch (e) { toast(e.message); }
  });
  try {
    render(await api('/news'));
  } catch (e) {
    if (current === screen) list.replaceChildren(el('p', { className: 'muted', textContent: e.message }));
  }
}

function newsForm() {
  const title = el('input', { maxLength: 100, required: true });
  const text = el('textarea', { maxLength: 3500, required: true, rows: 8 });
  const submit = el('button', { className: 'primary', textContent: 'Опубликовать' });
  const form = el('form', {}, el('label', {}, 'Заголовок', title), el('label', {}, 'Текст', text), submit,
    el('p', { className: 'muted', textContent: 'Новость с фото или видео можно опубликовать в чате с ботом командой /news.' }));
  const current = open('news', news, backLink() ?? '', el('h1', { textContent: 'Новая новость' }), form);
  form.onsubmit = async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      await api('/admin/news', { title: title.value, text: text.value });
      if (current === screen) news();
    } catch (err) {
      toast(err.message);
    }
    submit.disabled = false;
  };
}

const empty = (tab) => open(tab, null, el('p', { className: 'muted', textContent: 'Здесь пока пусто.' }));

document.getElementById('tabs').onclick = (e) => {
  const tab = e.target.closest('button')?.dataset.tab;
  if (tab === 'home') home();
  else if (tab === 'news') news();
  else if (tab) empty(tab);
};

async function start() {
  const current = screen;
  if (app?.initData && window.API_URL) {
    try { ({ admin, nick } = await api('/me')); } catch { /* ошибку покажет сам экран */ }
  }
  if (current === screen) home(); // пока ждали, могли открыть другую вкладку
}

app?.ready();
app?.expand();
app?.BackButton?.onClick(() => goBack());
start();
