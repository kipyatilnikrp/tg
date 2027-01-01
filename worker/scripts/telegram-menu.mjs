// Печатает запросы для настройки меню Telegram: node telegram-menu.mjs commands | button <адрес приложения>
import { translator } from '../../webapp/fill.js';
import { BOT } from '../../webapp/texts.js';

const tx = translator(BOT);
const [kind, url] = process.argv.slice(2);
const requests = {
  commands: {
    commands: [
      { command: 'start', description: tx('commandStart') },
      { command: 'new', description: tx('commandNew') },
      { command: 'tickets', description: tx('commandTickets') },
      { command: 'nick', description: tx('commandNick') },
    ],
    scope: { type: 'all_private_chats' },
  },
  button: { menu_button: { type: 'web_app', text: tx('menuButton'), web_app: { url } } },
};
console.log(JSON.stringify(requests[kind]));
