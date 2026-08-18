import { handler, authenticate, json, readBody } from "../lib/api-utils.js";
import { createHabit, updateHabit, archiveHabit } from "../lib/store.js";

/** POST создать · PATCH изменить · DELETE архивировать */
export default handler(async (req, res) => {
  const auth = await authenticate(req, res);
  if (!auth) return;

  const body = readBody(req);
  const { user, today } = auth;

  if (req.method === "POST") {
    const result = await createHabit(user.id, body, today);
    return json(res, result.error ? 400 : 201, result);
  }

  if (req.method === "PATCH") {
    const id = Number(body.id);
    if (!id) return json(res, 400, { error: "no_id" });
    const result = await updateHabit(user.id, id, body, today);
    return json(res, result.error ? 400 : 200, result);
  }

  if (req.method === "DELETE") {
    const id = Number(body.id || req.query?.id);
    if (!id) return json(res, 400, { error: "no_id" });
    const result = await archiveHabit(user.id, id);
    return json(res, result.error ? 404 : 200, result);
  }

  json(res, 405, { error: "method_not_allowed" });
});
