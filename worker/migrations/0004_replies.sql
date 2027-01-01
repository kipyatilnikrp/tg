-- На какое сообщение тикета это ответ и какая его часть процитирована
ALTER TABLE messages ADD COLUMN reply_to INTEGER;
ALTER TABLE messages ADD COLUMN quote TEXT;

-- Где в Telegram лежит каждое сообщение тикета: у игрока, в группе, у админов
CREATE TABLE copies (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  msg_id INTEGER NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);
CREATE INDEX copies_msg ON copies(msg_id, chat_id);

-- Подпись сотрудника: «Поддержка | Имя». Раньше сюда попадал и юзернейм, убираем его
UPDATE messages SET author = 'Поддержка | ' ||
  CASE WHEN instr(author, ' @') > 0 THEN substr(author, 1, instr(author, ' @') - 1) ELSE author END
WHERE author IS NOT NULL;
