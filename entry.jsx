import { verifyInitData, signRef } from "./auth.js";
import { ensureSchema, sql } from "./db.js";
import { localDay } from "./streak.js";

export const BOT_TOKEN = process.env.BOT_TOKEN || "";
export const BOT_USERNAME = process.env.BOT_USERNAME || "";
export const REF_SECRET = process.env.REF_SECRET || BOT_TOKEN;

export function json(res, status, body) {
  res.status(status).setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(JSON.stringify(body));
}

export function readBody(req) {
  if (!req.body) return {};
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch { return {}; } }
  return req.body;
}

/**
 * Достаёт пользователя из подписанного initData и заводит его при первом входе.
 * Возвращает null и сам отвечает 401, если подпись не сошлась.
 */
export async function authenticate(req, res) {
  const initData = req.headers["x-telegram-init-data"];
  const check = verifyInitData(Array.isArray(initData) ? initData[0] : initData, BOT_TOKEN);

  if (!check.ok) {
    json(res, 401, { error: "unauthorized", reason: check.error });
    return null;
  }

  await ensureSchema();
  const tu = check.user;
  const tz = timezoneFromRequest(req);
  const day = localDay(new Date(), tz);

  const rows = await sql(
    `INSERT INTO users (id, first_name, last_name, username, photo_url, language_code, timezone, signup_day)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (id) DO UPDATE SET
       first_name = EXCLUDED.first_name,
       last_name  = EXCLUDED.last_name,
       username   = EXCLUDED.username,
       photo_url  = EXCLUDED.photo_url,
       timezone   = EXCLUDED.timezone
     RETURNING *`,
    [tu.id, tu.first_name || "", tu.last_name || "", tu.username || null,
     tu.photo_url || null, tu.language_code || null, tz, day]
  );

  return { user: rows[0], today: day, startParam: check.startParam };
}

/** Таймзону присылает клиент — сервер её только сохраняет и валидирует. */
export function timezoneFromRequest(req) {
  const raw = req.headers["x-user-timezone"];
  const tz = Array.isArray(raw) ? raw[0] : raw;
  if (!tz || typeof tz !== "string" || tz.length > 64) return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

export function inviteLink(userId) {
  const code = `ref_${userId}_${signRef(userId, REF_SECRET)}`;
  return BOT_USERNAME ? `https://t.me/${BOT_USERNAME}?start=${code}` : code;
}

/* ---------- Telegram Bot API ---------- */

export async function tgCall(method, payload) {
  if (!BOT_TOKEN) return { ok: false, description: "no_token" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return await res.json();
  } catch (err) {
    return { ok: false, description: String(err) };
  }
}

export function sendMessage(chatId, text, extra = {}) {
  return tgCall("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", ...extra });
}

/** Оборачивает обработчик: ловит падения и не отдаёт наружу стек. */
export function handler(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      console.error("[api]", req.url, err);
      if (!res.headersSent) json(res, 500, { error: "server_error" });
    }
  };
}
