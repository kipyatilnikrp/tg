// Поддельные GitHub API (/gh) и опубликованный сайт (/site) для e2e: каждый коммит — полный снимок файлов
import { createHash } from 'node:crypto';

const CHANNEL = [{
  id: 50, date: '2026-01-02T00:00:00+00:00', images: [], video: true, url: 'https://t.me/kanal/5',
  html: 'Канал &amp; &lt;b&gt;<br>чат <a href="https://t.me/x" target="_blank">t.me/x</a> <a href="https://e.com/?a=1&amp;b=2" target="_blank"><b>тут</b></a> <a href="https://t.me/nick" target="_blank">@nick</a>',
}];
const START = [
  { id: 1, date: '2999-01-01T00:00:00Z', text: 'Отложенная', images: ['posts/later.jpg'] },
  { id: 2, date: '2026-01-03T00:00:00Z', text: 'С сайта', images: ['posts/old.jpg', '../x.jpg', 'https://evil/x.jpg'] },
];
const published = new Map([['posts/old.jpg', Buffer.from('old')], ['posts/later.jpg', Buffer.from('later')], ['news.json', Buffer.from(JSON.stringify(CHANNEL))]]);
const objects = new Map(); // sha → содержимое: blob, дерево или коммит
const put = (value) => {
  const sha = createHash('sha1').update(String(objects.size)).digest('hex');
  objects.set(sha, value);
  return sha;
};
const commit = (files, parent) => put({ tree: put(files), parent });
let head = commit(new Map([...published, ['posts.json', Buffer.from(JSON.stringify(START))]]), null);
let race = null;
let key = 'key';
const filesAt = (sha) => objects.get(objects.get(sha).tree);

const routes = {
  'GET /git/ref/heads/main': () => ({ object: { sha: head } }),
  'POST /git/blobs': (b) => ({ sha: put(Buffer.from(b.content, b.encoding)) }),
  'POST /git/trees': (b) => {
    const files = new Map(objects.get(b.base_tree));
    for (const { path, sha, content } of b.tree) {
      if (sha === null) { if (!files.delete(path)) return null; } else files.set(path, sha ? objects.get(sha) : Buffer.from(content));
    }
    return { sha: put(files) };
  },
  'POST /git/commits': (b) => ({ sha: put({ tree: b.tree, parent: b.parents[0] }) }),
  'PATCH /git/refs/heads/main': (b) => {
    if (race) {
      const files = new Map(filesAt(head));
      files.set('posts.json', Buffer.from(JSON.stringify([...site.posts(), race])));
      race = null;
      head = commit(files, head);
    }
    if (objects.get(b.sha).parent !== head) return null;
    head = b.sha;
    return {};
  },
};

async function reply(req, res) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const end = (status, body) => { res.statusCode = status; res.end(body); };
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/site/')) {
    const file = published.get(url.pathname.slice(6));
    if (!file) return end(404);
    if (!req.headers.range) return end(200, file);
    res.setHeader('content-range', `bytes 0-1/${file.length}`);
    return end(206, file.subarray(0, 2));
  }
  if (req.headers.authorization !== `Bearer ${key}` || !req.headers['user-agent']) return end(401, '{}');
  const path = url.pathname.replace('/gh/repos/kipyatilnikrp/site', '');
  if (path.startsWith('/contents/')) {
    const ref = url.searchParams.get('ref');
    const files = filesAt(ref === 'main' ? head : ref);
    if (path === '/contents/posts') return end(200, JSON.stringify([...files.keys()].filter((p) => p.startsWith('posts/')).map((p) => ({ path: p }))));
    const file = files.get(path.slice(10));
    return file ? end(200, file) : end(404, '{}');
  }
  if (req.method === 'GET' && path.startsWith('/git/commits/')) return end(200, JSON.stringify({ tree: { sha: objects.get(path.slice(13)).tree } }));
  const result = routes[`${req.method} ${path}`]?.(raw && JSON.parse(raw));
  return result ? end(200, JSON.stringify(result)) : end(422, '{}');
}

export const site = {
  handle(req, res) {
    if (!/^\/(gh|site)\//.test(req.url)) return false;
    reply(req, res);
    return true;
  },
  files: () => filesAt(head),
  posts: () => JSON.parse(filesAt(head).get('posts.json')),
  raceOnce: (post) => { race = post; },
  revoke: () => { key = 'другой'; },
};
