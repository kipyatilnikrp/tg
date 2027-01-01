import { PROJECT } from './texts.js';

// Подставляет значения вместо {имён}. Замена за один проход: если игрок напишет «{id}»,
// это останется обычным текстом.
export const translator = (texts) => (key, values = {}) => {
  const all = { project: PROJECT, ...values };
  return texts[key].replace(/\{(\w+)\}/g, (mark, name) => (Object.hasOwn(all, name) ? String(all[name]) : mark));
};
