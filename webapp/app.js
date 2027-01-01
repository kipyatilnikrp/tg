import { translator } from './fill.js';
import { APP } from './texts.js';

const tx = translator(APP);
const app = window.Telegram?.WebApp;
const view = document.getElementById('view');
const toastBox = document.getElementById('toast');
const STATUS = { open: tx('statusOpen'), answered: tx('statusAnswered'), closed: tx('statusClosed') };

let screen = 0; // растёт при каждом переходе: ответы от прошлых экранов отбрасываем
let timer;
let toastTimer;
let goBack = ticketsScreen;
let admin = false;
let nick = null;
let username = null;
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
  if (!app?.initData && !open) throw new Error(tx('errorOpenInTelegram'));
  if (!window.API_URL) throw new Error(tx('errorNoServer'));
  let res;
  try {
    res = await fetch(`${window.API_URL}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(!open && { authorization: `tma ${app.initData}` }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error(tx('errorOffline'));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || tx('errorServer'));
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
  goBack = back || ticketsScreen;
  if (back) app?.BackButton?.show();
  else app?.BackButton?.hide();
  return screen;
}

const date = (sec) => new Date(sec * 1000).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// Вне Telegram системной кнопки «Назад» нет
const backLink = () => (app?.initData ? null : el('button', { className: 'plain', textContent: tx('back'), onclick: () => goBack() }));

const confirmDo = (question, action) => {
  const go = (ok) => ok && action();
  if (app?.isVersionAtLeast?.('6.2')) app.showConfirm(question, go);
  else go(confirm(question));
};

function attachment(file) {
  if (file.type === 'big') return el('p', { className: 'muted', textContent: tx('fileTooBig') });
  if (file.type === 'image') {
    const img = el('img', { src: file.url, alt: tx('file'), loading: 'lazy' });
    return el('button', { className: 'photo', onclick: () => lightbox(file.url) }, img);
  }
  if (file.type === 'video') return el('video', { src: file.url, controls: true, playsInline: true, preload: 'metadata' });
  if (file.type === 'audio') return el('audio', { src: file.url, controls: true, preload: 'metadata' });
  return el('button', {
    className: 'file', textContent: tx('fileName', { name: file.name }),
    onclick: () => openUrl(file.url),
  });
}

const openUrl = (url) => {
  if (!app?.initData) window.open(url, '_blank', 'noopener');
  else if (url.startsWith('https://t.me/')) app.openTelegramLink(url);
  else app.openLink(url);
};

// Обычный текст, в котором адреса становятся ссылками
const withLinks = (text) => text.split(/(https?:\/\/[^\s<>"]*[^\s<>"().,!?:;])/).map((part, i) => (i % 2
  ? el('a', { href: part, textContent: part, onclick: (e) => { e.preventDefault(); openUrl(part); } })
  : part));

function lightbox(url) {
  const dialog = el('dialog', { onclick: () => dialog.close(), onclose: () => dialog.remove() }, el('img', { src: url, alt: tx('file') }));
  document.body.append(dialog);
  dialog.showModal();
}

// Пока пустая: содержимое добавляется аргументами open(...)
function home() {
  open('home', null);
}

// Юзернейм, а если его нет — имя в Telegram
const telegramOf = (t) => (t.username ? `@${t.username}` : t.user_name);

async function ticketsScreen() {
  const hero = el('section', { className: 'hero' });
  hero.innerHTML = '<svg class="coil" viewBox="0 0 320 76" aria-hidden="true"><path pathLength="1" d="M4 10h34v40a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V24a14 14 0 0 1 28 0v26a14 14 0 0 0 28 0V10h32"/></svg>';
  hero.append(
    el('h1', { textContent: tx('ticketsTitle') }),
    el('p', { className: 'muted', textContent: tx('ticketsText') }),
    el('button', { className: 'primary', textContent: tx('createButton'), onclick: () => (nick || !app?.initData || !window.API_URL ? createScreen() : nickScreen(createScreen)) }),
  );
  const named = username ? tx('yourNick', { nick, username: `@${username}` }) : tx('yourNickOnly', { nick });
  const yourNick = nick ? named : tx('noNick');
  if (app?.initData && window.API_URL) {
    hero.append(el('button', { className: 'nick', onclick: () => nickScreen(ticketsScreen) },
      el('span', { textContent: yourNick }), el('u', { textContent: nick ? tx('changeNick') : tx('setNick') })));
  }
  const list = el('div', {}, el('p', { className: 'muted', textContent: tx('loading') }));
  const all = admin && showAll;
  const mode = (label, value) => {
    const b = el('button', { textContent: label, onclick: () => { showAll = value; ticketsScreen(); } });
    b.setAttribute('aria-pressed', String(showAll === value));
    return b;
  };
  const heading = admin
    ? el('div', { className: 'switch' }, mode(tx('playersTickets'), true), mode(tx('myTickets'), false))
    : el('h2', { textContent: tx('myTickets') });
  const current = open('tickets', null, hero, heading, list);
  try {
    const tickets = await api(all ? '/admin/tickets' : '/tickets');
    if (current !== screen) return;
    list.replaceChildren(...(tickets.length ? tickets.map((t) =>
      el('button', { className: 'ticket', onclick: () => ticketScreen(t.id, null, all) },
        el('b', { textContent: titleOf(t) }),
        el('span', { className: `status ${t.status}`, textContent: STATUS[t.status] }),
        el('small', { textContent: `#${t.id} · ${date(t.updated_at)}${all ? ` · ${telegramOf(t)}` : ''}` })))
      : [el('p', { className: 'muted', textContent: all ? tx('noPlayersTickets') : tx('noTickets') })]));
  } catch (e) {
    if (current === screen) list.replaceChildren(el('p', { className: 'muted', textContent: e.message }));
  }
}

