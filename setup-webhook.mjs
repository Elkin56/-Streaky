import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { verifyInitData, signRef, parseRef } from "../lib/auth.js";
import {
  localDay, weekdayIndex, shiftDay, isScheduled,
  computeStreak, computeBestStreak, successRate, summarize, dayProgress,
} from "../lib/streak.js";
import { evaluateAchievements, buildContext, challengeProgress } from "../lib/achievements.js";

const daily = { id: 1, freq: "daily" };
const mwf = { id: 2, freq: "custom", customDays: [0, 2, 4] }; // Пн, Ср, Пт

/* ---------- даты ---------- */

test("weekdayIndex: понедельник = 0", () => {
  assert.equal(weekdayIndex("2026-08-17"), 0); // понедельник
  assert.equal(weekdayIndex("2026-08-23"), 6); // воскресенье
});

test("shiftDay переходит через границу месяца и года", () => {
  assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDay("2026-01-01", -1), "2025-12-31");
  assert.equal(shiftDay("2024-02-28", 1), "2024-02-29"); // високосный
});

test("localDay уважает таймзону пользователя", () => {
  const t = new Date("2026-08-17T20:00:00Z");
  assert.equal(localDay(t, "UTC"), "2026-08-17");
  assert.equal(localDay(t, "Asia/Vladivostok"), "2026-08-18"); // там уже завтра
  assert.equal(localDay(t, "America/Los_Angeles"), "2026-08-17");
});

/* ---------- расписание ---------- */

test("isScheduled учитывает произвольные дни", () => {
  assert.equal(isScheduled(mwf, "2026-08-17"), true);  // Пн
  assert.equal(isScheduled(mwf, "2026-08-18"), false); // Вт
  assert.equal(isScheduled(daily, "2026-08-18"), true);
});

/* ---------- серии ---------- */

test("ежедневная серия считает подряд идущие дни", () => {
  const set = new Set(["2026-08-15", "2026-08-16", "2026-08-17"]);
  assert.equal(computeStreak(daily, set, "2026-08-17"), 3);
});

test("незакрытый сегодняшний день не рвёт серию", () => {
  const set = new Set(["2026-08-15", "2026-08-16"]);
  assert.equal(computeStreak(daily, set, "2026-08-17"), 2);
});

test("пропущенный вчерашний день обнуляет серию", () => {
  const set = new Set(["2026-08-14", "2026-08-15"]);
  assert.equal(computeStreak(daily, set, "2026-08-17"), 0);
});

test("незапланированный день серию не рвёт", () => {
  // Пн 17, Ср 19, Пт 21 закрыты; вторник и четверг не в расписании
  const set = new Set(["2026-08-17", "2026-08-19", "2026-08-21"]);
  assert.equal(computeStreak(mwf, set, "2026-08-21"), 3);
});

test("лучшая серия находит максимум в прошлом", () => {
  const set = new Set([
    "2026-08-01", "2026-08-02", "2026-08-03", "2026-08-04", // 4 подряд
    "2026-08-10", "2026-08-11",                             // 2 подряд
  ]);
  assert.equal(computeBestStreak(daily, set, "2026-08-17"), 4);
  assert.equal(computeStreak(daily, set, "2026-08-17"), 0);
});

test("успешность считается только по запланированным дням", () => {
  const set = new Set(["2026-08-17", "2026-08-19"]); // 2 из 3 плановых (Пн/Ср/Пт)
  const rate = successRate({ ...mwf, createdDay: "2026-08-17" }, set, "2026-08-21");
  assert.equal(rate, 67);
});

test("summarize отдаёт клиенту готовый срез", () => {
  const s = summarize({ ...daily, createdDay: "2026-08-15" }, ["2026-08-16", "2026-08-17"], "2026-08-17");
  assert.equal(s.doneToday, true);
  assert.equal(s.streak, 2);
  assert.equal(s.history["2026-08-16"], true);
  assert.equal(s.history["2026-08-17"], undefined, "сегодня не дублируется в истории");
});

