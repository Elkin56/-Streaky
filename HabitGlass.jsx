import crypto from "node:crypto";

/**
 * Проверка initData из Telegram WebApp.
 * Единственный достоверный способ узнать, кто пользователь: данные из
 * initDataUnsafe на клиенте подделываются тривиально, доверять им нельзя.
 *
 * @param {string} initData  сырая строка window.Telegram.WebApp.initData
 * @param {string} botToken  токен бота
 * @param {object} [opts]
 * @param {number} [opts.maxAgeSec=86400]  сколько живёт подпись
 * @param {number} [opts.now]              для тестов
 * @returns {{ok:true,user:object,startParam:string|null}|{ok:false,error:string}}
 */
export function verifyInitData(initData, botToken, opts = {}) {
  const maxAgeSec = opts.maxAgeSec ?? 86400;
  const now = opts.now ?? Math.floor(Date.now() / 1000);

  if (!initData || typeof initData !== "string") return { ok: false, error: "empty_init_data" };
  if (!botToken) return { ok: false, error: "no_bot_token" };

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return { ok: false, error: "no_hash" };

  // строка проверки: все поля кроме hash, отсортированы, склеены через \n
  const pairs = [];
  for (const [k, v] of params.entries()) {
    if (k === "hash" || k === "signature") continue;
    pairs.push(`${k}=${v}`);
  }
  pairs.sort();
  const checkString = pairs.join("\n");

  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const computed = crypto.createHmac("sha256", secret).update(checkString).digest("hex");

  const a = Buffer.from(computed, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, error: "bad_signature" };

  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate) return { ok: false, error: "no_auth_date" };
  if (now - authDate > maxAgeSec) return { ok: false, error: "expired" };

  let user;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    return { ok: false, error: "bad_user_json" };
  }
  if (!user?.id) return { ok: false, error: "no_user" };

  return { ok: true, user, startParam: params.get("start_param") || null };
}

/** Подпись строки — для реферальных ссылок, чтобы их нельзя было подобрать. */
export function signRef(userId, secret) {
  return crypto.createHmac("sha256", secret).update(`ref:${userId}`).digest("hex").slice(0, 10);
}

export function parseRef(startParam, secret) {
  if (!startParam) return null;
  const m = /^ref_(\d+)_([a-f0-9]{10})$/.exec(startParam);
  if (!m) return null;
  const id = m[1];
  if (signRef(id, secret) !== m[2]) return null;
  return id;
}
