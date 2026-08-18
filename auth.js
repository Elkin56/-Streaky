import { isScheduled, shiftDay } from "./streak.js";

/**
 * Достижения. Каждое правило — чистая функция от среза статистики,
 * поэтому их легко тестировать и легко добавлять новые.
 */
export const ACHIEVEMENTS = [
  { code: "week_streak",  icon: "🔥", title: "7 дней подряд",      desc: "Неделя без пропусков",       goal: 7,
    value: (c) => c.maxStreak },
  { code: "first_week",   icon: "🏆", title: "Первая неделя",      desc: "7 дней в приложении",        goal: 7,
    value: (c) => c.daysSinceSignup },
  { code: "five_in_day",  icon: "⚡", title: "5 привычек за день", desc: "Идеальный день",             goal: 5,
    value: (c) => c.maxCompletionsInDay },
  { code: "month_streak", icon: "💎", title: "30 дней",            desc: "Месяц серии",                goal: 30,
    value: (c) => c.maxStreak },
  { code: "early_riser",  icon: "🌅", title: "20 ранних подъёмов", desc: "Привычка с подъёмом до 08:00", goal: 20,
    value: (c) => c.earlyCompletions },
  { code: "hundred",      icon: "👑", title: "100 дней",           desc: "Сто дней серии",             goal: 100,
    value: (c) => c.maxStreak },
  { code: "fifty_total",  icon: "🎯", title: "50 выполнений",      desc: "Полсотни отметок",           goal: 50,
    value: (c) => c.totalCompletions },
];

/**
 * @param {object} ctx статистика пользователя
 * @param {string[]} unlocked уже открытые коды
 * @returns {{list:object[], newly:object[]}}
 */
export function evaluateAchievements(ctx, unlocked = []) {
  const have = new Set(unlocked);
  const newly = [];

  const list = ACHIEVEMENTS.map((a) => {
    const value = Math.max(0, a.value(ctx) || 0);
    const reached = value >= a.goal;
    const already = have.has(a.code);
    if (reached && !already) newly.push(a);
    return {
      code: a.code, icon: a.icon, title: a.title, desc: a.desc,
      unlocked: reached || already,
      progress: Math.min(1, value / a.goal),
    };
  });

  return { list, newly };
}

/** Собирает контекст для правил из привычек и отметок. */
export function buildContext({ habits, completionsByHabit, todayStr, signupDay }) {
  let totalCompletions = 0;
  let maxStreak = 0;
  let earlyCompletions = 0;
  const perDay = new Map();

  for (const h of habits) {
    const set = completionsByHabit.get(h.id) || new Set();
    totalCompletions += set.size;
    maxStreak = Math.max(maxStreak, h.streak || 0);

    const early = h.reminderTime && h.reminderTime < "08:00";
    if (early) earlyCompletions += set.size;

    for (const day of set) perDay.set(day, (perDay.get(day) || 0) + 1);
  }

  return {
    totalCompletions,
    maxStreak,
    earlyCompletions,
    maxCompletionsInDay: perDay.size ? Math.max(...perDay.values()) : 0,
    daysSinceSignup: signupDay ? countDays(signupDay, todayStr) : 0,
  };
}

function countDays(from, to) {
  let n = 0, cursor = from;
  while (cursor <= to && n < 10000) { n++; cursor = shiftDay(cursor, 1); }
  return n;
}

/** Прогресс по челленджу: сколько дней участия закрыто. */
export function challengeProgress(joinedDay, completedDays, todayStr, lengthDays) {
  let done = 0, cursor = joinedDay;
  while (cursor <= todayStr && done < lengthDays) {
    if (completedDays.has(cursor)) done++;
    cursor = shiftDay(cursor, 1);
  }
  return { done, percent: Math.min(1, done / lengthDays) };
}

export { isScheduled };
