import { hmacHex, safeEqual } from './auth.js';
import { safeLine } from './sanitize.js';
import { tg } from './telegram.js';
import { tx } from './texts.js';

const MAX = 20 * 1024 * 1024; // больше бот скачать не может: ограничение Telegram
const MIME = { photo: 'image/jpeg', video: 'video/mp4', animation: 'video/mp4', video_note: 'video/mp4', voice: 'audio/ogg', audio: 'audio/mpeg' };
// Только эти типы открываются прямо в приложении, остальное отдаётся на скачивание
const INLINE = /^(image\/(jpeg|png|gif|webp)|video\/(mp4|webm|quicktime)|audio\/(ogg|mpeg|mp4|x-m4a|aac|wav))$/;

export function extractFile(m) {
  if (m.photo?.length) {
    const p = m.photo.at(-1);
    return { id: p.file_id, kind: 'photo', mime: MIME.photo, size: p.file_size ?? 0 };
  }
  // У GIF Telegram заполняет и animation, и document, поэтому document последний
  for (const kind of ['video', 'animation', 'video_note', 'voice', 'audio', 'document']) {
    const f = m[kind];
    if (f) return { id: f.file_id, kind, name: f.file_name, mime: f.mime_type ?? MIME[kind] ?? '', size: f.file_size ?? 0 };
  }
  return null;
}

const sign = (env, path, exp) => hmacHex(env.BOT_TOKEN, `file:${path}:${exp}`);

// Временная подписанная ссылка: теги <img> и <video> не умеют передавать заголовок авторизации
export async function fileView(env, origin, table, id, raw) {
  if (!raw) return null;
  const file = JSON.parse(raw);
  const view = { type: INLINE.test(file.mime) ? file.mime.split('/')[0] : 'file', name: safeLine(file.name ?? '') || tx('fileNoName') };
  if (file.size > MAX) return { ...view, type: 'big' };
  const exp = (Math.floor(Date.now() / 3600000) + 2) * 3600;
  const path = `${table}/${id}`;
  return { ...view, url: `${origin}/files/${path}?e=${exp}&s=${await sign(env, path, exp)}` };
}

export async function serveFile(request, env, url) {
  const match = url.pathname.match(/^\/files\/((messages|news)\/(\d{1,15}))$/);
  const exp = Number(url.searchParams.get('e'));
  if (!match || !(exp > Date.now() / 1000)
    || !safeEqual(url.searchParams.get('s') ?? '', await sign(env, match[1], exp))) {
    return new Response('Forbidden', { status: 403 });
  }
  const row = await env.DB.prepare(`SELECT file FROM ${match[2]} WHERE id = ?`).bind(Number(match[3])).first();
  if (!row?.file) return new Response('Not found', { status: 404 });
  const file = JSON.parse(row.file);
  const info = await tg(env, 'getFile', { file_id: file.id });
  if (!info?.file_path) return new Response('Not found', { status: 404 });
  const upstream = await fetch(`${env.TG_API}/file/bot${env.BOT_TOKEN}/${info.file_path}`);
  if (!upstream.ok) return new Response('Bad gateway', { status: 502 });

  const inline = INLINE.test(file.mime);
  const headers = {
    'content-type': inline ? file.mime : 'application/octet-stream',
    'content-disposition': inline ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(safeLine(file.name ?? '') || 'file').replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'",
    'cache-control': 'private, max-age=3600',
    'accept-ranges': 'bytes',
  };
  // Без ответов на Range видео не проигрывается на iPhone
  const range = request.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/);
  if (!range || (!range[1] && !range[2])) return new Response(upstream.body, { headers });
  const data = await upstream.arrayBuffer();
  const start = range[1] ? Number(range[1]) : Math.max(0, data.byteLength - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), data.byteLength - 1) : data.byteLength - 1;
  if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${data.byteLength}` } });
  return new Response(data.slice(start, end + 1), {
    status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${data.byteLength}` },
  });
}
