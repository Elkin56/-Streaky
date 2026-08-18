/**
 * Разовая настройка бота: вебхук, кнопка меню, команды.
 *   node setup-webhook.mjs
 * Переменные берутся из окружения (или из .env, если подключён dotenv).
 */
const { BOT_TOKEN, APP_URL, WEBHOOK_SECRET } = process.env;

if (!BOT_TOKEN || !APP_URL) {
  console.error("Нужны BOT_TOKEN и APP_URL в окружении");
  process.exit(1);
}

const call = async (method, body) => {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  console.log(method, data.ok ? "ok" : data.description);
  return data;
};

await call("setWebhook", {
  url: `${APP_URL}/api/telegram`,
  secret_token: WEBHOOK_SECRET || undefined,
  allowed_updates: ["message"],
  drop_pending_updates: true,
});

await call("setChatMenuButton", {
  menu_button: { type: "web_app", text: "Привычки", web_app: { url: APP_URL } },
});

await call("setMyCommands", {
  commands: [
    { command: "start", description: "Открыть приложение" },
    { command: "invite", description: "Пригласить друга" },
    { command: "stop", description: "Выключить напоминания" },
  ],
});
