import { handler, json, sendMessage } from "../../lib/api-utils.js";
import { ensureSchema, sql } from "../../lib/db.js";
import { localDay, localTime, isScheduled } from "../../lib/streak.js";

const APP_URL = process.env.APP_URL || "";

/**
 * GET /api/cron/reminders — запускается Vercel Cron каждые 10 минут.
 *
 * Почему так часто: напоминание должно прийти в локальное время пользователя,
 * а пользователи в разных часовых поясах. Проще раз в 10 минут проверить,
 * у кого сейчас наступило нужное время, чем городить очередь задач.
 *
 * reminder_log защищает от дублей: при ретрае или пересечении запусков
 * повторное сообщение просто не отправится.
 */
export default handler(async (req, res) => {
  const auth = req.headers.authorization;
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return json(res, 401, { error: "unauthorized" });
  }

  await ensureSchema();
  const now = new Date();
  const openApp = APP_URL
    ? { inline_keyboard: [[{ text: "Отметить", web_app: { url: APP_URL } }]] }
    : undefined;

  const users = await sql(
    `SELECT u.id, u.first_name, u.timezone, u.notif
       FROM users u
      WHERE EXISTS (SELECT 1 FROM habits h WHERE h.user_id = u.id AND h.archived = FALSE)`
  );

  let reminders = 0, nudges = 0;

  for (const user of users) {
    const tz = user.timezone || "UTC";
    const day = localDay(now, tz);
    const time = localTime(now, tz);
    const notif = user.notif || {};

    const habits = await sql(
      `SELECT id, title, icon, freq, custom_days, reminder_time
         FROM habits WHERE user_id = $1 AND archived = FALSE`,
      [user.id]
    );

    const doneRows = await sql(
      `SELECT habit_id FROM completions WHERE user_id=$1 AND day=$2::date`, [user.id, day]
    );
    const doneIds = new Set(doneRows.map((r) => String(r.habit_id)));

    /* 1. напоминание в заданное время привычки */
    if (notif.reminders !== false) {
      for (const h of habits) {
        if (!h.reminder_time) continue;
        if (!withinWindow(h.reminder_time, time)) continue;

        const habit = { freq: h.freq, customDays: h.custom_days };
        if (!isScheduled(habit, day)) continue;
        if (doneIds.has(String(h.id))) continue;

        const fresh = await claim(user.id, h.id, day, "reminder");
        if (!fresh) continue;

        await sendMessage(user.id, `${h.icon} Напоминание: <b>${escapeHtml(h.title)}</b>`, { reply_markup: openApp });
        reminders++;
      }
    }

    /* 2. вечерний нудж, если серия под угрозой */
    if (notif.streak !== false && withinWindow("21:00", time)) {
      const pending = habits.filter((h) =>
        isScheduled({ freq: h.freq, customDays: h.custom_days }, day) && !doneIds.has(String(h.id))
      );

      if (pending.length) {
        const fresh = await claim(user.id, 0, day, "streak");
        if (fresh) {
          const word = pending.length === 1 ? "привычка" : "привычки";
          await sendMessage(user.id,
            `🔥 Осталось ${pending.length} ${word} до конца дня — серия ещё цела.`,
            { reply_markup: openApp });
          nudges++;
        }
      }
    }
  }

  json(res, 200, { ok: true, users: users.length, reminders, nudges });
});

/** Окно в 10 минут: cron запускается не секунда-в-секунду. */
function withinWindow(target, current) {
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const diff = toMin(current) - toMin(target);
  return diff >= 0 && diff < 10;
}

/** Захват отправки: вставка проходит только у первого — остальные получат false. */
async function claim(userId, habitId, day, kind) {
  const rows = await sql(
    `INSERT INTO reminder_log (user_id, habit_id, day, kind) VALUES ($1,$2,$3::date,$4)
     ON CONFLICT DO NOTHING RETURNING 1`,
    [userId, habitId, day, kind]
  );
  return rows.length > 0;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}
