import pg from "pg";

/**
 * Подключение к Postgres. На serverless важно держать один пул на процесс:
 * инстанс переиспользуется между вызовами, и новый пул на каждый запрос
 * быстро упирается в лимит соединений.
 */
let pool;
let migrated = false;

export function getPool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set");
    pool = new pg.Pool({
      connectionString,
      ssl: connectionString.includes("localhost") ? false : { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
    });
  }
  return pool;
}

export async function sql(text, params = []) {
  const res = await getPool().query(text, params);
  return res.rows;
}

export async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn((text, params = []) => client.query(text, params).then((r) => r.rows));
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            BIGINT PRIMARY KEY,
  first_name    TEXT NOT NULL DEFAULT '',
  last_name     TEXT NOT NULL DEFAULT '',
  username      TEXT,
  photo_url     TEXT,
  language_code TEXT,
  timezone      TEXT NOT NULL DEFAULT 'UTC',
  notif         JSONB NOT NULL DEFAULT '{"reminders":true,"streak":true,"friends":false}'::jsonb,
  premium       BOOLEAN NOT NULL DEFAULT FALSE,
  signup_day    DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS habits (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  icon          TEXT NOT NULL DEFAULT '✨',
  color         TEXT NOT NULL DEFAULT 'mint',
  type          TEXT NOT NULL DEFAULT 'check',
  freq          TEXT NOT NULL DEFAULT 'daily',
  custom_days   SMALLINT[] NOT NULL DEFAULT '{}',
  target        TEXT NOT NULL DEFAULT '',
  reminder_time TEXT NOT NULL DEFAULT '',
  created_day   DATE NOT NULL DEFAULT CURRENT_DATE,
  sort_order    INT NOT NULL DEFAULT 0,
  archived      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS habits_user_idx ON habits(user_id) WHERE archived = FALSE;

CREATE TABLE IF NOT EXISTS completions (
  habit_id   BIGINT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day        DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (habit_id, day)
);
CREATE INDEX IF NOT EXISTS completions_user_day_idx ON completions(user_id, day DESC);

CREATE TABLE IF NOT EXISTS user_achievements (
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, code)
);

CREATE TABLE IF NOT EXISTS friendships (
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, friend_id),
  CHECK (user_id <> friend_id)
);

CREATE TABLE IF NOT EXISTS challenges (
  id          BIGSERIAL PRIMARY KEY,
  code        TEXT UNIQUE NOT NULL,
  title       TEXT NOT NULL,
  icon        TEXT NOT NULL,
  color       TEXT NOT NULL,
  length_days INT NOT NULL,
  base_members INT NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS challenge_members (
  challenge_id BIGINT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  habit_id     BIGINT REFERENCES habits(id) ON DELETE SET NULL,
  joined_day   DATE NOT NULL DEFAULT CURRENT_DATE,
  PRIMARY KEY (challenge_id, user_id)
);

CREATE TABLE IF NOT EXISTS feed_events (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  payload    JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS feed_events_created_idx ON feed_events(created_at DESC);

CREATE TABLE IF NOT EXISTS feed_reactions (
  event_id BIGINT NOT NULL REFERENCES feed_events(id) ON DELETE CASCADE,
  user_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji    TEXT NOT NULL,
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS reminder_log (
  user_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  habit_id BIGINT NOT NULL,
  day      DATE NOT NULL,
  kind     TEXT NOT NULL DEFAULT 'reminder',
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, habit_id, day, kind)
);
`;

const SEED_CHALLENGES = [
  ["no_sugar",   "30 дней без сахара",        "🍬", "pink",   30, 2481],
  ["sport_21",   "21 день спорта",            "💪", "orange", 21, 1208],
  ["no_phone",   "7 дней без телефона утром", "📵", "yellow",  7,  847],
  ["read_daily", "14 дней чтения",            "📚", "purple", 14,  632],
];

/** Миграция идемпотентна и выполняется один раз на холодный старт инстанса. */
export async function ensureSchema() {
  if (migrated) return;
  await getPool().query(SCHEMA);
  for (const [code, title, icon, color, days, base] of SEED_CHALLENGES) {
    await sql(
      `INSERT INTO challenges (code, title, icon, color, length_days, base_members)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (code) DO NOTHING`,
      [code, title, icon, color, days, base]
    );
  }
  migrated = true;
}
