import { sql, tx } from "./db.js";
import { summarize, isScheduled, localDay } from "./streak.js";
import { evaluateAchievements, buildContext, challengeProgress } from "./achievements.js";
import { inviteLink } from "./api-utils.js";

const HISTORY_DAYS = 200;

const toClientHabit = (row) => ({
  id: String(row.id),
  title: row.title,
  icon: row.icon,
  color: row.color,
  type: row.type,
  freq: row.freq,
  customDays: row.custom_days || [],
  target: row.target,
  reminderTime: row.reminder_time,
  createdDay: row.created_day instanceof Date ? localDay(row.created_day, "UTC") : String(row.created_day).slice(0, 10),
});

/** Привычки пользователя с отметками, сериями и историей. */
export async function loadHabits(userId, todayStr) {
  const habitRows = await sql(
    `SELECT * FROM habits WHERE user_id = $1 AND archived = FALSE ORDER BY sort_order, id`,
    [userId]
  );
  if (!habitRows.length) return { habits: [], completionsByHabit: new Map() };

  const completions = await sql(
    `SELECT habit_id, to_char(day, 'YYYY-MM-DD') AS day
       FROM completions
      WHERE user_id = $1 AND day > CURRENT_DATE - $2::int
      ORDER BY day`,
    [userId, HISTORY_DAYS]
  );

  const byHabit = new Map();
  for (const c of completions) {
    const key = String(c.habit_id);
    if (!byHabit.has(key)) byHabit.set(key, new Set());
    byHabit.get(key).add(c.day);
  }

  const habits = habitRows.map((row) => {
    const base = toClientHabit(row);
    return summarize(base, byHabit.get(base.id) || new Set(), todayStr);
  });

  return { habits, completionsByHabit: byHabit };
}

export async function loadAchievements(userId, habits, completionsByHabit, todayStr, signupDay) {
  const unlockedRows = await sql(`SELECT code FROM user_achievements WHERE user_id = $1`, [userId]);
  const unlocked = unlockedRows.map((r) => r.code);
  const ctx = buildContext({ habits, completionsByHabit, todayStr, signupDay });
  return evaluateAchievements(ctx, unlocked);
}

