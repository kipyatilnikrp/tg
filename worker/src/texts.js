// Сами тексты лежат в webapp/texts.js
import { translator } from '../../webapp/fill.js';
import { BOT } from '../../webapp/texts.js';

export const tx = translator(BOT);

const STATUS = {
  open: () => ({ icon: tx('iconOpen'), status: tx('statusOpen') }),
  answered: () => ({ icon: tx('iconAnswered'), status: tx('statusAnswered') }),
  closed: () => ({ icon: tx('iconClosed'), status: tx('statusClosed') }),
};
export const statusOf = (ticket) => STATUS[ticket.status]();
