// Репозиторий сайта. Новости хранятся там: posts.json и файлы в posts/, их же меняет админка сайта.
import { UserError } from './tickets.js';
import { tx } from './texts.js';

const FILE = 'posts.json';
const BRANCH = 'main';

async function github(env, path, { raw, ...options } = {}) {
  const res = await fetch(`${env.GH_API}/repos/${env.SITE_REPO}${path}`, {
    ...options,
    headers: {
      accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      authorization: `Bearer ${env.SITE_TOKEN}`,
      'user-agent': 'tg-bot',
    },
  });
  if (!res.ok) {
    console.error('GitHub', options.method ?? 'GET', path, res.status);
    throw Object.assign(new Error(`GitHub ${res.status}`), { status: res.status });
  }
  return res;
}
const json = async (env, path, method, body) =>
  (await github(env, path, { method, body: typeof body === 'string' ? body : body && JSON.stringify(body) })).json();

const readPosts = async (env, ref) => (await github(env, `/contents/${FILE}?ref=${ref}`, { raw: true })).json();

const fromSite = async (env, file) => {
  const res = await fetch(new URL(file, env.SITE_URL));
  if (!res.ok) throw new Error(`${file}: ${res.status}`);
  return res.json();
};

// С ключом новости видны сразу, без него — когда обновится сам сайт
export const sitePosts = (env) => (env.SITE_TOKEN ? readPosts(env, BRANCH) : fromSite(env, FILE));
// Посты из Telegram-канала сайт собирает сам, в репозитории их нет
export const channelPosts = (env) => fromSite(env, 'news.json').catch((e) => { console.error(e.message); return []; });

// Только что добавленный файл появляется на сайте через 1–2 минуты, до этого берём его из репозитория
export async function siteFile(env, path, range) {
  const res = await fetch(new URL(path, env.SITE_URL), { headers: range ? { range } : {} });
  if (res.ok || !env.SITE_TOKEN) return res;
  await res.body?.cancel();
  return github(env, `/contents/${path}?ref=${BRANCH}`, { raw: true }).catch(() => new Response(null, { status: 404 }));
}

// Меняет posts.json и файлы одним коммитом: новость не окажется на сайте без картинки.
// change(posts) возвращает { posts, remove: [пути] }. files — [{ path, base64 }]
export async function changeSite(env, message, files, change) {
  if (!env.SITE_TOKEN) throw new UserError(tx('errorSiteKey'), 503);
  try {
    const added = [];
    for (const { path, base64 } of files) {
      // base64 не требует экранирования, а JSON.stringify на больших файлах тратит лимит процессора
      const { sha } = await json(env, '/git/blobs', 'POST', `{"encoding":"base64","content":"${base64}"}`);
      added.push({ path, mode: '100644', type: 'blob', sha });
    }
    for (let attempt = 1; ; attempt++) {
      const head = (await json(env, `/git/ref/heads/${BRANCH}`)).object.sha;
      const { posts, remove = [] } = change(await readPosts(env, head));
      const removed = [];
      if (remove.length) {
        // Удаление несуществующего файла GitHub считает ошибкой
        const present = (await json(env, `/contents/posts?ref=${head}`)).map((f) => f.path);
        removed.push(...remove.filter((p) => present.includes(p)).map((path) => ({ path, mode: '100644', type: 'blob', sha: null })));
      }
      const tree = await json(env, '/git/trees', 'POST', {
        base_tree: (await json(env, `/git/commits/${head}`)).tree.sha,
        tree: [...added, ...removed, { path: FILE, mode: '100644', type: 'blob', content: JSON.stringify(posts, null, 1) }],
      });
      const commit = await json(env, '/git/commits', 'POST', { message, tree: tree.sha, parents: [head] });
      try {
        await json(env, `/git/refs/heads/${BRANCH}`, 'PATCH', { sha: commit.sha });
        return posts;
      } catch (e) {
        // Пока готовили коммит, в репозиторий записал кто-то ещё: повторяем на свежих данных
        if (attempt === 4 || ![409, 422].includes(e.status)) throw e;
      }
    }
  } catch (e) {
    if (e instanceof UserError) throw e;
    console.error(e.stack);
    throw new UserError([401, 403, 404].includes(e.status) ? tx('errorSiteKey') : tx('errorSite'), 502);
  }
}
