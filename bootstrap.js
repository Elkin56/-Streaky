import { handler, json, sendMessage, tgCall, inviteLink, BOT_TOKEN, REF_SECRET } from "../lib/api-utils.js";
import { ensureSchema, sql } from "../lib/db.js";
import { parseRef } from "../lib/auth.js";
import { addFriendship } from "../lib/store.js";

const APP_URL = process.env.APP_URL || "";

/**
 * POST /api/telegram — вебхук бота.
 * Защищён секретом: Telegram присылает его в заголовке, и без совпадения
 * запрос отбрасывается, иначе вебхук может дёрнуть кто угодно.
 */
export default handler(async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });

  const secret = process.env.WEBHOOK_SECRET;
  if (secret && req.headers["x-telegram-bot-api-secret-token"] !== secret) {
    return json(res, 401, { error: "bad_secret" });
  }

  const update = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
  const msg = update.message || update.edited_message;

  // на любые апдейты отвечаем 200: иначе Telegram будет ретраить бесконечно
  if (!msg?.text) return json(res, 200, { ok: true });

  await ensureSchema();

  const chatId = msg.chat.id;
  const from = msg.from || {};
  const text = msg.text.trim();

  await sql(
    `INSERT INTO users (id, first_name, last_name, username, language_code)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (id) DO UPDATE SET first_name=EXCLUDED.first_name, username=EXCLUDED.username`,
    [from.id, from.first_name || "", from.last_name || "", from.username || null, from.language_code || null]
  );

  const openApp = APP_URL
    ? { inline_keyboard: [[{ text: "Открыть HabitGlass", web_app: { url: APP_URL } }]] }
    : undefined;

  if (text.startsWith("/start")) {
    const payload = text.split(" ")[1] || "";
    const inviterId = parseRef(payload, REF_SECRET);

    if (inviterId && String(inviterId) !== String(from.id)) {
      const exists = await sql(`SELECT 1 FROM users WHERE id = $1`, [inviterId]);
      if (exists.length) {
        await addFriendship(from.id, inviterId);
        await sendMessage(inviterId, `👥 <b>${escapeHtml(from.first_name || "Друг")}</b> присоединился по твоей ссылке.`);
        await sendMessage(chatId, "Вы теперь друзья — серии будут видны друг у друга.", { reply_markup: openApp });
        return json(res, 200, { ok: true });
      }
    }

    await sendMessage(chatId,
      "<b>HabitGlass</b> — трекер полезных привычек.\n\n" +
      "Создавай привычки, отмечай их каждый день и держи серию. " +
      "Я буду напоминать, если день остался незакрытым.",
      { reply_markup: openApp });
    return json(res, 200, { ok: true });
  }

  if (text.startsWith("/invite")) {
    await sendMessage(chatId,
      `Твоя ссылка-приглашение:\n${inviteLink(from.id)}\n\nКто перейдёт по ней — попадёт к тебе в друзья.`);
    return json(res, 200, { ok: true });
  }

  if (text.startsWith("/stop")) {
    await sql(`UPDATE users SET notif = notif || '{"reminders":false,"streak":false}'::jsonb WHERE id=$1`, [from.id]);
    await sendMessage(chatId, "Напоминания выключены. Включить обратно можно в настройках приложения.");
    return json(res, 200, { ok: true });
  }

  await sendMessage(chatId, "Открой приложение, чтобы отметить привычки.", { reply_markup: openApp });
  json(res, 200, { ok: true });
});

/** Разовая установка вебхука: GET /api/telegram?setup=<WEBHOOK_SECRET> */
export const config = { api: { bodyParser: true } };

export async function setupWebhook(url, secret) {
  if (!BOT_TOKEN) return { ok: false, description: "no_token" };
  return tgCall("setWebhook", {
    url,
    secret_token: secret,
    allowed_updates: ["message"],
    drop_pending_updates: true,
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}
