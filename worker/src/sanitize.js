// Очистка всего, что пишут люди. SQL и HTML здесь ни при чём: запросы параметризованы, а приложение
// выводит текст через textContent. Это защита от подделки вида сообщений.

// Управляющие символы и смена направления письма: ими маскируют текст и имена файлов
const UNSAFE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFFF9-\uFFFB]/g;
// Символы, которые выглядят как пустота
const INVISIBLE = /[\s\p{Cf}\u115F\u1160\u2800\u3164\uFFA0]/gu;

export const safeText = (text) => text.toWellFormed().replace(/\r\n?/g, '\n').replace(UNSAFE, '');
export const isBlank = (text) => !text.replace(INVISIBLE, '');
// Для имён, тем и заголовков: перевод строки позволил бы дописать поддельные строки
export const safeLine = (text) => {
  const line = safeText(text).replace(/[\s\u2028\u2029]+/g, ' ').trim();
  return isBlank(line) ? '' : line;
};

// В переписке строка, начатая со значка, похожа на начало чужого сообщения («🛠 Поддержка | Иван:»)
export const safeQuoteLines = (text) => text.replace(/^(?=[^\S\n]*\p{Extended_Pictographic})/gmu, '› ');
