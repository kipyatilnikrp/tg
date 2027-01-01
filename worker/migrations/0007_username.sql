-- Текущий юзернейм игрока; обновляется, когда он пишет боту или открывает приложение
ALTER TABLE players ADD COLUMN username TEXT;
