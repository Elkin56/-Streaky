import { handler, authenticate, json, readBody } from "../lib/api-utils.js";
import { toggleCompletion } from "../lib/store.js";

/** POST /api/complete — отметить или снять отметку за сегодня. */
export default handler(async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });

  const auth = await authenticate(req, res);
  if (!auth) return;

  const { habitId, done } = readBody(req);
  const id = Number(habitId);
  if (!id) return json(res, 400, { error: "no_habit_id" });

  const result = await toggleCompletion(auth.user, id, done !== false, auth.today);
  json(res, result.error ? 404 : 200, result);
});
