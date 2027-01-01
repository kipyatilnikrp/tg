# tg — бот поддержки Kipyatilnik RP

Telegram-бот с мини-аппом. Игроки создают тикеты и читают ответы в чате с ботом или в приложении: база общая.

- `webapp/` — мини-апп, размещается на GitHub Pages
- `worker/` — бот и API, работает на Cloudflare Workers с базой D1
- `.github/workflows/deploy.yml` — деплой при каждом push в `main`

## Запуск

1. Создайте бота у [@BotFather](https://t.me/BotFather) и получите токен.
2. В [Cloudflare](https://dash.cloudflare.com) откройте Workers & Pages (при первом входе выберите поддомен `workers.dev`) и скопируйте Account ID.
3. Создайте API-токен Cloudflare по шаблону **Edit Cloudflare Workers** и добавьте к нему право **Account → D1 → Edit**.
4. В репозитории: Settings → Secrets and variables → Actions → Secrets. Добавьте `BOT_TOKEN`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
5. Запустите Actions → Deploy → Run workflow.

## Чат поддержки

1. Создайте закрытую группу и добавьте в неё бота.
2. Напишите в группе `/id`.
3. Сохраните полученное число в Settings → Secrets and variables → Actions → **Variables** под именем `STAFF_CHAT_ID` и снова запустите Deploy.

Новые тикеты приходят в эту группу. Чтобы ответить игроку, ответьте (reply) на сообщение бота. Отвечать может любой участник группы.

Если группа станет супергруппой, её ID изменится: повторите шаги 2 и 3.

## Новости

Добавьте запись в `webapp/news.json`:

```json
[{ "date": "1 января", "title": "Заголовок", "text": "Текст новости" }]
```

## Разработка

```
cd worker
npm install
npm test
```