test("dayProgress игнорирует привычки не на сегодня", () => {
  const habits = [
    { ...daily, doneToday: true },
    { ...mwf, doneToday: false },   // вторник — не в расписании
  ];
  const p = dayProgress(habits, "2026-08-18");
  assert.deepEqual(p, { total: 1, done: 1, percent: 100 });
});

/* ---------- достижения ---------- */

test("достижение открывается один раз", () => {
  const ctx = { maxStreak: 8, daysSinceSignup: 3, maxCompletionsInDay: 2, earlyCompletions: 0, totalCompletions: 12 };
  const first = evaluateAchievements(ctx, []);
  assert.equal(first.newly.some((a) => a.code === "week_streak"), true);

  const second = evaluateAchievements(ctx, ["week_streak"]);
  assert.equal(second.newly.length, 0, "повторно не выдаётся");
  assert.equal(second.list.find((a) => a.code === "week_streak").unlocked, true);
});

test("прогресс закрытого достижения не откатывается при обрыве серии", () => {
  const ctx = { maxStreak: 0, daysSinceSignup: 40, maxCompletionsInDay: 1, earlyCompletions: 0, totalCompletions: 5 };
  const { list } = evaluateAchievements(ctx, ["week_streak"]);
  assert.equal(list.find((a) => a.code === "week_streak").unlocked, true);
});

test("buildContext считает лучший день по количеству отметок", () => {
  const habits = [{ id: 1, streak: 3 }, { id: 2, streak: 9 }];
  const completionsByHabit = new Map([
    [1, new Set(["2026-08-16", "2026-08-17"])],
    [2, new Set(["2026-08-17"])],
  ]);
  const ctx = buildContext({ habits, completionsByHabit, todayStr: "2026-08-17", signupDay: "2026-08-15" });
  assert.equal(ctx.totalCompletions, 3);
  assert.equal(ctx.maxStreak, 9);
  assert.equal(ctx.maxCompletionsInDay, 2);
  assert.equal(ctx.daysSinceSignup, 3);
});

test("прогресс челленджа не превышает его длину", () => {
  const days = new Set(Array.from({ length: 12 }, (_, i) => shiftDay("2026-08-01", i)));
  const p = challengeProgress("2026-08-01", days, "2026-08-20", 7);
  assert.equal(p.done, 7);
  assert.equal(p.percent, 1);
});

/* ---------- подпись Telegram ---------- */

const BOT_TOKEN = "123456:TEST-TOKEN";

function makeInitData(user, authDate, token = BOT_TOKEN, extra = {}) {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: "AAH",
    user: JSON.stringify(user),
    ...extra,
  });
  const pairs = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", crypto.createHmac("sha256", secret).update(pairs).digest("hex"));
  return params.toString();
}

test("валидная подпись принимается", () => {
  const now = 1_770_000_000;
  const data = makeInitData({ id: 42, first_name: "Гоша" }, now);
  const res = verifyInitData(data, BOT_TOKEN, { now });
  assert.equal(res.ok, true);
  assert.equal(res.user.id, 42);
});

test("подделанные данные отклоняются", () => {
  const now = 1_770_000_000;
  const data = makeInitData({ id: 42, first_name: "Гоша" }, now);
  const tampered = data.replace(/user=[^&]+/, encodeURI('user={"id":1,"first_name":"Хакер"}'));
  assert.equal(verifyInitData(tampered, BOT_TOKEN, { now }).ok, false);
});

test("подпись чужим токеном отклоняется", () => {
  const now = 1_770_000_000;
  const data = makeInitData({ id: 42 }, now, "999:OTHER");
  assert.equal(verifyInitData(data, BOT_TOKEN, { now }).error, "bad_signature");
});

test("протухшая подпись отклоняется", () => {
  const authDate = 1_770_000_000;
  const data = makeInitData({ id: 42 }, authDate);
  const res = verifyInitData(data, BOT_TOKEN, { now: authDate + 90000 });
  assert.equal(res.error, "expired");
});

test("реферальная ссылка проверяется подписью", () => {
  const secret = "s3cret";
  const param = `ref_42_${signRef(42, secret)}`;
  assert.equal(parseRef(param, secret), "42");
  assert.equal(parseRef("ref_42_0000000000", secret), null, "подобранный код не проходит");
  assert.equal(parseRef(null, secret), null);
});
