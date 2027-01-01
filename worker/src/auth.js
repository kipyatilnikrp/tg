const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function hmac(key, text) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(text));
}

export const hmacHex = async (key, text) => hex(await hmac(enc.encode(key), text));

export function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Секрет вебхука выводится из токена; то же значение считает deploy.yml
export async function webhookSecret(token) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(`webhook:${token}`)));
}

// Проверка подписи Telegram: https://core.telegram.org/bots/webapps
export async function verifyInitData(initData, token, maxAge = 86400) {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const expected = hex(await hmac(await hmac(enc.encode('WebAppData'), token), check));
  if (!safeEqual(expected, hash)) return null;
  const age = Date.now() / 1000 - Number(params.get('auth_date'));
  if (!(age < maxAge)) return null;
  try {
    const user = JSON.parse(params.get('user'));
    return Number.isSafeInteger(user?.id) ? user : null;
  } catch {
    return null;
  }
}
