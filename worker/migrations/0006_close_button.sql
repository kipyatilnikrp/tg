-- Сообщение у игрока, под которым сейчас стоит кнопка закрытия: она должна быть только под последним
ALTER TABLE tickets ADD COLUMN button_id INTEGER;
UPDATE tickets SET button_id = (
  SELECT MAX(message_id) FROM player_messages p WHERE p.ticket_id = tickets.id AND p.chat_id = tickets.user_id
);