const titleOf = (t) => (t.nick ? tx('title', { nick: t.nick, subject: t.subject }) : t.subject);

// next — куда вернуться после сохранения
function nickScreen(next) {
  const input = el('input', { minLength: 2, maxLength: 32, required: true, value: nick ?? '', placeholder: tx('nickExample'), autocomplete: 'off', spellcheck: false });
  const submit = el('button', { className: 'primary', textContent: tx('save') });
  const form = el('form', {}, el('label', {}, tx('nickLabel'), input),
    el('p', { className: 'muted', textContent: tx('nickHint') }), submit);
  const current = open('tickets', ticketsScreen, backLink() ?? '', el('h1', { textContent: nick ? tx('nickTitle') : tx('nickTitleFirst') }), form);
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
  const subject = el('input', { maxLength: 100, required: true, placeholder: tx('subjectExample') });
  const text = el('textarea', { maxLength: 2000, required: true, rows: 7, placeholder: tx('textExample') });
  const submit = el('button', { className: 'primary', textContent: tx('createButton') });
  const form = el('form', {}, el('label', {}, tx('subjectLabel'), subject), el('label', {}, tx('textLabel'), text), submit);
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
  open('tickets', ticketsScreen, backLink() ?? '', el('h1', { textContent: tx('newTitle') }), form);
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
  const thread = el('div', { className: 'thread' }, el('p', { className: 'muted', textContent: tx('loading') }));
  const text = el('textarea', { rows: 2, maxLength: 2000, required: true, placeholder: asStaff ? tx('answerHint') : tx('messageHint') });
  text.setAttribute('aria-label', tx('messageHint'));
  const submit = el('button', { className: 'primary', textContent: tx('send') });
  const replyText = el('span');
  const replyBar = el('div', { className: 'replying', hidden: true }, replyText,
    el('button', { type: 'button', ariaLabel: tx('cancelReply'), textContent: '✕', onclick: () => setReply(null) }));
  const form = el('form', { className: 'composer', hidden: true }, replyBar, text, submit);
  const close = el('button', { className: 'plain', textContent: tx('closeTicket'), hidden: true });
  const current = open('tickets', ticketsScreen, backLink() ?? '', el('div', { className: 'head' }, title, status), player, thread, form, close);
  let shown = '';
  let playerName = '';
  let reply = null; // { id, quote } — на что отвечаем
  const messages = new Map();

  const who = (m) => {
    if (m.staff) return m.author || tx('support');
    return asStaff ? playerName : tx('you');
  };
  const setReply = (next) => {
    reply = next;
    replyBar.hidden = !next;
    if (!next) return;
    const m = messages.get(next.id);
    replyText.textContent = `${who(m)}: ${next.quote || m.text || tx('file')}`;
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
      className: 'quoted', textContent: `${who(original)}: ${m.quote || original.text || tx('file')}`, onclick: () => jump(original.node),
    }) : '';
    let quote = null;
    const answer = el('button', {
      className: 'answer', textContent: tx('reply'),
      // Нажатие снимает выделение, поэтому запоминаем его заранее
      onpointerdown: () => { quote = selectedIn(body, m.text); },
      onclick: () => { setReply({ id: m.id, quote }); quote = null; getSelection().removeAllRanges(); },
    });
    m.node = el('div', { className: `msg${m.staff ? ' staff' : ''}${Boolean(m.staff) === asStaff ? ' own' : ''}` },
      el('small', { textContent: `${who(m)} · ${date(m.created_at)}` }), quoted, m.file ? attachment(m.file) : '', body, answer);
    m.label = () => { answer.textContent = selectedIn(body, m.text) ? tx('replyToSelected') : tx('reply'); };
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
    if (asStaff) {
      const telegram = telegramOf(t);
      playerName = t.nick ? tx('playerName', { nick: t.nick, telegram }) : telegram;
      player.textContent = tx('playerInfo', { nick: t.nick || tx('nickUnknown'), telegram, user: t.user_id });
    }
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
    confirmDo(tx('closeQuestion'), () => run(close, () => api(`${path}/close`, {})));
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
  const list = el('div', {}, el('p', { className: 'muted', textContent: tx('loading') }));
  const add = admin ? el('button', { className: 'primary', textContent: tx('addNews'), onclick: newsForm }) : '';
  const current = open('news', null, el('h1', { textContent: tx('newsTitle') }), add, list);
  const render = (items) => {
    if (current !== screen) return;
    list.replaceChildren(...(items.length ? items.map((n) => el('article', {},
      el('small', { className: 'muted', textContent: date(n.created_at) }),
      ...n.images.map((url) => attachment({ type: 'image', url })),
      n.video ? attachment({ type: 'video', url: n.video }) : '',
      n.text ? el('p', {}, ...withLinks(n.text)) : '',
      n.link ? el('button', { className: 'plain', textContent: tx('watchInTelegram'), onclick: () => openUrl(n.link) }) : '',
      admin && n.own ? el('button', { className: 'plain', textContent: tx('deleteNews'), onclick: () => remove(n) }) : ''))
      : [el('p', { className: 'muted', textContent: tx('noNews') })]));
  };
  const remove = (n) => confirmDo(tx('deleteNewsQuestion'), async () => {
    try { render(await api(`/admin/news/${n.id}/delete`, {})); } catch (e) { toast(e.message); }
  });
  try {
    render(await api('/news'));
  } catch (e) {
    if (current === screen) list.replaceChildren(el('p', { className: 'muted', textContent: e.message }));
  }
}

