// Быстрая проверка перед публикацией: тексты не сломаны, в коде нет опасных мест.
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const problems = [];

let texts;
try {
  texts = await import(new URL('webapp/texts.js', root));
} catch (e) {
  console.log(`::error file=webapp/texts.js::Файл с текстами не читается: ${e.message}. Проверьте, что у каждого текста есть обе кавычки \` и запятая в конце.`);
  process.exit(1);
}

// Какие тексты и с какими значениями использует код: tx('ключ', { значения })
function checkTexts(name, dict, files) {
  const used = new Map();
  for (const file of files) {
    const code = read(file);
    for (const call of code.matchAll(/\btx\('(\w+)'/g)) {
      const key = call[1];
      const args = code.slice(call.index + call[0].length).match(/^, \{ (.*?) \}\)/)?.[1] ?? '';
      const names = args.split(/, (?=\w+(?::|,|$)|\.\.\.)/).map((x) => x.split(':')[0].trim());
      if (names.includes('...statusOf(ticket)') || names.includes('...statusOf(t)')) names.push('icon', 'status');
      const before = used.get(key);
      used.set(key, before ? before.filter((x) => names.includes(x)) : names);
    }
  }
  for (const [key, names] of used) {
    if (typeof dict[key] !== 'string') { problems.push(`${name}.${key}: текст пропал из файла или назван иначе`); continue; }
    if (!dict[key].trim()) problems.push(`${name}.${key}: текст пустой`);
    for (const [, mark] of dict[key].matchAll(/\{([^{}]*)\}/g)) {
      if (mark !== 'project' && !names.includes(mark)) problems.push(`${name}.${key}: бот не знает, что подставить вместо {${mark}}`);
    }
  }
  for (const key of Object.keys(dict)) if (!used.has(key)) problems.push(`${name}.${key}: такого текста в коде нет, проверьте название`);
}

const server = readdirSync(new URL('worker/src', root)).map((f) => `worker/src/${f}`);
checkTexts('BOT', texts.BOT, [...server, 'worker/scripts/telegram-menu.mjs']);
checkTexts('APP', texts.APP, ['webapp/app.js']);

const { BOT } = texts;
const keys = ['keyNew', 'keyList', 'keyNick', 'keyStaff', 'keyNews'].map((k) => BOT[k]);
if (new Set(keys).size !== keys.length) problems.push('BOT: кнопки под полем ввода должны называться по-разному');
// Ограничения Telegram
if (BOT.inputHint?.length > 64) problems.push('BOT.inputHint: не больше 64 символов');
for (const [key, value] of Object.entries(BOT)) {
  if (value.length > 1500) problems.push(`BOT.${key}: текст длиннее 1500 символов, сообщение может не отправиться`);
}

// SQL: значения только через bind, имя таблицы — только из проверенного списка
for (const file of server) {
  for (const [sql] of read(file).matchAll(/prepare\(\s*`[^`]*`/g)) {
    for (const [part] of sql.matchAll(/\$\{[^}]*\}/g)) {
      if (part !== '${linkTable(table)}' && part !== '${match[2]}') problems.push(`${file}: подстановка в SQL ${part}`);
    }
  }
  if (/prepare\([^`'"\s]|prepare\((['"]).*\1\s*\+/.test(read(file))) problems.push(`${file}: SQL собирается из частей`);
  if (/parse_mode/.test(read(file))) problems.push(`${file}: parse_mode включает разметку в текстах игроков`);
}
// HTML: только готовая строка без подстановок
const html = read('webapp/app.js');
if (/outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|srcdoc/.test(html)) problems.push('webapp/app.js: опасный вывод HTML');
for (const [line] of html.matchAll(/innerHTML.*/g)) if (!/^innerHTML = '[^']*';$/.test(line)) problems.push('webapp/app.js: innerHTML с подстановкой');

for (const p of problems) console.log(`::error::${p}`);
if (problems.length) process.exit(1);
console.log(`OK: ${Object.keys(BOT).length + Object.keys(texts.APP).length} текстов и код проверены`);
