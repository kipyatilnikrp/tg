-- file: JSON { id, kind, name, mime, size } или NULL
ALTER TABLE messages ADD COLUMN file TEXT;
-- Имя ответившего сотрудника, игрокам не показывается
ALTER TABLE messages ADD COLUMN author TEXT;

-- Админы, написавшие боту: только им Telegram разрешает слать уведомления в личку
CREATE TABLE admin_chats (
  user_id INTEGER PRIMARY KEY,
  username TEXT
);

CREATE TABLE news (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  file TEXT,
  created_at INTEGER NOT NULL
);