/** Записывает новые достижения и возвращает те, что открылись именно сейчас. */
export async function persistNewAchievements(userId, newly) {
  for (const a of newly) {
    await sql(
      `INSERT INTO user_achievements (user_id, code) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
      [userId, a.code]
    );
    await addFeedEvent(userId, "achievement", { title: a.title, icon: a.icon });
  }
  return newly;
}

export async function loadFriends(userId, todayStr) {
  const rows = await sql(
    `SELECT u.id, u.first_name, u.last_name, u.username, u.photo_url
       FROM friendships f JOIN users u ON u.id = f.friend_id
      WHERE f.user_id = $1
      ORDER BY u.first_name`,
    [userId]
  );

  const friends = [];
  for (const r of rows) {
    const { habits } = await loadHabits(r.id, todayStr);
    const streak = habits.length ? Math.max(...habits.map((h) => h.streak)) : 0;
    friends.push({
      id: String(r.id),
      name: [r.first_name, r.last_name].filter(Boolean).join(" ") || r.username || "Друг",
      photo: r.photo_url,
      streak,
    });
  }
  return friends.sort((a, b) => b.streak - a.streak);
}

export async function loadChallenges(userId, todayStr) {
  const rows = await sql(
    `SELECT c.*,
            cm.joined_day,
            cm.habit_id,
            (SELECT COUNT(*) FROM challenge_members m WHERE m.challenge_id = c.id) AS joined_count
       FROM challenges c
       LEFT JOIN challenge_members cm ON cm.challenge_id = c.id AND cm.user_id = $1
      WHERE c.active
      ORDER BY c.id`,
    [userId]
  );

  const out = [];
  for (const r of rows) {
    let progress = 0, doneDays = 0;
    if (r.joined_day) {
      const joined = String(r.joined_day).slice(0, 10);
      const days = await sql(
        `SELECT DISTINCT to_char(day,'YYYY-MM-DD') AS day FROM completions
          WHERE user_id = $1 AND day >= $2::date`,
        [userId, joined]
      );
      const set = new Set(days.map((d) => d.day));
      const p = challengeProgress(joined, set, todayStr, r.length_days);
      progress = p.percent; doneDays = p.done;
    }
    out.push({
      id: String(r.id),
      code: r.code,
      title: r.title,
      icon: r.icon,
      color: r.color,
      days: r.length_days,
      members: Number(r.base_members) + Number(r.joined_count),
      joined: !!r.joined_day,
      progress,
      doneDays,
    });
  }
  return out;
}

export async function loadFeed(userId, limit = 30) {
  const rows = await sql(
    `SELECT e.id, e.kind, e.payload, e.created_at, e.user_id,
            u.first_name, u.last_name, u.photo_url,
            COALESCE(json_object_agg(r.emoji, r.cnt) FILTER (WHERE r.emoji IS NOT NULL), '{}') AS reactions,
            MAX(mine.emoji) AS mine
       FROM feed_events e
       JOIN users u ON u.id = e.user_id
       LEFT JOIN (
         SELECT event_id, emoji, COUNT(*)::int AS cnt FROM feed_reactions GROUP BY event_id, emoji
       ) r ON r.event_id = e.id
       LEFT JOIN feed_reactions mine ON mine.event_id = e.id AND mine.user_id = $1
      WHERE e.user_id = $1
         OR e.user_id IN (SELECT friend_id FROM friendships WHERE user_id = $1)
      GROUP BY e.id, u.first_name, u.last_name, u.photo_url
      ORDER BY e.created_at DESC
      LIMIT $2`,
    [userId, limit]
  );

  return rows.map((r) => ({
    id: String(r.id),
    kind: r.kind,
    mineOwn: String(r.user_id) === String(userId),
    who: String(r.user_id) === String(userId) ? "Ты" : ([r.first_name, r.last_name].filter(Boolean).join(" ") || "Друг"),
    photo: r.photo_url,
    payload: r.payload,
    time: r.created_at,
    reactions: r.reactions || {},
    mine: r.mine || null,
  }));
}

export async function addFeedEvent(userId, kind, payload) {
  const rows = await sql(
    `INSERT INTO feed_events (user_id, kind, payload) VALUES ($1,$2,$3) RETURNING id`,
    [userId, kind, JSON.stringify(payload)]
  );
  return String(rows[0].id);
}

/** Полное состояние приложения одним запросом — клиенту хватает его для старта. */
export async function bootstrap(user, todayStr) {
  const signupDay = String(user.signup_day).slice(0, 10);
  const { habits, completionsByHabit } = await loadHabits(user.id, todayStr);
  const { list: achievements } = await loadAchievements(user.id, habits, completionsByHabit, todayStr, signupDay);
  const [friends, challenges, feed] = await Promise.all([
    loadFriends(user.id, todayStr),
    loadChallenges(user.id, todayStr),
    loadFeed(user.id),
  ]);

  return {
    user: {
      id: String(user.id),
      name: [user.first_name, user.last_name].filter(Boolean).join(" ") || "Пользователь",
      photo: user.photo_url,
      timezone: user.timezone,
      notif: user.notif,
      premium: user.premium,
      inviteLink: inviteLink(user.id),
    },
    today: todayStr,
    habits,
    achievements,
    friends,
    challenges,
    feed,
  };
}

/* ---------- мутации ---------- */

const ALLOWED_FREQ = new Set(["daily", "weekdays", "three", "five", "custom"]);
const ALLOWED_TYPE = new Set(["check", "count", "time", "avoid"]);

export function sanitizeHabit(input = {}) {
  const title = String(input.title || "").trim().slice(0, 80);
  if (!title) return { error: "empty_title" };

  const customDays = Array.isArray(input.customDays)
    ? [...new Set(input.customDays.map(Number).filter((n) => n >= 0 && n <= 6))]
    : [];

  const reminder = /^([01]\d|2[0-3]):[0-5]\d$/.test(input.reminderTime || "") ? input.reminderTime : "";

  return {
    title,
    icon: String(input.icon || "✨").slice(0, 8),
    color: String(input.color || "mint").slice(0, 16),
    type: ALLOWED_TYPE.has(input.type) ? input.type : "check",
    freq: ALLOWED_FREQ.has(input.freq) ? input.freq : "daily",
    customDays,
    target: String(input.target || "").slice(0, 60),
    reminderTime: reminder,
  };
}

export async function createHabit(userId, input, todayStr) {
  const h = sanitizeHabit(input);
  if (h.error) return { error: h.error };

  const count = await sql(`SELECT COUNT(*)::int AS n FROM habits WHERE user_id = $1 AND archived = FALSE`, [userId]);
  if (count[0].n >= 50) return { error: "too_many_habits" };

  const rows = await sql(
    `INSERT INTO habits (user_id, title, icon, color, type, freq, custom_days, target, reminder_time, created_day, sort_order)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11) RETURNING *`,
    [userId, h.title, h.icon, h.color, h.type, h.freq, h.customDays, h.target, h.reminderTime, todayStr, count[0].n]
  );
  return { habit: summarize(toClientHabit(rows[0]), new Set(), todayStr) };
}

export async function updateHabit(userId, habitId, input, todayStr) {
  const h = sanitizeHabit(input);
  if (h.error) return { error: h.error };

  const rows = await sql(
    `UPDATE habits SET title=$3, icon=$4, color=$5, type=$6, freq=$7, custom_days=$8, target=$9, reminder_time=$10
      WHERE id=$1 AND user_id=$2 AND archived = FALSE RETURNING *`,
    [habitId, userId, h.title, h.icon, h.color, h.type, h.freq, h.customDays, h.target, h.reminderTime]
  );
  if (!rows.length) return { error: "not_found" };

  const days = await sql(
    `SELECT to_char(day,'YYYY-MM-DD') AS day FROM completions WHERE habit_id = $1`, [habitId]
  );
  return { habit: summarize(toClientHabit(rows[0]), new Set(days.map((d) => d.day)), todayStr) };
}

/** Мягкое удаление: история отметок остаётся для статистики и достижений. */
export async function archiveHabit(userId, habitId) {
  const rows = await sql(
    `UPDATE habits SET archived = TRUE WHERE id=$1 AND user_id=$2 RETURNING id`, [habitId, userId]
  );
  return rows.length ? { ok: true } : { error: "not_found" };
}

/**
 * Отметка привычки. Идемпотентна: повторный POST с тем же done не создаёт
 * дубликатов и не накручивает серию.
 */
export async function toggleCompletion(user, habitId, done, todayStr) {
  const owned = await sql(
    `SELECT * FROM habits WHERE id=$1 AND user_id=$2 AND archived = FALSE`, [habitId, user.id]
  );
  if (!owned.length) return { error: "not_found" };

  const habit = toClientHabit(owned[0]);

  await tx(async (q) => {
    if (done) {
      await q(
        `INSERT INTO completions (habit_id, user_id, day) VALUES ($1,$2,$3::date)
         ON CONFLICT (habit_id, day) DO NOTHING`,
        [habitId, user.id, todayStr]
      );
    } else {
      await q(`DELETE FROM completions WHERE habit_id=$1 AND day=$2::date`, [habitId, todayStr]);
    }
  });

  const days = await sql(
    `SELECT to_char(day,'YYYY-MM-DD') AS day FROM completions WHERE habit_id=$1`, [habitId]
  );
  const set = new Set(days.map((d) => d.day));
  const updated = summarize(habit, set, todayStr);

  // достижения пересчитываем по всем привычкам, а не только по этой
  const signupDay = String(user.signup_day).slice(0, 10);
  const { habits, completionsByHabit } = await loadHabits(user.id, todayStr);
  const { list, newly } = await loadAchievements(user.id, habits, completionsByHabit, todayStr, signupDay);
  await persistNewAchievements(user.id, newly);

  // событие в ленту — только на выполнение и не чаще раза в день на привычку
  if (done) {
    const already = await sql(
      `SELECT 1 FROM feed_events
        WHERE user_id=$1 AND kind='completion' AND payload->>'habitId'=$2
          AND created_at > NOW() - INTERVAL '20 hours' LIMIT 1`,
      [user.id, String(habitId)]
    );
    if (!already.length) {
      await addFeedEvent(user.id, "completion", {
        habitId: String(habitId), title: habit.title, icon: habit.icon, streak: updated.streak,
      });
    }
  }

  return { habit: updated, achievements: list, newAchievements: newly };
}

export async function joinChallenge(userId, challengeId, todayStr) {
  const rows = await sql(`SELECT * FROM challenges WHERE id=$1 AND active`, [challengeId]);
  if (!rows.length) return { error: "not_found" };

  await sql(
    `INSERT INTO challenge_members (challenge_id, user_id, joined_day)
     VALUES ($1,$2,$3::date) ON CONFLICT DO NOTHING`,
    [challengeId, userId, todayStr]
  );
  await addFeedEvent(userId, "challenge", { title: rows[0].title, icon: rows[0].icon });
  return { challenges: await loadChallenges(userId, todayStr) };
}

export async function leaveChallenge(userId, challengeId, todayStr) {
  await sql(`DELETE FROM challenge_members WHERE challenge_id=$1 AND user_id=$2`, [challengeId, userId]);
  return { challenges: await loadChallenges(userId, todayStr) };
}

const ALLOWED_EMOJI = new Set(["❤️", "🔥", "👏"]);

export async function reactToEvent(userId, eventId, emoji) {
  if (!ALLOWED_EMOJI.has(emoji)) return { error: "bad_emoji" };

  const existing = await sql(
    `SELECT emoji FROM feed_reactions WHERE event_id=$1 AND user_id=$2`, [eventId, userId]
  );

  if (existing.length && existing[0].emoji === emoji) {
    await sql(`DELETE FROM feed_reactions WHERE event_id=$1 AND user_id=$2`, [eventId, userId]);
  } else {
    await sql(
      `INSERT INTO feed_reactions (event_id, user_id, emoji) VALUES ($1,$2,$3)
       ON CONFLICT (event_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji`,
      [eventId, userId, emoji]
    );
  }
  return { feed: await loadFeed(userId) };
}

/** Дружба взаимная: пишем обе стороны, чтобы ленты сходились. */
export async function addFriendship(a, b) {
  if (String(a) === String(b)) return { error: "self" };
  await tx(async (q) => {
    await q(`INSERT INTO friendships (user_id, friend_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [a, b]);
    await q(`INSERT INTO friendships (user_id, friend_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [b, a]);
  });
  return { ok: true };
}

export async function updateSettings(userId, patch) {
  const notif = patch.notif && typeof patch.notif === "object"
    ? {
        reminders: !!patch.notif.reminders,
        streak: !!patch.notif.streak,
        friends: !!patch.notif.friends,
      }
    : null;

  if (notif) {
    await sql(`UPDATE users SET notif = $2::jsonb WHERE id = $1`, [userId, JSON.stringify(notif)]);
  }
  return { ok: true, notif };
}

export { isScheduled };