const MAX_PHOTOS = 5;

// Уменьшает фото до 1600 px и возвращает JPEG в base64
async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // JPEG не умеет прозрачность
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
}

function newsForm() {
  const photos = []; // base64
  const text = el('textarea', { maxLength: 3500, rows: 8 });
  const shown = el('div', { className: 'photos' });
  const input = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const add = el('button', { type: 'button', className: 'plain', textContent: tx('addPhotos'), onclick: () => input.click() });
  const submit = el('button', { className: 'primary', textContent: tx('publish'), disabled: true });
  const form = el('form', {}, el('label', {}, tx('newsTextLabel'), text), shown, input, add, submit,
    el('p', { className: 'muted', textContent: tx('newsHint') }));
  const current = open('news', news, backLink() ?? '', el('h1', { textContent: tx('newNewsTitle') }), form);

  const update = () => {
    submit.disabled = !text.value.trim() && !photos.length;
    add.hidden = photos.length >= MAX_PHOTOS;
  };
  text.oninput = update;
  input.onchange = async () => {
    const files = [...input.files];
    input.value = ''; // иначе то же фото нельзя выбрать снова
    for (const file of files) {
      if (photos.length >= MAX_PHOTOS) { toast(tx('tooManyPhotos', { max: MAX_PHOTOS })); break; }
      let photo;
      try { photo = { data: await shrink(file) }; } catch { toast(tx('badPhoto')); continue; }
      photos.push(photo);
      const url = URL.createObjectURL(file);
      const item = el('button', {
        type: 'button', ariaLabel: tx('removePhoto'), title: tx('removePhoto'),
        onclick: () => { photos.splice(photos.indexOf(photo), 1); item.remove(); update(); },
      }, el('img', { src: url, alt: '', onload: () => URL.revokeObjectURL(url) }));
      shown.append(item);
      update();
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    submit.disabled = true;
    submit.textContent = tx('publishing');
    try {
      await api('/admin/news', { text: text.value, photos: photos.map((p) => p.data) });
      if (current === screen) news();
    } catch (err) {
      toast(err.message);
    }
    submit.textContent = tx('publish');
    update();
  };
}

const empty = (tab) => open(tab, null, el('p', { className: 'muted', textContent: tx('emptyTab') }));

document.title = tx('appTitle');
document.querySelector('[data-tab=tickets] span').textContent = tx('tabTickets');
document.querySelector('[data-tab=home] span').textContent = tx('tabHome');
document.querySelector('[data-tab=news] span').textContent = tx('tabNews');

document.getElementById('tabs').onclick = (e) => {
  const tab = e.target.closest('button')?.dataset.tab;
  if (tab === 'tickets') ticketsScreen();
  else if (tab === 'home') home();
  else if (tab === 'news') news();
  else if (tab) empty(tab);
};

async function start() {
  const current = screen;
  if (app?.initData && window.API_URL) {
    try { ({ admin, nick, username } = await api('/me')); } catch { /* ошибку покажет сам экран */ }
  }
  if (current === screen) ticketsScreen(); // пока ждали, могли открыть другую вкладку
}

app?.ready();
app?.expand();
app?.BackButton?.onClick(() => goBack());
start();
