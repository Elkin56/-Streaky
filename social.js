import { handler, authenticate, json } from "../lib/api-utils.js";
import { bootstrap } from "../lib/store.js";

/** GET /api/bootstrap — всё состояние приложения одним запросом. */
export default handler(async (req, res) => {
  if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" });

  const auth = await authenticate(req, res);
  if (!auth) return;

  json(res, 200, await bootstrap(auth.user, auth.today));
});
