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

-- Постоянный номер каждого сотрудника: «Админ 1», «Админ 2»
CREATE TABLE admin_numbers (
  number INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE
);

-- Раньше сюда записывались имена и юзернеймы
UPDATE messages SET author = 'Поддержка' WHERE author IS NOT NULL;
