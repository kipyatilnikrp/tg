// Новости общие с сайтом: отсюда их читает приложение, сюда публикуют админы.
import { Buffer } from 'node:buffer';
import { changeSite, channelPosts, siteFile, sitePosts } from './site.js';
import { tg } from './telegram.js';
import { tx } from './texts.js';
import { UserError, clean } from './tickets.js';

export const NEWS_LIMITS = { text: 3500, photos: 5, photoSize: 4_000_000, fileMb: 10 };
const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
};
const PATH = /^(?:posts|news)\/[\w-]+\.(\w+)$/;
const typeOf = (path) => TYPES[typeof path === 'string' ? path.match(PATH)?.[1].toLowerCase() : ''];
const isType = (path, kind) => Boolean(typeOf(path)?.startsWith(kind));

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&amp;': '&' };
// Посты канала сайт хранит разметкой, приложение показывает только текст
const plain = (html) => html
  .replace(/<br>/g, '\n')
  .replace(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g, (_, url, label) => {
    const text = label.replace(/<[^>]*>/g, '');
    if (text.startsWith('@')) return text;
    return url.includes(text) ? url : `${text} (${url})`;
  })
  .replace(/<[^>]*>/g, '')
  .replace(/&(?:lt|gt|quot|#x27|amp);/g, (x) => ENTITIES[x]);

const normalize = (post, own) => ({
  id: post.id,
  own, // посты канала удаляются только в канале
  time: Date.parse(post.date),
  text: typeof post.text === 'string' ? post.text : plain(String(post.html ?? '')),
  images: (Array.isArray(post.images) ? post.images : []).filter((p) => isType(p, 'image')),
  video: isType(post.video, 'video') ? post.video : null,
  // Видео из канала сайт не скачивает, есть только ссылка
  link: post.video === true && /^https:\/\/t\.me\//.test(post.url) ? post.url : null,
});

let cache = { at: 0, own: [], channel: [] };

async function load(env, maxAge = Number(env.NEWS_CACHE)) {
  if (Date.now() - cache.at > maxAge * 1000) {
    try {
      const [own, channel] = await Promise.all([sitePosts(env), channelPosts(env)]);
      cache = { at: Date.now(), own, channel };
    } catch (e) {
      console.error(e.message);
      // Связи с сайтом нет: показываем то, что успели получить раньше
      if (!cache.at) throw new UserError(tx('errorNewsLoad'), 502);
    }
  }
  return [...cache.own.map((p) => normalize(p, true)), ...cache.channel.map((p) => normalize(p, false))]
    .filter((p) => p.time <= Date.now()) // отложенные на сайте ещё не показываем
    .sort((a, b) => b.time - a.time)
    .slice(0, 50);
}

export async function listNews(env, origin) {
  const link = (path) => `${origin}/news/${path}`;
  return (await load(env)).map(({ time, images, video, ...post }) =>
    ({ ...post, created_at: Math.floor(time / 1000), images: images.map(link), video: video && link(video) }));
}

// Отдаём только файлы опубликованных новостей
export async function serveNewsFile(request, env, path) {
  const shown = (posts) => posts.some((p) => p.video === path || p.images.includes(path));
  if (!typeOf(path) || !(shown(await load(env)) || shown(await load(env, 3)))) return new Response('Not found', { status: 404 });
  const res = await siteFile(env, path, request.headers.get('range'));
  if (!res.ok) return new Response('Not found', { status: 404 });
  const headers = new Headers({
    'content-type': typeOf(path),
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'",
    'cache-control': 'public, max-age=3600',
  });
  for (const name of ['content-range', 'accept-ranges']) if (res.headers.has(name)) headers.set(name, res.headers.get(name));
  return new Response(res.body, { status: res.status, headers });
}

const badFile = () => new UserError(tx('errorNewsFile', { max: NEWS_LIMITS.fileMb }));

// Фото из приложения: JPEG в base64
export function photosFromApp(photos = []) {
  if (!Array.isArray(photos) || photos.length > NEWS_LIMITS.photos) throw new UserError(tx('errorNewsPhotos', { max: NEWS_LIMITS.photos }));
  return photos.map((base64) => {
    if (typeof base64 !== 'string' || base64.length > NEWS_LIMITS.photoSize || !/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw badFile();
    return { extension: 'jpg', base64 };
  });
}

// Фото или видео, присланное боту
export async function mediaFromChat(env, file) {
  if (!file) return [];
  const extension = Object.keys(TYPES).find((x) => TYPES[x] === file.mime);
  if (!extension || file.kind === 'video_note' || file.size > NEWS_LIMITS.fileMb * 1024 * 1024) throw badFile();
  const info = await tg(env, 'getFile', { file_id: file.id });
  const res = info?.file_path && await fetch(`${env.TG_API}/file/bot${env.BOT_TOKEN}/${info.file_path}`);
  if (!res?.ok) throw new UserError(tx('errorUnknown'), 502);
  return [{ extension, base64: Buffer.from(await res.arrayBuffer()).toString('base64') }];
}

const withPaths = (media) => media.map(({ extension, base64 }, i) => ({ path: `posts/${Date.now()}-${i}.${extension}`, base64 }));
const attach = (post, files) => {
  const video = files.find((f) => isType(f.path, 'video'))?.path;
  if (video && post.video) throw badFile();
  return { ...post, images: [...(post.images ?? []), ...files.map((f) => f.path).filter((p) => isType(p, 'image'))], ...(video && { video }) };
};

async function change(env, message, files, update) {
  const own = await changeSite(env, message, files, update);
  cache = { ...cache, own };
}

export async function addNews(env, text, media) {
  text = clean(text, NEWS_LIMITS.text, tx('fieldText'), media.length > 0);
  const files = withPaths(media);
  const id = Date.now();
  const post = attach({ id, date: new Date(id).toISOString(), text, images: [] }, files);
  await change(env, 'новая новость', files, (posts) => ({ posts: [post, ...posts] }));
  return id;
}

const find = (posts, id) => {
  const post = posts.find((p) => p.id === id);
  if (!post) throw new UserError(tx('errorNewsGone'), 404);
  return post;
};

// Остальные фото альбома
export async function addToNews(env, id, media) {
  const files = withPaths(media);
  await change(env, 'фото к новости', files, (posts) => {
    const updated = attach(find(posts, id), files);
    return { posts: posts.map((p) => (p.id === id ? updated : p)) };
  });
}

export const deleteNews = (env, id) => change(env, 'удалить новость', [], (posts) => {
  const post = find(posts, id);
  return {
    posts: posts.filter((p) => p !== post),
    remove: [...(post.images ?? []), post.video].filter((p) => typeOf(p) && p.startsWith('posts/')),
  };
});
