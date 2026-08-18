/**
 * Вся арифметика привычек. Ни базы, ни сети — только данные на вход.
 * День считается в таймзоне пользователя: для человека в Владивостоке
 * "сегодня" наступает раньше, чем на сервере в UTC, и серия не должна рваться.
 */

export const FREQUENCY_DAYS = {
  daily: [0, 1, 2, 3, 4, 5, 6],
  weekdays: [0, 1, 2, 3, 4],
  three: [0, 2, 4],
  five: [0, 1, 2, 3, 4],
  custom: null, // берётся из habit.customDays
};

/** Локальная дата пользователя в формате YYYY-MM-DD. */
export function localDay(date, timeZone = "UTC") {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t).value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Локальное время пользователя HH:MM — нужно для напоминаний. */
export function localTime(date, timeZone = "UTC") {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone, hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

/** Понедельник = 0. Дата передаётся строкой YYYY-MM-DD, чтобы не ловить сдвиг часовых поясов. */
export function weekdayIndex(dayStr) {
  const [y, m, d] = dayStr.split("-").map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

export function shiftDay(dayStr, delta) {
  const [y, m, d] = dayStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

export function daysBetween(fromStr, toStr) {
  const [y1, m1, d1] = fromStr.split("-").map(Number);
  const [y2, m2, d2] = toStr.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/** Запланирована ли привычка на этот день. */
export function isScheduled(habit, dayStr) {
  const days = habit.freq === "custom"
    ? (habit.customDays?.length ? habit.customDays : [])
    : FREQUENCY_DAYS[habit.freq] || FREQUENCY_DAYS.daily;
  return days.includes(weekdayIndex(dayStr));
}

/**
 * Текущая серия. Считаются только запланированные дни: если привычка на Пн/Ср/Пт,
 * вторник её не рвёт. Незакрытый сегодняшний день серию тоже не рвёт — она ещё
 * может быть закрыта до полуночи, поэтому отсчёт начинается со вчера.
 */
export function computeStreak(habit, completedSet, todayStr) {
  let streak = 0;
  let cursor = todayStr;

  if (isScheduled(habit, todayStr) && !completedSet.has(todayStr)) {
    cursor = shiftDay(todayStr, -1); // сегодня ещё в запасе
  }

  const createdAt = habit.createdDay || null;
  for (let guard = 0; guard < 3650; guard++) {
    if (createdAt && cursor < createdAt) break;
    if (isScheduled(habit, cursor)) {
      if (!completedSet.has(cursor)) break;
      streak++;
    }
    cursor = shiftDay(cursor, -1);
  }
  return streak;
}

/** Лучшая серия за всю историю. */
export function computeBestStreak(habit, completedSet, todayStr) {
  const days = [...completedSet].sort();
  if (!days.length) return 0;

  let best = 0, run = 0;
  let cursor = days[0];
  while (cursor <= todayStr) {
    if (isScheduled(habit, cursor)) {
      if (completedSet.has(cursor)) { run++; if (run > best) best = run; }
      else run = 0;
    }
    cursor = shiftDay(cursor, 1);
  }
  return best;
}

/** Доля выполнений среди запланированных дней за последние n дней. */
export function successRate(habit, completedSet, todayStr, windowDays = 70) {
  let planned = 0, done = 0;
  for (let i = 0; i < windowDays; i++) {
    const day = shiftDay(todayStr, -i);
    if (habit.createdDay && day < habit.createdDay) break;
    if (!isScheduled(habit, day)) continue;
    planned++;
    if (completedSet.has(day)) done++;
  }
  return planned ? Math.round((done / planned) * 100) : 0;
}

/** Сводка по одной привычке — то, что уходит на клиент. */
export function summarize(habit, completedDays, todayStr) {
  const set = completedDays instanceof Set ? completedDays : new Set(completedDays);
  const history = {};
  for (const day of set) if (day !== todayStr) history[day] = true;

  return {
    ...habit,
    doneToday: set.has(todayStr),
    streak: computeStreak(habit, set, todayStr),
    best: computeBestStreak(habit, set, todayStr),
    rate: successRate(habit, set, todayStr),
    history,
  };
}

/** Прогресс дня: сколько запланировано и сколько закрыто. */
export function dayProgress(habitSummaries, todayStr) {
  const scheduled = habitSummaries.filter((h) => isScheduled(h, todayStr));
  const done = scheduled.filter((h) => h.doneToday).length;
  return {
    total: scheduled.length,
    done,
    percent: scheduled.length ? Math.round((done / scheduled.length) * 100) : 0,
  };
}
