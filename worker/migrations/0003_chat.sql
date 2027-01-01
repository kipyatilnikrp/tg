-- Тема в группе поддержки; topic_chat нужен, если группу сменят
ALTER TABLE tickets ADD COLUMN topic_id INTEGER;
ALTER TABLE tickets ADD COLUMN topic_chat TEXT;
CREATE INDEX tickets_topic ON tickets(topic_chat, topic_id);

-- Сообщения бота у игрока: reply на них попадает в нужный тикет
CREATE TABLE player_messages (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  ticket_id INTEGER NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Шаги старого диалога больше не используются
DELETE FROM states;
